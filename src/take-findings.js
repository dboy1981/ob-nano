// What ob_inspect found in the takes of a cut and nobody has resolved yet. Shared by the cut review
// (ob_compile timelinePath) and the render receipt, so both give the same answer.
import path from 'node:path';
import { readTakeQc } from './cache.js';
import { checkLine, openCodes } from './inspect.js';
import { LAST_BREATH } from './sound.js';
import { isScriptedSilent } from './timeline-edit.js';
import { readCachedTranscript } from './transcribe.js';

const EDGE = 0.04;                 // tolerance before a cut counts as "inside" a word
const EDGE_SLACK = 0.2;
const HAN = /\p{sc=Han}/u;
const LINE_WRONG = 0.25;           // below this the clip says something else, not a misheard word
// Visual / performance review warnings that can be acknowledged after checking the contact sheet (never hard_fail or LINE_*).
const REVIEWABLE = new Set([
  'LOW_SHARPNESS','FOCUS_DRIFT','DETAIL_LOSS','DIRECTIONAL_BLUR','EDGE_HALO','BLOCK_EDGES',
  'IDENTITY_DRIFT', 'REF_DRIFT', 'SEAM_MISMATCH', 'FACE_MISMATCH',
  'LIP_STATIC', 'AV_OFFSET', 'GHOST_LIP', 'FLICKER', 'LETTERBOX', 'LOW_RES'
]);

export function speechHeard(clip) {
  const mode = clip.audio?.mode;
  return mode !== 'mute' && mode !== 'dub' && !isScriptedSilent(clip);
}

// Words of the transcript that fall within source range [a, b].
export function wordsIn(transcript, a, b) {
  const out = [];
  for (const seg of transcript.segments) {
    for (const w of seg.words || []) if (w.e > a + EDGE && w.s < b - EDGE) out.push(w);
  }
  return out;
}

// piece: { clip, absSrc, a, b, sourceDuration }. Line codes are left to scriptedLineFindings once a
// transcript exists, and do not matter where the take's own sound is not used.
export function takeFinding(piece, transcript) {
  const qc = readTakeQc(piece.absSrc);
  if (!qc) return null;
  if (qc.verdict === 'hard_fail') {
    const whole = piece.a < 0.1 && piece.b > piece.sourceDuration - 0.1;
    return { code: 'TAKE_REJECTED', severity: whole ? 'error' : 'warn', codes: qc.codes, whole };
  }
  const heard = speechHeard(piece.clip);
  // The cut may have answered the question already: a bad edge trimmed off, a frozen picture used as a moving still.
  const settled = {
    LOUD_AUDIO: !heard,
    DEAD_EDGE: qc.live && piece.a >= qc.live[0] - EDGE_SLACK && piece.b <= qc.live[1] + EDGE_SLACK,
    FROZEN_TAKE: Boolean(piece.clip.motion)
  };
  const reviewed = piece.clip.reviewed === true;
  const codes = openCodes(qc, piece.clip.audio?.mode).filter(c =>
    !settled[c] && !(reviewed && REVIEWABLE.has(c)) && !(c.startsWith('LINE_') && (transcript || !heard)));
  return codes.length ? { code: 'TAKE_FLAGGED', severity: codes.includes('LINE_UNHEARD') ? 'error' : 'warn', codes } : null;
}

export function takeFindingText({ code, codes, whole }) {
  return code === 'TAKE_REJECTED'
    ? `质检判为需重拍（${codes.join('、')}）${whole ? '' : '，请确认坏段已剪掉'}`
    : `质检提醒还没处理：${codes.join('、')}，请看联系表或听一遍`;
}

