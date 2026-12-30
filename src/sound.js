// What is heard with each clip: its own sound or a dub, and how far a J- or L-cut carries it past the picture.
// The renderer, the dry run, the cut review and the pipeline all go by these numbers.
import { cachedJson, fileFingerprint } from './cache.js';
import { probeMedia } from './ffmpeg.js';
import { detectSpeechRanges } from './subtitles.js';

export const LAST_BREATH = 0.15; // seconds of a dub nobody misses
const NAMED = 8;
const round = t => Number(t.toFixed(3));

// Length of a dub and where it speaks, in its own seconds.
export const measureDub = (file, cacheBase) => cachedJson(cacheBase, 'analysis', { kind: 'dub', v: 1, file: fileFingerprint(file) }, async () => {
  const { duration } = await probeMedia(file);
  return { duration, speech: await detectSpeechRanges(file, duration) };
});

// clip: a and b, the part of the take in use (source seconds), and where it starts in the programme.
// lead, tail: seconds of sound before and after the picture. A dub starts earlier or runs on as asked. The take's own
// sound has to stay in step with the lips, so it can only give what lies outside of the part in use.
export async function clipSound({ a, b, start, speed, ramp, sourceDuration, hasAudio }, audio, { dubFile = null, cacheBase = null } = {}) {
  const wanted = key => Math.max(0, Number(audio?.[key]) || 0);
  const own = hasAudio && !ramp && (audio?.mode ?? 'original') === 'original';
  const spare = seconds => (dubFile ? Infinity : own ? Math.max(0, seconds / speed) : 0);
  return {
    dub: dubFile ? await measureDub(dubFile, cacheBase) : null,
    lead: Math.min(wanted('jCutSec'), spare(a), start),
    tail: Math.min(wanted('lCutSec'), spare(sourceDuration - b))
  };
}

// Dubs that go on speaking after their sound has ended: [{ clip, seconds, op }]. op lets the line run on over the next
// shots; when someone may speak there, it shows more of the take. null: the take has no more, the clip is locked, or a
// longer clip would leave the sound effects and texts of the timeline behind.
// items: clips as laid out for output, voiced: has a voice of its own. trims: edits proposed along with it, which leave
// those shots shorter.
export function cutOffDubs(tl, items, trims = []) {
  const lost = new Map(trims.map(t => [t.clip, t.removed]));
  const fixedTimes = tl.sfx?.length || tl.texts?.length || tl.overlays?.length;
  return items.flatMap((it, i) => {
    const spoken = (it.dub?.speech.at(-1)?.[1] ?? 0) - it.lead;
    const seconds = spoken - (Math.min(it.end + it.tail, items.at(-1).end) - it.start);
    if (seconds <= LAST_BREATH) return [];
    const over = spoken - (it.end - it.start);
    const wanted = over + LAST_BREATH;
    let free = 0;
    for (let k = i + 1; k < items.length && free < wanted && !items[k].voiced; k++) {
      free += items[k].end - items[k].start - items[k].dissolve - (lost.get(k + 1) ?? 0);
    }
    const { audio, locked } = it.clip;
    const endFor = more => it.map.src(it.end - it.start + more);
    let op = null;
    if (!locked && free >= over) op = { op: 'set', clip: i + 1, audio: { ...audio, lCutSec: round(Math.min(wanted, free)) } };
    else if (!locked && !fixedTimes && endFor(over) <= it.sourceDuration) {
      op = { op: 'set', clip: i + 1, end: round(Math.min(endFor(wanted), it.sourceDuration)) };
    }
    return [{ clip: i + 1, seconds: round(seconds), op }];
  });
}

export function cutOffText(list) {
  const which = list.slice(0, NAMED).map(c => `第 ${c.clip} 段 ${c.seconds.toFixed(1)} 秒`).join('、');
  return `配音比画面长，结尾会被切掉：${which}${list.length > NAMED ? ` 等 ${list.length} 段` : ''}。可设 audio.lCutSec 让声音延续到后面的镜头，或加长镜头、缩短台词`;
}
