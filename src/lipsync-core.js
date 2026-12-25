// Standalone, zero-dependency pure algorithms for L1 lip-sync / AV-offset detection
// and pitch-safe dub-fit tempo/offset planning.
// Designed for lock-version vendor sync into OpenBacklot without internal relative imports.

export const LIPSYNC_ENV_RATE = 10; // 10 Hz envelopes (100 ms steps)
export const LIPSYNC_AUDIO_SR = 8000;
export const LIPSYNC_ROI_SIDE = 48;
export const LIPSYNC_MAX_LAG_SEC = 1.2;
export const MOUTH_MAX_SEC = 30;
const CELLS = 24; // grid cells along the short side; a close-up mouth covers a few of them
const CELL_PX = 4;

const round = (x, d = 3) => Number(Number(x).toFixed(d));

export function buildLipSyncMotionFilter({ rate = LIPSYNC_ENV_RATE, side = LIPSYNC_ROI_SIDE } = {}) {
  return `fps=${rate},crop=iw*0.56:ih*0.56:iw*0.22:ih*0.14,scale=${side}:${side}:flags=area,format=gray`;
}

// Compute mono RMS speech envelope at `rate` Hz from raw f32le PCM buffer.
export function computeAudioEnvelopeFromF32(rawBuf, { sampleRate = LIPSYNC_AUDIO_SR, rate = LIPSYNC_ENV_RATE } = {}) {
  const buf = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf || []);
  const sampleCount = Math.floor(buf.length / 4);
  if (sampleCount < 80) return [];
  const win = Math.max(1, Math.round(sampleRate / rate));
  const env = [];
  for (let i = 0; i + win <= sampleCount; i += win) {
    let sumSq = 0;
    for (let j = 0; j < win; j++) {
      const v = buf.readFloatLE((i + j) * 4);
      sumSq += v * v;
    }
    env.push(Math.sqrt(sumSq / win));
  }
  return env;
}

// Compute upper-center face/mouth ROI micro-motion envelope (mean abs pixel diff, 0..255) from raw gray frames.
export function computeFaceMotionEnvelopeFromGray(rawBuf, { side = LIPSYNC_ROI_SIDE } = {}) {
  const buf = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf || []);
  const frameSize = side * side;
  const frameCount = Math.floor(buf.length / frameSize);
  if (frameCount < 2) return [];
  const env = [0];
  for (let f = 1; f < frameCount; f++) {
    const prevOff = (f - 1) * frameSize;
    const curOff = f * frameSize;
    let diff = 0;
    for (let p = 0; p < frameSize; p++) {
      diff += Math.abs(buf[curOff + p] - buf[prevOff + p]);
    }
    env.push(diff / frameSize);
  }
  return env;
}

// Small gray frames for findMouthMotion, sized so that one grid cell is CELL_PX pixels square.
export function mouthGrid({ width, height, rate = LIPSYNC_ENV_RATE } = {}) {
  const k = CELLS / Math.min(width, height);
  if (!(k > 0) || !Number.isFinite(k)) return null;
  const cols = Math.min(CELLS * 4, Math.round(width * k));
  const rows = Math.min(CELLS * 4, Math.round(height * k));
  return { cols, rows, filter: `fps=${rate},scale=${cols * CELL_PX}:${rows * CELL_PX}:flags=area,format=gray` };
}

function quantile(values, share) {
  const sorted = Float64Array.from(values).sort();
  return sorted.length ? sorted[Math.floor((sorted.length - 1) * share)] : 0;
}

