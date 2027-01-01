// Keeps what lives in programme seconds (texts, overlays, sound effects, music, written subtitles, narration) on the same
// moment of the picture when the pipeline trims dead heads and tails. Pure: returns a new timeline, or names what
// a trim would damage, so that a person decides.
const EPS = 1e-3;
const MIN_LEFT = 0.5; // a title or subtitle that loses more than half its time is no longer readable
const round = t => Number(t.toFixed(3));
const listOf = v => (Array.isArray(v) ? v : v ? [v] : []);
const isRef = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// trims: [{ clip, trim: [from, to] }] in source seconds; items: clips as laid out for output.
export function removedRanges(items, trims) {
  return trims.flatMap(({ clip, trim: [from, to] }) => {
    const it = items[clip - 1];
    return [[it.start, it.start + it.map.out(from)], [it.start + it.map.out(to), it.end]]
      .filter(([a, b]) => b - a > EPS)
      .map(([start, end]) => ({ clip, start, end }));
  }).sort((a, b) => a.start - b.start);
}

// voiceDurations: seconds of each audio.voiceover entry. cues: subtitles read from subtitles.srtPath.
export function rippleLayers(tl, ranges, { voiceDurations = [], cues = null } = {}) {
  const blocked = new Map(); // clip number -> layers its trim would damage
  const block = (range, layer) => {
    if (!blocked.has(range.clip)) blocked.set(range.clip, new Set());
    blocked.get(range.clip).add(layer);
  };
  let moved = 0;
  const shift = t => {
    let lost = 0;
    for (const r of ranges) if (t > r.start + EPS) lost += Math.min(t, r.end) - r.start;
    return lost ? round(t - lost) : t;
  };
  const during = (from, to) => ranges.filter(r => r.start < to - EPS && r.end > from + EPS);
  const move = (item, changes) => {
    if (Object.entries(changes).every(([key, value]) => item[key] === value)) return item;
    moved++;
    return { ...item, ...changes };
  };
  const span = (item, layer, defaultLength) => {
    if (isRef(item?.start) || isRef(item?.end)) return item;
    const start = Number(item.start ?? 0);
    const end = item.end == null ? start + defaultLength : Number(item.end);
    const next = [shift(start), shift(end)];
    if (next[1] - next[0] < (end - start) * MIN_LEFT) for (const r of during(start, end)) block(r, layer);
    const sameLength = Math.abs(next[1] - next[0] - (end - start)) <= EPS;
    return move(item, { ...(item.start != null || next[0] !== start ? { start: next[0] } : {}),
      ...(item.end == null && sameLength ? {} : { end: next[1] }) });
  };

  const next = { ...tl };
  if (Array.isArray(tl.texts)) next.texts = tl.texts.map(t => span(t, 'texts', 3));
  if (Array.isArray(tl.overlays)) {
    // Without an end an overlay stays to the end of the film, however long that is.
    next.overlays = tl.overlays.map(o => (isRef(o?.start) || isRef(o?.end)
      ? o
      : (o?.end == null ? move(o, { start: shift(Number(o?.start ?? 0)) }) : span(o, 'overlays', 0))));
  }
  if (Array.isArray(tl.sfx)) {
    next.sfx = tl.sfx.map(s => {
      if (isRef(s?.at)) return s;
      const at = Number(s?.at) || 0;
      // Exactly on a cut it belongs to the cut; inside the removed part it has lost its picture.
      for (const r of ranges) if (at > r.start + EPS && at < r.end - EPS) block(r, 'sfx');
      return move(s, { ...(shift(at) !== at && { at: shift(at) }) });
    });
  }
  const written = cues ?? (Array.isArray(tl.subtitles?.cues) && tl.subtitles.cues.length ? tl.subtitles.cues : null);
  if (written) {
    const { srtPath, ...subtitles } = tl.subtitles;
    next.subtitles = { ...subtitles, cues: written.map(c => span(c, 'subtitles', 0)) };
  }
  if (tl.audio) {
    const audio = { ...tl.audio };
    // Music runs on; only the moments where it is asked to enter or stop follow the picture.
    const music = b => (b && typeof b === 'object' ? move(b, Object.fromEntries(['start', 'at', 'end']
      .filter(key => Number.isFinite(b[key])).map(key => [key, shift(b[key])]))) : b);
    for (const key of ['bgm', 'bgmTracks']) {
      if (audio[key]) audio[key] = Array.isArray(audio[key]) ? audio[key].map(music) : music(audio[key]);
    }
    const voiceKey = audio.voiceover != null ? 'voiceover' : 'narration';
    if (audio[voiceKey]) {
      const voices = listOf(audio[voiceKey]).map((entry, i) => {
        const item = typeof entry === 'string' ? { src: entry } : entry;
        if (isRef(item?.at) || isRef(item?.start)) return entry;
        const at = Number(item?.at ?? item?.start ?? 0) || 0;
        // Narration cannot be shortened: the picture under it has to stay as long as it is.
        for (const r of during(at, at + (voiceDurations[i] ?? Infinity))) block(r, 'voiceover');
        return shift(at) === at ? entry : move(item, { at: shift(at) });
      });
      audio[voiceKey] = Array.isArray(audio[voiceKey]) ? voices : voices[0];
    }
    next.audio = audio;
  }
  return { timeline: next, moved, blocked: new Map([...blocked].map(([clip, layers]) => [clip, [...layers]])) };
}
