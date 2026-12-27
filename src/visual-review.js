// Advisory checks only. No paths, model calls, edits or aesthetic score.
const round = n => Number(n.toFixed(3));

// Compare with the first picture of a run so a slow move can accumulate.
// Consume the existing film scan's luma grid synchronously, retaining just one frame.
export function createVisualReader() {
  let anchor, since = 0, next = 0;
  const holds = [];
  function close(end) {
    if (anchor && end - since >= 6) holds.push({ code: 'LOW_CHANGE', start: round(since), end: round(end) });
  }
  return {
    push(frame, t) {
      if (t < next) return;
      next += 0.5;
      if (anchor) {
        let sum = 0;
        for (let i = 0; i < frame.length; i++) sum += Math.abs(frame[i] - anchor[i]);
        if (sum < frame.length * 6) return;
        close(t);
      }
      since = t;
      anchor = Uint8Array.from(frame);
    },
    finish(duration) {
      close(duration);
      return holds;
    }
  };
}

export const TEXT_ANCHORS = { title: 'center', subtitle: [0.5, 0.6], lower_third: 'bottom_left', tag: 'top_right', huazi: [0.5, 0.34], plain: 'bottom' };
function anchorOf(t) {
  const p = t.x != null || t.y != null ? [t.x ?? 0.5, t.y ?? 0.5] : t.position || TEXT_ANCHORS[t.style];
  if (p === 'center') return '0.5,0.5';
  return String(p);
}

// Text layers are normalized, clipped to output seconds and indexed from zero.
// Check simultaneous layers, never the sum of all pairwise overlaps.
export function reviewLayout(texts) {
  const issues = [];
  const events = new Map();
  for (const t of texts) {
    if (t.html == null && !t.text?.trim()) continue;
    for (const at of [t.start, t.end]) {
      if (!events.has(at)) events.set(at, []);
      events.get(at).push(t);
    }
    if (t.html != null) continue;
    const units = Array.from(t.text.replace(/\s/gu, '')).reduce((n, ch) => n + (ch.codePointAt(0) < 128 ? 0.5 : 1), 0);
    if (units > 32 || t.text.split(/\r?\n/).length > 3 || units > Math.max(8, 8 * (t.end - t.start))) {
      issues.push({ code: 'TEXT_LOAD', start: t.start, end: t.end, layers: [t.index + 1], units });
    }
  }
  const active = new Set();
  const times = [...events.keys()].sort((a, b) => a - b);
  for (const [i, start] of times.entries()) {
    for (const t of events.get(start)) {
      if (t.end === start) active.delete(t);
      else active.add(t);
    }
    const end = times[i + 1];
    if (active.size < 2 || end == null) continue;
    const layers = [];
    for (const layer of active) {
      layers.push(layer);
      if (layers.length === 3) break;
    }
    const sameAnchor = new Set(layers.map(anchorOf)).size < layers.length;
    if (sameAnchor || active.size >= 3) issues.push({
      code: sameAnchor ? 'TEXT_ANCHOR' : 'TEXT_STACK', start, end,
      layers: layers.map(t => t.index + 1), count: active.size
    });
  }
  return issues.sort((a, b) => a.start - b.start);
}

// Source IDs come from the caller. A repeated take can be an intentional bookend.
export function repeatedRanges(clips) {
  const first = new Map();
  const issues = [];
  for (const [i, c] of clips.entries()) {
    const key = JSON.stringify([c.sourceId, c.trimStart, c.trimEnd]);
    if (first.has(key)) {
      issues.push({ code: 'REUSED_RANGE', clip: i + 1, previous: first.get(key),
        start: c.timelineStart, end: round(c.timelineStart + c.clipDuration) });
    } else first.set(key, i + 1);
  }
  return issues;
}
