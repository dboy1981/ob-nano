// Standalone plain-backdrop keyer: cut one subject off an even backdrop, keep its floor shadow, return RGBA layers.
// Shared with OpenBacklot via `npm run sync:nano` (zero relative imports). No model, no platform API.

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const step = (lo, hi, v) => {
  const t = clamp((v - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};
const FLOOR_SHARE = 0.16; // part of the figure, from the soles up, where a darker backdrop is a shadow and not the figure

function median(values) {
  if (!values.length) return 0;
  values.sort((a, b) => a - b);
  return values[values.length >> 1];
}

// How a colour relates to the backdrop: k = brightness against it, off = what is left once brightness is removed (levels).
function relate(r, g, b, pr, pg, pb) {
  const k = (r * pr + g * pg + b * pb) / (pr * pr + pg * pg + pb * pb + 1e-6);
  const x = r - k * pr, y = g - k * pg, z = b - k * pb;
  return [k, Math.sqrt(x * x + y * y + z * z)];
}

// Mean over a (2r+1) square, edges repeated. `channels` interleaved.
export function boxBlur(src, w, h, r, channels = 1) {
  const n = 2 * r + 1;
  const mid = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let c = 0; c < channels; c++) {
    for (let y = 0; y < h; y++) {
      const at = x => (y * w + clamp(x, 0, w - 1)) * channels + c;
      let sum = 0;
      for (let x = -r; x <= r; x++) sum += src[at(x)];
      for (let x = 0; x < w; x++) {
        mid[(y * w + x) * channels + c] = sum / n;
        sum += src[at(x + r + 1)] - src[at(x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      const at = y => (clamp(y, 0, h - 1) * w + x) * channels + c;
      let sum = 0;
      for (let y = -r; y <= r; y++) sum += mid[at(y)];
      for (let y = 0; y < h; y++) {
        out[(y * w + x) * channels + c] = sum / n;
        sum += mid[at(y + r + 1)] - mid[at(y - r)];
      }
    }
  }
  return out;
}

/**
 * Learn the empty backdrop from small RGB24 frames spread over the clip.
 * Returns { ok:false, reason } when it is not one even colour or there is nothing in front of it.
 */
export function analyseBackdrop(frames, w, h) {
  const edge = Math.max(2, Math.round(Math.min(w, h) * 0.03));
  const rim = [];
  for (let y = 0; y < Math.round(h * 0.7); y++) {
    for (let x = 0; x < w; x++) if (y < edge || x < edge || x >= w - edge) rim.push((y * w + x) * 3);
  }
  const base = [0, 1, 2].map(c => median(frames.map(f => median(rim.map(i => f[i + c])))));
  const level = base[0] * 0.299 + base[1] * 0.587 + base[2] * 0.114;
  if (level < 45) return { ok: false, reason: 'dark', base };
  const even = frames.map(f => {
    let good = 0;
    for (const i of rim) {
      const [k, off] = relate(f[i], f[i + 1], f[i + 2], ...base);
      if (off < 16 && k > 0.72 && k < 1.28) good++;
    }
    return good / rim.length;
  }).sort((a, b) => a - b);
  const evenness = even[Math.floor(even.length * 0.25)];
  if (evenness < 0.85) return { ok: false, reason: 'not_plain', evenness, base };

  // Average what matches the backdrop at each spot, twice: first loosely, then against the smoothed result.
  let plate = new Float32Array(w * h * 3);
  for (let i = 0; i < plate.length; i++) plate[i] = base[i % 3];
  for (const [maxOff, minK, maxK] of [[16, 0.85, 1.25], [7, 0.94, 1.06]]) {
    const sum = new Float32Array(w * h * 3);
    const hits = new Float32Array(w * h);
    for (let p = 0, i = 0; p < w * h; p++, i += 3) {
      for (const f of frames) {
        const [k, off] = relate(f[i], f[i + 1], f[i + 2], plate[i], plate[i + 1], plate[i + 2]);
        if (off >= maxOff || k <= minK || k >= maxK) continue;
        for (let c = 0; c < 3; c++) sum[i + c] += f[i + c];
        hits[p]++;
      }
      // One or two hits behind a figure that hardly moves are more likely its own edge.
      if (hits[p] < Math.max(1, frames.length * 0.12)) {
        hits[p] = 0;
        sum[i] = sum[i + 1] = sum[i + 2] = 0;
      }
    }
    const next = new Float32Array(w * h * 3);
    const weight = new Float32Array(w * h);
    for (const r of [2, Math.round(w / 24), Math.round(w / 8), Math.round(w / 3)]) {
      const s = boxBlur(boxBlur(sum, w, h, r, 3), w, h, r, 3);
      const n = boxBlur(boxBlur(hits, w, h, r), w, h, r);
      for (let p = 0, i = 0; p < w * h; p++, i += 3) {
        if (weight[p] || n[p] < frames.length * 0.15) continue;
        weight[p] = 1;
        for (let c = 0; c < 3; c++) next[i + c] = s[i + c] / n[p];
      }
    }
    for (let p = 0, i = 0; p < w * h; p++, i += 3) if (!weight[p]) for (let c = 0; c < 3; c++) next[i + c] = base[c];
    plate = boxBlur(next, w, h, 2, 3);
  }

  let top = h, bottom = 0, covered = 0;
  const need = Math.max(2, Math.round(w * 0.012));
  for (const f of frames) {
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 3;
        const [k, off] = relate(f[i], f[i + 1], f[i + 2], plate[i], plate[i + 1], plate[i + 2]);
        if (off > 12 || k < 0.5) row++;
      }
      covered += row;
      if (row >= need) { top = Math.min(top, y); bottom = Math.max(bottom, y); }
    }
  }
  const coverage = covered / (w * h * frames.length);
  if (coverage < 0.004) return { ok: false, reason: 'empty', base };
  if (coverage > 0.75) return { ok: false, reason: 'not_plain', evenness, base };
  return {
    ok: true, plate, width: w, height: h, base: base.map(Math.round), evenness, coverage,
    floorTop: (bottom - FLOOR_SHARE * (bottom - top)) / h
  };
}

function enlarge(src, sw, sh, w, h, channels) {
  const out = new Float32Array(w * h * channels);
  for (let y = 0; y < h; y++) {
    const fy = clamp(((y + 0.5) * sh) / h - 0.5, 0, sh - 1), y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), v = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = clamp(((x + 0.5) * sw) / w - 0.5, 0, sw - 1), x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), u = fx - x0;
      for (let c = 0; c < channels; c++) {
        const a = src[(y0 * sw + x0) * channels + c], b = src[(y0 * sw + x1) * channels + c];
        const d = src[(y1 * sw + x0) * channels + c], e = src[(y1 * sw + x1) * channels + c];
        out[(y * w + x) * channels + c] = (a * (1 - u) + b * u) * (1 - v) + (d * (1 - u) + e * u) * v;
      }
    }
  }
  return out;
}

