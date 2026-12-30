// ob_inspect: Zero-LLM-Token batch L1 deterministic video/image QC + 1-image multi-clip contact sheet.
import { detailOptions, scanDetail } from './detail-scan.js';
import path from 'node:path';
import { cachedJson, fileFingerprint, readTakeQc, saveTakeQc } from './cache.js';
import { throwIfCancelled } from './cancel.js';
import { buildContactSheet } from './contact-sheet.js';
import { mapConcurrent, probeMedia, runFfmpeg } from './ffmpeg.js';
import { measureIdentity } from './identity.js';
import { danceMotion } from './music-video.js';
import { analyzeLipSync } from './lipsync.js';
import { createFlashReader, createVisualReader } from './visual-review.js';
import { createStillReader, STILL_FILTER } from './stillness.js';
import { createTemporalReader } from './temporal-stability.js';
import { CROPDETECT_FILTER, describeBlackBars, parseBlackBars } from './black-bars.js';
export { parseBlackBars };
import { soundOf } from './han-sounds.js';
import { detectSpeechRanges } from './subtitles.js';
import { checkScript, scriptWords } from './script-match.js';
import { readCachedTranscript, transcribeMedia } from './transcribe.js';
import { assertDistinctOutput, need, resolveSafePath } from './security.js';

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
const FLICKER_WINDOW = 1.25;
const FLICKER_SWINGS = 3;    // up, down and up again: lightning, a camera flash or fast cuts do that too
const STROBE_SWINGS = 6;     // three flashes in a row: no story asks for that, and it is unpleasant to watch

// One cut or fade changes the brightness once.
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
  const burst = count => {
    const at = swings.findIndex((t, i) => i + count <= swings.length && swings[i + count - 1] - t <= FLICKER_WINDOW + 1e-6);
    return at < 0 ? null : [swings[at], swings[at + count - 1]];
  };
  return { maxJump: Math.round(maxJump * 10) / 10, jumps, flicker: burst(FLICKER_SWINGS), strobe: burst(STROBE_SWINGS) };
}

// Everything in one strict decode. film: true checks a finished render at reduced size; a take is decoded
// by a single thread, because parallel decoding can miss a damaged frame.
// Damage that the decoder paints over: FFmpeg shows smeared blocks and, depending on its version, still reports success.
const DAMAGED = /error while decoding MB|Invalid NAL unit size|concealing \d+ DC/;

export async function measureVideoSignals(file, info, { film = false, visualReview = false, timeoutMs = 90_000 } = {}) {
  const dur = Number(info.video?.duration ?? info.duration ?? 0);
  const fps = Math.min(60, info.video?.fps || 30);
  const visual = visualReview ? createVisualReader() : null;
  const flash = visualReview ? createFlashReader({ fps }) : null;
  const temporal = createTemporalReader({ fps });
  const grid = createStillReader({
    fps,
    onFrame(frame, t) {
      visual?.push(frame, t);
      flash?.push(frame);
      temporal.push(frame, t);
    }
  });
  const vf = [
    ...(film ? ['scale=480:-2:flags=fast_bilinear'] : [CROPDETECT_FILTER]),
    'blackdetect=d=0.1:pix_th=0.10', `fps=${fps}:start_time=0`, STILL_FILTER
  ].join(',');
  const args = ['-nostdin', '-hide_banner', '-xerror', ...(film ? [] : ['-threads', '1']), '-i', file,
    '-map', '0:V:0', '-vf', vf, '-f', 'rawvideo', '-'];
  // Quiet pauses, then sound that is really gone; splitSilences tells them apart.
  if (info.audio) {
    args.push('-map', '0:a:0', '-af', `silencedetect=n=-40dB:d=0.30,silencedetect=n=-60dB:d=${SOUND_GAP_SEC},ebur128=framelog=quiet${film ? ':peak=true' : ''}`, '-f', 'null', '-');
  }
  let decodeError = null;
  let stderr = '';
  try {
    ({ stderr } = await runFfmpeg(args, { step: 'l1_scan', timeoutMs, onStdout: grid.push }));
  } catch (err) {
    if (err.details?.exitCode == null) throw err; // not the file's fault: timed out, killed or not started
    decodeError = err.message;
  }

  const { samples, still } = grid.finish(dur);
  if (decodeError) {
    const at = samples.length / fps;
    const why = at >= 0.5 ? `约 ${at.toFixed(1)} 秒后解不出画面` : '画面解不出来';
    decodeError = `文件损坏，${why}，请重新下载或导出`;
  }
  if (!decodeError && DAMAGED.test(stderr)) decodeError = '画面数据损坏，播放时会花屏，请重新下载或导出';
  const { pauses, gaps } = splitSilences(stderr, dur);
  const blackIntervals = parseIntervals(stderr, /black_start:([\d.]+)/, /black_end:([\d.]+)\s+black_duration:([\d.]+)/, dur);

  let lufs = null;
  const lufsMatches = [...stderr.matchAll(/I:\s*(-?[\d.]+)\s*LUFS/g)];
  if (lufsMatches.length) {
    const val = Number(lufsMatches.at(-1)[1]);
    if (Number.isFinite(val)) lufs = Math.round(val * 10) / 10;
  }

  const peak = film ? /True peak:\s+Peak:\s*(-?[\d.]+)\s*dBFS/i.exec(stderr) : null;
  const luma = lumaChanges(samples);
  const temporalStats = temporal.finish();
  const blackBars = !film && info.video ? parseBlackBars(stderr, info.video.width, info.video.height) : null;

  return {
    decodeOk: !decodeError,
    decodeError,
    duration: Number(dur.toFixed(3)),
    soundEnd: info.audio ? Math.min(dur, info.audio.duration) : 0,
    blackIntervals,
    blackShare: dur > 0 ? Math.round((sumIntervals(blackIntervals) / dur) * 1000) / 1000 : 0,
    ...(blackBars ? { blackBars } : {}),
    freezeIntervals: still,
    ...(visual && { visualIssues: [...visual.finish(dur), ...flash.finish()] }),
    silenceIntervals: pauses,
    soundGaps: gaps,
    lufs,
    ...(peak && { truePeakDb: Number(peak[1]) }),
    maxLumaJump: luma.maxJump,
    lumaJumps: luma.jumps,
    flicker: luma.flicker,
    strobe: luma.strobe,
    ...(temporalStats.subtleFlicker ? { subtleFlicker: temporalStats.subtleFlicker } : {}),
    ...(temporalStats.stutter ? { stutter: temporalStats.stutter } : {})
  };
}

