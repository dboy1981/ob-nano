// Timed words in source seconds -> numbered lines in output seconds.
// No model or filesystem access. Use the same clip map as the renderer.
const round = n => Number(n.toFixed(3));

export function numberedScript(pieces) {
  const rows = [];
  for (const { piece: it, transcript } of pieces) {
    if (!transcript) continue;
    const toOut = t => round(it.start + it.map.out(t));
    for (const segment of transcript.segments) {
      let words = [];
      const flush = () => {
        if (!words.length) return;
        const at = toOut(Math.max(it.a, words[0].s));
        const end = toOut(Math.min(it.b, words.at(-1).e));
        const text = words.map(w => w.w).join(/^(zh|ja|ko)$/.test(transcript.language || 'zh') ? '' : ' ');
        if (end > at) rows.push({ at, end, clip: it.index + 1, text });
        words = [];
      };
      for (const w of segment.words || []) {
        if (w.e <= it.a + 0.04 || w.s >= it.b - 0.04) continue;
        words.push(w);
        if (/[。！？!?….][”’」』"]*$/u.test(w.w)) flush();
      }
      flush();
    }
  }
  return rows.sort((a, b) => a.at - b.at || a.clip - b.clip)
    .map((r, i) => ({ ...r, id: i + 1, duration: round(r.end - r.at) }));
}

// Complement of the selected spans, right to left. Only clips with speech rows are
// touched. Keep a short breath on each side without taking words from a neighbour.
export function sentenceCuts(script, items, ids) {
  const kept = new Set(ids);
  const grouped = new Map();
  for (const r of script) {
    if (!grouped.has(r.clip)) grouped.set(r.clip, []);
    grouped.get(r.clip).push(r);
  }
  const cuts = [];
  const cut = (start, end) => {
    if (end - start > 0.001) cuts.push({ op: 'cut', start: round(start), end: round(end) });
  };
  for (const [n, rows] of grouped) {
    const it = items[n - 1];
    let cursor = it.start;
    for (const [i, r] of rows.entries()) {
      if (!kept.has(r.id)) continue;
      const from = Math.max(it.start, r.at - 0.08, rows[i - 1]?.end ?? 0);
      const to = Math.min(it.end, r.end + 0.08, rows[i + 1]?.at ?? Infinity);
      cut(cursor, from);
      cursor = Math.max(cursor, to);
    }
    cut(cursor, it.end);
  }
  return cuts.reverse();
}
