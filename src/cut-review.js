// ob_compile(timelinePath): deterministic review of an edit. Flags cuts inside words or sentences,
// flash frames, repeated takes and long pauses using cached transcripts, scores the cut, and
// suggests ob_render ops that can be applied as one batch.
import path from 'node:path';
import { cachedJson, fileFingerprint } from './cache.js';
import { cutOffDubs } from './sound.js';
import { detectSpeechRanges } from './subtitles.js';
import { scriptedLineFindings, speechHeard, takeFinding, takeFindingText, wordsIn } from './take-findings.js';
import { soundOf } from './han-sounds.js';
import { heardWords, repeatedSounds } from './script-match.js';
import { numberedScript, sentenceCuts } from './sentence-edit.js';
import { layScript, scriptReport } from './script-cut.js';
import { loadTimelineLayout, scriptVersion, spokenPieces } from './timeline-edit.js';
import { readCachedTranscript } from './transcribe.js';

const PAD = 0.05;            // breathing room kept around a word when snapping a cut
const EDGE = 0.04;           // tolerance before a cut counts as "inside" a word
const SENTENCE_EDGE = 0.15;
const PAUSE_SEC = 1.2;       // silence between words worth tightening
const PAUSE_KEEP = 0.25;     // silence kept on each side of a tightened pause
const FLASH_SEC = 0.35;
const SHORT_SEC = 0.8;
const PENALTY = { error: 12, warn: 4, info: 0 };
const SCORED_CLIPS = 12; // longer films are scored by the share of faulty clips, not by their number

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

function containing(list, t, edge, startKey, endKey) {
  return list.find(x => t > x[startKey] + edge && t < x[endKey] - edge) || null;
}

const MAX_SNAP = 1.5;
// Always fillers; weak ones only when said on their own between pauses.
const FILLERS = new Set(['嗯', '恩', '呃', '额', '唔', '呣', '嗯嗯', '恩恩', '呃呃', 'um', 'uh', 'umm', 'uhm', 'erm', 'hmm', 'mm']);
const WEAK_FILLERS = new Set(['啊', '那个', '这个', '就是', '然后', 'like', 'so']);
// Single characters that are stutters when doubled (others, like 谢谢 or 看看, are real words).
const STUTTER_CHARS = new Set([...'我你他她它这那就是在有要会能把对也都还但所因如']);
const NATURAL_PAUSE = 0.35;        // never move a cut further than this to reach silence

// Audio truth for cut points: whisper word times drift around pauses, ffmpeg silence detection doesn't.
async function speechRangesOf(it, cacheBase) {
  return cachedJson(cacheBase, 'analysis', { kind: 'speech', v: 1, file: fileFingerprint(it.absSrc), minSilence: 0.12 },
    () => detectSpeechRanges(it.absSrc, it.sourceDuration, { minSilence: 0.12 }));
}

const BREATH = 0.12;         // room kept before speech when a cut skips a fragment
const SENTENCE_END_RE = /[。！？!?；;…]+$/u;
const CLAUSE_END_RE = /[，,。！？!?；;、：:…]+$/u;
const RETAKE_GAP_SEC = 0.35;

function maxPrefixSimilarity(a, b) {
  const ca = [...a];
  const cb = [...b];
  if (ca.length < 2 || cb.length < 2) return 0;
  let best = 0;
  const minL = Math.max(2, ca.length - 1);
  const maxL = Math.min(cb.length, ca.length + 2);
  for (let len = minL; len <= maxL; len++) {
    const score = similarity(a, cb.slice(0, len).join(''));
    if (score > best) best = score;
  }
  return best;
}

function splitSegmentUnits(segments, keepFrom, keepTo) {
  const units = [];
  for (const seg of segments || []) {
    const ws = (seg.words || []).filter(w => w.e > keepFrom + EDGE && w.s < keepTo - EDGE && !FILLERS.has(norm(w.w)));
    let cur = [];
    for (let i = 0; i < ws.length; i++) {
      const w = ws[i];
      if (cur.length && w.s - cur.at(-1).e >= RETAKE_GAP_SEC) {
        units.push(cur);
        cur = [];
      }
      cur.push(w);
      if (SENTENCE_END_RE.test(w.w)) {
        units.push(cur);
        cur = [];
      }
    }
    if (cur.length) units.push(cur);
  }
  return units.map(ws => ({
    s: ws[0].s,
    e: ws.at(-1).e,
    words: ws,
    text: norm(ws.map(w => w.w).join('')),
    raw: ws.map(w => w.w).join('')
  }));
}