// Decoding is most of the work of a check, so the signals of a take are kept beside it.
const scanTake = (file, info) => cachedJson(path.dirname(file), 'analysis', { kind: 'take', v: 6, file: fileFingerprint(file) },
  () => measureVideoSignals(file, info, { timeoutMs: Math.max(90_000, info.duration * 300) }), { keep: s => s.decodeOk });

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

// Black or frozen heads and tails that stay in: there is sound over them, or too little would be left.
function deadEdges(signals, [from, to]) {
  const atEdge = (list, min) => list.map(([a, b]) => [Math.max(a, from), Math.min(b, to)])
    .filter(([a, b]) => b - a >= min && (a <= from + EDGE_SEC || b >= to - EDGE_SEC));
  const black = atEdge(signals.blackIntervals, BLACK_GAP_SEC);
  return { black, freeze: atEdge(signals.freezeIntervals, FREEZE_GAP_SEC).filter(r => !black.some(b => overlaps(b, r))) };
}

// Share of the take in which nothing moves for a second or more. Black is reported on its own.
function frozenShare(signals) {
  const holds = signals.freezeIntervals.filter(r => r[1] - r[0] >= FREEZE_GAP_SEC && !signals.blackIntervals.some(b => overlaps(b, r)));
  return signals.duration > 0 ? sumIntervals(holds) / signals.duration : 0;
}

// speech: where someone speaks, in seconds. [] = nobody does; left out = unknown, so any sound may be speech.
export function computeSafeAutoTrim(signals, { speech, minKeepSec = 0.7, breathHead = 0.15, breathTail = 0.22 } = {}) {
  const dur = signals.duration || 0;
  if (dur <= minKeepSec + 0.15) return null;
  // Walk inwards from both ends over dead stretches that follow one another. A trace of the held picture stays.
  const dead = [
    ...signals.blackIntervals.map(range => ({ range, what: '黑场', margin: 0 })),
    ...signals.freezeIntervals.filter(([a, b]) => b - a >= 0.75).map(range => ({ range, what: '定格', margin: 0.15 }))
  ].sort((x, y) => x.range[0] - y.range[0]);
  let start = 0;
  let end = dur;
  const head = [];
  const tail = [];
  let edge = 0;
  for (const { range, what, margin } of dead) {
    const [a, b] = range;
    if (a > edge + 0.15 || b <= edge || b - margin > dur - minKeepSec) continue;
    edge = b;
    start = b - margin;
    head.push(`片头${what} ${spanText(range)}`);
  }
  edge = dur;
  for (const { range, what, margin } of dead.reverse()) {
    const [a, b] = range;
    if (b < edge - 0.15 || a >= edge || a + margin < start + minKeepSec) continue;
    edge = a;
    end = a + margin;
    tail.push(`片尾${what} ${spanText(range)}`);
  }

  // Never cut speech.
  let voiced = speech;
  if (!voiced) {
    voiced = [];
    let cursor = 0;
    for (const [ss, se] of signals.silenceIntervals || []) {
      if (ss > cursor + 0.08) voiced.push([cursor, ss]);
      cursor = Math.max(cursor, se);
    }
    if (cursor < signals.soundEnd - 0.08) voiced.push([cursor, signals.soundEnd]);
  }
  if (voiced.length) {
    start = Math.min(start, Math.max(0, voiced[0][0] - breathHead));
    end = Math.max(end, Math.min(dur, voiced.at(-1)[1] + breathTail));
  }

  start = start > 0.1 ? Number(start.toFixed(3)) : 0;
  end = dur - end > 0.1 ? Number(end.toFixed(3)) : dur;
  if (end - start < minKeepSec || (!start && end === dur)) return null;
  return { keep: [start, end], reasons: [...(start ? head : []), ...(end < dur ? tail : [])] };
}