// Find the spot that keeps moving for as long as somebody speaks. A talking mouth moves in nearly every
// step, while a head turn or a hand moves in bursts, so the lower quartile of the movement during speech
// tells them apart. The speech is slid along the picture, so an out-of-sync mouth is found as well.
// Returns null when there is too little speech; level is the movement, rival the most seen elsewhere.
export function findMouthMotion(rawBuf, { cols, rows }, audioEnv, { rate = LIPSYNC_ENV_RATE } = {}) {
  const buf = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf || []);
  const stride = cols * CELL_PX;
  const frameSize = stride * rows * CELL_PX;
  const n = Math.min(Math.floor(buf.length / frameSize), audioEnv.length);
  const speech = findActiveSpan(audioEnv.slice(0, n), { minAbs: 0.015, relPeak: 0.16, rate });
  if (!speech || speech.activeSec < 1) return null;

  const cells = [];
  for (let t = 1; t < n; t++) {
    const cell = new Float64Array(cols * rows);
    for (let p = 0; p < frameSize; p++) {
      const x = Math.floor((p % stride) / CELL_PX);
      const y = Math.floor(p / stride / CELL_PX);
      cell[y * cols + x] += Math.abs(buf[t * frameSize + p] - buf[(t - 1) * frameSize + p]);
    }
    cells.push(cell.map(v => v / (CELL_PX * CELL_PX)));
  }

  // Mouths sit in the upper half of a portrait frame, and lower in a landscape close-up.
  const portrait = rows > cols;
  const [x0, x1] = [Math.round(cols * 0.15), Math.round(cols * 0.82)];
  const [y0, y1] = [Math.round(rows * 0.12), Math.round(rows * (portrait ? 0.5 : 0.75))];
  const spots = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) spots.push({ x, y, i: y * cols + x });
  // What most of the area does at once is the camera, the head or the light, not the mouth.
  const shared = cells.map(cell => quantile(spots.map(s => cell[s.i]), 0.5));

  const maxLag = Math.min(Math.round(LIPSYNC_MAX_LAG_SEC * rate), Math.floor(n / 2));
  const spoken = [];
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    const steps = [];
    for (let t = 1; t < n; t++) if (audioEnv[t + lag] >= speech.thresh && t + lag < n) steps.push(t);
    if (steps.length >= speech.activeSec * rate * 0.6) spoken.push({ lag, steps });
  }
  for (const s of spots) {
    s.motion = [0, ...cells.map((c, t) => Math.max(0, (c[s.i] + c[s.i + 1] + c[s.i + cols] + c[s.i + cols + 1]) / 4 - shared[t]))];
    s.levels = spoken.map(({ steps }) => quantile(steps.map(t => s.motion[t]), 0.25));
    s.level = Math.max(0, ...s.levels);
  }
  const best = spots.reduce((a, b) => (b.level > a.level ? b : a));
  const rival = Math.max(0, ...spots.filter(s => Math.hypot(s.x - best.x, s.y - best.y) >= 5).map(s => s.level));
  const near = spots.filter(s => Math.abs(s.x - best.x) <= 1 && Math.abs(s.y - best.y) <= 1);
  return {
    level: round(best.level, 2),
    rival: round(rival, 2),
    levelAt: Object.fromEntries(spoken.map(({ lag }, i) => [lag, round(best.levels[i], 2)])), // by lag in steps
    at: [round((best.x + 1) / cols, 2), round((best.y + 1) / rows, 2)],
    motion: best.motion.map((_, t) => near.reduce((sum, s) => sum + s.motion[t], 0) / near.length)
  };
}

export function findActiveSpan(env, { minAbs = 0.015, relPeak = 0.14, rate = LIPSYNC_ENV_RATE } = {}) {
  if (!Array.isArray(env) || !env.length) return null;
  let peak = 0;
  for (const v of env) if (v > peak) peak = v;
  const thresh = Math.max(minAbs, peak * relPeak);
  let first = -1;
  let last = -1;
  let active = 0;
  for (let i = 0; i < env.length; i++) {
    if (env[i] >= thresh) {
      if (first < 0) first = i;
      last = i;
      active++;
    }
  }
  if (first < 0) return null;
  return {
    start: round(first / rate, 3),
    end: round((last + 1) / rate, 3),
    activeSec: round(active / rate, 3),
    peak: round(peak, 4),
    thresh: round(thresh, 4)
  };
}

// Normalized cross-correlation between two envelopes over lags [-maxLag, +maxLag].
// Positive lag means series A (audio) occurs AFTER series B (motion) -> audio lags video.
export function correlateLag(audioEnv, motionEnv, maxLagSteps) {
  const n = Math.min(audioEnv.length, motionEnv.length);
  if (n < 6) return { bestLag: 0, bestCorr: 0, zeroCorr: 0 };

  const corrAt = lag => {
    const aStart = Math.max(0, lag);
    const bStart = Math.max(0, -lag);
    const len = n - Math.abs(lag);
    if (len < 5) return 0;
    let ma = 0;
    let mb = 0;
    for (let i = 0; i < len; i++) {
      ma += audioEnv[aStart + i];
      mb += motionEnv[bStart + i];
    }
    ma /= len;
    mb /= len;
    let num = 0;
    let da = 0;
    let db = 0;
    for (let i = 0; i < len; i++) {
      const xa = audioEnv[aStart + i] - ma;
      const xb = motionEnv[bStart + i] - mb;
      num += xa * xb;
      da += xa * xa;
      db += xb * xb;
    }
    const denom = Math.sqrt(da * db);
    return denom > 1e-9 ? num / denom : 0;
  };

  const zeroCorr = corrAt(0);
  let bestLag = 0;
  let bestCorr = zeroCorr;
  for (let lag = -maxLagSteps; lag <= maxLagSteps; lag++) {
    const c = corrAt(lag);
    if (c > bestCorr) {
      bestCorr = c;
      bestLag = lag;
    }
  }
  return { bestLag, bestCorr: round(bestCorr, 3), zeroCorr: round(zeroCorr, 3) };
}

