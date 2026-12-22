// Local whisper.cpp transcription with word timestamps, cached in <media dir>/.ob-cache/transcripts/.
// Optional: only runs when whisper-cli and OB_NANO_WHISPER_MODEL are present.
import fs from 'node:fs';
import path from 'node:path';
import { cacheDir, fileFingerprint, hashKey, readJsonCache, writeJsonCache } from './cache.js';
import { findWhisperModel, locateTools, runBinary, runFfmpeg } from './ffmpeg.js';
import { withTempDir } from './security.js';
import { detectSpeechRanges } from './subtitles.js';

const CACHE_VERSION = 2;
// Nudges the multilingual models towards Simplified Chinese without hurting other languages.
const DEFAULT_PROMPT = '以下是普通话的句子，使用简体中文。';
const SENTENCE_END = /[。！？!?….]$/u;
const PUNCT_ONLY = /^[\s\p{P}\p{S}]+$/u;
const CJK = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const MAX_SEGMENT_SEC = 12;
const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

function decodeComplete(bytes) {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return null;
  }
}

const sec = ms => Math.round(Number(ms)) / 1000;

// whisper.cpp writes token text byte-by-byte, so one CJK character can be split across tokens.
// Parsing as latin1 keeps every byte intact; words are re-assembled and decoded as UTF-8 here.
export function parseWhisperJson(buffer) {
  const raw = JSON.parse(Buffer.from(buffer).toString('latin1'));
  const language = raw?.result?.language || null;
  const words = [];
  let cur = null;
  const flush = () => {
    if (!cur) return;
    const text = (decodeComplete(Buffer.from(cur.bytes, 'latin1')) ?? Buffer.from(cur.bytes, 'latin1').toString('utf8')).trim();
    if (text) words.push({ s: sec(cur.from), e: sec(Math.max(cur.from, cur.to)), w: text, p: Math.round(cur.p * 100) / 100 });
    cur = null;
  };

  for (const seg of Array.isArray(raw?.transcription) ? raw.transcription : []) {
    const tokens = Array.isArray(seg.tokens) && seg.tokens.length
      ? seg.tokens
      : [{ text: seg.text, offsets: seg.offsets, p: 1 }];
    for (const tok of tokens) {
      const bytes = String(tok?.text ?? '');
      if (!bytes || /^\[_[A-Z]+/.test(bytes)) continue;
      const from = Number(tok.offsets?.from ?? seg.offsets?.from ?? 0);
      const to = Number(tok.offsets?.to ?? from);
      const p = Number.isFinite(tok.p) ? tok.p : 1;
      const text = decodeComplete(Buffer.from(bytes, 'latin1'));
      const curComplete = cur ? decodeComplete(Buffer.from(cur.bytes, 'latin1')) : '';
      const extend = () => {
        cur.bytes += bytes;
        cur.to = Math.max(cur.to, to);
        cur.p = Math.min(cur.p, p);
      };
      if (cur && curComplete == null) {
        extend(); // finish a character split across tokens
      } else if (cur && text != null && PUNCT_ONLY.test(text)) {
        extend(); // punctuation belongs to the previous word
      } else if (!cur || bytes.startsWith(' ') || text == null || CJK.test(text) || CJK.test(curComplete)) {
        flush();
        cur = { bytes, from, to, p };
      } else {
        extend(); // sub-word continuation such as "timest" + "amps"
      }
    }
    flush(); // never join words across whisper segments
  }
  flush();
  return { language, words };
}

// whisper's token times absorb leading/trailing silence into words; trim each word to the audible
// part using ffmpeg silence detection so pauses between words show up as real gaps.
export function snapWordsToSpeech(words, speech) {
  if (!Array.isArray(speech) || !speech.length) return words;
  return words.map(w => {
    const hits = speech.filter(([a, b]) => b > w.s && a < w.e);
    if (!hits.length) return w;
    const s = Math.max(w.s, hits[0][0]);
    const e = Math.min(w.e, hits.at(-1)[1]);
    return e - s >= 0.04 ? { ...w, s: Math.round(s * 1000) / 1000, e: Math.round(e * 1000) / 1000 } : w;
  });
}

// Group words into sentence-sized segments (split on sentence punctuation, long pauses or length).
export function wordsToSegments(words, { pauseSec = 0.6, maxSec = MAX_SEGMENT_SEC } = {}) {
  const segments = [];
  let cur = null;
  for (const w of words) {
    const gap = cur ? w.s - cur.end : 0;
    if (cur && (gap >= pauseSec || w.e - cur.start > maxSec)) {
      segments.push(cur);
      cur = null;
    }
    if (!cur) cur = { start: w.s, end: w.e, words: [] };
    cur.words.push(w);
    cur.end = Math.max(cur.end, w.e);
    if (SENTENCE_END.test(w.w)) {
      segments.push(cur);
      cur = null;
    }
  }
  if (cur) segments.push(cur);
  return segments.map(seg => ({
    start: seg.start,
    end: seg.end,
    text: joinWords(seg.words),
    words: seg.words
  }));
}

function joinWords(words) {
  let out = '';
  for (const w of words) {
    const needsSpace = out && !CJK.test(w.w) && !CJK.test(out.slice(-1)) && !PUNCT_ONLY.test(w.w[0]);
    out += (needsSpace ? ' ' : '') + w.w;
  }
  return out;
}

export function whisperSettings(env = process.env) {
  const { whisper } = locateTools();
  const model = findWhisperModel({ env }) || '';
  const language = (env.OB_NANO_WHISPER_LANG || 'auto').trim() || 'auto';
  const prompt = env.OB_NANO_WHISPER_PROMPT != null
    ? env.OB_NANO_WHISPER_PROMPT
    : (language === 'auto' || language === 'zh' ? DEFAULT_PROMPT : '');
  const ready = Boolean(whisper && model);
  return { ready, whisper, model, language, prompt };
}

function cachePrefix(absPath) {
  return `${path.basename(absPath).replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 40)}-`;
}

// Latest cached transcript of this exact file (any model), without running whisper.
export function readCachedTranscript(absPath) {
  let fp;
  try {
    fp = fileFingerprint(absPath);
  } catch {
    return null;
  }
  const dir = path.join(path.dirname(absPath), '.ob-cache', 'transcripts');
  let names;
  try {
    names = fs.readdirSync(dir).filter(n => n.startsWith(cachePrefix(absPath)) && n.endsWith('.json'));
  } catch {
    return null;
  }
  let best = null;
  for (const n of names) {
    const file = path.join(dir, n);
    const data = readJsonCache(file);
    if (data?.v !== CACHE_VERSION || data.file !== fp || !Array.isArray(data.segments)) continue;
    const mtime = fs.statSync(file).mtimeMs;
    if (!best || mtime > best.mtime) best = { data: { ...data, transcriptPath: file }, mtime };
  }
  return best?.data || null;
}

// Returns { text, language, segments, transcriptPath, cached } or null when ASR is not configured.
export async function transcribeMedia(absPath, { duration = 0 } = {}) {
  const cfg = whisperSettings();
  if (!cfg.ready) return null;
  const key = {
    kind: 'whisper', v: CACHE_VERSION, file: fileFingerprint(absPath),
    model: fileFingerprint(cfg.model), language: cfg.language, prompt: cfg.prompt
  };
  let cacheFile = null;
  try {
    cacheFile = path.join(cacheDir(path.dirname(absPath), 'transcripts'), `${cachePrefix(absPath)}${hashKey(key)}.json`);
  } catch {}
  const hit = cacheFile ? readJsonCache(cacheFile) : null;
  if (hit?.v === CACHE_VERSION && Array.isArray(hit.segments)) {
    return { ...hit, transcriptPath: cacheFile, cached: true };
  }

  const parsed = await withTempDir('asr', async dir => {
    const wav = path.join(dir, 'in.wav');
    await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-i', absPath, '-vn', '-ac', '1', '-ar', '16000', wav], {
      step: 'asr_wav', timeoutMs: 120_000
    });
    const outBase = path.join(dir, 'out');
    const args = ['-m', cfg.model, '-f', wav, '-l', cfg.language, '-ojf', '-of', outBase, '-np'];
    if (cfg.prompt) args.push('--prompt', cfg.prompt);
    const timeoutMs = Math.min(30 * 60_000, 60_000 + Math.ceil(Number(duration) || 0) * 2_000);
    await runBinary(cfg.whisper, args, { step: 'whisper', timeoutMs });
    const result = parseWhisperJson(fs.readFileSync(`${outBase}.json`));
    const speech = await detectSpeechRanges(wav, Number(duration) || result.words.at(-1)?.e || 0);
    return { ...result, words: snapWordsToSpeech(result.words, speech) };
  });

  const segments = wordsToSegments(parsed.words);
  const result = {
    v: CACHE_VERSION,
    file: key.file,
    language: parsed.language,
    text: segments.map(s => s.text).join(parsed.language === 'zh' || parsed.language === 'ja' ? '' : ' ').trim(),
    segments
  };
  if (cacheFile) {
    try { writeJsonCache(cacheFile, result); } catch { cacheFile = null; }
  }
  return { ...result, transcriptPath: cacheFile, cached: false };
}
