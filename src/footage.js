// Footage analysis for ob_frame: shot changes, frames that look like a reference, and audio sync
// offsets between takes or cameras. Results are cached under .ob-cache next to each source.
import fs from 'node:fs';
import path from 'node:path';
import { cachedJson, fileFingerprint } from './cache.js';
import { probeMedia, runFfmpeg } from './ffmpeg.js';
import { assertDistinctOutput, commitTempOutput, need, resolveSafePath, tempOutputSibling, withTempDir } from './security.js';

const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi', '.mts', '.mxf']);
const MEDIA_EXT = new Set([...VIDEO_EXT, '.wav', '.mp3', '.m4a', '.aac', '.flac', '.ogg']);
const round = (x, d = 3) => Number(x.toFixed(d));

// compareSrc: one file, or every matching file directly inside a folder.
export function listSources(compareSrc, exts, exclude) {
  const abs = resolveSafePath(compareSrc, { mustExist: true });
  if (!fs.statSync(abs).isDirectory()) return [abs];
  const files = fs.readdirSync(abs)
    .filter(f => !f.startsWith('.') && exts.has(path.extname(f).toLowerCase()))
    .map(f => path.join(abs, f))
    .filter(f => f !== exclude && fs.statSync(f).isFile())
    .sort();
  need(files.length > 0, `文件夹里没有可用的素材：${compareSrc}`);
  need(files.length <= 200, `文件夹里素材超过 200 个，请分批：${compareSrc}`);
  return files;
}

// Contact sheet: one thumbnail per entry, labelled by order, tiled 4 wide.
async function writeSheet(items, out, tileWidth = 240) {
  const outAbs = resolveSafePath(out);
  assertDistinctOutput(outAbs, items.map(i => i.file));
  await withTempDir('sheet', async dir => {
    for (const [k, it] of items.entries()) {
      await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-ss', Math.max(0, it.at).toFixed(3), '-i', it.file, '-frames:v', '1',
        '-vf', `scale=${tileWidth}:-2,pad=iw:ih:0:0`, path.join(dir, `${String(k).padStart(3, '0')}.png`)], { step: 'sheet_frame', timeoutMs: 30_000 });
    }
    const cols = Math.min(4, items.length);
    const rows = Math.ceil(items.length / cols);
    const tmp = tempOutputSibling(outAbs, '.png');
    try {
      await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-framerate', '1', '-i', path.join(dir, '%03d.png'),
        '-vf', `tile=${cols}x${rows}:padding=4:color=black`, '-frames:v', '1', tmp], { step: 'sheet_tile', timeoutMs: 30_000 });
      commitTempOutput(tmp, outAbs);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  });
  return outAbs;
}

// ---------- scenes ----------

export async function detectScenes(input) {
  const src = resolveSafePath(input.src, { mustExist: true });
  const info = await probeMedia(src);
  need(info.video, 'scenes 模式需要视频');
  const duration = info.video.duration ?? info.duration ?? 0;
  const threshold = Math.max(1, Math.min(50, Number(input.threshold) || 10));
  const [from, to] = Array.isArray(input.range) && input.range.length === 2
    ? [Math.max(0, Number(input.range[0]) || 0), Math.min(duration, Number(input.range[1]) || duration)]
    : [0, duration];
  need(to > from + 0.1, 'range 区间无效');
  const cuts = await cachedJson(path.dirname(src), 'analysis', { kind: 'scenes', v: 1, file: fileFingerprint(src), threshold, from, to }, async () => {
    const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', '-ss', from.toFixed(3), '-to', to.toFixed(3), '-i', src, '-an', '-map', '0:v:0',
      '-vf', `scale=320:-2,scdet=threshold=${threshold},metadata=mode=print:key=lavfi.scd.time:file=-`, '-f', 'null', '-'],
    { step: 'ob_frame_scenes', timeoutMs: 10 * 60_000 });
    const times = [];
    for (const m of String(stdout).matchAll(/pts_time:([\d.]+)/g)) times.push(from + Number(m[1]));
    return times.filter(t => t > from + 0.2 && t < to - 0.2).map(t => round(t));
  });
  const bounds = [from, ...cuts, to];
  const scenes = bounds.slice(0, -1).map((s, k) => ({ n: k + 1, start: round(s), end: round(bounds[k + 1]), duration: round(bounds[k + 1] - s) }));
  const result = { ok: true, mode: 'scenes', src, duration: round(duration), threshold, cutCount: cuts.length, cuts, scenes: scenes.slice(0, 300) };
  if (scenes.length > 300) result.truncated = scenes.length - 300;
  if (input.out) {
    result.sheetPath = await writeSheet(scenes.slice(0, 48).map(s => ({ file: src, at: s.start + Math.min(0.5, s.duration / 2) })), input.out);
  }
  return result;
}

