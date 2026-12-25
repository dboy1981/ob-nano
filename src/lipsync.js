// Zero-dependency L1 lip-sync / AV-offset detection, pitch-safe dub-fit planning,
// and optional external lip-sync command bridge (never auto-installed).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cachedJson, fileFingerprint } from './cache.js';
import { killOnCancel } from './cancel.js';
import { runFfmpeg } from './ffmpeg.js';
import {
  LIPSYNC_AUDIO_SR,
  LIPSYNC_ENV_RATE,
  LIPSYNC_ROI_SIDE,
  MOUTH_MAX_SEC,
  buildLipSyncMotionFilter,
  computeAudioEnvelopeFromF32,
  computeFaceMotionEnvelopeFromGray,
  evaluateLipSyncEnvelopes,
  findMouthMotion,
  mouthGrid
} from './lipsync-core.js';

export {
  LIPSYNC_AUDIO_SR,
  LIPSYNC_ENV_RATE,
  LIPSYNC_MAX_LAG_SEC,
  LIPSYNC_ROI_SIDE,
  buildLipSyncMotionFilter,
  computeAudioEnvelopeFromF32,
  computeDubFit,
  computeFaceMotionEnvelopeFromGray,
  correlateLag,
  evaluateLipSyncEnvelopes,
  findActiveSpan
} from './lipsync-core.js';

// Extract mono 8kHz RMS speech envelope at ENV_RATE Hz.
export async function extractAudioEnvelope(file, { rate = LIPSYNC_ENV_RATE } = {}) {
  const { stdout } = await runFfmpeg([
    '-nostdin', '-v', 'error', '-threads', '1',
    '-i', file, '-vn', '-map', '0:a:0',
    '-ac', '1', '-ar', String(LIPSYNC_AUDIO_SR), '-f', 'f32le', '-'
  ], { step: 'lipsync_audio_env', timeoutMs: 45_000 });
  return computeAudioEnvelopeFromF32(stdout, { sampleRate: LIPSYNC_AUDIO_SR, rate });
}

// Extract face/mouth upper-center ROI micro-motion envelope (mean abs pixel diff, 0..255) at ENV_RATE Hz.
export async function extractFaceMotionEnvelope(file, { rate = LIPSYNC_ENV_RATE } = {}) {
  const vf = buildLipSyncMotionFilter({ rate, side: LIPSYNC_ROI_SIDE });
  const { stdout } = await runFfmpeg([
    '-nostdin', '-v', 'error', '-threads', '1',
    '-i', file, '-an', '-map', '0:v:0',
    '-vf', vf, '-f', 'rawvideo', '-'
  ], { step: 'lipsync_motion_env', timeoutMs: 45_000 });
  return computeFaceMotionEnvelopeFromGray(stdout, { side: LIPSYNC_ROI_SIDE });
}

async function extractMouthMotion(file, size, audioEnv) {
  const grid = mouthGrid(size);
  if (!grid) return undefined;
  const { stdout } = await runFfmpeg([
    '-nostdin', '-v', 'error', '-threads', '1',
    '-t', String(MOUTH_MAX_SEC), '-i', file, '-an', '-map', '0:v:0',
    '-vf', grid.filter, '-f', 'rawvideo', '-'
  ], { step: 'lipsync_mouth', timeoutMs: 45_000 });
  return findMouthMotion(stdout, grid, audioEnv);
}

// size: upright picture { width, height }; without it the mouth is not looked for.
export async function analyzeLipSync(file, { hasAudio = true, smallFace = false, size = null } = {}) {
  if (!hasAudio) return { lipSync: null, issues: [] };
  try {
    return await cachedJson(path.dirname(file), 'analysis', { kind: 'lipsync', v: 2, file: fileFingerprint(file), smallFace }, async () => {
      const [audioEnv, motionEnv] = await Promise.all([
        extractAudioEnvelope(file),
        extractFaceMotionEnvelope(file)
      ]);
      const mouth = size ? await extractMouthMotion(file, size, audioEnv) : undefined;
      return evaluateLipSyncEnvelopes(audioEnv, motionEnv, { smallFace, mouth });
    });
  } catch {
    return { lipSync: null, issues: [] };
  }
}

// Run optional external lip-sync command (configured via OB_NANO_LIPSYNC_CMD or ~/.ob-nano/lipsync/run.py).
export function runLipSyncBridge(bridge, { src, dub, out, timeoutMs = 10 * 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const argv = [...bridge.args, '--video', src, '--audio', dub, '--out', out];
    killOnCancel(execFile(bridge.bin, argv, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        return reject(new Error(`外部对口型命令执行失败：${String(stderr || err.message || err).trim()}`));
      }
      if (!fs.existsSync(out) || fs.statSync(out).size === 0) {
        return reject(new Error(`外部对口型命令未生成输出文件：${path.basename(out)}`));
      }
      resolve({ stdout: String(stdout || '').trim() });
    }));
  });
}