function retakeCutBounds(firstWords, nextStart, speech, prevWordEnd = -Infinity) {
  const firstStart = firstWords[0].s;
  const firstEnd = firstWords.at(-1).e;
  const snapped = nearestSpeechStart(speech, firstStart);
  const from = (snapped >= prevWordEnd - EDGE ? snapped : firstStart) - PAD;
  // When sound resumes after a pause, snap to the audio start; whisper's own word time may drift.
  const starts = speech.map(([a]) => a).filter(a => a > firstStart + 0.3 && a >= firstEnd - 0.15 && a <= nextStart + 0.8);
  const resume = starts.length
    ? starts.reduce((x, y) => (Math.abs(y - nextStart) < Math.abs(x - nextStart) ? y : x))
    : null;
  const to = resume != null ? resume - BREATH : Math.max(firstEnd, nextStart - 0.02);
  return { from, to };
}

// Find restarted sentences both across Whisper segments and when Whisper merges both attempts into one segment.
export function findRetakes(segments, { keepFrom = 0, keepTo = Infinity, speech = [] } = {}) {
  const units = splitSegmentUnits(segments, keepFrom, keepTo);
  const found = [];
  const flaggedUnits = new Set();

  // 1) Cross-unit retakes (across segments, sentence breaks, or >=0.35 s pauses).
  for (let k = 0; k + 1 < units.length; k++) {
    const A = units[k];
    const B = units[k + 1];
    const following = units.slice(k + 1).map(x => x.text).join('');
    if ([...A.text].length >= 4) {
      const head = [...following].slice(0, [...A.text].length + 2).join('');
      if (similarity(A.text, head) >= 0.6 || similarity(A.text, B.text) >= 0.75) {
        const { from, to } = retakeCutBounds(A.words, B.s, speech);
        if (to - from > 0.3) {
          found.push({ from, to, raw: A.raw });
          flaggedUnits.add(k);
          continue;
        }
      }
    }
    // Trailing false-start clause after a comma before the next unit restarts it.
    let clauseStart = -1;
    for (let i = A.words.length - 2; i >= 0; i--) {
      if (CLAUSE_END_RE.test(A.words[i].w)) {
        clauseStart = i + 1;
        break;
      }
    }
    if (clauseStart > 0 && clauseStart < A.words.length) {
      const tailWords = A.words.slice(clauseStart);
      const tailText = norm(tailWords.map(w => w.w).join(''));
      if ([...tailText].length >= 4 && maxPrefixSimilarity(tailText, following) >= 0.72) {
        const { from, to } = retakeCutBounds(tailWords, B.s, speech, A.words[clauseStart - 1].e);
        if (to - from > 0.3) {
          found.push({ from, to, raw: tailWords.map(w => w.w).join('') });
          flaggedUnits.add(k);
        }
      }
    }
  }

  // 2) Intra-unit merged retakes (Whisper merged false start + retake into one sentence with a comma or no pause).
  for (let k = 0; k < units.length; k++) {
    if (flaggedUnits.has(k)) continue;
    const ws = units[k].words;
    if (ws.length < 2) continue;
    const normWords = ws.map(w => norm(w.w));
    const followingText = units.slice(k + 1).map(x => x.text).join('');
    for (let a = 0; a < ws.length - 1; a++) {
      const atBoundary = a === 0 || CLAUSE_END_RE.test(ws[a - 1].w) || ws[a].s - ws[a - 1].e >= 0.2;
      let match = null;
      let textA = '';
      for (let b = a + 1; b < ws.length; b++) {
        textA += normWords[b - 1];
        const charsA = [...textA];
        if (charsA.length < 4) continue;
        const textRest = normWords.slice(b).join('') + followingText;
        const charsRest = [...textRest];
        if (charsRest.length < 4) break;
        const hasBreak = CLAUSE_END_RE.test(ws[b - 1].w) || ws[b].s - ws[b - 1].e >= 0.15;
        const sameOpening = charsA[0] === charsRest[0] && charsA[1] === charsRest[1];
        if (!atBoundary && !sameOpening) continue;
        const sim = maxPrefixSimilarity(textA, textRest);
        const minSim = hasBreak ? 0.72 : 0.75;
        if (sim >= minSim && (hasBreak || sameOpening)) {
          if (!match || sim > match.sim) {
            match = { b, sim, raw: ws.slice(a, b).map(w => w.w).join('') };
          }
          if (sim >= 0.95) break;
        }
      }
      if (match) {
        const falseWords = ws.slice(a, match.b);
        const prevEnd = a > 0 ? ws[a - 1].e : -Infinity;
        const { from, to } = retakeCutBounds(falseWords, ws[match.b].s, speech, prevEnd);
        if (to - from > 0.3) {
          found.push({ from, to, raw: match.raw });
          a = match.b - 1;
        }
      }
    }
  }

  // 3) The same sounds twice in a row, however the transcript spells them (他说的 / 她说得).
  const heard = heardWords([{ words: units.flatMap(u => u.words), speech }], soundOf);
  for (const [i, last] of repeatedSounds(heard)) {
    const first = heard.slice(i, last + 1);
    const { from, to } = retakeCutBounds(first, heard[last + 1].s, speech, heard[i - 1]?.e);
    if (to - from > 0.3 && !found.some(f => f.from < to && f.to > from)) found.push({ from, to, raw: first.map(x => x.text).join('') });
  }

  return found;
}

