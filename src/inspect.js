// ob_inspect: Zero-LLM-Token batch L1 deterministic video/image QC + 1-image multi-clip contact sheet.
import fs from 'node:fs';
import path from 'node:path';
import { saveTakeQc } from './cache.js';
import { probeMedia, runFfmpeg } from './ffmpeg.js';
import { measureIdentity } from './identity.js';
import { analyzeLipSync } from './lipsync.js';
import { transcribeMedia } from './transcribe.js';
import { assertDistinctOutput, commitTempOutput, need, resolveSafePath, tempOutputSibling, withTempDir } from './security.js';

function parseIntervals(stderr, startRe, endRe, totalDur) {
  const out = [];
  let pendingStart = null;
  for (const line of String(stderr || '').split(/\r?\n/)) {
    const ms = startRe.exec(line);
    // blackdetect prints start and end on the same line.
    if (ms) pendingStart = Number(ms[1]);
    const me = endRe.exec(line);
    if (me) {
      const end = Number(me[1]);
      const start = me[2] != null ? Math.max(0, end - Number(me[2])) : (pendingStart ?? 0);
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
        out.push([Number(start.toFixed(3)), Number(end.toFixed(3))]);
      }
      pendingStart = null;
    }
  }
  if (pendingStart != null && totalDur > pendingStart) {
    out.push([Number(pendingStart.toFixed(3)), Number(totalDur.toFixed(3))]);
  }
  return out;
}

function sumIntervals(intervals) {
  return intervals.reduce((acc, [a, b]) => acc + Math.max(0, b - a), 0);
}

// Two silencedetect filters share one log: quiet pauses (-40 dB) and sound that is really gone (-60 dB, longer).
// Older FFmpeg (6.1 on Ubuntu 24.04) does not print filter labels, so lines are grouped by their "[name @ address]".
// Whatever the strict filter reports, the loose one reports too: the group with less silence is the strict one.
export function splitSilences(stderr, totalDur) {
  const logs = new Map();
  for (const line of String(stderr || '').split(/\r?\n/)) {
    const by = /\[([^[\]]+)\]\s*silence_(?:start|end):/.exec(line)?.[1];
    if (by) logs.set(by, `${logs.get(by) || ''}${line}\n`);
  }
  const [pauses = [], gaps = []] = [...logs.values()]
    .map(log => parseIntervals(log, /silence_start:\s*(-?[\d.]+)/, /silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/, totalDur))
    .sort((a, b) => sumIntervals(b) - sumIntervals(a));
  return { pauses, gaps };
}

const BLACK_GAP_SEC = 0.4;
const FREEZE_GAP_SEC = 1;
const SOUND_GAP_SEC = 1.5;
export const TOO_LOUD_LUFS = -6; // even loud pop masters stay below this

const LUMA_STEP = 38;        // average brightness change (0-255) that reads as a flash or a cut
const STROBE_WINDOW = 1.25;  // three such changes back and forth within this many seconds is strobing

// One cut or fade changes the brightness once. Strobing goes up, down and up again.
export function lumaChanges(samples) {
  const swings = [];
  const jumps = [];
  let maxJump = 0;
  let dir = 0;
  let hi = samples[0]?.y;
  let lo = hi;
  for (let i = 1; i < samples.length; i++) {
    const { t, y } = samples[i];
    const step = y - samples[i - 1].y;
    maxJump = Math.max(maxJump, Math.abs(step));
    if (Math.abs(step) >= LUMA_STEP) jumps.push(t);
    hi = Math.max(hi, y);
    lo = Math.min(lo, y);
    if (dir >= 0 && y <= hi - LUMA_STEP) { swings.push(t); dir = -1; lo = y; }
    else if (dir <= 0 && y >= lo + LUMA_STEP) { swings.push(t); dir = 1; hi = y; }
  }
  const at = swings.findIndex((t, i) => i + 2 < swings.length && swings[i + 2] - t <= STROBE_WINDOW);
  return { maxJump: Math.round(maxJump * 10) / 10, jumps, strobe: at < 0 ? null : [swings[at], swings[at + 2]] };
}

