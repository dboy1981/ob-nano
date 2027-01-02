// Pure, zero-dependency search for the best cut between two takes that overlap in time, such as two generated
// halves of one dance. Poses are compared by the figure's outline, so a shared backdrop cannot raise the score.
// Made for one person on a plain backdrop. Anything else is reported as unreliable instead of guessed.
// Input: planar YUV 4:4:4 frames (limited range) of the same size; a[i] and b[i] show the same moment.

const EDGE = 4;                 // columns at each side that show the backdrop
const MASK_FROM = 10;           // difference from the backdrop where the figure starts to count ...
const MASK_RANGE = 20;          // ... and the further difference where it counts fully
const STRAY = 24;               // a backdrop column this far from the usual backdrop is not backdrop
const BUSY_SHARE = 0.08;
const TOUCH_SHARE = 0.015;
const MIN_SCORE = 0.66;
const MAX_ZOOM = 1.18;
const MAX_SHIFT = 0.12;
const MIN_GAP = 3;              // frames between two candidates

const REASONS = {
  SIZE: '两段画面大小不同，无法比较',
  BUSY: '背景不够干净，分不清人物轮廓',
  MANY: '画面里像是不止一个人或物体',
  EMPTY: '没有找到人物，可能和背景颜色太接近',
  EDGE: '人物贴边或没有完整入画',
  POSE: '重叠处的姿势对不上，请核对第二段的起点',
  RANGE: '两段人物的大小或位置相差太多'
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, d) => Number(v.toFixed(d));
const median = list => {
  const s = Float64Array.from(list).sort();
  return s.length ? s[s.length >> 1] : 0;
};

// Usual backdrop colour of every row at the left and right edge. The middle value over time ignores passing limbs.
function backdrop(frames, W, H) {
  const out = new Float64Array(H * 6);
  for (let y = 0; y < H; y++) {
    for (let side = 0; side < 2; side++) {
      for (let c = 0; c < 3; c++) {
        const seen = [];
        for (const f of frames) {
          for (let k = 0; k < EDGE; k++) seen.push(f[c * W * H + y * W + (side ? W - 1 - k : k)]);
        }
        out[y * 6 + side * 3 + c] = median(seen);
      }
    }
  }
  return out;
}

const apart = (f, n, p, base, o) => Math.max(
  Math.abs(f[p] - base[o]), 2 * Math.abs(f[n + p] - base[o + 1]), 2 * Math.abs(f[2 * n + p] - base[o + 2]));

// Share of edge pixels that do not show the usual backdrop.
function strayShare(f, base, W, H) {
  let stray = 0;
  for (let y = 0; y < H; y++) {
    for (let k = 0; k < EDGE; k++) {
      if (apart(f, W * H, y * W + k, base, y * 6) > STRAY) stray++;
      if (apart(f, W * H, y * W + W - 1 - k, base, y * 6 + 3) > STRAY) stray++;
    }
  }
  return stray / (H * EDGE * 2);
}

// Soft outline of the figure, 0..1 per pixel. Specks are dropped; `second` is the size of the next largest part.
function figure(f, base, W, H) {
  const n = W * H;
  const mask = new Float32Array(n);
  const here = new Float64Array(3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const k = x / (W - 1);
      for (let c = 0; c < 3; c++) here[c] = base[y * 6 + c] * (1 - k) + base[y * 6 + 3 + c] * k;
      mask[y * W + x] = clamp((apart(f, n, y * W + x, here, 0) - MASK_FROM) / MASK_RANGE, 0, 1);
    }
  }
  const part = new Int32Array(n);
  const sizes = [0];
  const stack = [];
  for (let start = 0; start < n; start++) {
    if (part[start] || mask[start] < 0.5) continue;
    const id = sizes.length;
    let size = 0;
    part[start] = id;
    stack.push(start);
    while (stack.length) {
      const p = stack.pop();
      const x = p % W;
      size++;
      for (const q of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, p - W, p + W]) {
        if (q >= 0 && q < n && !part[q] && mask[q] >= 0.5) { part[q] = id; stack.push(q); }
      }
    }
    sizes.push(size);
  }
  const [largest = 0, second = 0] = sizes.slice(1).sort((a, b) => b - a);
  let area = 0;
  let edge = 0;
  for (let p = 0; p < n; p++) {
    if (part[p] && sizes[part[p]] < largest * 0.03) mask[p] = 0;
    if (mask[p] < 0.5) continue;
    area++;
    if (p < W || p >= n - W) edge++;
  }
  return { mask, area: area / n, second: largest ? second / largest : 0, edge: edge / W };
}

