// Pure check for a person who turns into someone else (or changes clothes) inside one shot.
// Comparing whole frames hides this when the background stays the same. Here the colours of the head
// and body areas shortly before and after every moment are compared as distributions, so moving,
// zooming or dimming hardly counts. Turning the head or loose hair changes the head area only;
// a swap changes head and body together.
export const SHIFT_FPS = 8;
export const SHIFT_SIDE = 64;
// Tuned on real footage of about ten people: turning, bowing, zooms and light changes stay below.
const BODY_CHANGED = 0.42;                    // other clothes...
const HEAD_TOUCHED = 0.1;                     // ...and at least something new above them
const BOTH_CHANGED = 0.22;                    // similar clothes: both areas change
const BOTH_SUDDEN = 0.2;                      // and do so within a quarter of a second
const WINDOW = 4; // frames compared on each side
const GAP = 5;    // frames skipped in between, so a quick morph counts as one step
const LUMA = 4;
const CHROMA = 8;
const BINS = LUMA * CHROMA * CHROMA;
// Fractions of the frame: middle 64% across; upper and lower half.
const X = [0.18, 0.82];
const AREAS = { head: [0.05, 0.5], body: [0.5, 0.97] };

// Black, a flash and the dark part of a fade show nobody. Compared with the rest of the clip:
const TOO_DARK = 0.45;
const TOO_BRIGHT = 2.2;
const NEAR_BLACK = 14;
const NEAR_WHITE = 245;

const luma = (rgb, o) => 0.299 * rgb[o] + 0.587 * rgb[o + 1] + 0.114 * rgb[o + 2];

// The two histogram bins a value in 0..1 falls between, and its share of the upper one.
function place(v, bins) {
  const p = Math.max(0, Math.min(bins - 1, v * bins - 0.5));
  const lo = Math.floor(p);
  return [lo, Math.min(bins - 1, lo + 1), p - lo];
}

// Chroma is taken relative to brightness and brightness relative to the whole frame's mean, so light
// changes cancel out and hair over the face hardly makes the clothes look different.
function areaColours(rgb, side) {
  const x0 = Math.round(side * X[0]);
  const x1 = Math.round(side * X[1]);
  const rows = Object.values(AREAS).map(([a, b]) => [Math.round(side * a), Math.round(side * b)]);
  let mean = 0;
  for (let p = 0; p < side * side; p++) mean += luma(rgb, p * 3) / (side * side);
  return rows.map(([y0, y1]) => {
    const hist = new Float64Array(BINS);
    const count = (y1 - y0) * (x1 - x0);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const o = (y * side + x) * 3;
        const Y = luma(rgb, o);
        const l = place(Y / (2 * mean + 1), LUMA);
        const cb = place((rgb[o + 2] - Y) / (Y + 32) + 0.5, CHROMA);
        const cr = place((rgb[o] - Y) / (Y + 32) + 0.5, CHROMA);
        for (let k = 0; k < 8; k++) {
          const i = k & 1;
          const j = (k >> 1) & 1;
          const m = k >> 2;
          const w = (i ? l[2] : 1 - l[2]) * (j ? cb[2] : 1 - cb[2]) * (m ? cr[2] : 1 - cr[2]);
          hist[(l[i] * CHROMA + cb[j]) * CHROMA + cr[m]] += w / count;
        }
      }
    }
    return hist;
  });
}

// frames: consecutive side x side RGB24 buffers. Returns how much head and body changed (0..1) at the
// moment of the largest lasting change, or null when the clip is too short to tell.
export function findAppearanceShift(frames, { fps = SHIFT_FPS, side = SHIFT_SIDE } = {}) {
  const light = frames.map(f => {
    let sum = 0;
    for (let o = 0; o < side * side * 3; o += 3) sum += luma(f, o);
    return sum / (side * side);
  });
  const usual = [...light].sort((a, b) => a - b)[Math.floor(light.length / 2)];
  const seen = frames.map((_, i) => i).filter(i =>
    light[i] > Math.max(NEAR_BLACK, usual * TOO_DARK) && light[i] < Math.min(NEAR_WHITE, usual * TOO_BRIGHT));
  const n = seen.length;
  if (n < 2 * WINDOW) return null;
  const gap = Math.min(GAP, n - 2 * WINDOW);
  const colours = seen.map(i => areaColours(frames[i], side));
  // Running totals per area, so the mean of any span is one subtraction.
  const sums = [0, 1].map(area => {
    const out = [new Float64Array(BINS)];
    for (const c of colours) out.push(out.at(-1).map((v, i) => v + c[area][i]));
    return out;
  });
  const distance = (area, a0, a1, b0, b1) => {
    const s = sums[area];
    let d = 0;
    for (let i = 0; i < BINS; i++) d += Math.abs((s[a1][i] - s[a0][i]) / (a1 - a0) - (s[b1][i] - s[b0][i]) / (b1 - b0));
    return d / 2;
  };
  const sudden = k => {
    let most = 0;
    for (let j = k - 1; j < Math.min(k + gap - 1, n - 2); j++) {
      most = Math.max(most, Math.min(...[0, 1].map(area => distance(area, j, j + 1, j + 2, j + 3))));
    }
    return most;
  };
  let best = null;
  for (let k = WINDOW; k + gap + WINDOW <= n; k++) {
    // Around this moment, and everything before vs. everything after: a turned head comes back.
    const [head, body] = [0, 1].map(area =>
      Math.min(distance(area, k - WINDOW, k, k + gap, k + gap + WINDOW), distance(area, 0, k, k + gap, n)));
    const changed = (body >= BODY_CHANGED && head >= HEAD_TOUCHED) ||
      (Math.min(head, body) >= BOTH_CHANGED && sudden(k) >= BOTH_SUDDEN);
    if (!best || (changed && !best.changed) || (changed === best.changed && head + body > best.head + best.body)) {
      best = { changed, head, body, at: (seen[k] + seen[k + gap]) / 2 / fps };
    }
  }
  const r = (v, d) => Number(v.toFixed(d));
  return { changed: best.changed, at: r(best.at, 1), head: r(best.head, 3), body: r(best.body, 3) };
}
