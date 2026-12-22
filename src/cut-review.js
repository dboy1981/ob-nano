// ob_compile(timelinePath): deterministic review of an edit. Flags cuts inside words or sentences,
// flash frames, repeated takes and long pauses using cached transcripts, scores the cut, and
// suggests ob_render ops that can be applied as one batch.
import path from 'node:path';
import { cachedJson, fileFingerprint } from './cache.js';
import { detectSpeechRanges } from './subtitles.js';
import { loadTimelineLayout } from './timeline-edit.js';
import { readCachedTranscript } from './transcribe.js';

const PAD = 0.05;            // breathing room kept around a word when snapping a cut
const EDGE = 0.04;           // tolerance before a cut counts as "inside" a word
const SENTENCE_EDGE = 0.15;
const PAUSE_SEC = 1.2;       // silence between words worth tightening
const PAUSE_KEEP = 0.25;     // silence kept on each side of a tightened pause
const FLASH_SEC = 0.35;
const SHORT_SEC = 0.8;
const PENALTY = { error: 12, warn: 4, info: 1 };

const round = n => Number(Number(n).toFixed(3));
const norm = s => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');

function bigrams(s) {
  const out = new Set();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

function similarity(a, b) {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let both = 0;
  for (const x of A) if (B.has(x)) both++;
  return both / (A.size + B.size - both);
}

function speechHeard(clip) {
  const mode = clip.audio?.mode;
  return mode !== 'mute' && mode !== 'dub';
}

// Words of the transcript that fall within source range [a, b].
function wordsIn(transcript, a, b) {
  const out = [];
  for (const seg of transcript.segments) {
    for (const w of seg.words || []) if (w.e > a + EDGE && w.s < b - EDGE) out.push(w);
  }
  return out;
}

function containing(list, t, edge, startKey, endKey) {
  return list.find(x => t > x[startKey] + edge && t < x[endKey] - edge) || null;
}

const MAX_SNAP = 1.5;
const NATURAL_PAUSE = 0.35;        // never move a cut further than this to reach silence

// Audio truth for cut points: whisper word times drift around pauses, ffmpeg silence detection doesn't.
async function speechRangesOf(it, cacheBase) {
  return cachedJson(cacheBase, 'analysis', { kind: 'speech', v: 1, file: fileFingerprint(it.absSrc), minSilence: 0.12 },
    () => detectSpeechRanges(it.absSrc, it.sourceDuration, { minSilence: 0.12 }));
}

const BREATH = 0.12;         // room kept before speech when a cut skips a fragment

// Where to move a cut point that sits inside a stretch of sound. In-points first try to include
// the sound they clip, otherwise skip the fragment and the silence after it; out-points mirror that.
function snapToSilence(speech, t, { side, sourceDuration }) {
  const i = speech.findIndex(([a, b]) => t > a + EDGE && t < b - EDGE);
  if (i < 0) return null;
  const [a, b] = speech[i];
  if (side === 'in') {
    if (t - a <= MAX_SNAP) return { to: Math.max(0, a - PAD) };
    if (b - t <= MAX_SNAP) return { to: Math.max(b + PAD, (speech[i + 1]?.[0] ?? sourceDuration) - BREATH) };
  } else {
    if (b - t <= MAX_SNAP) return { to: Math.min(sourceDuration, b + PAD) };
    if (t - a <= MAX_SNAP) return { to: Math.min(a - PAD, (speech[i - 1]?.[1] ?? 0) + BREATH) };
  }
  return { to: null };
}

export async function reviewCut(input = {}) {
  const { items, total, baseDir, saved } = await loadTimelineLayout(input);
  const cacheBase = saved ? baseDir : null;
  const issues = [];
  const fixes = [];
  const missing = new Set();
  const spoken = [];
  const toOut = (it, srcT) => round(it.start + (srcT - it.a) / it.speed);
  const add = (severity, code, it, at, msg, fix) => {
    issues.push({ severity, code, clip: it.index + 1, at: round(at), src: path.basename(it.clip.src), msg, ...(fix ? { fix } : {}) });
  };

  for (const it of items) {
    const n = it.index + 1;
    if (it.dur < FLASH_SEC) add('error', 'FLASH_FRAME', it, it.start, `只有 ${round(it.dur)}s，观众会看成闪帧`);
    else if (it.dur < SHORT_SEC) add('info', 'SHORT_CLIP', it, it.start, `只有 ${round(it.dur)}s，确认是否有意为之`);

    if (!speechHeard(it.clip)) continue;
    const tr = readCachedTranscript(it.absSrc);
    if (!tr) missing.add(it.clip.src);
    const words = tr ? tr.segments.flatMap(s => s.words || []) : [];
    const inside = tr ? wordsIn(tr, it.a, it.b) : [];
    if (tr && !inside.length) continue; // transcribed and nothing is said here: ambience / B-roll
    const speech = await speechRangesOf(it, cacheBase);
    const jCut = Number(it.clip.audio?.jCutSec) > 0;
    const lCut = Number(it.clip.audio?.lCutSec) > 0;
    // Name the word near a cut point (whisper times are approximate, so search a small window).
    const wordNear = t => words.find(w => w.s - 0.15 < t && w.e + 0.15 > t)?.w;

    let keepFrom = it.a;
    let keepTo = it.b;
    for (const side of ['in', 'out']) {
      if ((side === 'in' && jCut) || (side === 'out' && lCut)) continue;
      const t = side === 'in' ? it.a : it.b;
      const hit = snapToSilence(speech, t, { side, sourceDuration: it.sourceDuration });
      const word = hit && (tr ? wordNear(t) : true);
      const at = side === 'in' ? it.start : it.end;
      if (word) {
        let fix = null;
        if (hit.to != null) {
          const to = hit.to;
          if (side === 'in' ? to < keepTo - 0.1 : to > keepFrom + 0.1) {
            fix = side === 'in' ? { op: 'set', clip: n, start: round(to) } : { op: 'set', clip: n, end: round(to) };
            fixes.push({ pos: at, order: side === 'in' ? 0 : 2, op: fix });
            if (side === 'in') keepFrom = to;
            else keepTo = to;
          }
        }
        const label = side === 'in' ? '入点' : '出点';
        add('error', 'CUT_IN_WORD', it, at, typeof word === 'string' ? `${label}切在「${word}」附近的发音中间` : `${label}切在说话声中间`, fix);
        continue;
      }
      // A real pause is a natural cut point even if whisper groups both sides into one sentence.
      const gapStart = speech.filter(([, b]) => b <= t).at(-1)?.[1] ?? 0;
      const gapEnd = speech.find(([a]) => a >= t)?.[0] ?? it.sourceDuration;
      const sent = tr && gapEnd - gapStart < NATURAL_PAUSE && containing(tr.segments, t, SENTENCE_EDGE, 'start', 'end');
      if (sent) {
        const to = side === 'in' ? Math.max(0, sent.start - PAD) : Math.min(it.sourceDuration, sent.end + PAD);
        add('warn', 'CUT_IN_SENTENCE', it, at, `${side === 'in' ? '入点' : '出点'}在句子中间：「${sent.text}」`, side === 'in' ? { op: 'set', clip: n, start: round(to) } : { op: 'set', clip: n, end: round(to) });
      }
    }

    // Long pauses inside the clip (dead air in talking-head footage), measured on the audio.
    // Only inside what the in/out fixes keep, so the batch never trims into a cut region.
    const ranges = speech.filter(([a, b]) => b > keepFrom && a < keepTo);
    for (let k = 1; k < ranges.length; k++) {
      const gapFrom = ranges[k - 1][1];
      const gapTo = ranges[k][0];
      if ((gapTo - gapFrom) / it.speed < PAUSE_SEC || gapFrom + PAUSE_KEEP <= keepFrom || gapTo - PAUSE_KEEP >= keepTo) continue;
      const cutFrom = toOut(it, gapFrom + PAUSE_KEEP);
      const cutTo = toOut(it, gapTo - PAUSE_KEEP);
      // Stay clear of dissolve overlaps at either end of the clip.
      if (cutFrom <= it.start + it.dissolve || cutTo >= it.end - (items[it.index + 1]?.dissolve || 0)) continue;
      const fix = { op: 'cut', start: cutFrom, end: cutTo };
      add('warn', 'LONG_PAUSE', it, cutFrom, `停顿 ${round(gapTo - gapFrom)}s`, fix);
      fixes.push({ pos: cutFrom, order: 1, op: fix });
    }

    // Sentences actually heard in this clip, for repeated-take detection.
    const lines = (tr ? tr.segments : [])
      .map(seg => ({ text: norm((seg.words || []).filter(w => w.e > keepFrom + EDGE && w.s < keepTo - EDGE).map(w => w.w).join('')), raw: seg.text }))
      .filter(l => l.text.length >= 6);
    if (lines.length) spoken.push({ it, lines });
  }

  // Same line kept twice (two takes), or the same footage used twice.
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const A = items[i];
      const B = items[j];
      if (A.absSrc === B.absSrc) {
        const overlap = Math.min(A.b, B.b) - Math.max(A.a, B.a);
        if (overlap > 0.5 * Math.min(A.b - A.a, B.b - B.a)) {
          add('warn', 'REPEATED_FOOTAGE', B, B.start, `与第 ${i + 1} 段使用了同一段素材（重叠 ${round(overlap)}s）`);
          continue;
        }
      }
      const sa = spoken.find(s => s.it === A);
      const sb = spoken.find(s => s.it === B);
      const same = sa && sb && sb.lines.find(lb => sa.lines.some(la => similarity(la.text, lb.text) >= 0.75));
      if (same) add('warn', 'REPEATED_LINE', B, B.start, `「${same.raw}」与第 ${i + 1} 段重复，可能保留了两条 take`);
    }
  }

  // Consecutive pieces of the same source with a small skip read as a jump cut.
  for (let i = 1; i < items.length; i++) {
    const P = items[i - 1];
    const C = items[i];
    if (P.absSrc === C.absSrc && !C.clip.transitionIn && C.a > P.b && C.a - P.b < 0.5) {
      add('info', 'JUMP_CUT', C, C.start, `与上一段同一素材只跳过 ${round(C.a - P.b)}s，画面会跳`);
    }
  }

  // Apply from the end of the timeline backwards so earlier positions and clip numbers stay valid.
  fixes.sort((x, y) => y.pos - x.pos || y.order - x.order);
  issues.sort((x, y) => x.at - y.at || x.clip - y.clip);
  const counts = { error: 0, warn: 0, info: 0 };
  for (const i of issues) counts[i.severity]++;
  const score = Math.max(0, 100 - Object.entries(counts).reduce((s, [k, v]) => s + PENALTY[k] * v, 0));

  return {
    mode: 'cut_review',
    score,
    duration: round(total),
    clipCount: items.length,
    counts,
    issues: issues.slice(0, 80),
    ...(issues.length > 80 ? { issuesTruncated: issues.length - 80 } : {}),
    suggestedOps: fixes.map(f => f.op),
    ...(missing.size ? {
      transcriptsMissing: [...missing],
      hint: '这些素材还没有转写：停顿和切进发音仍按音频检查，但断句、重复台词检查已跳过。先用 ob_inspect 转写再复查'
    } : {}),
    next: fixes.length ? '确认后用 ob_render({timelinePath, ops: suggestedOps}) 一次应用，可用 undo 撤销' : null
  };
}