// How many set pixels lie within r (square), for growing and shrinking masks.
function countNear(mask, w, h, r, mid, out) {
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let sum = 0;
    for (let x = 0; x < Math.min(r, w); x++) sum += mask[o + x];
    for (let x = 0; x < w; x++) {
      if (x + r < w) sum += mask[o + x + r];
      mid[o + x] = sum;
      if (x - r >= 0) sum -= mask[o + x - r];
    }
  }
  const col = new Int32Array(w);
  for (let y = 0; y < Math.min(r, h); y++) for (let x = 0; x < w; x++) col[x] += mid[y * w + x];
  for (let y = 0; y < h; y++) {
    const o = y * w, add = y + r < h ? (y + r) * w : -1, drop = y - r >= 0 ? (y - r) * w : -1;
    for (let x = 0; x < w; x++) {
      if (add >= 0) col[x] += mid[add + x];
      out[o + x] = col[x];
      if (drop >= 0) col[x] -= mid[drop + x];
    }
  }
  return out;
}

const RAYS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

/**
 * A function that turns one RGB24 frame into RGBA: the figure, plus its floor shadow as translucent black.
 * shadow 0-1: how strongly the original shadow darkens the new floor. match 0-1: how far the figure takes on `scene`,
 * a small RGB24 picture { data, width, height } of the new backdrop. `stats.weak` = share of the edge that is close to
 * the old backdrop's colour.
 */