// Where the figure stands: head-to-toe height, vertical middle and horizontal middle.
function stance(mask, W, H) {
  const cols = new Float64Array(W);
  let top = -1;
  let bottom = 0;
  let total = 0;
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) { row += mask[y * W + x]; cols[x] += mask[y * W + x]; }
    total += row;
    if (row >= 1.5) { if (top < 0) top = y; bottom = y; }
  }
  let x = 0;
  for (let sum = 0; x < W - 1 && (sum += cols[x]) < total / 2;) x++;
  return { height: Math.max(1, bottom - top + 1), y: (top + bottom) / 2, x };
}

// Overlap of outline p with outline q after scaling q about the picture centre and shifting it: 1 = identical.
function overlap(p, q, W, H, [zoom, dx, dy]) {
  const cx = (W - 1) / 2;
  const cy = (H - 1) / 2;
  let both = 0;
  let any = 0;
  for (let y = 0; y < H; y++) {
    const v = cy + (y - cy - dy) / zoom;
    const y0 = Math.floor(v);
    const fy = v - y0;
    for (let x = 0; x < W; x++) {
      const u = cx + (x - cx - dx) / zoom;
      const x0 = Math.floor(u);
      let m = 0;
      if (x0 >= 0 && y0 >= 0 && x0 < W - 1 && y0 < H - 1) {
        const fx = u - x0;
        const o = y0 * W + x0;
        m = (q[o] * (1 - fx) + q[o + 1] * fx) * (1 - fy) + (q[o + W] * (1 - fx) + q[o + W + 1] * fx) * fy;
      }
      const r = p[y * W + x];
      both += r < m ? r : m;
      any += r > m ? r : m;
    }
  }
  return any ? both / any : 0;
}

// Start from the two stances, then walk to the best overlap with ever smaller steps.
function fit(p, q, W, H) {
  const a = stance(p, W, H);
  const b = stance(q, W, H);
  const limits = [[1 / MAX_ZOOM, MAX_ZOOM], [-MAX_SHIFT * W, MAX_SHIFT * W], [-MAX_SHIFT * H, MAX_SHIFT * H]];
  const inside = at => at.map((v, i) => clamp(v, ...limits[i]));
  const from = zoom => inside([zoom,
    a.x - ((b.x - (W - 1) / 2) * zoom + (W - 1) / 2),
    a.y - ((b.y - (H - 1) / 2) * zoom + (H - 1) / 2)]);
  let best = { score: -1, at: null };
  const consider = at => {
    const score = overlap(p, q, W, H, at);
    if (score <= best.score) return false;
    best = { score, at };
    return true;
  };
  consider([1, 0, 0]);
  for (const zoom of [a.height / b.height, 1]) {
    for (const nudge of [-0.05, -0.025, 0, 0.025, 0.05]) {
      const [z, x, y] = from(zoom);
      consider(inside([z, x + nudge * W, y]));
    }
  }
  let step = [0.03, 0.02 * W, 0.015 * H];
  while (step[0] > 0.0015) {
    let moved = false;
    for (let i = 0; i < 3; i++) {
      for (const sign of [1, -1]) {
        const at = [...best.at];
        at[i] += sign * step[i];
        if (consider(inside(at))) { moved = true; break; }
      }
    }
    if (!moved) step = step.map(s => s / 2);
  }
  const atLimit = best.at.some((v, i) => v <= limits[i][0] + 1e-9 || v >= limits[i][1] - 1e-9);
  return { ...best, atLimit };
}