// ---------- similar frames ----------

const SIM_FPS = 2;
const SIG_W = 9;
const SIG_H = 8;

// 64-bit difference hash of the luma + a coarse 3x2 colour layout, from one 9x8 RGB frame.
function signature(rgb, o = 0) {
  const g = new Float64Array(SIG_W * SIG_H);
  for (let i = 0; i < g.length; i++) g[i] = 0.299 * rgb[o + 3 * i] + 0.587 * rgb[o + 3 * i + 1] + 0.114 * rgb[o + 3 * i + 2];
  let bits = '';
  for (let y = 0; y < SIG_H; y++) for (let x = 0; x < SIG_W - 1; x++) bits += g[y * SIG_W + x] > g[y * SIG_W + x + 1] ? '1' : '0';
  const color = [];
  for (let by = 0; by < 2; by++) {
    for (let bx = 0; bx < 3; bx++) {
      const acc = [0, 0, 0];
      let nPix = 0;
      for (let y = by * 4; y < by * 4 + 4; y++) {
        for (let x = bx * 3; x < bx * 3 + 3; x++) {
          for (let c = 0; c < 3; c++) acc[c] += rgb[o + 3 * (y * SIG_W + x) + c];
          nPix++;
        }
      }
      color.push(...acc.map(v => Math.round(v / nPix)));
    }
  }
  return { h: BigInt(`0b${bits}`).toString(16).padStart(16, '0'), c: color };
}

function distance(a, b) {
  let x = BigInt(`0x${a.h}`) ^ BigInt(`0x${b.h}`);
  let ham = 0;
  while (x) { ham += Number(x & 1n); x >>= 1n; }
  let col = 0;
  for (let i = 0; i < a.c.length; i++) col += Math.abs(a.c[i] - b.c[i]);
  return 0.6 * (ham / 64) + 0.4 * (col / (a.c.length * 255));
}

async function frameSignatures(file) {
  return cachedJson(path.dirname(file), 'analysis', { kind: 'signatures', v: 1, fps: SIM_FPS, file: fileFingerprint(file) }, async () => {
    const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', '-i', file, '-an', '-map', '0:v:0',
      '-vf', `fps=${SIM_FPS},scale=${SIG_W}:${SIG_H}:flags=area,format=rgb24`, '-f', 'rawvideo', '-'],
    { step: 'ob_frame_signatures', timeoutMs: 10 * 60_000 });
    const buf = Buffer.from(stdout);
    const size = SIG_W * SIG_H * 3;
    const sigs = [];
    for (let k = 0; k + size <= buf.length; k += size) sigs.push(signature(buf, k));
    return sigs;
  });
}

export async function findSimilar(input) {
  const src = resolveSafePath(input.src, { mustExist: true });
  need(input.compareSrc, 'similar 模式需要 compareSrc（要搜索的视频文件或文件夹）');
  const at = Array.isArray(input.times) && input.times.length ? Math.max(0, Number(input.times[0]) || 0) : 0;
  const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', ...(at > 0 ? ['-ss', at.toFixed(3)] : []), '-i', src, '-frames:v', '1',
    '-vf', `scale=${SIG_W}:${SIG_H}:flags=area,format=rgb24`, '-f', 'rawvideo', '-'], { step: 'ob_frame_reference', timeoutMs: 30_000 });
  need(Buffer.from(stdout).length >= SIG_W * SIG_H * 3, '无法读取参考画面');
  const ref = signature(Buffer.from(stdout));
  const files = listSources(input.compareSrc, VIDEO_EXT, src);

  const matches = [];
  for (const file of files) {
    const sigs = await frameSignatures(file);
    const d = sigs.map(s => distance(ref, s));
    // One match per run of consecutive similar frames (a shot), at its closest frame.
    const picks = [];
    let run = null;
    d.forEach((v, k) => {
      if (v <= 0.35) {
        if (!run) run = { from: k, to: k, k, v };
        run.to = k;
        if (v < run.v) { run.k = k; run.v = v; }
      }
      if (run && (v > 0.35 || k === d.length - 1)) { picks.push(run); run = null; }
    });
    for (const p of picks) matches.push({ src: file, at: round(p.k / SIM_FPS, 2), from: round(p.from / SIM_FPS, 2), to: round((p.to + 1) / SIM_FPS, 2), score: round(1 - p.v, 3) });
  }
  matches.sort((a, b) => b.score - a.score);
  const top = matches.slice(0, 12);
  const result = { ok: true, mode: 'similar', reference: { src, at }, searched: files.length, matches: top };
  if (input.out && top.length) result.sheetPath = await writeSheet(top.map(m => ({ file: m.src, at: m.at })), input.out);
  return result;
}

// ---------- audio sync ----------

