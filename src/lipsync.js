// Zero-dependency L1 lip-sync / AV-offset detection, pitch-safe dub-fit planning,
// and optional external lip-sync command bridge (never auto-installed).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { runFfmpeg } from './ffmpeg.js';

const ENV_RATE = 10; // 10 Hz envelopes (100 ms steps)
const AUDIO_SR = 8000;
const ROI_SIDE = 48;
const MAX_LAG_SEC = 1.2;
const round = (x, d = 3) => Number(Number(x).toFixed(d));

// Extract mono 8kHz RMS speech envelope at ENV_RATE Hz.
export async function extractAudioEnvelope(file, { rate = ENV_RATE } = {}) {
  const { stdout } = await runFfmpeg([
    '-nostdin', '-v', 'error', '-threads', '1',
    '-i', file, '-vn', '-map', '0:a:0',
    '-ac', '1', '-ar', String(AUDIO_SR), '-f', 'f32le', '-'
  ], { step: 'lipsync_audio_env', timeoutMs: 45_000 });
  const buf = Buffer.from(stdout);
  const sampleCount = Math.floor(buf.length / 4);
  if (sampleCount < 80) return [];
  const win = Math.max(1, Math.round(AUDIO_SR / rate));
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

// Extract face/mouth upper-center ROI micro-motion envelope (mean abs pixel diff, 0..255) at ENV_RATE Hz.
export async function extractFaceMotionEnvelope(file, { rate = ENV_RATE } = {}) {
  const vf = `fps=${rate},crop=iw*0.56:ih*0.56:iw*0.22:ih*0.14,scale=${ROI_SIDE}:${ROI_SIDE}:flags=area,format=gray`;
  const { stdout } = await runFfmpeg([
    '-nostdin', '-v', 'error', '-threads', '1',
    '-i', file, '-an', '-map', '0:v:0',
    '-vf', vf, '-f', 'rawvideo', '-'
  ], { step: 'lipsync_motion_env', timeoutMs: 45_000 });
  const buf = Buffer.from(stdout);
  const frameSize = ROI_SIDE * ROI_SIDE;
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

export function findActiveSpan(env, { minAbs = 0.015, relPeak = 0.14, rate = ENV_RATE } = {}) {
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
function correlateLag(audioEnv, motionEnv, maxLagSteps) {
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
export function evaluateLipSyncEnvelopes(audioEnv, motionEnv, { rate = ENV_RATE, smallFace = false } = {}) {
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

  // 1) LIP_STATIC: active speech but upper-center face region is virtually motionless
  if (speechSpan.activeSec >= 0.5 && meanSpeechMotion < (smallFace ? 0.5 : 1.8) && speechMotionPeak < (smallFace ? 1 : 4)) {
    issues.push({
      code: 'LIP_STATIC',
      msg: `检测到明显人声（${speechSpan.activeSec}s）但画面人物面部几乎静止（motion=${meanSpeechMotion}），疑似闭嘴出声，建议重拍或使用对口型工具`
    });
  }

  // 2) AV_OFFSET: strong non-zero lag between audio onset/envelope and visual face motion
  const maxLagSteps = Math.min(Math.round(MAX_LAG_SEC * rate), Math.floor(n / 2));
  const { bestLag, bestCorr, zeroCorr } = correlateLag(audioEnv, motionEnv, maxLagSteps);
  const avOffsetSec = round(bestLag / rate, 3);
  let suggestedAudioShift = null;
  if (Math.abs(avOffsetSec) >= 0.25 && bestCorr >= 0.45 && (bestCorr - zeroCorr) >= 0.12 && meanSpeechMotion >= 1.8) {
    const { real, exact } = confirmLag(avOffsetSec, audioEnv, motionEnv, speechSpan, motionSpan, maxLagSteps, rate);
    if (real) {
      if (exact) suggestedAudioShift = round(-avOffsetSec, 3);
      const dirText = avOffsetSec > 0 ? `声音滞后画面约 ${avOffsetSec.toFixed(2)}s` : `声音超前画面约 ${Math.abs(avOffsetSec).toFixed(2)}s`;
      issues.push({
        code: 'AV_OFFSET',
        msg: `音画口型疑似错拍（${dirText}，r=${bestCorr}），${exact ? `可用 ob_fix audioShift=${suggestedAudioShift} 零重拍拉齐` : '偏移量不确定，请对着口型听过再用 ob_fix audioShift 校正'}`
      });
    }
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
        msg: `人声在 ${speechSpan.end.toFixed(2)}s 结束后画面人物仍持续大幅运动（tailMotion=${round(tailMotion, 1)}），建议用 ob_fix 裁尾`
      });
    }
  }

  return {
    lipSync: {
      speechSpan: [speechSpan.start, speechSpan.end],
      motionSpan: motionSpan ? [motionSpan.start, motionSpan.end] : null,
      meanSpeechMotion,
      avOffsetSec,
      correlation: bestCorr,
      ...(suggestedAudioShift != null ? { suggestedAudioShift } : {})
    },
    issues
  };
}

export async function analyzeLipSync(file, { hasAudio = true, smallFace = false } = {}) {
  if (!hasAudio) return { lipSync: null, issues: [] };
  try {
    const [audioEnv, motionEnv] = await Promise.all([
      extractAudioEnvelope(file),
      extractFaceMotionEnvelope(file)
    ]);
    return evaluateLipSyncEnvelopes(audioEnv, motionEnv, { smallFace });
  } catch {
    return { lipSync: null, issues: [] };
  }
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

// Run optional external lip-sync command (configured via OB_NANO_LIPSYNC_CMD or ~/.ob-nano/lipsync/run.py).
export function runLipSyncBridge(bridge, { src, dub, out, timeoutMs = 10 * 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const argv = [...bridge.args, '--video', src, '--audio', dub, '--out', out];
    execFile(bridge.bin, argv, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        return reject(new Error(`外部对口型命令执行失败：${String(stderr || err.message || err).trim()}`));
      }
      if (!fs.existsSync(out) || fs.statSync(out).size === 0) {
        return reject(new Error(`外部对口型命令未生成输出文件：${path.basename(out)}`));
      }
      resolve({ stdout: String(stdout || '').trim() });
    });
  });
}
