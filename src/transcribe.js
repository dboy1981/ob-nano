// Local whisper.cpp transcription with word timestamps, cached in <media dir>/.ob-cache/transcripts/.
// Optional: only runs when whisper-cli and OB_NANO_WHISPER_MODEL are present.
import fs from 'node:fs';
import path from 'node:path';
import { cacheDir, fileFingerprint, hashKey, readJsonCache, writeJsonCache } from './cache.js';
import { throwIfCancelled } from './cancel.js';
import { findWhisperModel, locateTools, runBinary, runFfmpeg } from './ffmpeg.js';
import { withTempDir } from './security.js';
import { lineLimit } from './subtitle-align.js';
import { detectSpeechRanges } from './subtitles.js';

const CACHE_VERSION = 3;
// Nudges the multilingual models towards Simplified Chinese without hurting other languages.
const DEFAULT_PROMPT = '以下是普通话的句子，使用简体中文。';
const SENTENCE_END = /[。！？!?….]$/u;
const CLAUSE_END = /[，,、；;：:]$/u;
const PUNCT_ONLY = /^[\s\p{P}\p{S}]+$/u;
const CJK = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const MAX_SEGMENT_SEC = 12;
const DTW_MODELS = /^ggml-(tiny|base|small|medium|large)(?:-(v[123]))?(-turbo)?(\.en)?(?:-q\d\w*)?\.bin$/i;
const DTW_LAG = 0.1; // the measured moment lies about this far inside the word
const FIRST_WORD_SEC = 1.2;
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
  let group = 0;
  const flush = () => {
    if (!cur) return;
    const text = (decodeComplete(Buffer.from(cur.bytes, 'latin1')) ?? Buffer.from(cur.bytes, 'latin1').toString('utf8')).trim();
    if (text) words.push({ s: sec(cur.from), e: sec(Math.max(cur.from, cur.to)), w: text, p: Math.round(cur.p * 100) / 100, g: group, ...(cur.d != null && { d: cur.d }) });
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
      const d = Number.isFinite(tok.t_dtw) && tok.t_dtw >= 0 ? tok.t_dtw / 100 : null;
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
        cur = { bytes, from, to, p, d };
      } else {
        extend(); // sub-word continuation such as "timest" + "amps"
      }
    }
    flush(); // never join words across whisper segments
    group++;
  }
  flush();
  return { language, words };
}

// Name whisper.cpp uses for the alignment heads of a model file, or null when it has none for it.
export function dtwPreset(modelPath) {
  const [, size, version, turbo, english] = DTW_MODELS.exec(path.basename(modelPath || '')) ?? [];
  if (!size || (size.toLowerCase() === 'large') !== Boolean(version)) return null;
  return [size, version, turbo && 'turbo', english && 'en'].filter(Boolean).join('.').toLowerCase();
}

const lettersIn = w => (w.w.match(/[\p{L}\p{N}]/gu) || []).length || 1;