const ENV_RATE = 100; // onset envelope frames per second
const SYNC_MAX_SEC = 1800;

async function onsetEnvelope(file) {
  return cachedJson(path.dirname(file), 'analysis', { kind: 'onsets', v: 1, file: fileFingerprint(file) }, async () => {
    const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', '-i', file, '-vn', '-t', String(SYNC_MAX_SEC),
      '-ac', '1', '-ar', '8000', '-f', 'f32le', '-'], { step: 'ob_frame_sync_audio', timeoutMs: 10 * 60_000 });
    const buf = Buffer.from(stdout);
    const hop = 8000 / ENV_RATE;
    const n = Math.floor(buf.length / 4 / hop);
    const logE = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      let e = 0;
      for (let i = 0; i < hop; i++) { const v = buf.readFloatLE((k * hop + i) * 4); e += v * v; }
      logE[k] = Math.log10(e / hop + 1e-9);
    }
    // Onset strength: rises in loudness, which line up between microphones regardless of their tone.
    const env = [];
    for (let k = 0; k < n; k++) env.push(round(Math.max(0, logE[k] - (k ? logE[k - 1] : logE[k])), 4));
    return env;
  });
}

function fft(re, im, invert = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (2 * Math.PI / len) * (invert ? 1 : -1);
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const ar = re[i + j]; const ai = im[i + j];
        const br = re[i + j + len / 2] * cr - im[i + j + len / 2] * ci;
        const bi = re[i + j + len / 2] * ci + im[i + j + len / 2] * cr;
        re[i + j] = ar + br; im[i + j] = ai + bi;
        re[i + j + len / 2] = ar - br; im[i + j + len / 2] = ai - bi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (invert) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

const standardize = a => {
  const m = a.reduce((s, v) => s + v, 0) / (a.length || 1);
  const sd = Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length || 1)) || 1;
  return a.map(v => (v - m) / sd);
};

// Returns lag L (envelope frames) maximising sum_n A[n + L] * B[n], plus a z-score of that peak.
export function bestLag(A, B) {
  let size = 1;
  while (size < A.length + B.length) size <<= 1;
  const ar = new Float64Array(size); const ai = new Float64Array(size);
  const br = new Float64Array(size); const bi = new Float64Array(size);
  standardize(A).forEach((v, i) => { ar[i] = v; });
  standardize(B).forEach((v, i) => { br[i] = v; });
  fft(ar, ai); fft(br, bi);
  // A * conj(B) -> cross-correlation c[L] = sum A[n+L] B[n]
  for (let i = 0; i < size; i++) {
    const r = ar[i] * br[i] + ai[i] * bi[i];
    const im = ai[i] * br[i] - ar[i] * bi[i];
    ar[i] = r; ai[i] = im;
  }
  fft(ar, ai, true);
  const lagOf = i => (i < size / 2 ? i : i - size);
  let best = 0;
  for (let i = 1; i < size; i++) if (ar[i] > ar[best]) best = i;
  const vals = Array.from(ar);
  const mean = vals.reduce((s, v) => s + v, 0) / size;
  const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / size) || 1;
  // Parabolic refinement around the peak.
  const y0 = ar[(best - 1 + size) % size]; const y1 = ar[best]; const y2 = ar[(best + 1) % size];
  const den = y0 - 2 * y1 + y2;
  const frac = den !== 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (y0 - y2) / den)) : 0;
  return { lag: lagOf(best) + frac, z: (y1 - mean) / sd };
}

export async function syncTakes(input) {
  const src = resolveSafePath(input.src, { mustExist: true });
  need(input.compareSrc, 'sync 模式需要 compareSrc（要对齐的另一路录音/视频，或文件夹）');
  const refInfo = await probeMedia(src);
  need(refInfo.audio, 'sync 模式需要参考素材带音轨');
  const ref = await onsetEnvelope(src);
  need(ref.length > ENV_RATE, '参考素材太短，无法对齐');
  const files = listSources(input.compareSrc, MEDIA_EXT, src);
  const results = [];
  for (const file of files) {
    const info = await probeMedia(file);
    if (!info.audio) { results.push({ src: file, ok: false, reason: '没有音轨' }); continue; }
    const env = await onsetEnvelope(file);
    const { lag, z } = bestLag(ref, env);
    // ref[n + lag] lines up with this[n]: this file started `lag` frames after the reference.
    const offset = round(lag / ENV_RATE, 3);
    const confident = z >= 8;
    results.push({ src: file, ok: confident, offset, confidence: round(z, 1), ...(confident ? {} : { reason: '声音特征不够明显，结果不可靠' }) });
  }
  return {
    ok: results.some(r => r.ok),
    mode: 'sync',
    reference: src,
    note: 'offset = seconds this file started after the reference (negative = before). A moment at reference time T is at T - offset in this file.',
    results
  };
}