// The subtitle shows the script, so a wrong line would read fine and sound wrong.
// One result per take and line: a take split into pieces still says one line.
export function scriptedLineFindings(pieces) {
  const scripted = new Map();
  for (const { piece, transcript } of pieces) {
    const line = typeof piece.clip.dialogue === 'string' ? piece.clip.dialogue.trim() : '';
    if (!transcript || !line) continue;
    const key = `${piece.absSrc}\n${line}`;
    if (!scripted.has(key)) scripted.set(key, { piece, line, heard: '', words: [] });
    const words = wordsIn(transcript, piece.a, piece.b);
    const entry = scripted.get(key);
    entry.heard += ` ${words.map(w => w.w).join(' ')}`;
    // In seconds of the finished cut, where a gap can be found again.
    const at = t => piece.start + piece.map.out(Math.max(piece.a, Math.min(piece.b, t)));
    if (piece.map) entry.words.push(...words.map(w => ({ ...w, s: at(w.s), e: at(w.e) })));
  }
  const out = [];
  for (const { piece, line, heard, words } of scripted.values()) {
    if (heard.trim() && HAN.test(line) !== HAN.test(heard)) continue; // translated subtitle
    // Read twice: findRetakes looks for that with the pauses at hand.
    const { issue, lineMatch } = checkLine({ expectedLine: line }, { asr: { text: heard.trim(), segments: [{ words }] }, hasAudio: true, repeats: false });
    if (issue) out.push({ piece, code: issue.code, severity: issue.code === 'LINE_UNHEARD' || lineMatch < LINE_WRONG ? 'error' : 'warn', msg: issue.msg });
  }
  return out;
}

// Black or frozen heads and tails that ob_inspect found safe to cut off and the timeline still shows, except what a dub
// is still speaking over. items: clips in timeline order, as laid out for output; removed: seconds of the programme.
// ops has no edit for a locked clip, nor where one could pull a dub, a transition, sound effects or texts apart.
export function safeTrims(tl, items, keepOf = it => readTakeQc(it.absSrc)?.keep) {
  const round = t => Number(t.toFixed(3));
  return items.flatMap((it, i) => {
    const keep = keepOf(it);
    if (!keep) return [];
    const spoken = it.dub?.speech.length ? it.map.src(it.dub.speech.at(-1)[1] + LAST_BREATH - it.lead - it.tail) : 0;
    const from = Math.max(it.a, keep[0]);
    const to = Math.min(it.b, Math.max(keep[1], spoken));
    const head = from - it.a > EDGE_SLACK;
    const tail = it.b - to > EDGE_SLACK;
    if ((!head && !tail) || to - from < EDGE_SLACK) return [];
    const at = t => round(it.start + it.map.out(t));
    const length = it.map.out(to) - it.map.out(from);
    let ops = [{ op: 'set', clip: i + 1, ...(head && { start: round(from) }), ...(tail && { end: round(to) }) }];
    if (it.clip.locked || (it.dub && head)) ops = [];
    else if (tl.sfx?.length || tl.texts?.length || tl.overlays?.length || it.clip.overlays?.length) {
      // cut also moves what comes later, in the programme and on the clip.
      ops = (head && it.dissolve > 0) || (tail && items[i + 1]?.dissolve > 0) ? []
        : [...(tail ? [{ op: 'cut', start: at(to), end: round(it.end) }] : []), ...(head ? [{ op: 'cut', start: round(it.start), end: at(from) }] : [])];
    }
    return [{ clip: i + 1, trim: [head ? round(from) : it.a, tail ? round(to) : it.b], removed: it.end - it.start - length, ops }];
  });
}

// One sentence per take still waiting for a look, naming every clip that uses it.
export function unresolvedTakeWarnings(pieces) {
  const known = pieces.map(piece => ({ piece, transcript: speechHeard(piece.clip) ? readCachedTranscript(piece.absSrc) : null }));
  const takes = new Map();
  const entry = piece => {
    if (!takes.has(piece.absSrc)) takes.set(piece.absSrc, { clips: [], finding: null, lines: [] });
    return takes.get(piece.absSrc);
  };
  known.forEach(({ piece, transcript }, i) => {
    const finding = takeFinding(piece, transcript);
    const take = entry(piece);
    take.clips.push(i + 1);
    if (!finding) return;
    if (!take.finding) take.finding = { ...finding };
    else {
      take.finding.codes = [...new Set([...take.finding.codes, ...finding.codes])];
      take.finding.whole ||= finding.whole;
    }
  });
  for (const { piece, msg } of scriptedLineFindings(known)) entry(piece).lines.push(msg);
  const out = [];
  for (const [absSrc, { clips, finding, lines }] of takes) {
    const notes = [...(finding ? [takeFindingText(finding)] : []), ...lines];
    if (notes.length) out.push(`第 ${clips.join('、')} 段 ${path.basename(absSrc)}：${notes.join('；')}`);
  }
  return out;
}
