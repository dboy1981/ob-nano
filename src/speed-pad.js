// Standalone short-clip speed-pad & restore math and FFmpeg filter builders.
// Zero npm dependencies, zero relative imports, zero file I/O (shared with OpenBacklot via `npm run sync:nano`).
// Workflow for clips shorter than a video model's minimum input duration (e.g. 0.8s clip vs 4.0s minimum):
//   1) Slow down by factor F so paddedDuration >= minTargetDuration.
//   2) Send padded reference video to a video-to-video / edit model.
//   3) Speed the generated video back up to the exact original target duration and restore original audio.

const round3 = v => Math.round(v * 1000) / 1000;
const round4 = v => Math.round(v * 10000) / 10000;

function check(ok, message) {
  if (!ok) throw new RangeError(message);
}

/**
 * Chain FFmpeg atempo filters so any positive speed ratio stays within [0.5, 2.0] per stage.
 */
export function buildAtempoChain(speed) {
  const s = Number(speed);
  check(Number.isFinite(s) && s > 0, 'atempo 速率须为正数');
  const parts = [];
  let rem = s;
  while (rem > 2) {
    parts.push('atempo=2.0');
    rem /= 2;
  }
  while (rem < 0.5) {
    parts.push('atempo=0.5');
    rem /= 0.5;
  }
  parts.push(`atempo=${rem.toFixed(4)}`);
  return parts.join(',');
}

/**
 * Compute slow-down factor and restore speed for a short clip against a minimum target duration.
 */
export function planSpeedPad({ sourceDuration, minTargetDuration = 4, maxSlowFactor = 8, fps = 24 } = {}) {
  const src = Number(sourceDuration);
  const minDur = Number(minTargetDuration);
  const maxFactor = Number(maxSlowFactor);
  const outFps = Number(fps);
  check(Number.isFinite(src) && src > 0, '原片段时长须为大于 0 的数值');
  check(Number.isFinite(minDur) && minDur > 0 && minDur <= 60, '目标最小时长须在 0–60 秒之间');
  check(Number.isFinite(maxFactor) && maxFactor >= 1 && maxFactor <= 16, '最大慢放倍率须在 1–16 之间');
  check(Number.isFinite(outFps) && outFps >= 8 && outFps <= 120, '帧率须在 8–120 之间');

  if (src >= minDur - 0.005) {
    return {
      needed: false,
      sourceDuration: round3(src),
      minTargetDuration: round3(minDur),
      factor: 1,
      paddedDuration: round3(src),
      restoreSpeed: 1,
      fps: outFps,
      clamped: false,
      padVideoFilter: 'setpts=PTS-STARTPTS',
      restoreVideoFilter: 'setpts=PTS-STARTPTS'
    };
  }

  const rawFactor = minDur / src;
  const clamped = rawFactor > maxFactor;
  const factor = round4(Math.min(maxFactor, rawFactor));
  const paddedDuration = round3(src * factor);
  const restoreSpeed = round4(paddedDuration / src);
  return {
    needed: true,
    sourceDuration: round3(src),
    minTargetDuration: round3(minDur),
    factor,
    paddedDuration,
    restoreSpeed,
    fps: outFps,
    clamped,
    padVideoFilter: `setpts=${factor.toFixed(6)}*(PTS-STARTPTS)`,
    restoreVideoFilter: `setpts=${(1 / restoreSpeed).toFixed(6)}*(PTS-STARTPTS)`
  };
}

/**
 * Build deterministic FFmpeg video/audio filter strings for slowing down a short clip.
 */
export function buildPadFilterSpec({
  sourceDuration,
  minTargetDuration = 4,
  maxSlowFactor = 8,
  fps = 24,
  muteAudio = true,
  hasAudio = false
} = {}) {
  const plan = planSpeedPad({ sourceDuration, minTargetDuration, maxSlowFactor, fps });
  const videoFilter = `${plan.padVideoFilter},fps=${plan.fps}`;
  const keepAudio = Boolean(!muteAudio && hasAudio);
  const audioFilter = keepAudio
    ? (plan.needed ? `${buildAtempoChain(1 / plan.factor)},asetpts=PTS-STARTPTS` : 'asetpts=PTS-STARTPTS')
    : null;
  return { plan, videoFilter, audioFilter, keepAudio };
}

/**
 * Build deterministic FFmpeg filter_complex stages to speed a generated padded clip back up
 * to its exact original duration and optionally restore untouched original audio.
 */
export function buildRestoreFilterSpec({
  generatedDuration,
  targetDuration = null,
  originalDuration = null,
  factor = null,
  originalHasAudio = false,
  generatedHasAudio = false,
  restoreOriginalAudio = true,
  fps = 24
} = {}) {
  const genDur = Number(generatedDuration);
  const outFps = Number(fps);
  check(Number.isFinite(genDur) && genDur > 0, '生成视频时长无效');
  check(Number.isFinite(outFps) && outFps >= 8 && outFps <= 120, '帧率须在 8–120 之间');

  let desired = targetDuration != null ? Number(targetDuration) : null;
  if (desired == null && originalDuration != null) desired = Number(originalDuration);
  if (desired == null && factor != null) {
    const f = Number(factor);
    check(Number.isFinite(f) && f > 0, '回速倍率 factor 须为正数');
    desired = genDur / f;
  }
  check(Number.isFinite(desired) && desired > 0, '请提供 targetDuration、originalClip 或 factor 以确定目标时长');

  const effectiveSpeed = round4(genDur / desired);
  check(effectiveSpeed >= 0.125 && effectiveSpeed <= 16, `计算出的回速倍率（${effectiveSpeed}x）超出安全范围（0.125–16）`);

  const useOriginalAudio = Boolean(restoreOriginalAudio && originalHasAudio);
  const useGeneratedAudio = Boolean(!useOriginalAudio && generatedHasAudio);
  const vFilter = `setpts=${(1 / effectiveSpeed).toFixed(6)}*(PTS-STARTPTS),fps=${outFps},trim=0:${desired.toFixed(3)},setpts=PTS-STARTPTS`;
  const filters = [`[0:v:0]${vFilter}[v]`];
  let audioSource = 'none';

  if (useOriginalAudio) {
    filters.push(`[1:a:0]atrim=0:${desired.toFixed(3)},asetpts=PTS-STARTPTS[a]`);
    audioSource = 'original';
  } else if (useGeneratedAudio) {
    filters.push(`[0:a:0]${buildAtempoChain(effectiveSpeed)},atrim=0:${desired.toFixed(3)},asetpts=PTS-STARTPTS[a]`);
    audioSource = 'generated_retimed';
  }

  return {
    generatedDuration: round3(genDur),
    targetDuration: round3(desired),
    effectiveSpeed,
    fps: outFps,
    filters,
    audioSource,
    hasAudioOutput: audioSource !== 'none'
  };
}
