// Lay a written script over the recordings of a timeline. Shared by the review (ob_compile script) and the edit that
// carries it out (ob_render op follow_script), so both see the same cut.
import path from 'node:path';
import { cachedJson, fileFingerprint, hashKey } from './cache.js';
import { soundOf } from './han-sounds.js';
import { planScriptCut, readScript, scriptPieces } from './script-match.js';
import { need, NanoError, readTextFile, resolveSafePath } from './security.js';
import { detectSpeechRanges } from './subtitles.js';

const MAX_SCRIPT_CHARS = 60_000;

// script: the text itself, or a .txt / .md file.
export function scriptText(script, baseDir) {
  need(typeof script === 'string' && script.trim(), 'script 须为提词稿文字，或 .txt / .md 文件路径');
  const isFile = !/[\r\n]/.test(script.trim()) && /\.(txt|md)$/i.test(script.trim());
  const text = isFile ? readTextFile(resolveSafePath(script.trim(), { cwd: baseDir, mustExist: true })) : script;
  need(text.length <= MAX_SCRIPT_CHARS, `提词稿超过 ${MAX_SCRIPT_CHARS} 字，请分段处理`);
  need(readScript(text, soundOf).lines.length, '提词稿里没有可朗读的文字');
  return text;
}

// pieces: [{ piece, transcript, absSrc }] in timeline order; transcript null = nobody speaks in that clip.
export async function layScript(pieces, op, { baseDir, cacheBase = null, version }) {
  const text = scriptText(op.script, baseDir);
  const { takes = {}, keep = [], maxPause = 0.7 } = op;
  need(takes && typeof takes === 'object' && !Array.isArray(takes) && Object.values(takes).every(n => Number.isInteger(n) && n > 0), 'takes 须为 {句号: 第几遍}');
  need(Array.isArray(keep) && keep.every(n => Number.isInteger(n) && n > 0), 'keep 须为稿外话的编号数组');
  need(Number.isFinite(maxPause) && maxPause >= 0.25 && maxPause <= 10, 'maxPause 须为 0.25–10 秒');
  const clips = await Promise.all(pieces.map(async ({ piece: it, transcript, absSrc }) => {
    if (!transcript) return { words: [] };
    const ranges = await cachedJson(cacheBase, 'analysis', { kind: 'speech', v: 1, file: fileFingerprint(absSrc), minSilence: 0.12 },
      () => detectSpeechRanges(absSrc, it.sourceDuration, { minSilence: 0.12 }));
    return {
      words: transcript.segments.flatMap(s => s.words || []).filter(w => (w.s + w.e) / 2 > it.a && (w.s + w.e) / 2 < it.b),
      speech: ranges.map(([a, b]) => [Math.max(a, it.a), Math.min(b, it.b)]).filter(([a, b]) => b - a > 0.02)
    };
  }));
  let plan;
  try {
    plan = planScriptCut(text, clips, { soundOf, takes, keep });
  } catch (err) {
    throw new NanoError('INVALID', err.message);
  }
  const cut = scriptPieces(plan, { maxPause }).map(p => {
    const it = pieces[p.clip].piece;
    return { ...p, start: Math.max(it.a, p.start), end: Math.min(it.b, p.end) };
  }).filter(p => p.end - p.start > 0.1);
  need(cut.length, '录音和提词稿对不上，没有找到任何一句；请确认稿子和素材是同一条');
  return { plan, cut, scriptRev: hashKey([version, text]) };
}

const seconds = n => Number(n.toFixed(3));

// Rows for the reply: clip counts from 1, start and end are seconds of the recording.
export function scriptReport({ plan, cut }, pieces) {
  const row = ({ clip, ...x }) => (clip === undefined ? x : { ...x, clip: clip + 1, src: path.basename(pieces[clip].absSrc) });
  const length = cut.reduce((sum, p) => sum + pieces[p.clip].piece.map.out(p.end) - pieces[p.clip].piece.map.out(p.start), 0);
  let at = 0;
  const listen = [];
  for (const p of cut) {
    if (p.tight) listen.push(seconds(at));
    at += pieces[p.clip].piece.map.out(p.end) - pieces[p.clip].piece.map.out(p.start);
  }
  return {
    duration: seconds(length),
    pieces: cut.length,
    script: plan.lines.map(({ line, ...x }) => ({ id: line, ...row(x) })),
    missing: plan.lines.filter(l => l.missing).map(l => ({ line: l.line, missing: l.missing })),
    extras: plan.adlibs.map(row),
    ...(listen.length && { listen })
  };
}
