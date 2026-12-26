// A conservative camera for a single uninterrupted talking-head shot.
// The crop may move only when the previous framing runs out of safe space.
export function followFace(boxes, aspectRatio, outputRatio, timeAt) {
  const w = Math.min(1, outputRatio / aspectRatio);
  const h = Math.min(1, aspectRatio / outputRatio);
  const points = [];
  const missed = [];
  const move = (left, size, span, prev) => {
    const center = left + size / 2;
    const margin = Math.min(span * 0.1, (span - size) / 2);
    if (prev != null && Math.abs(center - prev) <= (span - size) / 2 - margin) return prev;
    return Math.max(span / 2, Math.min(1 - span / 2, center));
  };
  for (const [i, box] of boxes.entries()) {
    const at = timeAt((i + 0.5) / boxes.length);
    if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) ||
        box[2] <= 0 || box[3] <= 0 || box[0] < 0 || box[1] < 0 ||
        box[0] + box[2] > 1 || box[1] + box[3] > 1 || box[2] > w || box[3] > h) {
      missed.push(at);
      continue;
    }
    const prev = points.at(-1);
    const x = move(box[0], box[2], w, prev?.x);
    const y = move(box[1], box[3], h, prev?.y);
    points.push({ at, x, y });
  }
  return { points: missed.length ? [] : points, samples: boxes.length, missed };
}
