// What ob_inspect found in the takes of a cut and nobody has resolved yet. Shared by the cut review
// (ob_compile timelinePath) and the render receipt, so both give the same answer.
import path from 'node:path';
import { readTakeQc } from './cache.js';
import { checkLine, REVIEW_CODES } from './inspect.js';
import { isScriptedSilent } from './timeline-edit.js';
import { readCachedTranscript } from './transcribe.js';

const EDGE = 0.04;                 // tolerance before a cut counts as "inside" a word
const HAN = /\p{sc=Han}/u;
const LINE_WRONG = 0.25;           // below this the clip says something else, not a misheard word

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
  const codes = qc.codes.filter(c => REVIEW_CODES.has(c) && !(c.startsWith('LINE_') && (transcript || !heard)) && !(c === 'LOUD_AUDIO' && !heard));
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
    if (!scripted.has(key)) scripted.set(key, { piece, line, heard: '' });
    scripted.get(key).heard += ` ${wordsIn(transcript, piece.a, piece.b).map(w => w.w).join(' ')}`;
  }
  const out = [];
  for (const { piece, line, heard } of scripted.values()) {
    if (heard.trim() && HAN.test(line) !== HAN.test(heard)) continue; // translated subtitle
    const { issue, lineMatch } = checkLine({ expectedLine: line }, { asr: { text: heard.trim() }, hasAudio: true });
    if (issue) out.push({ piece, code: issue.code, severity: issue.code === 'LINE_UNHEARD' || lineMatch < LINE_WRONG ? 'error' : 'warn', msg: issue.msg });
  }
  return out;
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