// Brightness ratio and colour offset where both pictures show the same thing: backdrop on backdrop, figure on figure.
function colour(fa, fb, p, q, W, H, [zoom, dx, dy]) {
  const n = W * H;
  const sum = [0, 0, 0, 0, 0, 0];
  let count = 0;
  for (let y = 0; y < H; y++) {
    const v = Math.round((H - 1) / 2 + (y - (H - 1) / 2 - dy) / zoom);
    if (v < 0 || v >= H) continue;
    for (let x = 0; x < W; x++) {
      const u = Math.round((W - 1) / 2 + (x - (W - 1) / 2 - dx) / zoom);
      if (u < 0 || u >= W) continue;
      const i = y * W + x;
      const j = v * W + u;
      if (!(p[i] === 0 && q[j] === 0) && !(p[i] === 1 && q[j] === 1)) continue;
      count++;
      for (let c = 0; c < 3; c++) { sum[c] += fa[c * n + i]; sum[c + 3] += fb[c * n + j]; }
    }
  }
  if (!count) return { brightness: 1, cb: 0, cr: 0 };
  const [ya, ua, va, yb, ub, vb] = sum.map(s => s / count);
  return {
    brightness: round(clamp(Math.max(1, ya - 16) / Math.max(1, yb - 16), 0.7, 1.4), 3),
    cb: round(clamp(ua - ub, -24, 24), 1),
    cr: round(clamp(va - vb, -24, 24), 1)
  };
}

/**
 * Rank the moments where a cut from take `a` to take `b` is least visible.
 * @returns {{reliable:boolean, reasons:{code:string,message:string}[], seams:{index:number,score:number,align?:object}[]}}
 * `align` moves `b` onto `a`: zoom about the picture centre, then x/y as fractions of the picture (right/down positive),
 * brightness as a factor and cb/cr as 8-bit offsets. It is left out when the result is not reliable.
 */
export function findSeams({ a, b, width: W, height: H, limit = 3 }) {
  const reasons = [];
  const fail = code => { if (!reasons.some(r => r.code === code)) reasons.push({ code, message: REASONS[code] }); };
  const count = Math.min(a.length, b.length);
  const size = W * H * 3;
  if (!count || [...a, ...b].some(f => f.length !== size)) {
    fail('SIZE');
    return { reliable: false, reasons, seams: [] };
  }
  const takes = [a, b].map(list => {
    const frames = list.slice(0, count);
    const base = backdrop(frames, W, H);
    const stray = frames.map(f => strayShare(f, base, W, H));
    const figures = frames.map(f => figure(f, base, W, H));
    if (median(stray) > BUSY_SHARE || median(figures.map(f => f.area)) > 0.55) fail('BUSY');
    else if (median(figures.map(f => f.second)) > 0.3) fail('MANY');
    if (median(figures.map(f => f.area)) < 0.015) fail('EMPTY');
    return { frames, figures, whole: figures.map((f, i) => f.edge <= 0.03 && stray[i] <= TOUCH_SHARE) };
  });

  const ranked = [];
  for (let i = 0; i < count; i++) {
    const [p, q] = takes.map(t => t.figures[i].mask);
    ranked.push({ i, whole: takes.every(t => t.whole[i]), ...fit(p, q, W, H) });
  }
  // A moment where the figure is cut off by the frame is only offered when there is nothing else.
  ranked.sort((x, y) => Number(y.whole) - Number(x.whole) || y.score - x.score);
  const picked = [];
  for (const r of ranked) {
    if (picked.length >= limit) break;
    if (picked.length && (!r.whole || r.score < MIN_SCORE)) continue;
    if (picked.every(k => Math.abs(k.i - r.i) >= MIN_GAP)) picked.push(r);
  }
  if (!reasons.length) {
    if (!picked[0].whole) fail('EDGE');
    else if (picked[0].score < MIN_SCORE) fail('POSE');
    else if (picked[0].atLimit) fail('RANGE');
  }
  const reliable = !reasons.length;
  return {
    reliable,
    reasons,
    seams: picked.filter(r => !reliable || !r.atLimit).map(r => ({
      index: r.i,
      score: round(r.score, 3),
      ...(reliable && {
        align: {
          zoom: round(r.at[0], 4), x: round(r.at[1] / W, 4), y: round(r.at[2] / H, 4),
          ...colour(takes[0].frames[r.i], takes[1].frames[r.i], takes[0].figures[r.i].mask, takes[1].figures[r.i].mask, W, H, r.at)
        }
      })
    }))
  };
}
