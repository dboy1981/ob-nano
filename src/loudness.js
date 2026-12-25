// Per-clip speech levels: measure what is heard, then one constant gain per clip. No dynamics, no source edits.
import { cachedJson, fileFingerprint } from './cache.js';
import { runFfmpeg } from './ffmpeg.js';
import { need } from './security.js';
import { readCachedTranscript } from './transcribe.js';

const TARGET_LUFS = -20;     // common level before the final loudness pass
const MAX_GAIN = 18;         // more than this mostly lifts noise
const PEAK_CEILING = -1;     // never push a sample above this (dBFS)
const TOO_QUIET = -55;
const SPREAD_WARN = 8;
const round = n => Math.round(n * 10) / 10;

export async function measureLoudness(file, from, to) {
  const { stderr } = await runFfmpeg([
    '-nostdin', '-hide_banner', '-i', file, '-vn',
    '-af', `atrim=start=${from.toFixed(3)}:end=${to.toFixed(3)},ebur128=framelog=quiet:peak=sample`,
    '-f', 'null', '-'
  ], { step: 'clip_loudness', timeoutMs: 60_000 });
  const last = re => {
    const n = Number([...stderr.matchAll(re)].at(-1)?.[1]);
    return Number.isFinite(n) ? n : null;
  };
  return { lufs: last(/I:\s*(-?[\d.]+)\s*LUFS/g), peak: last(/Peak:\s*(-?[\d.]+)\s*dBFS/g) };
}

// What is heard in this clip, or null when it carries no known speech (ambience must not be lifted).
function speechSource(clip) {
  const dub = clip.audioMode === 'dub' && clip.absDub;
  if (!dub && !(clip.audioMode === 'original' && clip.hasAudio)) return null;
  const heard = dub ? { file: clip.absDub, from: 0, to: clip.lead + clip.clipDuration + clip.tail } : { file: clip.absSrc, from: clip.trimStart, to: clip.trimEnd };
  if (clip.dialogue) return heard;
  if (!dub && clip.scriptedSilent) return null;
  const said = readCachedTranscript(heard.file)?.segments.some(s => s.text && s.end > heard.from && s.start < heard.to);
  return said ? heard : null;
}

// Returns one gain in dB per clip (all 0 unless match) and readable warnings.
export async function levelClips(clips, { match, projectDir }) {
  need(match === undefined || typeof match === 'boolean', 'audio.levelMatch 须为布尔值');
  const gains = clips.map(() => 0);
  const warnings = [];
  const queue = clips.flatMap((clip, i) => {
    const heard = clip.levelMatch === false ? null : speechSource(clip);
    return heard ? [{ i, heard }] : [];
  });
  if (!match && queue.length < 2) return { gains, warnings };

  const levels = [];
  const work = queue.values();
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    for (const { i, heard: { file, from, to } } of work) {
      const key = { kind: 'loudness', v: 1, file: fileFingerprint(file), from, to };
      levels.push({ i, ...await cachedJson(projectDir, 'analysis', key, () => measureLoudness(file, from, to)) });
    }
  }));
  levels.sort((a, b) => a.i - b.i);

  const name = ({ i }) => `第 ${i + 1} 段（${clips[i].id}）`;
  const audible = levels.filter(l => l.lufs != null && l.lufs > TOO_QUIET);
  for (const l of levels) if (!audible.includes(l)) warnings.push(`${name(l)}应有人声，但几乎没有声音`);
  if (!match) {
    const sorted = [...audible].sort((a, b) => a.lufs - b.lufs);
    const spread = sorted.length > 1 ? sorted.at(-1).lufs - sorted[0].lufs : 0;
    if (spread > SPREAD_WARN) {
      warnings.push(`各镜头人声响度相差 ${round(spread)} dB（最轻${name(sorted[0])}，最响${name(sorted.at(-1))}），可设 audio.levelMatch:true 拉齐`);
    }
    return { gains, warnings };
  }
  for (const l of audible) {
    const wanted = TARGET_LUFS - l.lufs;
    const gain = Math.min(wanted, MAX_GAIN, Math.max(0, PEAK_CEILING - (l.peak ?? 0)));
    gains[l.i] = round(gain);
    if (wanted - gain > 3) warnings.push(`${name(l)}人声太轻或有突出的爆音，拉齐后仍低约 ${round(wanted - gain)} dB，请试听`);
  }
  return { gains, warnings };
}
