// Deterministic FFmpeg VAD dialogue alignment, edge-punctuation-safe line wrapping, and SRT / ASS generation.
import { runFfmpeg } from './ffmpeg.js';

const NO_LINE_START = new Set([...'，。！？；：、）》」』】…,.!?;:)]}']);
const NO_LINE_END = new Set([...'（《「『【([{"\'']);

export function splitDialogueClauses(text, maxChars = 16) {
  const clean = String(text || '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  // Keep sentence-ending punctuation attached to its own clause; never spill across sentence boundaries.
  const rawSentences = clean.split(/(?<=[。！？!?；;…])/u).map(s => s.trim()).filter(Boolean);
  const clauses = [];
  for (const sent of rawSentences) {
    if ([...sent].length <= maxChars) {
      clauses.push(sent);
      continue;
    }
    const subParts = sent.split(/(?<=[，,、：:])/u).map(s => s.trim()).filter(Boolean);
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
  return clauses.filter(c => c.replace(/[，。！？；：、,.!?;:\s]/g, '').length > 0);
}

export function wrapAvoidEdgePunctuation(text, maxChars = 16) {
  const chars = [...String(text || '').trim()];
  if (chars.length <= maxChars) return chars.join('');
  const lines = [];
  let i = 0;
  while (i < chars.length) {
    let end = Math.min(chars.length, i + maxChars);
    if (end < chars.length) {
      // Avoid orphan leading punctuation on next line.
      if (NO_LINE_START.has(chars[end]) && end + 1 <= chars.length) end++;
      // Avoid opening bracket dangling at end of current line.
      if (end - i > 2 && NO_LINE_END.has(chars[end - 1])) end--;
    }
    lines.push(chars.slice(i, end).join(''));
    i = end;
  }
  return lines.join('\n');
}

export async function detectSpeechRanges(file, duration, { noiseDb = -36, minSilence = 0.25 } = {}) {
  if (!(duration > 0)) return [];
  try {
    const { stderr } = await runFfmpeg([
      '-nostdin', '-hide_banner', '-i', file,
      '-af', `silencedetect=n=${noiseDb}dB:d=${minSilence}`,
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
  } catch {
    return [];
  }
}

export function alignDialogueToRanges(text, speechRanges, clipDuration, timelineOffset = 0, { maxChars = 16 } = {}) {
  const clauses = splitDialogueClauses(text, maxChars);
  if (!clauses.length || !(clipDuration > 0)) return [];

  let winStart = 0.08;
  let winEnd = Math.max(0.2, clipDuration - 0.08);
  if (Array.isArray(speechRanges) && speechRanges.length) {
    winStart = Math.max(0, speechRanges[0][0]);
    winEnd = Math.min(clipDuration, speechRanges.at(-1)[1]);
    if (winEnd - winStart < 0.25) {
      winStart = 0.08;
      winEnd = Math.max(0.3, clipDuration - 0.08);
    }
  }

  const weights = clauses.map(c => Math.max(1, [...c.replace(/\s+/g, '')].length));
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const span = Math.max(0.25, winEnd - winStart);

  const cues = [];
  let cursor = winStart;
  for (let i = 0; i < clauses.length; i++) {
    const share = (weights[i] / totalWeight) * span;
    const start = cursor;
    const end = i === clauses.length - 1 ? winEnd : Math.min(winEnd, start + share);
    cues.push({
      start: Number((timelineOffset + start).toFixed(3)),
      end: Number((timelineOffset + Math.max(start + 0.15, end)).toFixed(3)),
      text: clauses[i]
    });
    cursor = end;
  }
  return cues;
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
  fontName = 'PingFang SC',
  karaoke = false,
  avoidEdgePunctuation = true,
  maxChars = 16
} = {}) {
  const marginV = Math.round(height * 0.12);
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${fontName},${fontSize},&H00FFFFFF,&H0000E5FF,&H00121212,&H80000000,-1,0,0,0,100,100,0,0,1,3,1,2,40,40,${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];
  for (const c of cues) {
    const wrapped = (avoidEdgePunctuation ? wrapAvoidEdgePunctuation(c.text, maxChars) : c.text).replace(/\n/g, '\\N');
    let payload = wrapped;
    if (karaoke) {
      const chars = [...wrapped];
      const durCs = Math.max(10, Math.round((c.end - c.start) * 100));
      const per = Math.max(1, Math.floor(durCs / Math.max(1, chars.length)));
      payload = chars.map(ch => `{\\kf${per}}${ch}`).join('');
    }
    header.push(`Dialogue: 0,${fmtAssTime(c.start)},${fmtAssTime(c.end)},Default,,0,0,0,,${payload}`);
  }
  return header.join('\n') + '\n';
}
