// ob_frame: Deterministic pixel & audio extractor (tail frame, timed/cropped frames, voice sample, grid slice, pair, seam)
// plus footage analysis (shot changes, similar frames, best cut and audio sync between takes).
import { preparePhoto } from './photo.js';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { probeMedia, runFfmpeg, runFfmpegWithCodecFallback, writeConcatList } from './ffmpeg.js';
import { detectScenes, findJoin, findSimilar, syncTakes } from './footage.js';
import { buildTimeStrip } from './contact-sheet.js';
import { beatsReport, musicVideoReport } from './beats.js';
import { buildCastSheet } from './identity.js';
import { compareRgbFrames, regionDiffWarnings } from './lookdev-diff.js';
import { assertDistinctOutput, commitTempOutput, need, removeSafe, resolveSafePath, tempOutputSibling, withTempDir } from './security.js';

function buildCropFilter(crop, width) {
  const parts = [];
  if (Array.isArray(crop) && crop.length === 4) {
    const [x, y, w, h] = crop.map(n => Math.max(0, Math.round(Number(n))));
    need(w > 0 && h > 0, 'crop 宽和高必须大于 0');
    parts.push(`crop=${w}:${h}:${x}:${y}`);
  }
  if (width != null) {
    const w = Math.max(64, Math.min(4096, Math.round(Number(width))));
    parts.push(`scale=${w}:-2:flags=lanczos`);
  }
  return parts.join(',');
}