export function createKeyer({ width: w, height: h, backdrop, shadow = 0.6, match = 0.4, scene = null }) {
  const N = w * h;
  const P = enlarge(backdrop.plate, backdrop.width, backdrop.height, w, h, 3);
  const unit = Math.max(1, Math.min(w, h) / 1080); // sizes below are for 1080p
  const px = v => Math.max(1, Math.round(v * unit * Math.min(1, Math.min(w, h) / 720)));
  const floorY = Math.round(backdrop.floorTop * h);
  const sm = new Float32Array(N * 3), line = new Float32Array(N * 3);
  const like = new Uint8Array(N), sure = new Uint8Array(N), back = new Uint8Array(N), fore = new Uint8Array(N);
  const mid = new Int32Array(N), nearA = new Int32Array(N), nearB = new Int32Array(N), nearC = new Int32Array(N), queue = new Int32Array(N);
  const alpha = new Float32Array(N), raw = new Float32Array(N), inside = new Float32Array(N * 3);
  const Q = 4, qw = Math.ceil(w / Q), qh = Math.ceil(h / Q);
  const inner = px(4), outer = px(2), reach = px(4) + px(9), blurred = px(18);

  let light = null;
  const gain = [1, 1, 1];
  if (scene) {
    const mean = [0, 0, 0];
    for (let i = 0; i < scene.data.length; i++) mean[i % 3] += scene.data[i] / (scene.data.length / 3);
    const grey = mean[0] * 0.299 + mean[1] * 0.587 + mean[2] * 0.114;
    for (let c = 0; c < 3; c++) gain[c] = clamp(1 + match * (0.35 * (mean[c] / Math.max(grey, 1) - 1) + 0.22 * (grey / 150 - 1)), 0.75, 1.12);
    const soft = boxBlur(boxBlur(Float32Array.from(scene.data), scene.width, scene.height, Math.max(1, scene.width >> 5), 3),
      scene.width, scene.height, Math.max(1, scene.width >> 5), 3);
    light = enlarge(soft, scene.width, scene.height, qw, qh, 3);
  }

  return (frame, stats = {}) => {
    // Light smoothing takes the codec noise off before colours are compared.
    for (let y = 0; y < h; y++) {
      const o = y * w * 3, last = (w - 1) * 3;
      for (let j = 0; j < w * 3; j++) {
        line[o + j] = (frame[o + (j < 3 ? j : j - 3)] + 2 * frame[o + j] + frame[o + (j >= last ? j : j + 3)]) / 4;
      }
    }
    for (let y = 0; y < h; y++) {
      const o = y * w * 3, up = y ? o - w * 3 : o, dn = y < h - 1 ? o + w * 3 : o;
      for (let j = 0; j < w * 3; j++) sm[o + j] = (line[up + j] + 2 * line[o + j] + line[dn + j]) / 4;
    }
    for (let y = 0, p = 0, i = 0; y < h; y++) {
      const floor = y >= floorY;
      const lowK = floor ? 0.45 : 0.9, lowSure = floor ? 0.55 : 0.9;
      for (let x = 0; x < w; x++, p++, i += 3) {
        const pr = P[i], pg = P[i + 1], pb = P[i + 2], r = sm[i], g = sm[i + 1], b = sm[i + 2];
        const k = (r * pr + g * pg + b * pb) / (pr * pr + pg * pg + pb * pb);
        const dx = r - k * pr, dy = g - k * pg, dz = b - k * pb, off = dx * dx + dy * dy + dz * dz;
        like[p] = off < 49 && k > lowK && k < 1.06 ? 1 : 0;
        sure[p] = off < 14 && k > lowSure && k < 1.03 ? 1 : 0;
      }
    }

    // Backdrop = what looks like it and is connected to the picture edge...
    back.fill(0);
    let head = 0, tail = 0;
    const visit = p => { if (like[p] && !back[p]) { back[p] = 1; queue[tail++] = p; } };
    for (let x = 0; x < w; x++) { visit(x); visit(N - w + x); }
    for (let y = 0; y < h; y++) { visit(y * w); visit(y * w + w - 1); }
    while (head < tail) {
      const p = queue[head++], x = p % w;
      if (x) visit(p - 1);
      if (x < w - 1) visit(p + 1);
      if (p >= w) visit(p - w);
      if (p < N - w) visit(p + w);
    }
    // ...and enclosed gaps, such as between an arm and the head, when they match closely over a solid patch.
    const e = px(4);
    for (let p = 0; p < N; p++) sure[p] = sure[p] && !back[p] ? 1 : 0;
    countNear(sure, w, h, e, mid, nearA);
    const full = (2 * e + 1) ** 2;
    for (let p = 0; p < N; p++) fore[p] = nearA[p] === full ? 1 : 0;
    countNear(fore, w, h, e + 1, mid, nearA);
    for (let p = 0; p < N; p++) {
      if (nearA[p] && like[p]) back[p] = 1;
      fore[p] = back[p] ? 0 : 1;
    }
    // Loose specks are noise, and a loose patch in the backdrop's own hue is light on the floor or wall: neither is figure.
    let biggest = 0;
    const loose = [];
    sure.fill(0);
    for (let from = 0; from < N; from++) {
      if (!fore[from] || sure[from]) continue;
      head = tail = 0;
      queue[tail++] = from;
      sure[from] = 1;
      const grow = q => { if (fore[q] && !sure[q]) { sure[q] = 1; queue[tail++] = q; } };
      while (head < tail) {
        const q = queue[head++], x = q % w;
        if (x) grow(q - 1);
        if (x < w - 1) grow(q + 1);
        if (q >= w) grow(q - w);
        if (q < N - w) grow(q + w);
      }
      if (tail > biggest) biggest = tail;
      let tint = 0;
      for (let j = 0; j < tail; j++) {
        const i = queue[j] * 3;
        tint += relate(sm[i], sm[i + 1], sm[i + 2], P[i], P[i + 1], P[i + 2])[1];
      }
      if (tail < N * 0.0002 || tint / tail < 9) loose.push(queue.slice(0, tail));
    }
    for (const patch of loose) if (patch.length < biggest) for (const q of patch) { fore[q] = 0; back[q] = 1; }
    stats.loose = loose.length;

    // Edge band: how much of each pixel is figure, judged against the colour just inside the edge.
    countNear(back, w, h, inner, mid, nearA);
    countNear(fore, w, h, outer, mid, nearB);
    countNear(back, w, h, blurred, mid, nearC);
    const tone = new Uint8ClampedArray(N * 4);
    let band = 0, weak = 0, rim = 0;
    // A moving limb fades into the backdrop over many pixels. Judge those against the colour well inside the figure:
    // on the line from backdrop to that colour they are a mix of both, off that line they are a detail of the figure.
    const deep = [0, 0, 0];
    const mixed = (p, x, y) => {
      const i = p * 3, ux = sm[i] - P[i], uy = sm[i + 1] - P[i + 1], uz = sm[i + 2] - P[i + 2], all = ux * ux + uy * uy + uz * uz;
      const found = [];
      for (const [rx, ry] of RAYS) {
        let left = 3; // near, and a little deeper: one of them is likely free of prints, stripes and folds
        for (let d = 1; d <= blurred * 2 && left; d++) {
          const nx = x + rx * d, ny = y + ry * d;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) break;
          const q = (ny * w + nx) * 3;
          if (nearC[q / 3]) continue;
          left--;
          d += inner;
          const vx = sm[q] - P[i], vy = sm[q + 1] - P[i + 1], vz = sm[q + 2] - P[i + 2], len = vx * vx + vy * vy + vz * vz;
          const t = (ux * vx + uy * vy + uz * vz) / Math.max(len, 1);
          const fit = step(26, 44, Math.sqrt(len)) * (1 - step(8, 16, Math.sqrt(Math.max(0, all - t * t * len))));
          if (fit >= 0.05) found.push([t, fit, q]);
        }
      }
      if (!found.length) return null;
      // Lean towards the colours that leave the pixel solid, so that prints and shading are not taken for a fade.
      found.sort((m, n) => m[0] - n[0]);
      const [share, sureness, q] = found[Math.floor(found.length * 0.85)];
      deep[0] = sm[q]; deep[1] = sm[q + 1]; deep[2] = sm[q + 2];
      return { share: clamp(share, 0, 1), sureness };
    };
    for (let y = 0, p = 0; y < h; y++) {
      for (let x = 0; x < w; x++, p++) {
        raw[p] = alpha[p] = nearB[p] && !nearA[p] ? 1 : 0;
        if (!nearB[p] || !nearA[p]) continue;
        const i = p * 3, j = band * 3;
        let fr = 0, fg = 0, fb = 0, n = 0;
        for (const [rx, ry] of RAYS) {
          for (let d = 1; d <= reach; d++) {
            const nx = x + rx * d, ny = y + ry * d;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) break;
            const q = ny * w + nx;
            if (nearA[q]) continue;
            const s = 1 / d;
            fr += sm[q * 3] * s; fg += sm[q * 3 + 1] * s; fb += sm[q * 3 + 2] * s; n += s;
            break;
          }
        }
        const hard = clamp((1 - nearCount(back, w, h, x, y)) * 1.25 - 0.15, 0, 1);
        let a = hard;
        inside[j] = -1;
        if (n) {
          const pr = P[i], pg = P[i + 1], pb = P[i + 2];
          inside[j] = fr /= n; inside[j + 1] = fg /= n; inside[j + 2] = fb /= n;
          const vx = fr - pr, vy = fg - pg, vz = fb - pb, len = vx * vx + vy * vy + vz * vz;
          const soft = ((frame[i] - pr) * vx + (frame[i + 1] - pg) * vy + (frame[i + 2] - pb) * vz) / Math.max(len, 1);
          const trust = step(14, 36, Math.sqrt(len));
          // On the floor a dark pixel outside the sole is shadow, not boot.
          const s = y >= floorY && back[p] ? Math.min(soft, hard) : soft;
          a = clamp((clamp(s, 0, 1) * trust + hard * (1 - trust) - 0.05) / 0.9, 0, 1);
        }
        const far = y < floorY || !back[p] ? mixed(p, x, y) : null;
        if (far && far.sureness > 0) {
          a += (clamp((far.share - 0.24) / 0.66, 0, 1) - a) * far.sureness;
          for (let c = 0; c < 3; c++) inside[j + c] = n ? inside[j + c] + (deep[c] - inside[j + c]) * far.sureness : deep[c];
        }
        if (n && Math.hypot(fr - P[i], fg - P[i + 1], fb - P[i + 2]) < 20) weak++;
        raw[p] = a;
        queue[band++] = p;
      }
    }
    stats.weak = band ? weak / band : 0;
    // Follow the fade inwards from the edge, as far as it goes.
    sure.fill(0);
    rim = band;
    for (let m = 0; m < band; m++) sure[queue[m]] = 1;
    for (let m = 0; m < band; m++) {
      const from = queue[m];
      if (raw[from] > 0.97) continue;
      const fx = from % w;
      for (const q of [fx ? from - 1 : from, fx < w - 1 ? from + 1 : from, from >= w ? from - w : from, from < N - w ? from + w : from]) {
        if (sure[q] || !fore[q] || !nearC[q]) continue;
        sure[q] = 1;
        const far = mixed(q, q % w, (q / w) | 0);
        if (!far) continue;
        const a = 1 + (clamp((far.share - 0.24) / 0.66, 0, 1) - 1) * far.sureness;
        if (a > 0.97) continue;
        raw[q] = a;
        for (let c = 0; c < 3; c++) inside[band * 3 + c] = deep[c];
        queue[band++] = q;
      }
    }
    // The sharp edge gets a light smoothing, the long fade behind it a wider one.
    const wide = px(2);
    for (let m = 0; m < band; m++) {
      const p = queue[m], x = p % w, y = (p / w) | 0, r = m < rim ? 1 : wide;
      let sum = 0, all = 0;
      for (let j = Math.max(0, y - r); j <= Math.min(h - 1, y + r); j++) {
        for (let i = Math.max(0, x - r); i <= Math.min(w - 1, x + r); i++) {
          const s = (r + 1 - Math.abs(i - x)) * (r + 1 - Math.abs(j - y));
          sum += raw[j * w + i] * s; all += s;
        }
      }
      alpha[p] = sum / all;
    }
    for (let p = 0; p < N; p++) {
      if (!nearB[p] || nearA[p]) continue;
      tone[p * 4] = frame[p * 3]; tone[p * 4 + 1] = frame[p * 3 + 1]; tone[p * 4 + 2] = frame[p * 3 + 2];
    }
    for (let m = 0; m < band; m++) {
      const p = queue[m], a = alpha[p], t = step(0.45, 0.98, a);
      for (let c = 0; c < 3; c++) {
        const clean = (frame[p * 3 + c] - (1 - a) * P[p * 3 + c]) / Math.max(a, 0.3);
        tone[p * 4 + c] = inside[m * 3] < 0 ? clean : clean * t + inside[m * 3 + c] * (1 - t);
      }
    }

    // Shadow and edge light vary slowly, so a quarter of the size is enough.
    const seen = new Float32Array(qw * qh), dark = new Float32Array(qw * qh), open = new Float32Array(qw * qh);
    for (let y = 0; y < qh; y++) {
      for (let x = 0; x < qw; x++) {
        const q = y * qw + x, p = Math.min(h - 1, y * Q + 1) * w + Math.min(w - 1, x * Q + 1), i = p * 3;
        open[q] = 1 - alpha[p];
        if (y * Q < floorY - px(40) || nearB[p]) continue;
        const k = (sm[i] * P[i] + sm[i + 1] * P[i + 1] + sm[i + 2] * P[i + 2]) / (P[i] ** 2 + P[i + 1] ** 2 + P[i + 2] ** 2);
        seen[q] = 1;
        dark[q] = clamp(k + 0.015, 0.4, 1);
      }
    }
    const r1 = Math.max(1, Math.round(px(7) / Q));
    const sd = boxBlur(boxBlur(dark, qw, qh, r1), qw, qh, r1), sn = boxBlur(boxBlur(seen, qw, qh, r1), qw, qh, r1);
    const rimLight = light ? boxBlur(boxBlur(open, qw, qh, 2), qw, qh, 2) : null;
    const power = shadow * 5.3;
    const shade = new Float32Array(qw * qh);
    for (let y = 0; y < qh; y++) {
      const fade = clamp((y * Q - floorY + px(40)) / px(90), 0, 1);
      for (let x = 0; x < qw; x++) {
        const q = y * qw + x;
        shade[q] = power && fade ? fade * (1 - (sn[q] > 0.02 ? sd[q] / sn[q] : 0.85) ** power) : 0;
      }
    }

    for (let y = 0, p = 0, o = 0; y < h; y++) {
      const fy = clamp((y - 1) / Q, 0, qh - 1), y0 = Math.floor(fy), y1 = Math.min(qh - 1, y0 + 1), v = fy - y0;
      for (let x = 0; x < w; x++, p++, o += 4) {
        const a = alpha[p];
        if (a === 0 && y < floorY - px(40)) continue;
        const fx = clamp((x - 1) / Q, 0, qw - 1), x0 = Math.floor(fx), x1 = Math.min(qw - 1, x0 + 1), u = fx - x0;
        const q00 = y0 * qw + x0, q01 = y0 * qw + x1, q10 = y1 * qw + x0, q11 = y1 * qw + x1;
        const mix = m => (m[q00] * (1 - u) + m[q01] * u) * (1 - v) + (m[q10] * (1 - u) + m[q11] * u) * v;
        const total = 1 - (1 - (shade[q00] || shade[q11] || shade[q01] || shade[q10] ? mix(shade) : 0)) * (1 - a);
        if (a > 0) {
          const wrap = rimLight ? 0.55 * match * clamp(mix(rimLight), 0, 1) : 0;
          const share = a / total;
          for (let c = 0; c < 3; c++) {
            let t = tone[o + c] * gain[c];
            if (wrap) t += (light[q00 * 3 + c] - t) * wrap;
            tone[o + c] = t * share;
          }
        } else tone[o] = tone[o + 1] = tone[o + 2] = 0;
        tone[o + 3] = total * 255 + 0.5;
      }
    }
    return tone;
  };
}

// Share of backdrop in the 3x3 around a pixel.
function nearCount(mask, w, h, x, y) {
  let n = 0, all = 0;
  for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++) {
    for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) { n += mask[j * w + i]; all++; }
  }
  return n / all;
}
