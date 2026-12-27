// Dependency-free RGBA preparation. All coordinates are in the upright source.
const byte = (v) => Math.min(255, Math.max(0, Math.round(v)));
const luma = (p, i) => (p[i] * 77 + p[i + 1] * 150 + p[i + 2] * 29) >> 8;
const pixel = (w, x, y) => (y * w + x) * 4;
export function subjectBounds({ data, width: w, height: h }) {
  let x0 = w,
    x1 = -1,
    y0 = h,
    y1 = -1,
    count = 0;
  for (let y = 0, i = 3; y < h; y++)
    for (let x = 0; x < w; x++, i += 4) {
      if (data[i] < 128) continue;
      count++;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  return count
    ? { box: [x0, y0, x1 - x0 + 1, y1 - y0 + 1], coverage: Math.round((1000 * count) / (w * h)) / 1000 }
    : null;
}

// Estimate a uniform backdrop from four corner patches. A colour key also
// reaches enclosed areas (e.g. handles and coin holes), unlike a border flood.
function corners({ data, width: w, height: h }) {
  const channels = [[], [], []];
  const n = Math.max(1, Math.min(24, Math.round(Math.min(w, h) * 0.04)));
  for (const y of [0, h - n])
    for (const x of [0, w - n]) {
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) {
          const k = pixel(w, x + i, y + j);
          for (let c = 0; c < 3; c++) channels[c].push(data[k + c]);
        }
    }
  return channels.map((a) => a.sort((a, b) => a - b)[Math.floor(a.length / 2)]);
}

export function keyPhoto(photo, { key, tolerance = 30, feather = 12, gains = [1, 1, 1] } = {}, mask) {
  const { data, width: w, height: h } = photo;
  const bg = key === 'auto' ? corners(photo) : key;
  const out = Buffer.from(data);
  for (let i = 0; i < out.length; i += 4) {
    let a = data[i + 3];
    if (bg) {
      const dr = data[i] - bg[0],
        dg = data[i + 1] - bg[1],
        db = data[i + 2] - bg[2];
      const t = (Math.sqrt(dr * dr + dg * dg + db * db) - tolerance) / feather;
      a *= Math.min(1, Math.max(0, t));
    }
    if (mask) a *= ((luma(mask.data, i) / 255) * mask.data[i + 3]) / 255;
    for (let c = 0; c < 3; c++) out[i + c] = byte(data[i + c] * gains[c]);
    out[i + 3] = byte(a);
  }
  return { data: out, width: w, height: h, background: bg };
}

// Bounded integer translation for tripod bursts. Normalised correlation
// tolerates exposure differences. Reject ambiguous or unrelated sources.
export function alignPhoto(a, b, radius = 24) {
  const { width: w, height: h } = a;
  if (w !== b.width || h !== b.height) throw new RangeError('Image dimensions differ');
  const margin = Math.min(radius, Math.floor(Math.min(w, h) / 5));
  const sample = Math.max(1, Math.floor(Math.sqrt(w * h) / 104));
  const points = [];
  for (let y = margin; y < h - margin; y += sample)
    for (let x = margin; x < w - margin; x += sample) {
      const i = pixel(w, x, y);
      if (a.data[i + 3] > 127) points.push(i);
    }
  const pixels = points.map((i) => luma(a.data, i));
  const mean = pixels.reduce((z, v) => z + v, 0) / points.length;
  let total = 0;
  for (let j = 0; j < pixels.length; j++) {
    pixels[j] -= mean;
    total += pixels[j] * pixels[j];
  }
  if (points.length < 32 || total < points.length * 9) return null;
  let best = -2,
    dx = 0,
    dy = 0;
  for (let step = Math.max(1, Math.ceil(margin / 8)); ; step = Math.max(1, Math.floor(step / 2))) {
    const u = dx,
      v = dy,
      n = best === -2 ? Math.floor(margin / step) : 3;
    for (let j = -n; j <= n; j++)
      for (let i = -n; i <= n; i++) {
        const x = u + i * step,
          y = v + j * step;
        if (Math.abs(x) > margin || Math.abs(y) > margin) continue;
        const offset = pixel(w, x, y);
        let sum = 0,
          sq = 0,
          cross = 0;
        for (let k = 0; k < points.length; k++) {
          const val = luma(b.data, points[k] + offset);
          sum += val;
          sq += val * val;
          cross += pixels[k] * val;
        }
        const score = cross / Math.sqrt(total * Math.max(1, sq - (sum * sum) / points.length));
        if (score > best + 1e-9 || (Math.abs(score - best) < 1e-9 && x * x + y * y < dx * dx + dy * dy)) {
          best = score;
          dx = x;
          dy = y;
        }
      }
    if (step === 1) break;
  }
  return best < 0.6 ? null : { dx, dy, correlation: Math.round(best * 1000) / 1000 };
}

function detail(p, i, stride) {
  return Math.abs(4 * luma(p, i) - luma(p, i - 4) - luma(p, i + 4) - luma(p, i - stride) - luma(p, i + stride));
}
function weight(p, i, w, x, y, h, mode) {
  if (mode === 'exposure') return 0.02 + 1 - Math.abs(luma(p, i) - 127.5) / 127.5;
  if (mode !== 'focus' || x < 2 || x >= w - 2 || y < 2 || y >= h - 2) return 1;
  const row = w * 4;
  let sharp = 0;
  for (const j of [i, i + 4, i - 4, i + row, i - row]) sharp += detail(p, j, row);
  return 1 + Math.min(1000, sharp) ** 2;
}

export function fusePhotos(ref, others, mode = 'focus') {
  const { width: w, height: h, data } = ref;
  const offsets = others.map((b) => alignPhoto(ref, b));
  if (offsets.includes(null)) return null;
  const out = Buffer.from(data);
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i += 4) {
      let sum = weight(data, i, w, x, y, h, mode),
        r = data[i] * sum,
        g = data[i + 1] * sum,
        b = data[i + 2] * sum;
      for (let j = 0; j < others.length; j++) {
        const xx = x + offsets[j].dx,
          yy = y + offsets[j].dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const k = pixel(w, xx, yy),
          src = others[j].data;
        const amount = (weight(src, k, w, xx, yy, h, mode) * src[k + 3]) / 255;
        r += src[k] * amount;
        g += src[k + 1] * amount;
        b += src[k + 2] * amount;
        sum += amount;
      }
      out[i] = byte(r / sum);
      out[i + 1] = byte(g / sum);
      out[i + 2] = byte(b / sum);
    }
  return { data: out, width: w, height: h, offsets };
}

export function trimPhoto(photo, bounds) {
  const [x, y, width, height] = bounds.box;
  const data = Buffer.alloc(width * height * 4);
  for (let j = 0; j < height; j++) {
    const a = pixel(photo.width, x, y + j);
    data.set(photo.data.subarray(a, a + 4 * width), 4 * width * j);
  }
  return { data, width, height };
}
