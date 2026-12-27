// Deterministic FFmpeg VAD dialogue alignment, edge-punctuation-safe line wrapping, and SRT / ASS generation.
import { detectSubtitleFont, runFfmpeg } from './ffmpeg.js';

const NO_LINE_START = new Set([...'，。！？；：、）》」』】”’〉〕…—,.!?;:)]}']);
const NO_LINE_END = new Set([...'（《「『【“‘〈〔([{']);
const BREAK_AFTER = new Set([...'。！？；，、：…—.!?;,:']);
const isAsciiWord = ch => ch != null && /[A-Za-z0-9]/.test(ch);
const isSpace = ch => ch != null && /\s/.test(ch);
const visibleCount = arr => arr.filter(ch => !NO_LINE_START.has(ch) && !NO_LINE_END.has(ch) && !isSpace(ch)).length;

export function splitDialogueClauses(text, maxChars = 16) {
  const clean = String(text || '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  // Keep sentence-ending punctuation (including paired ellipsis "……" and closing quotes) attached to its own clause.
  const rawSentences = clean.split(/(?<=[。！？!?；;…][”’"'」』）)】》]*)(?![。！？!?；;…—”’"'」』）)】》])/u).map(s => s.trim()).filter(Boolean);
  const clauses = [];
  for (const sent of rawSentences) {
    if ([...sent].length <= maxChars) {
      clauses.push(sent);
      continue;
    }
    const subParts = sent.split(/(?<=[，,、：:])(?<!\d[,:])(?![，,、：:”’"'」』）)】》])/u).map(s => s.trim()).filter(Boolean);
    let buf = '';
    for (const part of subParts) {
      if (!buf) {
        buf = part;
      } else if ([...(buf + part)].length <= maxChars) {
        buf += part;
      } else {
        clauses.push(buf);
        buf = part;
      }
    }
    if (buf) clauses.push(buf);
  }
  return clauses.filter(c => c.replace(/[，。！？；：、…—,.!?;:"'“”‘’「」『』（）()【】《》\s]/g, '').length > 0);
}

function fitsOneLine(chars, start, limit) {
  const rem = chars.length - start;
  if (rem <= limit) return true;
  return rem <= limit + 2 && chars.slice(start + limit).every(ch => NO_LINE_START.has(ch));
}

function adjustCut(chars, start, cut, limit) {
  let end = Math.max(start + 1, Math.min(chars.length, cut));
  // Keep ASCII words / numbers intact when a boundary lies nearby.
  if (end < chars.length && isAsciiWord(chars[end - 1]) && isAsciiWord(chars[end])) {
    let left = end;
    while (left > start && isAsciiWord(chars[left - 1])) left--;
    let right = end;
    while (right < chars.length && isAsciiWord(chars[right])) right++;
    const canLeft = left - start >= 2 && visibleCount(chars.slice(left)) >= 2;
    const canRight = right - start <= limit && (right === chars.length || visibleCount(chars.slice(right)) >= 2);
    if (canLeft && canRight) {
      end = (end - left) <= (right - end) ? left : right;
    } else if (canRight) {
      end = right;
    } else if (canLeft) {
      end = left;
    }
  }
  // Avoid orphan leading punctuation on next line (allow up to +2 hanging punctuation).
  while (end < chars.length && NO_LINE_START.has(chars[end]) && end - start < limit + 2) end++;
  // Avoid opening bracket/quote dangling at end of current line.
  while (end - start > 2 && NO_LINE_END.has(chars[end - 1])) end--;
  // Avoid leaving a single-character orphan tail on the next line.
  if (end < chars.length && visibleCount(chars.slice(end)) <= 1) {
    let pulled = end;
    while (pulled - start > 2 && visibleCount(chars.slice(pulled)) < 2) pulled--;
    while (pulled - start > 2 && NO_LINE_END.has(chars[pulled - 1])) pulled--;
    if (pulled > start && !NO_LINE_START.has(chars[pulled]) && visibleCount(chars.slice(pulled)) >= 2) {
      end = pulled;
    }
  }
  return Math.max(start + 1, end);
}

function pickNaturalCut(chars, start, ideal, limit, remLines) {
  const rem = chars.length - start;
  const minLen = Math.max(2, Math.floor(limit * 0.35), rem - (remLines - 1) * limit);
  const maxLen = Math.min(rem - 1, limit + 2);
  let best = null;
  let bestDist = Infinity;
  for (let len = minLen; len <= maxLen; len++) {
    const cut = start + len;
    if (len > limit && !chars.slice(start + limit, cut).every(ch => NO_LINE_START.has(ch))) break;
    const isBreak = BREAK_AFTER.has(chars[cut - 1]) || isSpace(chars[cut - 1]) || isSpace(chars[cut]);
    if (!isBreak) continue;
    let nextStart = cut;
    while (nextStart < chars.length && NO_LINE_START.has(chars[nextStart]) && nextStart - start < limit + 2) nextStart++;
    while (nextStart < chars.length && isSpace(chars[nextStart])) nextStart++;
    if (nextStart >= chars.length) continue;
    const tail = chars.slice(nextStart);
    if (visibleCount(tail) < 2) continue;
    const tailFits = tail.length <= (remLines - 1) * limit + 2;
    if (!tailFits) continue;
    const dist = Math.abs((nextStart - start) - ideal);
    if (dist < bestDist) {
      bestDist = dist;
      best = cut;
    }
  }
  return best;
}

export function wrapAvoidEdgePunctuation(text, maxChars = 16) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  if (/\r?\n/.test(raw)) {
    return raw.split(/\r?\n/).map(line => wrapAvoidEdgePunctuation(line, maxChars)).filter(Boolean).join('\n');
  }
  const limit = Math.max(2, Math.floor(Number(maxChars) || 16));
  const chars = [...raw];
  if (fitsOneLine(chars, 0, limit)) return chars.join('');

  const lines = [];
  let i = 0;
  while (i < chars.length) {
    while (lines.length && i < chars.length && isSpace(chars[i])) i++;
    if (i >= chars.length) break;
    if (fitsOneLine(chars, i, limit)) {
      lines.push(chars.slice(i).join('').trimEnd());
      break;
    }
    const rem = chars.length - i;
    const remLines = Math.max(2, Math.ceil(rem / limit));
    const ideal = Math.ceil(rem / remLines);
    const natural = pickNaturalCut(chars, i, ideal, limit, remLines);
    const end = adjustCut(chars, i, natural ?? (i + ideal), limit);
    const line = chars.slice(i, end).join('').trimEnd();
    if (line) lines.push(line);
    i = end;
  }
  return lines.join('\n');
}

const VOCAL_BAND_FILTER = 'highpass=f=240,highpass=f=240,lowpass=f=3400,lowpass=f=3400';

async function runSilenceDetect(file, duration, { thresholdDb, minSilence, filterPrefix = '' }) {
  const { stderr } = await runFfmpeg([
    '-nostdin', '-hide_banner', '-i', file,
    '-af', `${filterPrefix}silencedetect=n=${thresholdDb}dB:d=${minSilence}`,
    '-vn', '-f', 'null', '-'
  ], { step: 'vad_silence', timeoutMs: 30_000 });
  const silences = [];
  let pending = null;
  for (const line of stderr.split(/\r?\n/)) {
    const ms = /silence_start:\s*([\d.]+)/.exec(line);
    if (ms) { pending = Number(ms[1]); continue; }
    const me = /silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/.exec(line);
    if (me) {
      const end = Number(me[1]);
      const start = Math.max(0, end - Number(me[2]));
      silences.push([start, end]);
      pending = null;
    }
  }
  if (pending != null && duration > pending) silences.push([pending, duration]);
  const speech = [];
  let cur = 0;
  for (const [ss, se] of silences) {
    if (ss > cur + 0.08) speech.push([cur, ss]);
    cur = Math.max(cur, se);
  }
  if (cur < duration - 0.08) speech.push([cur, duration]);
  return speech;
}

async function measureDynamicThreshold(file, filterPrefix = '') {
  const { stderr } = await runFfmpeg([
    '-nostdin', '-hide_banner', '-i', file,
    '-af', `${filterPrefix}volumedetect`,
    '-vn', '-f', 'null', '-'
  ], { step: 'vad_volume', timeoutMs: 30_000 });
  const maxMatch = /max_volume:\s*([-\d.]+)\s*dB/i.exec(stderr);
  const maxDb = maxMatch ? Number(maxMatch[1]) : NaN;
  if (Number.isFinite(maxDb) && maxDb < -50) return { silent: true, thresholdDb: -36 };
  const thresholdDb = Number.isFinite(maxDb)
    ? Math.max(-36, Math.min(-20, Math.round(maxDb - 24)))
    : -36;
  return { silent: false, thresholdDb };
}

export async function detectSpeechRanges(file, duration, { noiseDb = null, minSilence = 0.25 } = {}) {
  if (!(duration > 0)) return [];
  try {
    const explicit = Number.isFinite(Number(noiseDb)) && noiseDb !== null ? Number(noiseDb) : null;
    let thresholdDb = explicit;
    if (thresholdDb == null) {
      const probed = await measureDynamicThreshold(file);
      if (probed.silent) return [];
      thresholdDb = probed.thresholdDb;
    }
    const speech = await runSilenceDetect(file, duration, { thresholdDb, minSilence });
    // If out-of-band noise (rumble/rain/hiss) masked all pauses on a long clip, re-scan inside the vocal band.
    const speechTotal = speech.reduce((sum, [s, e]) => sum + (e - s), 0);
    if (explicit == null && duration >= 1.5 && speech.length === 1 && speechTotal >= duration * 0.85) {
      const bandPrefix = `${VOCAL_BAND_FILTER},`;
      const bandProbed = await measureDynamicThreshold(file, bandPrefix);
      if (bandProbed.silent) return [];
      const bandSpeech = await runSilenceDetect(file, duration, {
        thresholdDb: bandProbed.thresholdDb,
        minSilence,
        filterPrefix: bandPrefix
      });
      const bandTotal = bandSpeech.reduce((sum, [s, e]) => sum + (e - s), 0);
      if (bandSpeech.length > 0 && (bandSpeech.length > 1 || bandTotal < speechTotal * 0.85)) {
        return bandSpeech;
      }
    }
    return speech;
  } catch {
    return [];
  }
}

const PAUSE_SEC = 0.5;        // a silence this long separates two stretches of speech
const NOISE_SEC = 0.6;        // only a sound shorter than this may be a prop or a breath, not speech
const PAUSE_INSIDE_COST = 0.7;
const RATE_WEIGHT = 4;        // characters after which a phrase stops weighing more: people never speak at one exact rate
const MIN_CUE_SEC = 0.6;
const MAX_ALIGN_CELLS = 4000; // phrases x blocks; longer lines keep the even spread

const spokenLength = text => (text.match(/[\p{L}\p{N}]/gu) || []).length;

// Every place a speaker may pause, including commas inside a short sentence. Numbers stay whole (1,000 or 10:30).
function splitPhrases(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const phrases = [];
  let lead = '';
  for (const part of clean.split(/(?<=[，,、：:；;。！？!?…—]\s*)(?<!\d[,:])(?![，,、：:；;。！？!?…—”’"'」』）)】》\s])/u)) {
    if (spokenLength(part)) {
      phrases.push(lead + part);
      lead = '';
    } else if (phrases.length) phrases[phrases.length - 1] += part;
    else lead += part;
  }
  return phrases;
}

// Match phrases to the stretches of speech between pauses, in order. The best match keeps the speaking
// rate even; a pause inside a phrase or a skipped short noise costs extra.
function matchPhrases(phrases, blocks) {
  const n = phrases.length;
  const m = blocks.length;
  const chars = [0];
  const secs = [0];
  for (const p of phrases) chars.push(chars.at(-1) + spokenLength(p));
  for (const [a, b] of blocks) secs.push(secs.at(-1) + b - a);
  const rate = chars[n] / secs[m];
  const best = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(null));
  best[0][0] = { cost: 0 };
  const offer = (i, j, cost, from, group) => {
    if (!best[i][j] || cost < best[i][j].cost) best[i][j] = { cost, from, group };
  };
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j < m; j++) {
      const here = best[i][j];
      if (!here) continue;
      const sec = secs[j + 1] - secs[j];
      if (sec <= NOISE_SEC) offer(i, j + 1, here.cost + 0.2 + sec / 2, here, null);
      for (let i2 = i + 1; i2 <= n; i2++) {
        for (let j2 = j + 1; j2 <= m; j2++) {
          const count = chars[i2] - chars[i];
          const off = Math.log(count / (secs[j2] - secs[j]) / rate);
          offer(i2, j2, here.cost + Math.min(count, RATE_WEIGHT) * off * off + PAUSE_INSIDE_COST * (j2 - j - 1), here, { phrases: [i, i2], blocks: [j, j2] });
        }
      }
    }
  }
  const groups = [];
  for (let at = best[n][m]; at?.from; at = at.from) if (at.group) groups.unshift(at.group);
  return groups.map(g => ({ text: phrases.slice(...g.phrases).join('').trim(), blocks: blocks.slice(...g.blocks) }));
}

// Spread the clauses of one group over its speech by length, stepping over the pauses in between.
function spreadClauses(clauses, blocks) {
  const weights = clauses.map(c => Math.max(1, [...c.replace(/\s+/g, '')].length));
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const total = blocks.reduce((sum, [a, b]) => sum + b - a, 0);
  const at = (spoken, isStart) => {
    for (const [a, b] of blocks) {
      if (spoken < b - a - 1e-6 || (!isStart && spoken <= b - a + 1e-6)) return a + spoken;
      spoken -= b - a;
    }
    return blocks.at(-1)[1];
  };
  let done = 0;
  return clauses.map((text, i) => {
    const start = at((done / totalWeight) * total, true);
    done += weights[i];
    return { start, end: at((done / totalWeight) * total, false), text };
  });
}

export function alignDialogueToRanges(text, speechRanges, clipDuration, timelineOffset = 0, { maxChars = 16 } = {}) {
  const clauses = splitDialogueClauses(text, maxChars);
  if (!clauses.length || !(clipDuration > 0)) return [];

  // Stretches of speech, joined across silences too short to be a pause.
  let blocks = [];
  for (const [s, e] of Array.isArray(speechRanges) ? speechRanges : []) {
    const start = Math.max(0, s);
    const end = Math.min(clipDuration, e);
    if (!(end > start)) continue;
    if (blocks.length && start - blocks.at(-1)[1] < PAUSE_SEC) blocks.at(-1)[1] = Math.max(blocks.at(-1)[1], end);
    else blocks.push([start, end]);
  }
  if (!blocks.length || blocks.at(-1)[1] - blocks[0][0] < 0.25) blocks = [[0.08, Math.max(0.3, clipDuration - 0.08)]];

  const phrases = blocks.length > 1 ? splitPhrases(text) : [];
  const groups = phrases.length && phrases.length * blocks.length <= MAX_ALIGN_CELLS ? matchPhrases(phrases, blocks) : [];
  const cues = groups.length
    ? groups.flatMap(g => spreadClauses(splitDialogueClauses(g.text, maxChars), g.blocks))
    : spreadClauses(clauses, [[blocks[0][0], blocks.at(-1)[1]]]);

  // Give short cues time to be read, without overlapping the next one.
  return cues.map((cue, i) => {
    const limit = cues[i + 1]?.start ?? clipDuration;
    const end = Math.max(cue.start + 0.15, cue.end, Math.min(limit, cue.start + MIN_CUE_SEC));
    return {
      start: Number((timelineOffset + cue.start).toFixed(3)),
      end: Number((timelineOffset + end).toFixed(3)),
      text: cue.text
    };
  });
}

function fmtSrtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const rem = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(rem).padStart(3, '0')}`;
}

export function formatSrt(cues, { avoidEdgePunctuation = true, maxChars = 16 } = {}) {
  return cues.map((c, idx) => {
    const body = avoidEdgePunctuation ? wrapAvoidEdgePunctuation(c.text, maxChars) : c.text;
    return `${idx + 1}\n${fmtSrtTime(c.start)} --> ${fmtSrtTime(c.end)}\n${body}\n`;
  }).join('\n');
}

function parseSrtTimestamp(raw) {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(String(raw || '').trim());
  if (!m) return null;
  const [, h, min, sec, ms] = m;
  return Number(h) * 3600 + Number(min) * 60 + Number(sec) + Number(ms.padEnd(3, '0')) / 1000;
}

export function parseSrt(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const blocks = text.split(/\r?\n\s*\r?\n/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    const timeIdx = lines.findIndex(l => l.includes('-->'));
    if (timeIdx < 0) continue;
    const [rawStart, rawEnd] = lines[timeIdx].split('-->').map(s => s.trim().split(/\s+/)[0]);
    const start = parseSrtTimestamp(rawStart);
    const end = parseSrtTimestamp(rawEnd);
    const body = lines.slice(timeIdx + 1).join('\n').trim();
    if (start != null && end != null && end > start && body) {
      cues.push({ start: Number(start.toFixed(3)), end: Number(end.toFixed(3)), text: body });
    }
  }
  return cues;
}

function cssHexToAssColor(color) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(color || '').trim());
  if (!m) return '&H00FFFFFF';
  const hex = m[1].toUpperCase();
  return `&H00${hex.slice(4, 6)}${hex.slice(2, 4)}${hex.slice(0, 2)}`;
}

function fmtAssTime(sec) {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const rem = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(rem).padStart(2, '0')}`;
}

export function formatAss(cues, {
  width = 1080,
  height = 1920,
  fontSize = 46,
  fontName = detectSubtitleFont(),
  color = null,
  y = null,
  marginBottom = null,
  karaoke = false,
  avoidEdgePunctuation = true,
  maxChars = 16
} = {}) {
  const safeFont = String(fontName || '').replace(/[\r\n,]+/g, ' ').trim() || detectSubtitleFont();
  const ratio = Number.isFinite(Number(y)) && y != null
    ? Math.max(0.02, Math.min(0.95, 1 - Number(y)))
    : (Number.isFinite(Number(marginBottom)) && marginBottom != null
      ? Math.max(0.02, Math.min(0.9, Number(marginBottom)))
      : 0.12);
  const marginV = Math.round(height * ratio);
  const primary = color ? cssHexToAssColor(color) : '&H00FFFFFF';
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${safeFont},${fontSize},${primary},&H0000E5FF,&H00121212,&H80000000,-1,0,0,0,100,100,0,0,1,3,1,2,40,40,${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];
  for (const c of cues) {
    const wrapped = (avoidEdgePunctuation ? wrapAvoidEdgePunctuation(c.text, maxChars) : c.text).replace(/\n/g, '\\N');
    let payload = wrapped;
    if (karaoke) {
      const durCs = Math.max(10, Math.round((c.end - c.start) * 100));
      const segments = wrapped.split('\\N');
      const totalChars = segments.reduce((sum, seg) => sum + [...seg].length, 0);
      const per = Math.max(1, Math.floor(durCs / Math.max(1, totalChars)));
      payload = segments.map(seg => [...seg].map(ch => `{\\kf${per}}${ch}`).join('')).join('\\N');
    }
    header.push(`Dialogue: 0,${fmtAssTime(c.start)},${fmtAssTime(c.end)},Default,,0,0,0,,${payload}`);
  }
  return header.join('\n') + '\n';
}