// Chinese is compared by the sound of each character (Whisper mixes homophones, simplified and traditional), other
// scripts by word: shared letters say nothing about an English line.
const speechTokens = s => scriptWords(s || '', soundOf).map(w => w.key);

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
const LONG_LINE = 12;

// Script vs. what is heard. Asks for a look (review), never a retake, because ASR makes mistakes too.
export function checkLine(item, { asr, hasAudio, lufs = null, speech, repeats = true }) {
  if (!item.expectedLine) return {};
  if (!hasAudio || (lufs != null && lufs < LINE_SILENT_LUFS) || (asr && !speechTokens(asr.text).length)) {
    return { line: 'flagged', issue: { code: 'LINE_UNHEARD', msg: `没听到台词，剧本是「${item.expectedLine}」` } };
  }
  if (!asr) return { line: 'unchecked' };
  const lineMatch = lineSimilarity(item.expectedLine, asr.text);
  // A long text can match well and still lack half a sentence: name what is left out, and where.
  const words = (asr.segments || []).flatMap(s => s.words || []);
  if (words.length && lineMatch >= 0.5 && speechTokens(item.expectedLine).length >= LONG_LINE) {
    const { missing, repeated: twice } = checkScript(item.expectedLine, words, soundOf, { speech });
    const repeated = repeats ? twice : [];
    if (missing.length || repeated.length) {
      const name = (list, text) => `${list.slice(0, 5).map(text).join('；')}${list.length > 5 ? ' 等' : ''}`;
      const msg = [
        missing.length && `没听到 ${missing.length} 处台词：${name(missing, m => `${m.at.toFixed(1)}s 第 ${m.line} 句「${m.missing}」`)}`,
        repeated.length && `${repeated.length} 处说了两遍：${name(repeated, r => `${r.at.toFixed(1)}–${r.end.toFixed(1)}s「${r.text}」`)}`
      ].filter(Boolean).join('。');
      return {
        line: 'flagged', lineMatch, script: { ...(missing.length && { missing }), ...(repeated.length && { repeated }) },
        issue: { code: missing.length ? 'LINE_MISSING' : 'LINE_REPEATED', msg: `${msg}。请听一下再决定` }
      };
    }
  }
  if (lineMatch == null || lineMatch >= lineMatchMin(item.expectedLine)) return { line: 'checked', lineMatch };
  return { line: 'flagged', lineMatch, issue: { code: 'LINE_MISMATCH', msg: `台词可能念错，请听一下：剧本「${item.expectedLine}」，听到「${asr.text.slice(0, 80)}」` } };
}

// The file itself is fine, but someone has to look or listen before it goes into the cut.
export const REVIEW_CODES = new Set(['LOW_SHARPNESS','FOCUS_DRIFT','DETAIL_LOSS','DIRECTIONAL_BLUR','EDGE_HALO','BLOCK_EDGES',
  'DANCE_OFF_BEAT', 'DANCE_JUMP', 'LINE_MISMATCH', 'LINE_MISSING', 'LINE_REPEATED', 'LINE_UNHEARD', 'LIP_STATIC', 'AV_OFFSET', 'GHOST_LIP',
  'IDENTITY_DRIFT', 'REF_DRIFT', 'SEAM_MISMATCH', 'FACE_MISMATCH', 'DURATION_DRIFT', 'BLACK_GAP', 'BLACK_BARS', 'LOUD_AUDIO',
  'FROZEN_TAKE', 'DEAD_EDGE', 'FLICKER', 'SUBTLE_FLICKER', 'FRAME_STUTTER', 'CHECK_INCOMPLETE']);
// Codes of a saved check nobody has answered yet; a rejected take keeps them all. mode: the clip's audio.mode, as
// faults of a sound that is dubbed or muted do not matter.
const SETTLED_BY = { dub: /^(LINE_|LOUD_AUDIO|AV_OFFSET|GHOST_LIP)/, mute: /^(LINE_|LOUD_AUDIO|AV_OFFSET)/ };
export const openCodes = (qc, mode) => (qc?.verdict === 'hard_fail' ? qc.codes
  : (qc?.codes || []).filter(c => REVIEW_CODES.has(c) && !SETTLED_BY[mode]?.test(c)));