// Word times from whisper's own attention (-dtw). Its usual times are spread evenly over a segment and can be off by
// seconds, above all with music under the voice; these stay within about a tenth of one. Only the last word before a
// pause is measured too late, anywhere up to the next sentence: it follows the others at their pace instead.
// speech: [[start, end]] where the pauses are audible. Returns null without such times.
export function dtwWords(words, speech = []) {
  if (!words.length || words.filter(w => w.d != null).length < words.length * 0.9) return null;
  const starts = [];
  for (const [i, w] of words.entries()) starts.push(Math.max(starts[i - 1] ?? 0, (w.d ?? w.s) - DTW_LAG));
  const opens = i => i === 0 || words[i - 1].g !== words[i].g || SENTENCE_END.test(words[i - 1].w);
  const paces = words.slice(1).flatMap((_, i) => (opens(i + 1) || starts[i + 1] - starts[i] > 1 ? [] : [(starts[i + 1] - starts[i]) / lettersIn(words[i])]))
    .filter(pace => pace > 0).sort((a, b) => a - b);
  const pace = paces[Math.floor(paces.length / 2)] ?? (CJK.test(words[0].w) ? 0.22 : 0.07);
  const out = [];
  words.forEach(({ d: _d, ...w }, i) => {
    const prev = out[i - 1];
    const next = starts[i + 1] ?? Infinity;
    let s = Math.max(starts[i], prev?.s ?? 0);
    const closes = i === words.length - 1 || opens(i + 1) || CLAUSE_END.test(w.w);
    const leads = opens(i) || CLAUSE_END.test(prev.w);
    // Measured on the word behind it, the first word after a pause may even lie one stretch of sound too late.
    const block = speech.find(([a, b]) => a <= s && (b > s || (leads && next - s < 0.12)) && s - a < FIRST_WORD_SEC && a >= (prev?.e ?? 0) - 0.05);
    if (block && (leads || !closes)) {
      s = block[0]; // nobody spoke before it in this stretch, so the stretch begins with it
    } else if (leads) {
      if (next - s < 0.12) s = Math.max(prev?.e ?? 0, next - lettersIn(w) * pace);
    } else if (closes || next - s < 0.12) {
      const due = prev.s + lettersIn(prev) * pace;
      if (s - prev.s > Math.max(0.35, lettersIn(prev) * pace * 1.8)) s = due;
    }
    const length = lettersIn(w) * pace * (closes || next - s > 0.8 ? 1.3 : 2.5);
    let e = Math.max(s + 0.04, Math.min(next, s + length));
    const hits = speech.filter(([a, b]) => b > s + 0.02 && a < e - 0.02);
    if (hits.length) {
      s = Math.max(s, hits[0][0]);
      e = Math.min(e, hits.at(-1)[1]);
    } else if (leads) {
      const [from, to] = speech.find(([a]) => a >= e - 0.02 && a < next + 0.3) ?? [s, e];
      e = Math.min(to, from + e - s);
      s = from;
    } else {
      // Past the end of what is audible: it was the last thing said there.
      const to = speech.findLast(([, b]) => b <= s + 0.02)?.[1];
      if (to != null && to > prev.s) {
        s = Math.max(prev.s, Math.min(prev.e, to - 0.05));
        prev.e = Math.max(prev.s, Math.min(prev.e, s));
        e = Math.max(s, to);
      }
    }
    out.push({ ...w, s, e });
  });
  return out.map(w => ({ ...w, s: sec(w.s * 1000), e: sec(Math.max(w.e, w.s + 0.04) * 1000) }));
}

// whisper's token times absorb leading/trailing silence into words; trim each word to the audible
// part using ffmpeg silence detection so pauses between words show up as real gaps.
export function snapWordsToSpeech(words, speech) {
  if (!Array.isArray(speech) || !speech.length) return words;
  return words.map((w, i) => {
    const hits = speech.filter(([a, b]) => b > w.s && a < w.e);
    const nextStart = words[i + 1]?.s ?? Infinity;
    // Timed inside silence, or squeezed to a few ms with a gap before the next word: if speech
    // resumes before that next word, this word was really said there (whisper drifted early).
    const squeezed = w.e - w.s < 0.08 && nextStart - w.e >= 0.4;
    if (!hits.length || squeezed) {
      const resume = speech.find(([a]) => a >= w.e - 0.02 && a < nextStart);
      if (!resume) return w;
      const s = resume[0];
      const e = Math.min(resume[1], nextStart, s + Math.max(0.2, w.e - w.s));
      return { ...w, s: Math.round(s * 1000) / 1000, e: Math.round(e * 1000) / 1000 };
    }
    const s = Math.max(w.s, hits[0][0]);
    const e = Math.min(w.e, hits.at(-1)[1]);
    return e - s >= 0.04 ? { ...w, s: Math.round(s * 1000) / 1000, e: Math.round(e * 1000) / 1000 } : w;
  });
}

