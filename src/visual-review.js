// Advisory checks only. No paths, model calls, edits or aesthetic score.
const round = n => Number(n.toFixed(3));
// Shorter than this nobody can read a picture.
export const FLASH_SEC = 0.2;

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

// A picture that shows for a moment between two hard cuts: a slipped edit far more often than a choice.
// The first picture of the film is never one; a cover of a few frames belongs there.
// The same picture getting darker or brighter at once is not a cut: graphics dim to point at something.
const SAME_PICTURE = 0.93;
function alike(a, b) {
  const mean = f => f.reduce((n, v) => n + v, 0) / f.length;
  const ma = mean(a);
  const mb = mean(b);
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    ab += x * y;
    aa += x * x;
    bb += y * y;
  }
  return aa > 0 && bb > 0 && ab / Math.sqrt(aa * bb) > SAME_PICTURE;
}

export function createFlashReader({ fps }) {
  const CUT = 14;            // mean brightness levels between neighbouring frames that read as a cut
  const most = Math.max(1, Math.round(FLASH_SEC * fps));
  const steps = [];
  const cuts = [];
  let last = null;
  return {
    push(frame) {
      let sum = 0;
      if (last) for (let i = 0; i < frame.length; i++) sum += Math.abs(frame[i] - last[i]);
      const step = sum / frame.length;
      steps.push(step);
      cuts.push(step >= CUT && !alike(last, frame));
      last = Uint8Array.from(frame);
    },
    finish() {
      const found = [];
      const calm = (i, cut) => !(steps[i] > cut / 3);
      for (let i = 1; i < steps.length; i++) {
        if (!cuts[i] || !calm(i - 1, steps[i])) continue;
        for (let n = 1; n <= most && i + n < steps.length; n++) {
          const next = steps[i + n];
          if (!cuts[i + n]) {
            if (!calm(i + n, steps[i])) break; // still moving: a wipe or a whip pan, not a held picture
            continue;
          }
          if (calm(i + n + 1, next)) found.push({ code: 'FLASH_FRAMES', start: round(i / fps), end: round((i + n) / fps), frames: n });
          i += n;
          break;
        }
      }
      return found.slice(0, 24);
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

// Where burnt-in subtitles lie, in pixels of the canvas: y is the bottom edge of the last line, not its middle.
// fontSize is meant for a short side of 1080 px; scale: canvas pixels per such pixel. units: widest line in characters.
export function subtitleBand({ y = null, marginBottom = null, fontSize = null, lines = 2, units = null } = {}, { width, height, scale = Math.min(width, height) / 1080 }) {
  const bottom = y != null ? Math.min(0.98, Math.max(0.05, Number(y)))
    : 1 - (marginBottom != null ? Math.min(0.9, Math.max(0.02, Number(marginBottom))) : 0.12);
  const px = (Number(fontSize) || (height > width ? 52 : 42)) * scale;
  const half = Math.min(width * 0.96, (units ?? (width > height ? 24 : 16)) * px + 36 * scale) / 2;
  return [width / 2 - half, bottom * height - lines * px * 1.35 - 8 * scale, width / 2 + half, bottom * height + 8 * scale].map(Math.round);
}

// Two boxes [x0, y0, x1, y1] that touch at the edge are fine; a quarter of the flatter one covered is not.
export function boxesCollide(a, b) {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > Math.min(a[3] - a[1], b[3] - b[1]) * 0.25;
}

// Different texts of a page under the subtitles, in reading order.
export function coveredText(boxes, band) {
  return [...new Set(boxes.filter(b => boxesCollide(b.box, band)).map(b => b.text))];
}

// Text layers against the subtitle cues shown at the same time. layers: [{ index, start, end, box }];
// cues: [{ start, end, box }]. One finding per layer.
export function reviewSubtitleOverlap(layers, cues) {
  const issues = [];
  for (const layer of layers) {
    const hits = cues.filter(c => Math.min(c.end, layer.end) - Math.max(c.start, layer.start) > 0.04 && boxesCollide(layer.box, c.box));
    if (hits.length) issues.push({
      code: 'SUBTITLE_OVERLAP', layers: [layer.index + 1], cues: hits.length,
      start: round(Math.max(layer.start, hits[0].start)), end: round(Math.min(layer.end, hits.at(-1).end))
    });
  }
  return issues;
}

// Normalized [x0, y0, x1, y1] UI occlusion zones for common vertical/horizontal social platforms.
export const PLATFORM_SAFE_ZONES = Object.freeze({
  douyin: Object.freeze([
    { zone: 'top_bar', rect: [0, 0, 1, 0.11] },
    { zone: 'right_actions', rect: [0.83, 0.42, 1, 0.85] },
    { zone: 'bottom_caption', rect: [0, 0.78, 1, 1] }
  ]),
  xiaohongshu: Object.freeze([
    { zone: 'top_bar', rect: [0, 0, 1, 0.10] },
    { zone: 'right_actions', rect: [0.85, 0.48, 1, 0.84] },
    { zone: 'bottom_caption', rect: [0, 0.80, 1, 1] }
  ]),
  reels: Object.freeze([
    { zone: 'top_bar', rect: [0, 0, 1, 0.12] },
    { zone: 'right_actions', rect: [0.84, 0.50, 1, 0.86] },
    { zone: 'bottom_caption', rect: [0, 0.79, 1, 1] }
  ]),
  youtube_shorts: Object.freeze([
    { zone: 'top_bar', rect: [0, 0, 1, 0.10] },
    { zone: 'right_actions', rect: [0.84, 0.48, 1, 0.86] },
    { zone: 'bottom_caption', rect: [0, 0.80, 1, 1] }
  ]),
  bilibili: Object.freeze([
    { zone: 'top_bar', rect: [0, 0, 1, 0.08] },
    { zone: 'bottom_controls', rect: [0, 0.88, 1, 1] }
  ])
});

const NAMED_POS_XY = Object.freeze({
  top: [0.5, 0.08],
  top_left: [0.15, 0.08],
  top_right: [0.88, 0.08],
  center: [0.5, 0.5],
  bottom: [0.5, 0.86],
  bottom_left: [0.22, 0.84],
  bottom_right: [0.86, 0.84]
});

function normalizedPointOf(t) {
  if (t.x != null || t.y != null) {
    return [Number(t.x ?? 0.5), Number(t.y ?? 0.5)];
  }
  const anchor = t.position || TEXT_ANCHORS[t.style] || 'bottom';
  if (Array.isArray(anchor) && anchor.length === 2) return [Number(anchor[0]), Number(anchor[1])];
  return NAMED_POS_XY[String(anchor)] || [0.5, 0.5];
}

// Check whether timed text layers or burn-in subtitles fall inside platform UI occlusion zones.
export function reviewSafeZone(texts, platform, { subtitleY = null } = {}) {
  const key = String(platform || '').trim().toLowerCase();
  const zones = PLATFORM_SAFE_ZONES[key];
  if (!zones) return [];
  const issues = [];
  const hitZone = (x, y) => zones.find(({ rect: [x0, y0, x1, y1] }) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
  const safeTop = zones.find(z => z.zone === 'top_bar')?.rect[3] ?? 0.12;
  const safeBottom = Math.min(...zones.filter(z => z.zone.startsWith('bottom')).map(z => z.rect[1]), 0.78);
  const recommendY = y => round(y < safeTop ? safeTop + 0.06 : Math.max(safeTop + 0.06, safeBottom - 0.06));

  for (const t of texts || []) {
    if (t.html == null && !t.text?.trim()) continue;
    const [x, y] = normalizedPointOf(t);
    const hit = hitZone(x, y);
    if (hit) {
      issues.push({
        code: 'SAFE_ZONE_OVERLAP',
        platform: key,
        zone: hit.zone,
        layer: (t.index ?? 0) + 1,
        start: t.start,
        end: t.end,
        at: [round(x), round(y)],
        recommendedY: recommendY(y)
      });
    }
  }
  if (subtitleY != null && Number.isFinite(Number(subtitleY))) {
    const sy = Number(subtitleY);
    const hit = hitZone(0.5, sy);
    if (hit) {
      issues.push({
        code: 'SAFE_ZONE_OVERLAP',
        platform: key,
        zone: hit.zone,
        target: 'subtitles',
        at: [0.5, round(sy)],
        recommendedY: recommendY(sy)
      });
    }
  }
  return issues;
}