// A safe trim does not answer an open question: the fix stays in suggestedFix, the verdict asks for a look.
const withReview = (verdict, issues) => (verdict !== 'hard_fail' && issues.some(i => REVIEW_CODES.has(i.code)) ? 'review' : verdict);

// Where somebody speaks, for the times in a long script check.
const longLineSpeech = (item, asr, duration) => (asr && item.expectedLine && speechTokens(item.expectedLine).length >= LONG_LINE
  ? detectSpeechRanges(item.absPath, duration, { minSilence: 0.12 }) : undefined);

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

// A failed transcription leaves the line unchecked; it says nothing about the take.
async function tryTranscribe(file, mode, duration) {
  if (mode === false || mode === 'false') return { asr: null, notes: [] };
  try {
    const asr = await transcribeMedia(file, { duration });
    return { asr, notes: !asr && (mode === true || mode === 'true') ? [ASR_UNAVAILABLE] : [] };
  } catch (err) {
    return { asr: null, notes: [{ code: 'ASR_FAILED', msg: `转写失败，台词没有核对：${err.message}` }] };
  }
}

// What the script or ob_synth's tag in the file says about a take. Stills and title cards hold on purpose and
// a title card may be black. A call without the script goes by the last one that had it.
export function takeTraits(item, info) {
  const known = item.full ? null : readTakeQc(item.absPath);
  const titleCard = Boolean(item.titleCard || info.synth === 'html' || known?.titleCard);
  return {
    titleCard,
    still: Boolean(titleCard || item.still || info.synth || known?.still),
    silent: Boolean(info.synth === 'product' && !item.expectedLine && !item.danceBeats && !item.singing ||
      (item.full ? !item.expectedLine && !item.danceBeats && !item.singing : item.silent || known?.silent))
  };
}

const meantToHold = (signals, { still, titleCard }) =>
  ({ ...signals, ...(still && { freezeIntervals: [] }), ...(titleCard && { blackIntervals: [] }) });

// Transcript times are less exact than silence, so they get a wider margin.
const SPEECH_MARGIN = 0.2;
function speechRanges(transcript, { silent }) {
  if (silent) return [];
  const spoken = (transcript?.segments || []).map(s => [Math.max(0, s.start - SPEECH_MARGIN), s.end + SPEECH_MARGIN]);
  return spoken.length ? spoken : undefined;
}

// The safe range ob_inspect would suggest, for ob_fix autoTrim.
export async function findSafeTrim(file, info) {
  const traits = takeTraits({ absPath: file }, info);
  return computeSafeAutoTrim(meantToHold(await scanTake(file, info), traits), { speech: speechRanges(readCachedTranscript(file), traits) });
}

// Letterbox/pillarbox bounds detected by ob_inspect, for ob_fix cropBars.
export async function findBlackBars(file, info) {
  if (!info.video) return null;
  const traits = takeTraits({ absPath: file }, info);
  if (traits.titleCard || info.synth === 'product') return null;
  const signals = await scanTake(file, info);
  if (!signals.decodeOk || signals.blackShare >= 0.5) return null;
  return signals.blackBars || null;
}

// One broken file must not hide the results of the others. A tool that is missing or cannot start fails the call.
function unreadable(item, err) {
  const { exitCode, timeoutMs } = err?.details || {};
  if (exitCode === undefined && timeoutMs === undefined) throw err;
  const broken = exitCode != null;
  const issue = broken
    ? { code: 'DECODE_ERROR', msg: `文件打不开，请重新下载或导出：${err.message}` }
    : { code: 'CHECK_INCOMPLETE', msg: `没有检查完，不能当作通过，请再查一次：${err.message}` };
  const verdict = broken ? 'hard_fail' : 'review';
  if (broken) saveTakeQc(item.absPath, { verdict, codes: [issue.code] }, { full: item.full });
  return { id: item.id, kind: 'unknown', absPath: item.absPath, verdict, line: item.expectedLine ? 'unchecked' : undefined, issues: [issue] };
}

const FACE_GAPS = {
  not_installed: '没有安装人脸比对，脸中途换了人查不出；安装方法见 ob-nano-setup',
  no_person: '不知道画面里有没有人物；有的话请在 inputs 里给 ref（定妆照），没有定妆照就加 hasPerson:true',
  needs_ref: '当前的人脸比对程序需要 ref（定妆照）',
  short: '不到 1 秒，太短',
  unclear: '开头或结尾没有足够清楚的单人正脸（侧脸、挡脸、脸太小或多人同框），请看联系表',
  ref_only: '只和定妆照比了；开头或结尾没有足够清楚的单人正脸，中途换人请看联系表',
  ref_unclear: '定妆照里没有认出清楚的单人正脸，只比了开头和结尾',
  failed: '人脸比对没有运行成功，可以重试；仍不行请按 ob-nano-setup 检查安装'
};