// film: true checks a finished render: decoding and all detectors in a single pass at reduced size.
export async function measureVideoSignals(file, info, { film = false, timeoutMs = 90_000 } = {}) {
  const dur = Number(info.video?.duration ?? info.duration ?? 0);
  // 1) Strict decode check (-xerror)
  let decodeOk = true;
  let decodeError = null;
  if (!film) {
    try {
      await runFfmpeg([
        '-nostdin', '-v', 'error', '-xerror', '-threads', '1',
        '-i', file, '-map', '0:v:0', '-map', '0:a?', '-f', 'null', '-'
      ], { step: 'xerror_decode', timeoutMs });
    } catch (err) {
      decodeOk = false;
      decodeError = err.message;
    }
  }

  // 2) Black + freeze + brightness per frame + audio silence + ebur128 loudness in one pass
  const small = 'scale=480:-2:flags=fast_bilinear';
  const vf = [
    ...(film ? [small] : []),
    'blackdetect=d=0.1:pix_th=0.10', 'freezedetect=n=-50dB:d=0.35',
    ...(film ? [] : ['scale=240:-2']),
    'format=yuv420p', 'signalstats', 'metadata=mode=print:key=lavfi.signalstats.YAVG:file=-'
  ].join(',');
  // Quiet pauses, then sound that is really gone; splitSilences tells them apart.
  const af = info.audio ? `silencedetect=n=-40dB:d=0.30,silencedetect=n=-60dB:d=${SOUND_GAP_SEC},ebur128=framelog=quiet` : null;
  const args = ['-nostdin', '-hide_banner', ...(film ? ['-xerror'] : []), '-i', file, '-vf', vf];
  if (af) args.push('-af', af);
  else args.push('-an');
  args.push('-f', 'null', '-');
  let stdout = '';
  let stderr = '';
  try {
    const scan = await runFfmpeg(args, { step: 'l1_scan', timeoutMs });
    stdout = scan.stdout.toString('utf8');
    stderr = scan.stderr;
  } catch (err) {
    if (!film || err.details?.exitCode == null) throw err;
    decodeOk = false;
    decodeError = err.message;
  }

  const { pauses, gaps } = splitSilences(stderr, dur);
  const blackIntervals = parseIntervals(stderr, /black_start:([\d.]+)/, /black_end:([\d.]+)\s+black_duration:([\d.]+)/, dur);
  const freezeIntervals = parseIntervals(stderr, /freeze_start:\s*([\d.]+)/, /freeze_end:\s*([\d.]+)/, dur);

  let lufs = null;
  const lufsMatches = [...stderr.matchAll(/I:\s*(-?[\d.]+)\s*LUFS/g)];
  if (lufsMatches.length) {
    const val = Number(lufsMatches.at(-1)[1]);
    if (Number.isFinite(val)) lufs = Math.round(val * 10) / 10;
  }

  const samples = [];
  let t = 0;
  for (const line of stdout.split(/\r?\n/)) {
    const at = /pts_time:\s*(-?[\d.]+)/.exec(line);
    if (at) t = Number(at[1]);
    const y = /lavfi\.signalstats\.YAVG=([-\d.]+)/.exec(line);
    if (y) samples.push({ t, y: Number(y[1]) });
  }
  const luma = lumaChanges(samples);

  return {
    decodeOk,
    decodeError,
    duration: Number(dur.toFixed(3)),
    blackIntervals,
    blackShare: dur > 0 ? Math.round((sumIntervals(blackIntervals) / dur) * 1000) / 1000 : 0,
    freezeIntervals,
    silenceIntervals: pauses,
    soundGaps: gaps,
    lufs,
    maxLumaJump: luma.maxJump,
    lumaJumps: luma.jumps,
    strobe: luma.strobe
  };
}

const EDGE_SEC = 0.12;
const overlaps = ([a, b], [c, d]) => a < d && c < b;

// Faults between the first and last picture. Heads and tails belong to computeSafeAutoTrim.
export function midFaults(signals) {
  const inside = ([a, b]) => a > EDGE_SEC && b < signals.duration - EDGE_SEC;
  const longer = (list, min) => (list || []).filter(r => inside(r) && r[1] - r[0] >= min);
  const black = longer(signals.blackIntervals, BLACK_GAP_SEC);
  return {
    black,
    // A black picture is frozen too: report it once.
    freeze: longer(signals.freezeIntervals, FREEZE_GAP_SEC).filter(r => !(signals.blackIntervals || []).some(b => overlaps(b, r))),
    sound: longer(signals.soundGaps, SOUND_GAP_SEC)
  };
}