function nearestSpeechStart(speech, t) {
  let best = t;
  let dist = 0.5;
  for (const [a] of speech) {
    if (Math.abs(a - t) < dist) {
      best = a;
      dist = Math.abs(a - t);
    }
  }
  return best;
}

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

// Which read-through of each script line the cut would use, before anything is changed.
async function reviewScript(script, { items, total, baseDir, saved, rev }) {
  const pieces = spokenPieces(items, baseDir);
  const laid = await layScript(pieces, { script }, { baseDir, cacheBase: saved ? baseDir : null, version: scriptVersion(rev, pieces) });
  const { missing, extras, listen, ...report } = scriptReport(laid, pieces);
  return {
    mode: 'script_cut', rev, scriptRev: laid.scriptRev, ...report,
    removedSeconds: round(total - report.duration),
    missing, extras, ...(listen && { listen }),
    suggestedOps: [{ op: 'follow_script', script, scriptRev: laid.scriptRev }],
    next: [
      '每句默认用最后一遍完整的。用 ob_render({timelinePath, ops: suggestedOps}) 应用，可用 undo 撤销；要换某句加 takes:{"句号":第几遍}',
      extras.some(e => !e.kept) && 'extras 是稿子里没有的话，默认剪掉，想留下就加 keep:[n]',
      missing.length && 'missing 是没听到的稿子内容，请听原片确认是没念还是没听清'
    ].filter(Boolean).join('。')
  };
}