// How many takes had their faces compared, and why the others did not, so a skipped check is not mistaken for a pass.
function faceReport(inspected) {
  const known = inspected.filter(x => x.face && (x.face.checked || x.face.gap));
  if (!known.length) return null;
  const gaps = Object.entries(FACE_GAPS)
    .map(([gap, why]) => ({ ids: known.filter(x => x.face.gap === gap).map(x => x.id), why }))
    .filter(g => g.ids.length);
  return { checked: known.filter(x => x.face.checked).length, ...(gaps.length && { gaps }) };
}

const FROZEN_SHARE = 0.8;
const spans = list => list.slice(0, 5).map(spanText).join('、');

async function inspectOne(item, input) {
  const info = await probeMedia(item.absPath);
  if (info.kind === 'image') {
    const tiny = !info.video || info.video.width < 64 || info.video.height < 64;
    // A wrong face or costume in a keyframe is cheaper to redo than the video made from it.
    const { identity, issues } = !tiny && item.refPath
      ? await measureIdentity({ file: item.absPath, refPath: item.refPath, hasPerson: false, ...(item.noPerson && { bridge: null }) })
      : { identity: null, issues: tiny ? [{ code: 'LOW_RES', msg: '图片分辨率过小或无法解码' }] : [] };
    const detail = !tiny && item.detailCheck ? await scanDetail(item.absPath,info,item.detailCheck) : null;
    if (detail) issues.push(...detail.issues);
    return {
      id: item.id,
      ...(detail && { sharpness: detail.sharpness }),
      kind: 'image',
      absPath: item.absPath,
      refPath: item.refPath,
      verdict: tiny ? 'hard_fail' : withReview('ok', issues),
      res: info.video ? `${info.video.width}x${info.video.height}` : null,
      sizeBytes: info.sizeBytes,
      ...(identity ? { identity } : {}),
      issues
    };
  }

  if (info.kind === 'audio') {
    // Voice-over / narration recordings: no picture QC, but still transcribe.
    const { asr, notes } = await tryTranscribe(item.absPath, input.transcribe ?? 'auto', info.duration);
    const { line, lineMatch, script, issue } = checkLine(item, { asr, hasAudio: true, speech: await longLineSpeech(item, asr, info.duration) });
    const issues = [...(issue ? [issue] : []), ...notes];
    return {
      id: item.id,
      kind: 'audio',
      absPath: item.absPath,
      verdict: withReview('ok', issues),
      duration: Number(Number(info.duration).toFixed(3)),
      hasAudio: true,
      ...asrFields(asr),
      ...(lineMatch != null ? { lineMatch } : {}),
      ...(script && { scriptCheck: script }),
      line,
      issues
    };
  }

  const traits = takeTraits(item, info);
  const signals = await scanTake(item.absPath, info);
  const issues = [];
  let verdict = 'ok';
  let suggestedFix = null;
  let live = null;
  let jumps = [];

  if (!signals.decodeOk || !info.video) {
    verdict = 'hard_fail';
    issues.push({ code: 'DECODE_ERROR', msg: signals.decodeError || '视频解码失败或缺少视频轨' });
  } else {
    // White text on black is a normal title or end card.
    if (signals.blackShare >= 0.5 && !traits.titleCard) {
      verdict = 'hard_fail';
      issues.push({ code: 'BLACK_FRAME', msg: `黑场占比 ${Math.round(signals.blackShare * 100)}%，直接重拍勿送审` });
    }
    if (signals.strobe) {
      verdict = 'hard_fail';
      issues.push({ code: 'FLICKER_STROBE', range: signals.strobe, msg: `${spanText(signals.strobe)}明暗反复闪烁，直接重拍勿送审` });
    }
  }
  // A broken take is retaken anyway; silent clips (e.g. product takes without speech) skip auto ASR.
  const usable = verdict !== 'hard_fail';
  const forceTranscribe = input.transcribe === true || input.transcribe === 'true';
  const { asr, notes } = usable && info.audio && (!traits.silent || forceTranscribe)
    ? await tryTranscribe(item.absPath, input.transcribe ?? 'auto', signals.duration)
    : { asr: null, notes: [] };

  if (usable) {
    const seen = meantToHold(signals, traits);
    const frozen = frozenShare(seen);
    if (frozen >= FROZEN_SHARE) {
      issues.push({ code: 'FROZEN_TAKE', msg: `画面几乎一直没动（定格占 ${Math.round(frozen * 100)}%），很可能没有生成动作：${item.expectedLine
        ? '有台词，请重拍' : '可在时间线给这段加 motion 推镜当静图用，或重拍'}` });
      seen.freezeIntervals = [];
    }
    const trim = computeSafeAutoTrim(seen, { speech: speechRanges(asr ?? readCachedTranscript(item.absPath), traits) });
    const keep = trim?.keep ?? [0, signals.duration];
    if (trim) {
      verdict = 'auto_trim';
      suggestedFix = { op: 'auto_trim', keep };
      issues.push({ code: 'TAIL_OR_HEAD_DEAD', range: keep, msg: trim.reasons.join('；') });
    }
    const dead = deadEdges(seen, keep);
    const edges = [...dead.black, ...dead.freeze];
    if (edges.length) {
      const what = [['黑场', dead.black], ['定格', dead.freeze]].filter(([, list]) => list.length).map(([name, list]) => `${name} ${spans(list)}`);
      issues.push({ code: 'DEAD_EDGE', range: edges[0], msg: `片头或片尾有${what.join('、')}，上面有声音或剪后太短，没有自动剪，请看一下` });
      live = [Math.max(0, ...edges.filter(r => r[0] <= keep[0] + EDGE_SEC).map(r => r[1])),
        Math.min(signals.duration, ...edges.filter(r => r[0] > keep[0] + EDGE_SEC).map(r => r[0]))];
    }
    const kept = Number((keep[1] - keep[0]).toFixed(1));
    const expected = item.expectedDuration;
    if (expected && Math.abs(kept - expected) > Math.max(1.2, expected * 0.45)) {
      issues.push({ code: 'DURATION_DRIFT', msg: trim
        ? `剪掉坏段后只有 ${kept} 秒，原定 ${expected} 秒，偏差较大`
        : `实际时长 ${signals.duration}s 与预期 ${expected}s 偏差较大` });
    }
    if (!traits.still && signals.lufs != null && signals.lufs < -42) {
      issues.push({ code: 'LOW_AUDIO', msg: `音频响度极低（${signals.lufs} LUFS），接近静音` });
    }
    if (signals.lufs != null && signals.lufs > TOO_LOUD_LUFS) {
      issues.push({ code: 'LOUD_AUDIO', msg: `音量过大（${signals.lufs} LUFS），很可能爆音，请听一下` });
    }
    const mid = midFaults(seen);
    if (mid.black.length) issues.push({ code: 'BLACK_GAP', range: mid.black[0], msg: `中间有黑场：${spans(mid.black)}` });
    if (mid.freeze.length) issues.push({ code: 'FREEZE_MID', range: mid.freeze[0], msg: `中间画面定格：${spans(mid.freeze)}，若不是有意停留请剪掉` });
    if (mid.sound.length) issues.push({ code: 'SOUND_GAP', range: mid.sound[0], msg: `中间完全没有声音：${spans(mid.sound)}` });
    if (signals.flicker) issues.push({ code: 'FLICKER', range: signals.flicker, msg: `${spanText(signals.flicker)}明暗来回变化，若不是闪电、闪光灯或快切，请重拍` });
    else if (signals.subtleFlicker) {
      issues.push({ code: 'SUBTLE_FLICKER', range: signals.subtleFlicker.range, msg: `${spanText(signals.subtleFlicker.range)}有细微高频明暗抖动（${signals.subtleFlicker.swings} 次反转，最大 ΔY ${signals.subtleFlicker.maxStep}），若非刻意闪烁请检查曝光或着色器` });
    }
    if (!traits.still && !traits.titleCard && signals.stutter) {
      issues.push({ code: 'FRAME_STUTTER', at: signals.stutter.sampleTimes, msg: `运动中检测到 ${signals.stutter.dropCount} 处重复帧/掉帧（占运动帧 ${Math.round(signals.stutter.ratio * 100)}%），请检查帧率或缓动渲染` });
    }
    // A cut from a dark to a bright shot is normal, a sudden exposure pop within a shot is not.
    jumps = signals.lumaJumps.filter(t => !signals.blackIntervals.some(([a, b]) => t > a - 0.1 && t < b + 0.1));
    if (jumps.length) issues.push({ code: 'LUMA_JUMP', msg: `${jumps.slice(0, 5).map(t => t.toFixed(1)).join('、')} 秒亮度突变，若不是切镜请看一下` });
    if (signals.blackBars && !traits.titleCard && info.synth !== 'product') {
      const b = signals.blackBars;
      issues.push({ code: 'BLACK_BARS', bars: b, msg: describeBlackBars(b) });
      if (!suggestedFix) suggestedFix = { op: 'crop_bars', cropBars: true };
      else suggestedFix.cropBars = true;
    }
  }

  const { line, lineMatch, script, issue } = usable
    ? checkLine(item, { asr, hasAudio: Boolean(info.audio), lufs: signals.lufs, speech: await longLineSpeech(item, asr, signals.duration) })
    : { line: item.expectedLine ? 'unchecked' : undefined };
  issues.push(...(issue ? [issue] : []), ...notes);

  const idCheck = usable
    ? await measureIdentity({
        file: item.absPath,
        duration: signals.duration,
        refPath: item.refPath,
        prevTakePath: item.prevTakePath,
        ...(item.noPerson && { bridge: null }),
        hasPerson: item.hasPerson
      })
    : { identity: null, issues: [] };
  issues.push(...idCheck.issues);
  const autoDetail = !item.detailCheck && item.autoDetail && !traits.titleCard && Math.min(info.video?.width,info.video?.height)>=320;
  const detail = usable && (item.detailCheck || autoDetail)
    ? await scanDetail(item.absPath,info,item.detailCheck || detailOptions(true),autoDetail) : null;
  if (detail) issues.push(...detail.issues);

  let dance;
  if (usable && item.danceBeats) {
    try {
      dance = await cachedJson(path.dirname(item.absPath), 'analysis', {
        kind: 'dance', v: 1, file: fileFingerprint(item.absPath), beats: item.danceBeats
      }, async () => {
        const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', '-i', item.absPath, '-t', '30',
          '-map', '0:v:0', '-an', '-vf', 'fps=25,scale=48:48,format=gray', '-f', 'rawvideo', '-'], { step: 'dance_motion' });
        return danceMotion(stdout, item.danceBeats);
      });
      if (dance.rhythm === 'review') issues.push({ code: 'DANCE_OFF_BEAT', msg: '明显动作较少落在拍点附近，请结合切镜和切分节奏复核' });
      if (dance.reviewAt.length) issues.push({ code: 'DANCE_JUMP', msg: '局部动作突变，请逐帧复核手脚、遮挡和切镜', at: dance.reviewAt });
      if (dance.rhythm === 'uncertain') issues.push({ code: 'CHECK_INCOMPLETE', msg: '有效拍点或动作峰不足，请人工复核节奏' });
      if (item.danceBeats.at(-1) >= signals.duration) issues.push({ code: 'DURATION_DRIFT', msg: '镜头未覆盖计划拍点' });
    } catch {
      throwIfCancelled();
      issues.push({ code: 'CHECK_INCOMPLETE', msg: '无法分析舞蹈动作，请人工复核' });
    }
  }
  const checkSong = (item.singing || item.danceBeats) && input.lipSync !== false;
  const lsCheck = usable && info.audio && item.singing !== false && (item.expectedLine || input.lipSync === true || checkSong)
    ? await analyzeLipSync(item.absPath, { hasAudio: true, smallFace: item.smallFace, size: info.video })
    : { lipSync: null, issues: [] };
  issues.push(...lsCheck.issues);
  if (usable && checkSong && !lsCheck.lipSync?.speechSpan) {
    issues.push({ code: 'CHECK_INCOMPLETE', msg: '缺少可用的歌唱口型检测结果，请用带人声的镜头复查' });
  }
  if (!suggestedFix && lsCheck.lipSync?.suggestedAudioShift != null) {
    suggestedFix = { op: 'audio_shift', audioShift: lsCheck.lipSync.suggestedAudioShift };
  }

  throwIfCancelled(); // the checks above skip what they cannot measure
  verdict = withReview(verdict, issues);
  const codes = issues.map(i => i.code);
  const before = item.olderTake ? readTakeQc(item.olderTake)?.codes || [] : [];
  const again = codes.filter(c => (!usable || REVIEW_CODES.has(c)) && before.includes(c));
  if (again.length) {
    issues.push({ code: 'SAME_AGAIN', msg: `上一版也是 ${again.join('、')}：照原样重拍解决不了，请改提示词、换首帧或换做法` });
  }
  saveTakeQc(item.absPath, {
    verdict,
    codes,
    ...(suggestedFix?.keep && { keep: suggestedFix.keep }),
    ...(live && { live }),
    ...Object.fromEntries(Object.entries(traits).filter(([, yes]) => yes))
  }, { full: item.full });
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
    ...(detail?.sharpness && { sharpness: detail.sharpness }),
    ...(dance ? { dance } : {}),
    ...(lsCheck.lipSync ? { lipSync: lsCheck.lipSync } : {}),
    ...asrFields(asr),
    ...(lineMatch != null ? { lineMatch } : {}),
    ...(script && { scriptCheck: script }),
    line,
    // A storyboard already says which shots have people: the others need no remark.
    face: item.noPerson || (item.fromShots && !item.hasPerson) ? undefined : idCheck.faceCheck,
    look: detail?.issues[0]?.range?.[0] ?? idCheck.identity?.shiftAt ?? signals.subtleFlicker?.range?.[0] ?? signals.stutter?.sampleTimes?.[0] ?? jumps[0],
    issues,
    ...(suggestedFix ? { suggestedFix } : {})
  };
}

