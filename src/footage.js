// Footage analysis for ob_frame: shot changes, frames that look like a reference, the best cut between
// overlapping takes, and audio sync offsets between takes or cameras. Results are cached under .ob-cache next to each source.
import fs from 'node:fs';
import path from 'node:path';
import { cachedJson, fileFingerprint } from './cache.js';
import { fft } from './dsp.js';
import { alignFilters } from './effects.js';
import { probeMedia, runFfmpeg } from './ffmpeg.js';
import { assertDistinctOutput, commitTempOutput, need, removeSafe, resolveSafePath, tempOutputSibling, withTempDir } from './security.js';
import { findSeams } from './take-seam.js';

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
        '-vf', `scale=${tileWidth}:-2,pad=iw:ih:0:0,format=rgb24`, '-pix_fmt', 'rgb24', path.join(dir, `${String(k).padStart(3, '0')}.png`)], { step: 'sheet_frame', timeoutMs: 30_000 });
    }
    const cols = Math.min(4, items.length);
    const rows = Math.ceil(items.length / cols);
    const tmp = tempOutputSibling(outAbs, '.png');
    try {
      await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-framerate', '1', '-i', path.join(dir, '%03d.png'),
        '-vf', `tile=${cols}x${rows}:padding=4:color=black`, '-frames:v', '1', tmp], { step: 'sheet_tile', timeoutMs: 30_000 });
      commitTempOutput(tmp, outAbs);
    } finally {
      try { removeSafe(tmp); } catch {}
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

// ---------- best cut between overlapping takes ----------

const JOIN_LONG_SIDE = 192;
const JOIN_MAX_FRAMES = 96;
const JOIN_EASE = 2.5;

async function yuvFrames(file, from, { fps, count, width, height }) {
  const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', ...(from > 0 ? ['-ss', from.toFixed(4)] : []), '-i', file, '-an', '-map', '0:v:0',
    '-vf', `fps=${fps}:start_time=0,scale=${width}:${height}:flags=area:out_range=tv,format=yuv444p`, '-frames:v', String(count), '-f', 'rawvideo', '-'],
  { step: 'ob_frame_join', timeoutMs: 60_000 });
  const buf = Buffer.from(stdout);
  const size = width * height * 3;
  return Array.from({ length: Math.floor(buf.length / size) }, (_, i) => buf.subarray(i * size, (i + 1) * size));
}

// One row per candidate, best first: the first take, the second take lined up with it, and both on top of each other.
async function joinSheet(src, compareSrc, joins, out, video, tileWidth) {
  const W = Math.round(tileWidth / 2) * 2;
  const H = Math.max(2, Math.round((W * video.height) / video.width / 2) * 2);
  const inputs = [];
  const graph = [];
  // Times are rounded to the millisecond: step back a little, or the last frame could be missed.
  const seek = s => Math.max(0, s - 0.002).toFixed(4);
  joins.forEach(({ cut, align }, k) => {
    inputs.push('-ss', seek(cut[0]), '-i', src, '-ss', seek(cut[1]), '-i', compareSrc);
    const still = label => `scale=${W}:${H},setsar=1,format=yuv420p,trim=end_frame=1,setpts=0${label}`;
    graph.push(`[${2 * k}:v]${still(`,split[a${k}][a${k}x]`)}`);
    graph.push(`[${2 * k + 1}:v]${[still(''), ...alignFilters(align, { W, H, fps: 1 }), 'format=yuv420p'].join(',')},split[b${k}][b${k}x]`);
    graph.push(`[a${k}x][b${k}x]blend=all_mode=average[m${k}]`, `[a${k}][b${k}][m${k}]hstack=inputs=3[r${k}]`);
  });
  const rows = joins.map((_, k) => `[r${k}]`).join('');
  graph.push(joins.length > 1 ? `${rows}vstack=inputs=${joins.length}[out]` : `${rows}null[out]`);
  const tmp = tempOutputSibling(out, path.extname(out));
  try {
    await runFfmpeg(['-nostdin', '-v', 'error', '-y', ...inputs, '-filter_complex', graph.join(';'), '-map', '[out]', '-frames:v', '1', '-q:v', '3', tmp],
      { step: 'ob_frame_join_sheet', timeoutMs: 60_000 });
    commitTempOutput(tmp, out);
  } catch (err) {
    try { removeSafe(tmp); } catch {}
    throw err;
  }
}

export async function findJoin(input) {
  const src = resolveSafePath(input.src, { mustExist: true });
  need(input.compareSrc, 'join 模式需要 compareSrc（后一段视频）');
  const compareSrc = resolveSafePath(input.compareSrc, { mustExist: true });
  need(input.out, 'join 模式需要 out：对照图路径');
  const out = resolveSafePath(input.out);
  need(/\.(png|jpe?g)$/i.test(out), 'join 输出应为 PNG 或 JPEG');
  assertDistinctOutput(out, [src, compareSrc]);
  const [a, b] = await Promise.all([probeMedia(src), probeMedia(compareSrc)]);
  need(a.video && b.video, 'join 模式需要两段视频');
  const start = input.times?.[0];
  const lengthA = a.video.duration ?? a.duration ?? 0;
  const lengthB = b.video.duration ?? b.duration ?? 0;
  need(Number.isFinite(start) && start >= 0, 'join 模式需要 times:[后一段从前一段的第几秒开始]');
  const overlap = Math.min(lengthA - start, lengthB);
  need(overlap >= 0.2, `两段重叠不足 0.2 秒：前一段长 ${round(lengthA)} 秒，后一段从第 ${start} 秒开始`);
  const shape = (a.video.width / a.video.height) / (b.video.width / b.video.height);
  need(Math.abs(shape - 1) < 0.02, '两段画幅不同，无法比较人物位置');

  const fps = round(Math.min(b.video.fps || 24, 30, JOIN_MAX_FRAMES / overlap));
  const scale = JOIN_LONG_SIDE / Math.max(a.video.width, a.video.height);
  const frame = { fps, count: Math.max(1, Math.floor(overlap * fps)), width: Math.max(32, Math.round(a.video.width * scale)), height: Math.max(32, Math.round(a.video.height * scale)) };
  const [framesA, framesB] = await Promise.all([yuvFrames(src, start, frame), yuvFrames(compareSrc, 0, frame)]);
  need(framesA.length && framesB.length, '无法读取重叠处的画面');
  const { reliable, reasons, seams } = findSeams({ a: framesA, b: framesB, width: frame.width, height: frame.height });
  const joins = seams.map(({ index, score, align }) => ({
    cut: [round(start + index / fps), round(index / fps)], score, ...(align && { align: { ...align, ease: JOIN_EASE } })
  }));
  await joinSheet(src, compareSrc, joins, out, a.video, Math.max(120, Math.min(640, Number(input.width) || 270)));
  return {
    mode: 'join', out, reliable, joins,
    ...(!reliable && { warnings: [`结果不可靠：${reasons.map(r => r.message).join('；')}。请看图决定接缝`] })
  };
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