export async function reviewCut(input = {}) {
  const loaded = await loadTimelineLayout(input);
  if (input.script !== undefined) return reviewScript(input.script, loaded);
  const { tl, items, total, baseDir, saved, rev } = loaded;
  const cacheBase = saved ? baseDir : null;
  const issues = [];
  const fixes = [];
  const missing = new Set();
  const spoken = [];
  const toOut = (it, srcT) => round(it.start + it.map.out(srcT));
  const add = (severity, code, it, at, msg, fix) => {
    const issue = { severity, code, clip: it.index + 1, at: round(at), src: path.basename(it.clip.src), msg, ...(fix ? { fix } : {}) };
    issues.push(issue);
    return issue;
  };
  const pieces = [];

  for (const it of items) {
    const n = it.index + 1;
    if (it.dur < FLASH_SEC) add('error', 'FLASH_FRAME', it, it.start, `只有 ${round(it.dur)}s，观众会看成闪帧`);
    else if (it.dur < SHORT_SEC) add('info', 'SHORT_CLIP', it, it.start, `只有 ${round(it.dur)}s，确认是否有意为之`);

    // What ob_inspect already found in this take, so a flagged take cannot pass as a clean cut.
    const heardHere = it.hasAudio && speechHeard(it.clip);
    const cached = heardHere ? readCachedTranscript(it.absSrc) : null;
    const finding = takeFinding(it, cached);
    if (finding) add(finding.severity, finding.code, it, it.start, takeFindingText(finding));
    pieces.push({ piece: it, transcript: cached });

    if (!heardHere) continue;
    const tr = cached;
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
    // Pieces of one take edited back to back (pause/stutter/retake removed) are cut mid-flow on purpose.
    const continues = (P, C) => P && C && P.absSrc === C.absSrc && !C.clip.transitionIn && C.a > P.b - EDGE && C.a - P.b <= 3;
    const contPrev = continues(items[it.index - 1], it);
    const contNext = continues(it, items[it.index + 1]);
    for (const side of ['in', 'out']) {
      if ((side === 'in' && (jCut || contPrev)) || (side === 'out' && (lCut || contNext))) continue;
      const t = side === 'in' ? it.a : it.b;
      const hit = snapToSilence(speech, t, { side, sourceDuration: it.sourceDuration });
      const word = hit && (tr ? wordNear(t) : true);
      const at = side === 'in' ? it.start : it.end;
      if (word) {
        let fix = null;
        if (hit.to != null && (side === 'in' ? hit.to < keepTo - 0.1 : hit.to > keepFrom + 0.1)) {
          fix = side === 'in' ? { op: 'set', clip: n, start: round(hit.to) } : { op: 'set', clip: n, end: round(hit.to) };
          if (side === 'in') keepFrom = hit.to;
          else keepTo = hit.to;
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

    // Everything to take out inside the clip, in source seconds; merged into one safe plan below.
    const remove = [];
    const flag = (severity, code, from, to, msg) => {
      from = Math.max(from, it.a);
      to = Math.min(to, it.b);
      if (to - from < 0.05) return;
      const issue = add(severity, code, it, toOut(it, from), msg, { op: 'cut', start: toOut(it, from), end: toOut(it, to) });
      remove.push({ from, to, issue });
    };

    // Long pauses (dead air), measured on the audio.
    const ranges = speech.filter(([a, b]) => b > keepFrom && a < keepTo);
    for (let k = 1; k < ranges.length; k++) {
      const gapFrom = ranges[k - 1][1];
      const gapTo = ranges[k][0];
      if (it.map.out(gapTo) - it.map.out(gapFrom) < PAUSE_SEC) continue;
      flag('warn', 'LONG_PAUSE', gapFrom + PAUSE_KEEP, gapTo - PAUSE_KEEP, `停顿 ${round(gapTo - gapFrom)}s`);
    }

    // Fillers and stutters, from the transcript.
    const heard = inside.filter(w => w.s >= keepFrom - EDGE && w.e <= keepTo + EDGE);
    for (let k = 0; k < heard.length; k++) {
      const w = heard[k];
      const t = norm(w.w);
      const gapBefore = k ? w.s - heard[k - 1].e : Infinity;
      const gapAfter = heard[k + 1] ? heard[k + 1].s - w.e : Infinity;
      const isolated = gapBefore >= 0.2 && gapAfter >= 0.2;
      if (FILLERS.has(t) || (WEAK_FILLERS.has(t) && isolated)) {
        flag('warn', 'FILLER', w.s - 0.03, w.e + 0.03, `语气词「${w.w}」`);
        continue;
      }
      const next = heard[k + 1];
      const nt = next ? norm(next.w) : '';
      // "我 我" or "我，我觉得": the same short word again right away.
      const repeated = nt === t || (STUTTER_CHARS.has(t) && nt.startsWith(t) && (/\p{P}$/u.test(w.w) || gapAfter >= 0.1));
      if (next && t && repeated && gapAfter < 0.6 && ([...t].length > 1 || STUTTER_CHARS.has(t) || /^[a-z']+$/.test(t))) {
        flag('warn', 'STUTTER', w.s - 0.02, next.s - 0.02, `「${w.w}」说了两遍`);
      }
    }

    // A sentence restarted right away (across or within one Whisper segment): keep the last attempt.
    for (const retake of findRetakes(tr ? tr.segments : [], { keepFrom, keepTo, speech })) {
      flag('warn', 'RETAKE', retake.from, retake.to, `「${retake.raw}」随后重说了一遍，保留后一遍`);
    }

    // Merge overlapping removals. What would be left between two removals, or between a removal
    // and the clip edge, is dropped too when it is silent or too short to read (no silent flashes).
    const hasSpeech = (from, to) => speech.some(([a, b]) => Math.min(b, to) - Math.max(a, from) > 0.05);
    const negligible = (from, to) => to - from < FLASH_SEC || !hasSpeech(from, to);
    remove.sort((x, y) => x.from - y.from);
    const merged = [];
    for (const r of remove) {
      const from = Math.max(r.from, keepFrom);
      const to = Math.min(r.to, keepTo);
      if (to - from < 0.08) continue;
      const last = merged.at(-1);
      if (last && (from <= last.to + 0.15 || negligible(last.to, from))) last.to = Math.max(last.to, to);
      else merged.push({ from, to });
    }
    const cuts = [];
    for (const r of merged) {
      if (r.from <= keepFrom + 0.1 || negligible(keepFrom, r.from)) keepFrom = Math.max(keepFrom, r.to);
      else if (r.to >= keepTo - 0.1 || negligible(r.to, keepTo)) keepTo = Math.min(keepTo, r.from);
      else cuts.push(r);
    }
    if (keepTo - keepFrom < 0.3 && (merged.length || keepFrom !== it.a || keepTo !== it.b)) {
      add('warn', 'NOTHING_LEFT', it, it.start, '按建议修剪后这一段几乎不剩内容，考虑整段删除', { op: 'remove', clip: n });
      continue;
    }
    if (Math.abs(keepTo - it.b) > 1e-3) fixes.push({ pos: it.end, order: 2, op: { op: 'set', clip: n, end: round(keepTo) } });
    for (const r of cuts) {
      const cutFrom = toOut(it, r.from);
      const cutTo = toOut(it, r.to);
      // Stay clear of dissolve overlaps at either end of the clip.
      if (cutFrom <= it.start + it.dissolve || cutTo >= it.end - (items[it.index + 1]?.dissolve || 0)) continue;
      fixes.push({ pos: cutFrom, order: 1, op: { op: 'cut', start: cutFrom, end: cutTo } });
    }
    if (Math.abs(keepFrom - it.a) > 1e-3) fixes.push({ pos: it.start, order: 0, op: { op: 'set', clip: n, start: round(keepFrom) } });

    // Sentences actually heard in this clip, for repeated-take detection.
    const lines = (tr ? tr.segments : [])
      .map(seg => ({ text: norm((seg.words || []).filter(w => w.e > keepFrom + EDGE && w.s < keepTo - EDGE).map(w => w.w).join('')), raw: seg.text }))
      .filter(l => l.text.length >= 6);
    if (lines.length) spoken.push({ it, lines });
  }

  for (const f of scriptedLineFindings(pieces)) add(f.severity, f.code, f.piece, f.piece.start, f.msg);
  for (const { clip, seconds, op } of cutOffDubs(tl, items)) {
    const it = items[clip - 1];
    add('error', 'DUB_CUT', it, it.end, `配音比画面长，结尾会被切掉 ${seconds.toFixed(1)} 秒`, op);
    if (op) fixes.push({ pos: it.start, order: 0, op });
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
  const script = numberedScript(pieces);
  const maxSeconds = tl.output?.maxSeconds;
  const cuts = sentenceCuts(script, items, script.map(r => r.id));
  const speechCutSeconds = round(total - cuts.reduce((s, c) => s + c.end - c.start, 0));
  const limit = ['summary', 'compact'].includes(input.detail) ? Infinity : 80;
  const counts = { error: 0, warn: 0, info: 0 };
  for (const i of issues) counts[i.severity]++;
  const penalty = Object.entries(counts).reduce((s, [k, v]) => s + PENALTY[k] * v, 0);
  const score = Math.max(0, Math.round(100 - penalty * Math.min(1, SCORED_CLIPS / items.length)));

  return {
    mode: 'cut_review',
    score,
    duration: round(total),
    clipCount: items.length,
    counts,
    issues: issues.slice(0, limit),
    ...(issues.length > limit ? { issuesTruncated: issues.length - limit } : {}),
    suggestedOps: fixes.map(f => f.op),
    rev,
    ...(script.length && !missing.size ? { scriptRev: scriptVersion(rev, pieces), speechCutSeconds } : {}),
    ...(total > maxSeconds ? { needsChoice: true, maxSeconds } : {}),
    script: script.slice(0, limit),
    ...(script.length > limit ? { scriptTruncated: script.length - limit } : {}),
    ...(missing.size ? {
      transcriptsMissing: [...missing],
      hint: '这些素材还没有转写：停顿和切进发音仍按音频检查，但断句、重复台词检查已跳过。先用 ob_inspect 转写再复查'
    } : {}),
    next: fixes.length ? '确认后用 ob_render({timelinePath, ops: suggestedOps}) 一次应用，可用 undo 撤销' : null
  };
}