export const spanText = ([a, b]) => `${a.toFixed(1)}–${b.toFixed(1)} 秒`;

export function computeSafeAutoTrim(signals, { minKeepSec = 0.7, breathHead = 0.15, breathTail = 0.22 } = {}) {
  const dur = signals.duration || 0;
  if (dur <= minKeepSec + 0.15) return null;
  let start = 0;
  let end = dur;
  const reasons = [];

  for (const [bs, be] of signals.blackIntervals || []) {
    if (bs <= 0.12 && be > start && be < dur - minKeepSec) {
      start = Math.max(start, be);
      reasons.push(`片头黑帧 0–${be.toFixed(2)}s`);
    }
    if (be >= dur - 0.12 && bs < end && bs > start + minKeepSec) {
      end = Math.min(end, bs);
      reasons.push(`片尾黑帧 ${bs.toFixed(2)}–${dur.toFixed(2)}s`);
    }
  }

  for (const [fs0, fe0] of signals.freezeIntervals || []) {
    const flen = fe0 - fs0;
    if (flen < 0.75) continue;
    if (fs0 <= start + 0.15 && fe0 - 0.15 > start + 0.2 && fe0 - 0.15 < end - minKeepSec) {
      start = Math.max(start, fe0 - 0.15);
      reasons.push(`片头定格 ${flen.toFixed(2)}s`);
    }
    if (fe0 >= end - 0.15 && fs0 + 0.15 < end - 0.2 && fs0 + 0.15 > start + minKeepSec) {
      end = Math.min(end, fs0 + 0.15);
      reasons.push(`尾段定格 ${flen.toFixed(2)}s`);
    }
  }

  // Protect non-silent audio intervals so we never cut speech.
  const silences = signals.silenceIntervals || [];
  if (silences.length > 0 && dur > 0) {
    const speechRanges = [];
    let cursor = 0;
    for (const [ss, se] of silences) {
      if (ss > cursor + 0.08) speechRanges.push([cursor, ss]);
      cursor = Math.max(cursor, se);
    }
    if (cursor < dur - 0.08) speechRanges.push([cursor, dur]);
    if (speechRanges.length) {
      const floor = Math.max(0, speechRanges[0][0] - breathHead);
      const ceil = Math.min(dur, speechRanges.at(-1)[1] + breathTail);
      if (start > floor) start = floor;
      if (end < ceil) end = ceil;
    }
  }

  start = Number(start.toFixed(3));
  end = Number(end.toFixed(3));
  if (end - start < minKeepSec || (start <= 0.1 && dur - end <= 0.1)) return null;
  return { keep: [start, end], reasons };
}

// CJK is compared by character, other scripts by word (shared letters say nothing about an English line).
function speechTokens(s) {
  return String(s || '').toLowerCase().match(/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]|[\p{L}\p{N}]+?(?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]|[^\p{L}\p{N}]|$)/gu) || [];
}

// Share of the longer text that both have in the same order (longest common subsequence).
export function lineSimilarity(expected, actual) {
  const a = speechTokens(expected);
  const b = speechTokens(actual);
  if (!a.length || !b.length) return null;
  let row = new Array(b.length + 1).fill(0);
  for (const x of a) {
    const next = [0];
    for (let j = 0; j < b.length; j++) next.push(x === b[j] ? row[j] + 1 : Math.max(row[j + 1], next[j]));
    row = next;
  }
  return Math.round((row[b.length] / Math.max(a.length, b.length)) * 100) / 100;
}

// Loose on purpose: ASR mishears names and homophones, and one wrong character weighs a lot in a short line.
const lineMatchMin = line => (speechTokens(line).length <= 4 ? 0.25 : 0.5);
const LINE_SILENT_LUFS = -55;

// Script vs. what is heard. Asks for a look (review), never a retake, because ASR makes mistakes too.
export function checkLine(item, { asr, hasAudio, lufs = null }) {
  if (!item.expectedLine) return {};
  if (!hasAudio || (lufs != null && lufs < LINE_SILENT_LUFS) || (asr && !speechTokens(asr.text).length)) {
    return { line: 'flagged', issue: { code: 'LINE_UNHEARD', msg: `没听到台词，剧本是「${item.expectedLine}」` } };
  }
  if (!asr) return { line: 'unchecked' };
  const lineMatch = lineSimilarity(item.expectedLine, asr.text);
  if (lineMatch == null || lineMatch >= lineMatchMin(item.expectedLine)) return { line: 'checked', lineMatch };
  return { line: 'flagged', lineMatch, issue: { code: 'LINE_MISMATCH', msg: `台词可能念错，请听一下：剧本「${item.expectedLine}」，听到「${asr.text.slice(0, 80)}」` } };
}

