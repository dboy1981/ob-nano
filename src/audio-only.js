// Both tools use one audio path. Probe the sources first, then encode once to a verified sibling.
import { audioEffects, audioEncoder, keptAudioRanges } from './audio-edit.js';
import { mixAudioGraph } from './audio-mix.js';
import { throwIfCancelled } from './cancel.js';
import { probeMedia } from './ffmpeg.js';
import { NanoError, assertDistinctOutput, commitTempOutput, need, removeSafe, resolveSafePath, tempOutputSibling } from './security.js';
import { clipTiming } from './timemap.js';
import { resolveTimelineAnchors } from './timeline-anchors.js';

function checked(fn, ...args) {
  try { return fn(...args); }
  catch (e) {
    if (e instanceof RangeError) throw new NanoError('INVALID', e.message);
    throw e;
  }
}

function fields(obj, allowed, label) {
  need(obj && typeof obj === 'object' && !Array.isArray(obj), label + ' 须为对象');
  for (const key of Object.keys(obj)) need(allowed.includes(key), '纯音频不支持 ' + label + '.' + key);
}

const effects = ['volume', 'denoise', 'fadeIn', 'fadeOut'];

export async function fixAudio(input, out) {
  fields(input, ['src', 'out', 'trim', 'cuts', 'splice', 'speed', 'audio', 'budgetPath'], 'ob_fix');
  const { src, trim, cuts, splice, speed, audio = {} } = input;
  fields(audio, effects, 'audio');
  let clips;
  if (splice !== undefined) {
    need(Array.isArray(splice) && splice.length && src === undefined && trim === undefined && cuts === undefined,
      '音频 splice 需为非空数组，不能与 src、trim 或 cuts 合用');
    clips = splice.map(part => {
      fields(part, ['src', 'start', 'end'], 'splice');
      return { src: part.src, trim: [part.start ?? 0, part.end], speed };
    });
  } else {
    clips = [{ src, trim, cuts, speed }];
  }
  const result = await renderAudio({ clips, audio }, out, { standalone: true });
  const appliedOps = ['trim', 'cuts', 'splice', 'speed'].filter(k => input[k] !== undefined);
  appliedOps.push(...Object.keys(audio).filter(k => audio[k] !== false));
  return { out, duration: result.duration, appliedOps: appliedOps.length ? appliedOps : ['convert'], verified: true };
}