async function extractRawRgb(file, seconds, { side = 160, crop = '' } = {}) {
  const args = ['-nostdin', '-v', 'error', '-threads', '1'];
  if (seconds > 0) args.push('-ss', seconds.toFixed(3));
  args.push('-i', file, '-an', '-map', '0:v:0', '-vf', `${crop}scale=${side}:${side}:flags=bilinear,format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-');
  const { stdout } = await runFfmpeg(args, { step: 'rgb_patch', timeoutMs: 25_000 });
  const expected = side * side * 3;
  return stdout.length >= expected ? stdout.subarray(0, expected) : null;
}

async function sameBytes(a, b) {
  if (fs.statSync(a).size !== fs.statSync(b).size) return false;
  const hash = async file => {
    const h = createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) h.update(chunk);
    return h.digest('hex');
  };
  const [x, y] = await Promise.all([hash(a), hash(b)]);
  return x === y;
}

// The same region in both files: crop is in src pixels and follows the size of compareSrc (e.g. a preview).
function pairCrops(crop, a, b) {
  if (crop == null) return ['', ''];
  need(Array.isArray(crop) && crop.length === 4 && crop.every(n => Number.isFinite(Number(n))), 'crop 须为 [x, y, 宽, 高]');
  need(a && b, 'crop 需要两个文件都有画面');
  const [x, y, w, h] = crop.map(n => Math.round(Number(n)));
  need(x >= 0 && y >= 0 && w >= 2 && h >= 2 && x + w <= a.width && y + h <= a.height, `crop 超出 src 画面（${a.width}x${a.height}）`);
  const filter = (sx, sy) => {
    const cw = Math.max(2, Math.round(w * sx));
    const ch = Math.max(2, Math.round(h * sy));
    return `crop=${cw}:${ch}:${Math.round(x * sx)}:${Math.round(y * sy)}:exact=1,`;
  };
  return [filter(1, 1), filter(b.width / a.width, b.height / a.height)];
}

// Normalize pixel-space pair regions ({ edit?, protect? }) into 0..1 coordinates relative to src (or crop).
function parsePairRegions(regions, crop, video) {
  if (regions == null) return null;
  need(regions && typeof regions === 'object' && !Array.isArray(regions), 'regions 须为对象，如 {edit:[x,y,w,h], protect:[x,y,w,h]}');
  const keys = Object.keys(regions);
  need(keys.length > 0 && keys.every(k => k === 'edit' || k === 'protect'), 'regions 仅支持 edit 与 protect 字段');
  need(video && video.width > 0 && video.height > 0, 'regions 需要 src 有画面');
  const [bx, by, bw, bh] = crop ? crop.map(n => Math.round(Number(n))) : [0, 0, video.width, video.height];
  const parseList = (val, label) => {
    if (val == null) return null;
    const isSingle = Array.isArray(val) && val.length === 4 && val.every(n => typeof n === 'number' || typeof n === 'string');
    const boxes = isSingle ? [val] : val;
    need(Array.isArray(boxes) && boxes.length > 0 && boxes.length <= 16, `${label} 须为 [x, y, 宽, 高] 或最多 16 个框的数组`);
    return boxes.map((b, idx) => {
      need(Array.isArray(b) && b.length === 4 && b.every(n => Number.isFinite(Number(n))), `${label}${isSingle ? '' : `[${idx}]`} 须为 [x, y, 宽, 高]`);
      const [x, y, w, h] = b.map(n => Math.round(Number(n)));
      need(w >= 2 && h >= 2 && x >= bx && y >= by && x + w <= bx + bw && y + h <= by + bh,
        `${label}${isSingle ? '' : `[${idx}]`} 超出对比画面范围（${bx},${by} ${bw}x${bh}）`);
      return [(x - bx) / bw, (y - by) / bh, w / bw, h / bh];
    });
  };
  const edit = parseList(regions.edit, 'regions.edit');
  const protect = parseList(regions.protect, 'regions.protect');
  need(edit || protect, 'regions 至少提供 edit 或 protect 之一');
  return { ...(edit ? { edit } : {}), ...(protect ? { protect } : {}) };
}

// Before/after & lookdev checks: compute quantitative diff and catch fixes that never reached the picture.
async function comparePairFrames(a, b, samePath, normRegions = null) {
  const warnings = [];
  if (!samePath && await sameBytes(a.file, b.file)) {
    warnings.push('两个文件完全相同；如果这是改前改后对比，改动没有生效，请确认已重新渲染');
  }
  const [x, y] = await Promise.all([a, b].map(m => extractRawRgb(m.file, m.at, { side: 160, crop: m.crop })));
  const diff = x && y ? compareRgbFrames(x, y, 160, normRegions || {}) : null;
  if (diff) warnings.push(...regionDiffWarnings(diff));
  if (!samePath && !warnings.length && x && y && !x.some((v, i) => Math.abs(v - y[i]) > 12)) {
    warnings.push('这两帧看不出差别；如果这是改前改后对比，问题可能还在，或用 crop 放大出问题的区域再看');
  }
  return { diff, warnings };
}

const evenHeight = (crop, w) => Math.max(2, Math.round((w * crop[3]) / crop[2] / 2) * 2);

const ASPECT_TOLERANCE = 0.05;

function parseAspect(value) {
  const [, w, h] = /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(String(value)) || [];
  need(Number(w) > 0 && Number(h) > 0, `grid.aspect 须为宽:高，例如 9:16（当前 ${value}）`);
  return w / h;
}

const outPath = input => {
  need(input.out, `${input.mode} 模式需要 out：输出文件路径`);
  return resolveSafePath(input.out);
};

export async function extractFrame(input = {}) {
  const mode = String(input.mode || '').trim().toLowerCase();
  const valid = ['photo', 'tail', 'times', 'extract_audio', 'slice_grid', 'pair', 'seam', 'join', 'scenes', 'strip', 'similar', 'sync', 'beats', 'music_video', 'cast_sheet'];
  need(valid.includes(mode), `mode 须为 ${valid.join(' / ')}`);
  need(input.regions == null || mode === 'pair', 'regions 仅用于 pair 模式');
  if (mode === 'photo') return preparePhoto(input);
  if (mode === 'scenes') return detectScenes(input);
  if (mode === 'similar') return findSimilar(input);
  if (mode === 'join') return findJoin(input);
  if (mode === 'sync') return syncTakes(input);
  if (mode === 'music_video') return musicVideoReport(input);
  if (mode === 'beats') return beatsReport(input);
  if (mode === 'cast_sheet') return buildCastSheet(input);

  const src = resolveSafePath(input.src, { mustExist: true });
  const info = await probeMedia(src);

  if (mode === 'strip') {
    const out = outPath(input);
    assertDistinctOutput(out, [src]);
    need(/\.(png|jpe?g)$/i.test(out), 'strip 输出应为 PNG 或 JPEG');
    const duration = info.video?.duration ?? info.duration;
    need(info.video && duration > 0, 'strip 需要有时长的视频');
    const range = input.range ?? [0, duration];
    need(Array.isArray(range) && range.length === 2 && range.every(Number.isFinite)
      && range[0] >= 0 && range[1] > range[0] && range[1] <= duration + 0.001, 'strip.range 超出视频范围');
    return buildTimeStrip(src, out, range[0], range[1], info.video.fps || 24);
  }

  if (mode === 'tail') {
    need(info.video, 'tail 模式需要包含视频轨的输入文件');
    const out = outPath(input);
    assertDistinctOutput(out, [src]);
    const dur = Math.max(0, info.video.duration ?? info.duration ?? 0);
    // Avoid last-millisecond black/empty frame by stepping back slightly when duration permits.
    const seek = Math.max(0, dur - 0.08);
    const tmp = tempOutputSibling(out, path.extname(out) || '.png');
    const vf = buildCropFilter(input.crop, input.width);
    try {
      const args = ['-nostdin', '-v', 'error', '-y', '-ss', seek.toFixed(3), '-i', src];
      if (vf) args.push('-vf', vf);
      args.push('-frames:v', '1', tmp);
      await runFfmpeg(args, { step: 'tail_frame', timeoutMs: 30_000 });
      if (!fs.existsSync(tmp) || fs.statSync(tmp).size === 0) {
        const retry = ['-nostdin', '-v', 'error', '-y', '-sseof', '-0.25', '-i', src];
        if (vf) retry.push('-vf', vf);
        retry.push('-frames:v', '1', tmp);
        await runFfmpeg(retry, { step: 'tail_frame_retry', timeoutMs: 30_000 });
      }
      commitTempOutput(tmp, out);
      const outInfo = await probeMedia(out);
      return {
        mode: 'tail',
        out,
        timestamp: Number(seek.toFixed(3)),
        res: outInfo.video ? `${outInfo.video.width}x${outInfo.video.height}` : null
      };
    } catch (err) {
      try { removeSafe(tmp); } catch {}
      throw err;
    }
  }

  if (mode === 'times') {
    need(info.video, 'times 模式需要视频或图片输入');
    const times = Array.isArray(input.times) && input.times.length ? input.times.map(Number) : [0];
    need(times.every(t => Number.isFinite(t) && t >= 0), 'times 须为非负秒数数组');
    const vf = buildCropFilter(input.crop, input.width);
    const outPaths = [];

    if (Array.isArray(input.outPaths) && input.outPaths.length) {
      need(input.outPaths.length === times.length, 'outPaths 数量须与 times 一致');
      for (const p of input.outPaths) outPaths.push(resolveSafePath(p));
    } else {
      const baseOut = outPath(input);
      if (times.length === 1) {
        outPaths.push(baseOut);
      } else {
        const ext = path.extname(baseOut) || '.png';
        const stem = baseOut.slice(0, baseOut.length - ext.length);
        for (let i = 0; i < times.length; i++) {
          outPaths.push(`${stem}_${String(i + 1).padStart(2, '0')}${ext}`);
        }
      }
    }
    for (const p of outPaths) assertDistinctOutput(p, [src]);

    const frames = [];
    for (let i = 0; i < times.length; i++) {
      const tmp = tempOutputSibling(outPaths[i], path.extname(outPaths[i]) || '.png');
      try {
        const args = ['-nostdin', '-v', 'error', '-y', '-ss', times[i].toFixed(3), '-i', src];
        if (vf) args.push('-vf', vf);
        args.push('-frames:v', '1', tmp);
        await runFfmpeg(args, { step: 'extract_time_frame', timeoutMs: 30_000 });
        commitTempOutput(tmp, outPaths[i]);
        frames.push({ time: times[i], path: outPaths[i] });
      } catch (err) {
        try { removeSafe(tmp); } catch {}
        throw err;
      }
    }
    return { mode: 'times', frames };
  }

  if (mode === 'extract_audio') {
    need(info.audio, '输入文件不包含音轨，无法抽取音色/音频');
    const out = outPath(input);
    assertDistinctOutput(out, [src]);
    const dur = info.audio.duration ?? info.duration ?? 0;
    let start = 0;
    let end = dur;
    if (Array.isArray(input.range) && input.range.length === 2) {
      start = Math.max(0, Number(input.range[0]) || 0);
      end = Math.min(dur || Number(input.range[1]), Number(input.range[1]));
    }
    if (input.normalizeVoiceSample !== false && end - start > 12) {
      end = start + 12;
    }
    need(end > start, '抽取音频区间无效');

    const ext = path.extname(out).toLowerCase() || '.wav';
    const tmp = tempOutputSibling(out, ext);
    try {
      const args = [
        '-nostdin', '-v', 'error', '-y',
        '-ss', start.toFixed(3), '-to', end.toFixed(3),
        '-i', src, '-vn',
        '-af', 'highpass=f=70,loudnorm=I=-16:TP=-1.5:LRA=11',
        '-ac', '1', '-ar', '24000'
      ];
      if (ext === '.m4a' || ext === '.aac') args.push('-c:a', 'aac', '-b:a', '128k');
      else args.push('-c:a', 'pcm_s16le');
      args.push(tmp);
      await runFfmpeg(args, { step: 'extract_audio', timeoutMs: 45_000 });
      commitTempOutput(tmp, out);
      const outInfo = await probeMedia(out);
      return {
        mode: 'extract_audio',
        out,
        duration: Number((outInfo.duration || (end - start)).toFixed(3)),
        sampleRate: outInfo.audio?.sampleRate || 24000,
        channels: outInfo.audio?.channels || 1
      };
    } catch (err) {
      try { removeSafe(tmp); } catch {}
      throw err;
    }
  }

  if (mode === 'slice_grid') {
    need(info.video, 'slice_grid 需要图片输入');
    const grid = input.grid || {};
    const cols = Math.max(1, Math.min(6, Number(grid.cols ?? input.cols ?? 2)));
    const rows = Math.max(1, Math.min(6, Number(grid.rows ?? input.rows ?? 2)));
    const total = cols * rows;
    const wanted = grid.aspect == null ? null : parseAspect(grid.aspect);
    const rawOutPaths = Array.isArray(grid.outPaths) ? grid.outPaths : (Array.isArray(input.outPaths) ? input.outPaths : null);
    let outPaths;
    if (rawOutPaths && rawOutPaths.length) {
      need(rawOutPaths.length <= total, `outPaths 数量（${rawOutPaths.length}）超过宫格总数（${total}）`);
      outPaths = rawOutPaths.map(p => resolveSafePath(p));
    } else {
      const baseOut = outPath(input);
      const ext = path.extname(baseOut) || '.png';
      const stem = baseOut.slice(0, baseOut.length - ext.length);
      outPaths = Array.from({ length: total }, (_, i) => `${stem}_${String(i + 1).padStart(2, '0')}${ext}`);
    }
    for (const p of outPaths) assertDistinctOutput(p, [src]);

    const W = info.video.width;
    const H = info.video.height;
    const cellW = Math.floor(W / cols);
    const cellH = Math.floor(H / rows);
    const margin = Math.max(0, Math.min(Math.floor(Math.min(cellW, cellH) * 0.12), Number(grid.trimBorder ?? 0)));
    const cropW = Math.max(16, cellW - margin * 2);
    const cropH = Math.max(16, cellH - margin * 2);

    const panels = [];
    for (let i = 0; i < outPaths.length; i++) {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const x = c * cellW + margin;
      const y = r * cellH + margin;
      const tmp = tempOutputSibling(outPaths[i], path.extname(outPaths[i]) || '.png');
      try {
        await runFfmpeg([
          '-nostdin', '-v', 'error', '-y', '-i', src,
          '-vf', `crop=${cropW}:${cropH}:${x}:${y}`,
          '-frames:v', '1', tmp
        ], { step: 'slice_grid', timeoutMs: 30_000 });
        commitTempOutput(tmp, outPaths[i]);
        panels.push({ index: i, row: r, col: c, path: outPaths[i], res: `${cropW}x${cropH}` });
      } catch (err) {
        try { removeSafe(tmp); } catch {}
        throw err;
      }
    }
    const warnings = wanted && Math.abs(cropW / cropH / wanted - 1) > ASPECT_TOLERANCE
      ? [`每格 ${cropW}x${cropH}，与期望画幅 ${String(grid.aspect).trim()} 不符，直接用作首帧会被裁切或留边；请按该画幅重新生成宫格，或核对 cols / rows`]
      : null;
    return { mode: 'slice_grid', cols, rows, panels, ...(warnings ? { warnings } : {}) };
  }

  if (mode === 'pair') {
    need(input.compareSrc, 'pair 模式必须提供 compareSrc');
    const compareSrc = resolveSafePath(input.compareSrc, { mustExist: true });
    const out = outPath(input);
    assertDistinctOutput(out, [src, compareSrc]);
    const compInfo = await probeMedia(compareSrc);
    const timeA = input.times?.[0] ?? Math.max(0, (info.duration || 0) * 0.5);
    const timeB = input.times?.[1] ?? input.times?.[0] ?? Math.max(0, (compInfo.duration || 0) * 0.5);
    const w = Math.max(160, Math.min(1080, Number(input.width) || 480));
    const [cropA, cropB] = pairCrops(input.crop, info.video, compInfo.video);
    const normRegions = parsePairRegions(input.regions, input.crop, info.video);
    const tmp = tempOutputSibling(out, path.extname(out) || '.jpg');
    try {
      await runFfmpeg([
        '-nostdin', '-v', 'error', '-y',
        '-ss', Number(timeA).toFixed(3), '-i', src,
        '-ss', Number(timeB).toFixed(3), '-i', compareSrc,
        '-filter_complex', cropA
          // Rounding may leave the two crops a pixel apart in height, and hstack needs them equal.
          ? `[0:v]${cropA}scale=${w}:${evenHeight(input.crop, w)},setsar=1[a];[1:v]${cropB}scale=${w}:${evenHeight(input.crop, w)},setsar=1[b];[a][b]hstack=inputs=2[out]`
          : `[0:v]scale=${w}:-2[a];[1:v]scale=${w}:-2[b];[a][b]hstack=inputs=2[out]`,
        '-map', '[out]', '-frames:v', '1', '-q:v', '3', tmp
      ], { step: 'pair_compare', timeoutMs: 30_000 });
      commitTempOutput(tmp, out);
      const { diff, warnings } = await comparePairFrames(
        { file: src, at: Number(timeA), crop: cropA },
        { file: compareSrc, at: Number(timeB), crop: cropB },
        src === compareSrc,
        normRegions
      );
      return { mode: 'pair', out, times: [timeA, timeB], ...(diff ? { diff } : {}), ...(warnings.length ? { warnings } : {}) };
    } catch (err) {
      try { removeSafe(tmp); } catch {}
      throw err;
    }
  }

  // mode === 'seam': cut boundary micro-clip + raw RGB pixel continuity check.
  const out = outPath(input);
  const compareSrc = input.compareSrc ? resolveSafePath(input.compareSrc, { mustExist: true }) : null;
  assertDistinctOutput(out, [src, compareSrc]);

  let seamMetric = null;
  if (compareSrc) {
    const durA = info.video?.duration ?? info.duration ?? 0;
    const [bufA, bufB] = await Promise.all([
      extractRawRgb(src, Math.max(0, durA - 0.06)),
      extractRawRgb(compareSrc, 0)
    ]);
    if (bufA && bufB && bufA.length === bufB.length) {
      let sum = 0;
      for (let i = 0; i < bufA.length; i++) sum += Math.abs(bufA[i] - bufB[i]);
      const meanAbsDiff = Math.round((sum / bufA.length) * 100) / 100;
      seamMetric = { meanAbsDiff, seamless: meanAbsDiff <= 26 };
    }
    const tmp = tempOutputSibling(out, '.mp4');
    try {
      await withTempDir('seam', async dir => {
        const partA = path.join(dir, 'a.mp4');
        const partB = path.join(dir, 'b.mp4');
        const startA = Math.max(0, durA - 1.5);
        await runFfmpegWithCodecFallback(codec => [
          '-nostdin', '-v', 'error', '-y', '-ss', startA.toFixed(3), '-i', src,
          '-t', '1.5', ...codec, '-c:a', 'aac', '-ar', '48000', '-ac', '2', partA
        ], { step: 'seam_a', timeoutMs: 45_000 });
        await runFfmpegWithCodecFallback(codec => [
          '-nostdin', '-v', 'error', '-y', '-i', compareSrc,
          '-t', '1.5', ...codec, '-c:a', 'aac', '-ar', '48000', '-ac', '2', partB
        ], { step: 'seam_b', timeoutMs: 45_000 });
        const listFile = path.join(dir, 'list.txt');
        writeConcatList(listFile, [partA, partB]);
        await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', tmp], { step: 'seam_concat', timeoutMs: 30_000 });
      });
      commitTempOutput(tmp, out);
      return { mode: 'seam', out, seamMetric };
    } catch (err) {
      try { removeSafe(tmp); } catch {}
      throw err;
    }
  } else {
    const win = Array.isArray(input.window) && input.window.length === 2 ? input.window : [0, Math.min(3, info.duration || 3)];
    const tmp = tempOutputSibling(out, '.mp4');
    try {
      await runFfmpegWithCodecFallback(codec => [
        '-nostdin', '-v', 'error', '-y',
        '-ss', String(Math.max(0, Number(win[0]) || 0)),
        '-to', String(Math.max(0.2, Number(win[1]) || 3)),
        '-i', src, ...codec, '-c:a', 'aac', '-movflags', '+faststart', tmp
      ], { step: 'seam_window', timeoutMs: 45_000 });
      commitTempOutput(tmp, out);
      return { mode: 'seam', out, window: win };
    } catch (err) {
      try { removeSafe(tmp); } catch {}
      throw err;
    }
  }
}