// The file itself is fine, but someone has to look or listen before it goes into the cut.
export const REVIEW_CODES = new Set(['LINE_MISMATCH', 'LINE_UNHEARD', 'LIP_STATIC', 'AV_OFFSET', 'GHOST_LIP',
  'IDENTITY_DRIFT', 'REF_DRIFT', 'SEAM_MISMATCH', 'FACE_MISMATCH', 'DURATION_DRIFT', 'BLACK_GAP', 'LOUD_AUDIO']);
const withReview = (verdict, issues) => (verdict === 'ok' && issues.some(i => REVIEW_CODES.has(i.code)) ? 'review' : verdict);

const INLINE_SEGMENTS = 40;
const ASR_UNAVAILABLE = Object.freeze({ code: 'ASR_UNAVAILABLE', msg: '未转写：需要 whisper-cli，并把 ggml 模型放进 ~/.ob-nano/models/（或设置 OB_NANO_WHISPER_MODEL）' });

function asrFields(asr) {
  if (!asr) return {};
  return {
    transcript: asr.text,
    language: asr.language,
    // Sentence-level timestamps (seconds in this file); word timings live in transcriptPath.
    segments: asr.segments.slice(0, INLINE_SEGMENTS).map(s => ({ start: s.start, end: s.end, text: s.text })),
    ...(asr.segments.length > INLINE_SEGMENTS ? { segmentsTruncated: asr.segments.length - INLINE_SEGMENTS } : {}),
    ...(asr.transcriptPath ? { transcriptPath: asr.transcriptPath } : {})
  };
}

async function tryTranscribe(file, mode, duration) {
  if (mode === false || mode === 'false') return null;
  return transcribeMedia(file, { duration });
}