// deadline: when to stop starting new files. What is done is remembered, so the next call only does the rest.
export async function inspectBatch(input = {}, { deadline = Infinity } = {}) {
  const rawInputs = Array.isArray(input.inputs) ? input.inputs : (input.path ? [{ id: input.id || 'item1', path: input.path, hasPerson: input.hasPerson, expectedDuration: input.expectedDuration, expectedLine: input.expectedLine }] : []);
  need(rawInputs.length > 0 && rawInputs.length <= 24, '请用 path 指定一个文件，或用 inputs 指定 1–24 个，例如 {"inputs":[{"path":"takes/s1.mp4"}]}');

  const resolvedInputs = rawInputs.map((entry, idx) => {
    const item = typeof entry === 'string' ? { path: entry } : entry;
    need(item && typeof item.path === 'string', `inputs[${idx}] 须为文件路径或 {"path":"takes/s1.mp4"}`);
    const person = item.hasPerson ?? input.hasPerson;
    need(person == null || typeof person === 'boolean', 'hasPerson 须为布尔值');
    if (item.danceBeats !== undefined) {
      const b = item.danceBeats;
      need(Array.isArray(b) && b.length <= 128 && b.every((t, i) => Number.isFinite(t) &&
        t >= 0 && t < 30 && (!i || t > b[i - 1])), 'danceBeats 须为镜内递增拍点（0–30 秒，最多 128 拍）');
    }
    return {
      danceBeats: item.danceBeats,
      singing: item.fromShots ? item.singing : undefined,
      id: String(item.id || `item_${idx + 1}`),
      rawPath: item.path,
      absPath: resolveSafePath(item.path, { mustExist: true }),
      expectedDuration: item.expectedDuration != null ? Number(item.expectedDuration) : null,
      expectedLine: item.expectedLine ? String(item.expectedLine) : null,
      smallFace: item.smallFace === true,
      titleCard: item.titleCard === true,
      still: item.still === true,
      silent: item.silent === true,
      detailCheck: detailOptions(item.sharpness ?? input.sharpness),
      autoDetail: (item.sharpness ?? input.sharpness) == null,
      noPerson: person === false,
      hasPerson: person ?? Boolean(item.ref || item.expectedLine || item.danceBeats),
      fromShots: item.fromShots === true,
      full: item.fromShots === true || Boolean(item.expectedLine),
      refPath: item.ref ? resolveSafePath(item.ref, { mustExist: true }) : null,
      prevTakePath: item.prevTake ? resolveSafePath(item.prevTake, { mustExist: false }) : null,
      olderTake: item.olderTake ? resolveSafePath(item.olderTake, { mustExist: false }) : null
    };
  });

  const outSheet = input.contactSheetOut ? resolveSafePath(input.contactSheetOut) : null;
  if (outSheet) assertDistinctOutput(outSheet, resolvedInputs.flatMap(i => [i.absPath,i.refPath,i.detailCheck?.reference,i.prevTakePath,i.olderTake].filter(Boolean)));

  let fresh = 0;
  const inspected = await mapConcurrent(resolvedInputs, 4, async item => {
    // At least one file that was not checked before, so repeated calls always get further.
    if (fresh && Date.now() > deadline) return null;
    const known = readTakeQc(item.absPath);
    const result = await inspectOne(item, input).catch(err => unreadable(item, err));
    if (!known) fresh++;
    return result;
  });
  const unfinished = resolvedInputs.filter((_, i) => !inspected[i]).map(item => item.id);
  if (unfinished.length) {
    // No verdicts yet: part of a batch must not be taken for all of it.
    return {
      pending: true,
      progress: { filesDone: inspected.length - unfinished.length, filesTotal: inspected.length },
      unfinished,
      next: 'Call ob_inspect again with the same arguments to continue; finished checks are reused.'
    };
  }

  const contactSheet = outSheet ? await buildContactSheet(inspected, outSheet, input) : null;

  const summary = { ok: 0, review: 0, auto_trim: 0, hard_fail: 0 };
  for (const x of inspected) summary[x.verdict] = (summary[x.verdict] || 0) + 1;

  // Say how many scripted lines were really compared, so a missing whisper setup is not mistaken for a pass.
  const lines = { checked: 0, flagged: 0, unchecked: 0 };
  for (const x of inspected) if (x.line) lines[x.line]++;
  const faceCheck = faceReport(inspected);

  return {
    contactSheet,
    summary,
    ...(inspected.some(x => x.line) ? { lineCheck: lines } : {}),
    ...(faceCheck && { faceCheck }),
    ...(input.shotTakes || {}),
    items: inspected.map(({ absPath: _omit, refPath: _ref, line: _line, face: _face, look: _look, ...rest }) => rest)
  };
}