// whisper sometimes lets a whole segment drift into a pause (words timed inside silence while the
// real speech comes later). When much of a segment's word time is silent, stretch its words onto
// the speech inside the segment, keeping their relative order and proportions.
export function remapDriftedSegments(words, speech) {
  if (!Array.isArray(speech) || !speech.length) return words;
  const out = [];
  // A sentence (ending punctuation or a whisper segment boundary) is the unit that drifts together.
  const breakAfter = k => k + 1 >= words.length || words[k + 1].g !== words[k].g || SENTENCE_END.test(words[k].w);
  for (let i = 0; i < words.length;) {
    let j = i;
    while (!breakAfter(j)) j++;
    j++;
    const group = words.slice(i, j);
    i = j;
    const S = group[0].s;
    const E = Math.max(...group.map(w => w.e));
    const ranges = speech.map(([a, b]) => [Math.max(a, S), Math.min(b, E)]).filter(([a, b]) => b - a > 0.02);
    const speechLen = ranges.reduce((n, [a, b]) => n + b - a, 0);
    const voiced = w => ranges.reduce((n, [a, b]) => n + Math.max(0, Math.min(b, w.e) - Math.max(a, w.s)), 0);
    const silentWordTime = group.reduce((n, w) => n + (w.e - w.s) - voiced(w), 0);
    if (E - S < 0.5 || speechLen < 0.2 || silentWordTime < 0.25 * (E - S)) {
      out.push(...group);
      continue;
    }
    const map = t => {
      let pos = ((t - S) / (E - S)) * speechLen;
      for (const [a, b] of ranges) {
        if (pos <= b - a) return a + pos;
        pos -= b - a;
      }
      return ranges.at(-1)[1];
    };
    for (const w of group) out.push({ ...w, s: Math.round(map(w.s) * 1000) / 1000, e: Math.round(map(w.e) * 1000) / 1000 });
  }
  return out;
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

const TRAILING_SOFT_PUNCT = /[，,、；;：:。.]+$/u;

// Subtitle cues for the part of a source heard in a clip: words in source range [from, to] are
// placed at offset + (t - from) / speed and grouped by sentence, clause, pause and line length.
export function transcriptCues(words, { from = 0, to = Infinity, speed = 1, map = null, offset = 0, maxChars = 16, minDur = 0.6, pauseSec = 0.5 } = {}) {
  const inside = words.filter(w => w.e > from + 0.02 && w.s < to - 0.02);
  // map: source seconds -> clip seconds (speed ramps); otherwise a constant speed.
  const place = t => { const c = Math.min(to, Math.max(from, t)); return offset + (map ? map(c) : (c - from) / speed); };
  const limit = lineLimit(joinWords(inside), maxChars);
  const cues = [];
  let cur = [];
  const len = list => [...joinWords(list)].length;
  const flush = () => {
    if (!cur.length) return;
    const text = joinWords(cur).replace(TRAILING_SOFT_PUNCT, '').replace(/(?<=\p{Script=Han})[,](?=\p{Script=Han})/gu, '，').trim();
    if (text) cues.push({ start: place(cur[0].s), end: place(cur.at(-1).e), text });
    cur = [];
  };
  for (const w of inside) {
    const prev = cur.at(-1);
    if (prev && (w.s - prev.e >= pauseSec || len([...cur, w]) > limit)) flush();
    cur.push(w);
    if (SENTENCE_END.test(w.w) || (CLAUSE_END.test(w.w) && len(cur) >= 4)) flush();
  }
  flush();
  // Give short cues time to be read, without overlapping the next one.
  for (let i = 0; i < cues.length; i++) {
    const limit = cues[i + 1]?.start ?? place(to);
    if (cues[i].end - cues[i].start < minDur) cues[i].end = Math.min(limit, cues[i].start + minDur);
    cues[i].start = Number(cues[i].start.toFixed(3));
    cues[i].end = Number(Math.max(cues[i].start + 0.1, cues[i].end).toFixed(3));
  }
  return cues;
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

// Whisper writes sounds as "(Bell)", "[Music]", "*sighs*" or "♪". Text made only of these is not speech.
export function isSoundTag(text) {
  const rest = String(text ?? '').normalize('NFKC').replace(/\([^()]*\)|\[[^[\]]*\]|【[^【】]*】|\*[^*]+\*/gu, '');
  return !/[\p{L}\p{N}([【]/u.test(rest);
}

const OPEN_TAG = /^\s*[([【*（［]/u;
const MAX_TAG_PARTS = 4;

// Drop segments that only name a sound. A pause can split one tag over neighbouring segments
// ("(soft" + "music)"), so an opening bracket is also tried together with what follows.
export function dropSoundTags(segments) {
  const out = [];
  for (let i = 0; i < segments.length; i++) {
    let text = '';
    let end = -1;
    const parts = OPEN_TAG.test(segments[i].text) ? MAX_TAG_PARTS : 1;
    for (let j = i; j < Math.min(segments.length, i + parts) && end < 0; j++) {
      text += ` ${segments[j].text}`;
      if (isSoundTag(text)) end = j;
    }
    if (end < 0) out.push(segments[i]);
    else i = end;
  }
  return out;
}

const joinSegments = (segments, language) =>
  segments.map(s => s.text).join(language === 'zh' || language === 'ja' ? '' : ' ').trim();

// The cache keeps what whisper wrote; every reader gets speech only, also from older caches.
function speechOnly(data) {
  const segments = dropSoundTags(data.segments);
  return segments.length === data.segments.length ? data : { ...data, segments, text: joinSegments(segments, data.language) };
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
  return best ? speechOnly(best.data) : null;
}

// On Windows whisper-cli looks for the model in the code page of the system and then opens the same name as UTF-8, so only
// plain ASCII works. Seen from the temporary folder the user name usually drops out of the path; else the model gets a
// plain name there, as a hard link where that is possible.
export function plainModelPath(dir, model) {
  const isPlain = p => /^[\x20-\x7e]+$/.test(p);
  if (isPlain(model)) return model;
  const relative = path.relative(fs.realpathSync.native(dir), fs.realpathSync.native(model));
  if (isPlain(relative)) return relative;
  const link = path.join(dir, 'model.bin');
  try {
    fs.linkSync(model, link);
  } catch {
    fs.copyFileSync(model, link);
  }
  return 'model.bin';
}

// One argument per line; written right before the run that reads it.
const argsFile = (dir, list) => () => {
  fs.writeFileSync(path.join(dir, 'args.txt'), list.map(a => `${String(a).replace(/[\r\n]+/g, ' ')}\n`).join(''), 'utf8');
  return ['@args.txt'];
};

// Returns { text, language, segments, transcriptPath, cached } or null when ASR is not configured.
export async function transcribeMedia(absPath, { duration = 0, platform = process.platform } = {}) {
  const cfg = whisperSettings();
  if (!cfg.ready) return null;
  const dtw = dtwPreset(cfg.model);
  const key = {
    kind: 'whisper', v: CACHE_VERSION, file: fileFingerprint(absPath),
    model: fileFingerprint(cfg.model), language: cfg.language, prompt: cfg.prompt, ...(dtw && { dtw })
  };
  let cacheFile = null;
  try {
    cacheFile = path.join(cacheDir(path.dirname(absPath), 'transcripts'), `${cachePrefix(absPath)}${hashKey(key)}.json`);
  } catch {}
  const hit = cacheFile ? readJsonCache(cacheFile) : null;
  if (hit?.v === CACHE_VERSION && Array.isArray(hit.segments)) {
    return { ...speechOnly(hit), transcriptPath: cacheFile, cached: true };
  }

  const parsed = await withTempDir('asr', async dir => {
    const wav = path.join(dir, 'in.wav');
    await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-i', absPath, '-vn', '-ac', '1', '-ar', '16000', wav], {
      step: 'asr_wav', timeoutMs: 120_000
    });
    const json = path.join(dir, 'out.json');
    // Runs inside the temporary folder with plain file names: whisper-cli on Windows cannot open other ones reliably.
    const model = path.resolve(cfg.model);
    const args = ['-m', platform === 'win32' ? plainModelPath(dir, model) : model, '-f', 'in.wav', '-l', cfg.language, '-ojf', '-of', 'out', '-np'];
    if (cfg.prompt) args.push('--prompt', cfg.prompt);
    const timeoutMs = Math.min(30 * 60_000, 60_000 + Math.ceil(Number(duration) || 0) * 2_000);
    // Exact word times need a recent whisper.cpp, and flash attention off where that is the default. An older one
    // stops at the unknown option, some with exit code 0, and then runs again without.
    const options = dtw ? [['-dtw', dtw, '-nfa'], ['-dtw', dtw], []] : [[]];
    const variants = options.map(extra => [...args, ...extra]);
    // Windows hands over arguments in the code page of the system and whisper-cli reads them as UTF-8, which garbles the
    // prompt. A file of arguments (since v1.7) stays UTF-8.
    if (platform === 'win32') variants.unshift(...variants.map(list => argsFile(dir, list)));
    for (const [i, variant] of variants.entries()) {
      const last = i === variants.length - 1;
      try {
        await runBinary(path.resolve(cfg.whisper), typeof variant === 'function' ? variant() : variant, { step: 'whisper', timeoutMs, cwd: dir });
      } catch (err) {
        throwIfCancelled();
        if (last || err.details?.timeoutMs) throw err;
        fs.rmSync(json, { force: true });
      }
      if (fs.existsSync(json)) break;
    }
    const result = parseWhisperJson(fs.readFileSync(json));
    const speech = await detectSpeechRanges(wav, Number(duration) || result.words.at(-1)?.e || 0);
    const words = (dtwWords(result.words, speech) ?? snapWordsToSpeech(remapDriftedSegments(result.words, speech), speech)).map(({ g: _g, d: _d, ...w }) => w);
    return { ...result, words };
  });

  const segments = wordsToSegments(parsed.words);
  const result = {
    v: CACHE_VERSION,
    file: key.file,
    language: parsed.language,
    text: joinSegments(segments, parsed.language),
    segments
  };
  if (cacheFile) {
    try { writeJsonCache(cacheFile, result); } catch { cacheFile = null; }
  }
  return { ...speechOnly(result), transcriptPath: cacheFile, cached: false };
}