async function buildBatchContactSheet(entries, outPath, { framesPerClip = 4, tileWidth = 320 } = {}) {
  const eligible = entries.filter(e => e.verdict !== 'hard_fail' && e.kind !== 'audio');
  if (!eligible.length) return null;
  const tmpOut = tempOutputSibling(outPath, '.jpg');
  const includeRef = eligible.some(e => e.kind === 'video' && e.refPath && fs.existsSync(e.refPath));
  const count = Math.max(1, Math.min(8, Number(framesPerClip) || 4));

  try {
    await withTempDir('sheet', async dir => {
      const tilePaths = [];
      let idx = 0;
      for (const entry of eligible) {
        if (entry.kind === 'image') {
          const tile = path.join(dir, `t_${String(idx++).padStart(4, '0')}.jpg`);
          await runFfmpeg([
            '-nostdin', '-v', 'error', '-y', '-i', entry.absPath,
            '-vf', `scale=${tileWidth}:-2:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,format=yuvj420p`,
            '-pix_fmt', 'yuvj420p', '-frames:v', '1', '-q:v', '4', tile
          ], { step: 'sheet_img', timeoutMs: 30_000 });
          tilePaths.push(tile);
          continue;
        }
        if (includeRef) {
          const refTile = path.join(dir, `t_${String(idx++).padStart(4, '0')}.jpg`);
          if (entry.refPath && fs.existsSync(entry.refPath)) {
            await runFfmpeg([
              '-nostdin', '-v', 'error', '-y', '-i', entry.refPath,
              '-vf', `scale=${tileWidth}:-2:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,format=yuvj420p`,
              '-pix_fmt', 'yuvj420p', '-frames:v', '1', '-q:v', '4', refTile
            ], { step: 'sheet_ref', timeoutMs: 30_000 });
          } else {
            const blankW = Math.max(2, Math.floor(tileWidth / 2) * 2);
            const blankH = Math.max(2, Math.floor((tileWidth * 9 / 16) / 2) * 2);
            await runFfmpeg([
              '-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x18181b:s=${blankW}x${blankH}`,
              '-vf', 'setsar=1,format=yuvj420p', '-pix_fmt', 'yuvj420p',
              '-frames:v', '1', '-q:v', '4', refTile
            ], { step: 'sheet_ref_blank', timeoutMs: 20_000 });
          }
          if (fs.existsSync(refTile)) tilePaths.push(refTile);
        }
        const dur = Math.max(0.2, entry.duration || 1);
        for (let k = 0; k < count; k++) {
          const ts = count === 1 ? dur * 0.5 : (dur * (k + 0.5)) / count;
          const tile = path.join(dir, `t_${String(idx++).padStart(4, '0')}.jpg`);
          await runFfmpeg([
            '-nostdin', '-v', 'error', '-y', '-ss', ts.toFixed(3), '-i', entry.absPath,
            '-vf', `scale=${tileWidth}:-2:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,format=yuvj420p`,
            '-pix_fmt', 'yuvj420p', '-frames:v', '1', '-q:v', '4', tile
          ], { step: 'sheet_frame', timeoutMs: 30_000 });
          if (fs.existsSync(tile)) tilePaths.push(tile);
        }
      }

      if (!tilePaths.length) return;
      const baseCols = eligible.every(e => e.kind === 'image') ? 4 : (includeRef ? count + 1 : count);
      const cols = Math.min(tilePaths.length, Math.max(1, Math.min(includeRef ? 9 : 6, baseCols)));
      const rows = Math.ceil(tilePaths.length / cols);

      // Uniform pad to even tw x th, SAR 1:1, yuvj420p so tile never reinits on mixed PNG/MP4 inputs.
      const refSampleIdx = includeRef && tilePaths.length > 1 ? 1 : 0;
      const firstInfo = await probeMedia(tilePaths[refSampleIdx]);
      const tw = Math.max(2, Math.floor((firstInfo.video?.width || tileWidth) / 2) * 2);
      const th = Math.max(2, Math.floor((firstInfo.video?.height || Math.round(tileWidth * 9 / 16)) / 2) * 2);
      const pattern = path.join(dir, 'norm_%04d.jpg');
      for (let i = 0; i < tilePaths.length; i++) {
        const norm = path.join(dir, `norm_${String(i + 1).padStart(4, '0')}.jpg`);
        await runFfmpeg([
          '-nostdin', '-v', 'error', '-y', '-i', tilePaths[i],
          '-vf', `scale=${tw}:${th}:force_original_aspect_ratio=decrease,pad=${tw}:${th}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,format=yuvj420p`,
          '-pix_fmt', 'yuvj420p', '-frames:v', '1', '-q:v', '4', norm
        ], { step: 'sheet_norm', timeoutMs: 20_000 });
      }
      await runFfmpeg([
        '-nostdin', '-v', 'error', '-y', '-framerate', '1', '-i', pattern,
        '-vf', `tile=${cols}x${rows}:padding=6:margin=6:color=0x18181b`,
        '-frames:v', '1', '-q:v', '4', tmpOut
      ], { step: 'sheet_tile', timeoutMs: 45_000 });
    });
    if (!fs.existsSync(tmpOut)) return null;
    commitTempOutput(tmpOut, outPath);
    return outPath;
  } catch (err) {
    try { fs.rmSync(tmpOut, { force: true }); } catch {}
    throw err;
  }
}