// Is the measured lag real? Loudness alone can lock onto the wrong syllables, so either the changes
// in loudness give the same lag, or speech and motion both start and both stop that much apart.
function confirmLag(lagSec, audioEnv, motionEnv, speechSpan, motionSpan, maxLagSteps, rate) {
  const changes = audioEnv.map((v, i) => (i ? Math.abs(v - audioEnv[i - 1]) : 0));
  if (Math.abs(correlateLag(changes, motionEnv, maxLagSteps).bestLag / rate - lagSec) <= 0.15) return { real: true, exact: true };
  if (!motionSpan) return { real: false, exact: false };
  const edges = [speechSpan.start - motionSpan.start, speechSpan.end - motionSpan.end];
  return {
    real: edges.every(e => Math.sign(e) === Math.sign(lagSec) && Math.abs(e) >= 0.19),
    exact: edges.every(e => Math.abs(e - lagSec) <= 0.31)
  };
}

// Pure deterministic lip-sync evaluator on 10Hz audio & face-motion envelopes.
// smallFace: wide or multi-person framing, where a talking mouth barely moves the measured region.
// mouth: result of findMouthMotion. Without it (undefined) the whole face region is judged; null means
// it was looked for but there was too little speech to tell, so only a frozen picture is reported.
export function evaluateLipSyncEnvelopes(audioEnv, motionEnv, { rate = LIPSYNC_ENV_RATE, fixHint = 'ob_fix', smallFace = false, mouth } = {}) {
  const speechSpan = findActiveSpan(audioEnv, { minAbs: 0.015, relPeak: 0.16, rate });
  const motionSpan = findActiveSpan(motionEnv, { minAbs: 2.2, relPeak: 0.2, rate });
  const n = Math.min(audioEnv.length, motionEnv.length);
  const issues = [];

  if (!speechSpan || speechSpan.activeSec < 0.3 || n < 5) {
    return {
      lipSync: {
        speechSpan: speechSpan ? [speechSpan.start, speechSpan.end] : null,
        motionSpan: motionSpan ? [motionSpan.start, motionSpan.end] : null,
        meanSpeechMotion: null,
        avOffsetSec: 0,
        correlation: 0
      },
      issues
    };
  }

  let speechMotionSum = 0;
  let speechMotionPeak = 0;
  let speechFrames = 0;
  for (let i = 0; i < n; i++) {
    if (audioEnv[i] >= speechSpan.thresh) {
      speechMotionSum += motionEnv[i];
      if (motionEnv[i] > speechMotionPeak) speechMotionPeak = motionEnv[i];
      speechFrames++;
    }
  }
  const meanSpeechMotion = speechFrames ? round(speechMotionSum / speechFrames, 2) : 0;

  // 1) LIP_STATIC: active speech but nothing keeps moving the way a talking mouth does
  const faint = smallFace || mouth === null;
  const still = mouth
    ? mouth.level < (smallFace ? 0.5 : 3.2)
    : meanSpeechMotion < (faint ? 0.5 : 1.8) && speechMotionPeak < (faint ? 1 : 4);
  if (speechSpan.activeSec >= 0.5 && still) {
    issues.push({
      code: 'LIP_STATIC',
      msg: `检测到明显人声（${speechSpan.activeSec}s）但画面人物嘴部几乎没动（motion=${mouth ? mouth.level : meanSpeechMotion}），疑似闭嘴出声，建议重拍或使用对口型工具`
    });
  }

  // 2) AV_OFFSET: strong non-zero lag between the voice and the visible movement
  const maxLagSteps = Math.min(Math.round(LIPSYNC_MAX_LAG_SEC * rate), Math.floor(n / 2));
  const { bestLag, bestCorr, zeroCorr } = mouth
    ? correlateLag(audioEnv.map(Math.sqrt), mouth.motion.map(Math.sqrt), maxLagSteps) // roots tame single loud syllables and jerks
    : correlateLag(audioEnv, motionEnv, maxLagSteps);
  const avOffsetSec = round(bestLag / rate, 3);
  const gain = bestCorr - zeroCorr;
  let verdict = { real: false, exact: false };
  if (Math.abs(avOffsetSec) >= 0.25 && !still && mouth !== null) {
    if (mouth) {
      // A hand or a turning head can pass for a mouth: only a spot that moves alone gives a safe shift.
      const agree = mouth.levelAt[bestLag] >= mouth.level * 0.85;
      const alone = mouth.rival <= mouth.level * 0.5;
      const exact = agree && alone && bestCorr >= 0.45 && gain >= 0.12;
      verdict = { exact, real: exact || (agree && bestCorr >= 0.68 && gain >= 0.25) };
    } else if (bestCorr >= 0.45 && gain >= 0.12 && meanSpeechMotion >= 1.8) {
      verdict = confirmLag(avOffsetSec, audioEnv, motionEnv, speechSpan, motionSpan, maxLagSteps, rate);
    }
  }
  const suggestedAudioShift = verdict.real && verdict.exact ? round(-avOffsetSec, 3) : null;
  if (verdict.real) {
    const dirText = avOffsetSec > 0 ? `声音滞后画面约 ${avOffsetSec.toFixed(2)}s` : `声音超前画面约 ${Math.abs(avOffsetSec).toFixed(2)}s`;
    issues.push({
      code: 'AV_OFFSET',
      msg: `音画口型疑似错拍（${dirText}，r=${bestCorr}），${suggestedAudioShift != null
        ? `可用 ${fixHint} audioShift=${suggestedAudioShift} 零重拍拉齐`
        : `偏移量不确定，${mouth ? '也可能根本没张嘴，' : ''}请对着口型听过再用 ${fixHint} audioShift 校正`}`
    });
  }

  // 3) GHOST_LIP: speech ended clearly early, audio is quiet, yet face motion keeps flapping in tail
  const totalSec = n / rate;
  const tailStartIdx = Math.min(n, Math.ceil((speechSpan.end + 0.35) * rate));
  if (speechSpan.end < totalSec - 0.8 && n - tailStartIdx >= Math.round(0.6 * rate) && meanSpeechMotion >= 2.0) {
    let tailMotion = 0;
    let tailAudio = 0;
    const tailLen = n - tailStartIdx;
    for (let i = tailStartIdx; i < n; i++) {
      tailMotion += motionEnv[i];
      tailAudio += audioEnv[i];
    }
    tailMotion /= tailLen;
    tailAudio /= tailLen;
    if (tailAudio < speechSpan.thresh * 0.5 && tailMotion >= 6.0 && tailMotion >= meanSpeechMotion * 0.7) {
      issues.push({
        code: 'GHOST_LIP',
        msg: `人声在 ${speechSpan.end.toFixed(2)}s 结束后画面人物仍持续大幅运动（tailMotion=${round(tailMotion, 1)}），建议用 ${fixHint} 裁尾`
      });
    }
  }

  return {
    lipSync: {
      speechSpan: [speechSpan.start, speechSpan.end],
      motionSpan: motionSpan ? [motionSpan.start, motionSpan.end] : null,
      meanSpeechMotion,
      // A large lag that did not hold up is noise, not a measurement.
      avOffsetSec: mouth !== undefined && !verdict.real && Math.abs(avOffsetSec) >= 0.25 ? null : avOffsetSec,
      correlation: bestCorr,
      ...(suggestedAudioShift != null ? { suggestedAudioShift } : {})
    },
    issues
  };
}