export async function renderAudio(tl, out, { dryRun = false, cwd, timelinePath, standalone = false } = {}) {
  const { audio = {}, sfx = [], output = {} } = tl;
  fields(output, ['path', 'maxSeconds'], 'output');
  fields(audio, [...effects, 'bgm', 'loudnorm', 'crossfadeMs'], 'audio');
  need(!tl.texts?.length && !tl.overlays?.length && !tl.look && (!tl.subtitles || tl.subtitles.mode === 'none'), '纯音频不支持画面或字幕设置');
  need(Array.isArray(sfx), 'sfx 须为数组');
  const { maxSeconds } = output;
  if (maxSeconds != null) need(Number.isFinite(maxSeconds) && maxSeconds > 0, 'output.maxSeconds 须为正数');
  const { crossfadeMs = 0, loudnorm = false } = audio;
  need(Number.isFinite(crossfadeMs) && crossfadeMs >= 0 && crossfadeMs <= 100, 'crossfadeMs 须在 0–100 之间');
  need(loudnorm === false || (Number.isFinite(loudnorm) && loudnorm >= -70 && loudnorm <= -5), 'loudnorm 须为 false 或 -70 至 -5');
  if (timelinePath) assertDistinctOutput(out, [resolveSafePath(timelinePath)]);
  const sources = new Map();
  async function source(src) {
    const file = resolveSafePath(src, { mustExist: true, cwd });
    if (!sources.has(file)) {
      assertDistinctOutput(out, [file]);
      const info = await probeMedia(file);
      need(info.audio?.duration > 0, '缺少有效音轨：' + src);
      sources.set(file, info.audio.duration);
    }
    return { file, duration: sources.get(file) };
  }

  const clips = [];
  let total = 0;
  for (const [i, c] of tl.clips.entries()) {
    const where = 'clips[' + i + ']';
    need(c?.src, where + '.src 必填');
    need(standalone || c.cuts === undefined, '请用 ob_render 的 cut 操作删段，或使用 ob_fix.cuts');
    need(!c.ramp && !c.overlays?.length && (!c.transitionIn || c.transitionIn.type === 'cut'), where + ' 不支持曲线变速、叠画或视频转场');
    const options = c.audio ?? {};
    fields(options, [...effects, 'mode'], where + '.audio');
    const mode = options.mode ?? 'original';
    need(['original', 'mute'].includes(mode), where + '.audio.mode 须为 original 或 mute');
    const { file, duration } = await source(c.src);
    const trim = Array.isArray(c.trim) && c.trim.length === 2 && c.trim[1] == null ? [c.trim[0], duration] : c.trim;
    const ranges = checked(keptAudioRanges, duration, trim, c.cuts);
    for (const [a, b] of ranges) {
      const { speed, map } = clipTiming(c, a, b, where);
      need(map.duration > 0, where + ' 音频片段过短');
      clips.push({ id: String(c.id || `c${i + 1}`), timelineStart: Number(total.toFixed(3)), absSrc: file, trimStart: a, trimEnd: b, speed, clipDuration: map.duration,
        lead: 0, tail: 0, audioMode: mode, hasAudio: true, effects: checked(audioEffects, options, map.duration) });
      total += map.duration;
    }
  }
  const totalDuration = Number(total.toFixed(3));
  let resolvedSfx = sfx;
  if (tl.anchors != null || sfx.some(s => s && typeof s.at === 'object' && s.at !== null)) {
    try {
      resolvedSfx = resolveTimelineAnchors(tl, clips, totalDuration).timeline.sfx ?? [];
    } catch (err) {
      throw new NanoError('INVALID', err.message);
    }
  }
  const master = checked(audioEffects, audio, totalDuration);
  let bgmSpec;
  if (audio.bgm != null) {
    const bgm = audio.bgm;
    fields(bgm, ['src', 'from', 'volume', 'ducking', 'fadeIn', 'fadeOut'], 'audio.bgm');
    const { file, duration } = await source(bgm.src);
    const { from = 0, volume = 0.14, ducking = true, fadeIn = 0, fadeOut = Math.min(1, totalDuration / 2) } = bgm;
    need(Number.isFinite(from) && from >= 0 && from < duration && typeof ducking === 'boolean', 'bgm.from 或 ducking 无效');
    checked(audioEffects, { volume, fadeIn, fadeOut }, totalDuration);
    bgmSpec = { absSrc: file, from, volume, ducking, fadeIn, fadeOut };
  }
  const sfxList = [];
  for (const s of resolvedSfx) {
    fields(s, ['src', 'at', 'volume'], 'sfx');
    const { at = 0, volume = 0.7 } = s;
    need(Number.isFinite(at) && at >= 0 && at < totalDuration, 'sfx.at 须在时间线内');
    checked(audioEffects, { volume }, totalDuration);
    sfxList.push({ absSrc: (await source(s.src)).file, at, volume });
  }
  if (dryRun) return { ok: true, dryRun: true, duration: totalDuration, clipCount: clips.length, outputPath: out };
  if (maxSeconds != null && totalDuration > maxSeconds) {
    return { done: false, pending: false, ok: false, phase: 'review', reason: 'MAX_SECONDS',
      needsChoice: true, estimatedDuration: totalDuration, maxSeconds };
  }
  const tmp = tempOutputSibling(out);
  try {
    await mixAudioGraph({ clips, bgmSpec, sfxList, totalDuration, gains: [], rampWavs: {},
      tl: { audio: { crossfadeMs, loudnorm } }, audioEncoder: audioEncoder(out), effects: master }, tmp);
    const result = await probeMedia(tmp);
    need(!result.video && result.audio && result.duration > 0, '导出音频校验失败');
    throwIfCancelled();
    commitTempOutput(tmp, out);
    return { done: true, pending: false, ok: true, verified: true, outputPath: out, duration: Number(result.duration.toFixed(3)) };
  } finally {
    removeSafe(tmp);
  }
}