async function mapConcurrent(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export async function inspectBatch(input = {}) {
  const rawInputs = Array.isArray(input.inputs) ? input.inputs : (input.path ? [{ id: input.id || 'item1', path: input.path, expectedDuration: input.expectedDuration, expectedLine: input.expectedLine }] : []);
  need(rawInputs.length > 0 && rawInputs.length <= 24, 'inputs 须包含 1–24 个媒体文件路径');

  const resolvedInputs = rawInputs.map((item, idx) => {
    need(item && typeof item.path === 'string', `inputs[${idx}].path 必填`);
    return {
      id: String(item.id || `item_${idx + 1}`),
      rawPath: item.path,
      absPath: resolveSafePath(item.path, { mustExist: true }),
      expectedDuration: item.expectedDuration != null ? Number(item.expectedDuration) : null,
      expectedLine: item.expectedLine ? String(item.expectedLine) : null,
      smallFace: item.smallFace === true,
      titleCard: item.titleCard === true,
      hasPerson: item.hasPerson === true || Boolean(item.ref || item.expectedLine),
      full: item.fromShots === true || Boolean(item.expectedLine),
      refPath: item.ref ? resolveSafePath(item.ref, { mustExist: true }) : null,
      prevTakePath: item.prevTake ? resolveSafePath(item.prevTake, { mustExist: false }) : null
    };
  });

  const outSheet = input.contactSheetOut ? resolveSafePath(input.contactSheetOut) : null;
  if (outSheet) assertDistinctOutput(outSheet, resolvedInputs.map(i => i.absPath));

  const inspected = await mapConcurrent(resolvedInputs, 4, async item => {
    const info = await probeMedia(item.absPath);
    if (info.kind === 'image') {
      const issues = [];
      if (!info.video || info.video.width < 64 || info.video.height < 64) {
        issues.push({ code: 'LOW_RES', msg: '图片分辨率过小或无法解码' });
      }
      return {
        id: item.id,
        kind: 'image',
        absPath: item.absPath,
        verdict: issues.length ? 'hard_fail' : 'ok',
        res: info.video ? `${info.video.width}x${info.video.height}` : null,
        sizeBytes: info.sizeBytes,
        issues
      };
    }

    if (info.kind === 'audio') {
      // Voice-over / narration recordings: no picture QC, but still transcribe.
      const asr = await tryTranscribe(item.absPath, input.transcribe ?? 'auto', info.duration);
      const { line, lineMatch, issue } = checkLine(item, { asr, hasAudio: true });
      const issues = issue ? [issue] : [];
      if (!asr && (input.transcribe === true || input.transcribe === 'true')) issues.push(ASR_UNAVAILABLE);
      return {
        id: item.id,
        kind: 'audio',
        absPath: item.absPath,
        verdict: withReview('ok', issues),
        duration: Number(Number(info.duration).toFixed(3)),
        hasAudio: true,
        ...asrFields(asr),
        ...(lineMatch != null ? { lineMatch } : {}),
        line,
        issues
      };
    }

    const signals = await measureVideoSignals(item.absPath, info);
    const issues = [];
    let verdict = 'ok';
    let suggestedFix = null;

    if (!signals.decodeOk || !info.video) {
      verdict = 'hard_fail';
      issues.push({ code: 'DECODE_ERROR', msg: signals.decodeError || '视频解码失败或缺少视频轨' });
    } else {
      // White text on black is a normal title or end card.
      if (signals.blackShare >= 0.5 && !item.titleCard) {
        verdict = 'hard_fail';
        issues.push({ code: 'BLACK_FRAME', msg: `黑场占比 ${Math.round(signals.blackShare * 100)}%，直接重拍勿送审` });
      }
      if (signals.strobe) {
        verdict = 'hard_fail';
        issues.push({ code: 'FLICKER_STROBE', range: signals.strobe, msg: `${spanText(signals.strobe)}明暗反复闪烁，直接重拍勿送审` });
      }
    }

    if (verdict !== 'hard_fail') {
      const autoTrim = computeSafeAutoTrim(signals);
      if (autoTrim) {
        verdict = 'auto_trim';
        suggestedFix = { op: 'auto_trim', keep: autoTrim.keep };
        issues.push({ code: 'TAIL_OR_HEAD_DEAD', range: autoTrim.keep, msg: autoTrim.reasons.join('；') });
      }
      if (item.expectedDuration && Math.abs(signals.duration - item.expectedDuration) > Math.max(1.2, item.expectedDuration * 0.45)) {
        issues.push({ code: 'DURATION_DRIFT', msg: `实际时长 ${signals.duration}s 与预期 ${item.expectedDuration}s 偏差较大` });
      }
      if (signals.lufs != null && signals.lufs < -42) {
        issues.push({ code: 'LOW_AUDIO', msg: `音频响度极低（${signals.lufs} LUFS），接近静音` });
      }
      if (signals.lufs != null && signals.lufs > TOO_LOUD_LUFS) {
        issues.push({ code: 'LOUD_AUDIO', msg: `音量过大（${signals.lufs} LUFS），很可能爆音，请听一下` });
      }
      const mid = midFaults(signals);
      const spans = list => list.slice(0, 5).map(spanText).join('、');
      if (mid.black.length && !item.titleCard) issues.push({ code: 'BLACK_GAP', range: mid.black[0], msg: `中间有黑场：${spans(mid.black)}` });
      if (mid.freeze.length) issues.push({ code: 'FREEZE_MID', range: mid.freeze[0], msg: `中间画面定格：${spans(mid.freeze)}，若不是有意停留请剪掉` });
      if (mid.sound.length) issues.push({ code: 'SOUND_GAP', range: mid.sound[0], msg: `中间完全没有声音：${spans(mid.sound)}` });
      // A cut from a dark to a bright shot is normal, a sudden exposure pop within a shot is not.
      const jumps = signals.lumaJumps.filter(t => !signals.blackIntervals.some(([a, b]) => t > a - 0.1 && t < b + 0.1));
      if (jumps.length) issues.push({ code: 'LUMA_JUMP', msg: `${jumps.slice(0, 5).map(t => t.toFixed(1)).join('、')} 秒亮度突变，若不是切镜请看一下` });
    }

    const asr = verdict !== 'hard_fail' && info.audio ? await tryTranscribe(item.absPath, input.transcribe ?? 'auto', signals.duration) : null;
    // A broken take is retaken anyway; its line stays unchecked.
    const { line, lineMatch, issue } = verdict === 'hard_fail' ? { line: item.expectedLine ? 'unchecked' : undefined }
      : checkLine(item, { asr, hasAudio: Boolean(info.audio), lufs: signals.lufs });
    if (issue) issues.push(issue);
    if (!asr && verdict !== 'hard_fail' && info.audio && (input.transcribe === true || input.transcribe === 'true')) {
      issues.push(ASR_UNAVAILABLE);
    }

    const idCheck = verdict !== 'hard_fail'
      ? await measureIdentity({
          file: item.absPath,
          duration: signals.duration,
          refPath: item.refPath,
          prevTakePath: item.prevTakePath,
          hasPerson: item.hasPerson
        })
      : { identity: null, issues: [] };
    if (idCheck.issues.length) issues.push(...idCheck.issues);

    const lsCheck = verdict !== 'hard_fail' && info.audio && (item.expectedLine || input.lipSync === true)
      ? await analyzeLipSync(item.absPath, { hasAudio: true, smallFace: item.smallFace })
      : { lipSync: null, issues: [] };
    if (lsCheck.issues.length) issues.push(...lsCheck.issues);
    if (!suggestedFix && lsCheck.lipSync?.suggestedAudioShift != null) {
      suggestedFix = { op: 'audio_shift', audioShift: lsCheck.lipSync.suggestedAudioShift };
    }

    verdict = withReview(verdict, issues);
    saveTakeQc(item.absPath, { verdict, codes: issues.map(i => i.code) }, { full: item.full });
    return {
      id: item.id,
      kind: info.kind,
      absPath: item.absPath,
      refPath: item.refPath,
      verdict,
      duration: signals.duration,
      res: info.video ? `${info.video.width}x${info.video.height}` : null,
      fps: info.video?.fps ?? null,
      hasAudio: Boolean(info.audio),
      lufs: signals.lufs,
      maxLumaJump: signals.maxLumaJump,
      ...(idCheck.identity ? { identity: idCheck.identity } : {}),
      ...(lsCheck.lipSync ? { lipSync: lsCheck.lipSync } : {}),
      ...asrFields(asr),
      ...(lineMatch != null ? { lineMatch } : {}),
      line,
      issues,
      ...(suggestedFix ? { suggestedFix } : {})
    };
  });

  let contactSheet = null;
  if (outSheet) {
    contactSheet = await buildBatchContactSheet(inspected, outSheet, {
      framesPerClip: input.framesPerClip ?? 4,
      tileWidth: input.tileWidth ?? 320
    });
  }

  const summary = { ok: 0, review: 0, auto_trim: 0, hard_fail: 0 };
  for (const x of inspected) summary[x.verdict] = (summary[x.verdict] || 0) + 1;

  // Say how many scripted lines were really compared, so a missing whisper setup is not mistaken for a pass.
  const lines = { checked: 0, flagged: 0, unchecked: 0 };
  for (const x of inspected) if (x.line) lines[x.line]++;

  return {
    contactSheet,
    summary,
    ...(inspected.some(x => x.line) ? { lineCheck: lines } : {}),
    ...(input.shotTakes || {}),
    items: inspected.map(({ absPath: _omit, refPath: _ref, line: _line, ...rest }) => rest)
  };
}