// Plan safe, pitch-preserving dub alignment & tempo fit onto a target video clip.
export function computeDubFit({
  videoDuration,
  videoSpeechSpan = null,
  videoMotionSpan = null,
  dubDuration,
  dubSpeechSpan = null,
  minTempo = 0.88,
  maxTempo = 1.15
} = {}) {
  const vDur = Math.max(0.2, Number(videoDuration) || 0.2);
  const dDur = Math.max(0.05, Number(dubDuration) || 0.05);
  const targetSpan = videoSpeechSpan || videoMotionSpan || [Math.min(0.08, vDur * 0.1), Math.max(0.15, vDur - 0.08)];
  const targetStart = Math.max(0, Math.min(vDur - 0.1, Number(targetSpan[0]) || 0));
  const targetEnd = Math.max(targetStart + 0.1, Math.min(vDur, Number(targetSpan[1]) || vDur));
  const targetDur = Math.max(0.15, targetEnd - targetStart);

  const dubTrimStart = dubSpeechSpan ? Math.max(0, Number(dubSpeechSpan[0]) - 0.04) : 0;
  const dubActiveEnd = dubSpeechSpan ? Math.min(dDur, Number(dubSpeechSpan[1]) + 0.08) : dDur;
  const dubActiveDur = Math.max(0.1, dubActiveEnd - dubTrimStart);

  let tempo = 1;
  if (dubActiveDur > targetDur * 1.03 || dubActiveDur < targetDur * 0.90) {
    tempo = Math.max(minTempo, Math.min(maxTempo, dubActiveDur / targetDur));
  }
  tempo = round(tempo, 3);
  const fittedDur = round(dubActiveDur / tempo, 3);
  const availableAfterStart = Math.max(0, vDur - targetStart);
  const overflowSec = round(Math.max(0, fittedDur - availableAfterStart), 3);

  return {
    dubTrimStart: round(dubTrimStart, 3),
    dubTrimEnd: round(dubActiveEnd, 3),
    offsetSec: round(targetStart, 3),
    tempo,
    fittedDur,
    overflowSec
  };
}
