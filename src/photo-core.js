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

// Mid-edge backdrop sampling avoids corner watermarks/logos while remaining pure JS.
function edgeBackdrop({ data, width: w, height: h }) {
  const band = Math.max(1, Math.min(20, Math.round(Math.min(w, h) * 0.03)));
  const xStart = Math.floor(w * 0.2),
    xEnd = Math.max(xStart + 1, Math.ceil(w * 0.8));
  const yStart = Math.floor(h * 0.2),
    yEnd = Math.max(yStart + 1, Math.ceil(h * 0.8));
  const stepX = Math.max(1, Math.floor((xEnd - xStart) / 48));
  const stepY = Math.max(1, Math.floor((yEnd - yStart) / 48));
  const samples = [];
  const push = (x, y) => {
    const k = pixel(w, x, y);
    const r = data[k],
      g = data[k + 1],
      b = data[k + 2];
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    samples.push([r, g, b, sat]);
  };
  for (let x = xStart; x < xEnd; x += stepX) {
    for (let d = 0; d < band; d += Math.max(1, Math.floor(band / 4))) {
      push(x, d);
      push(x, h - 1 - d);
    }
  }
  for (let y = yStart; y < yEnd; y += stepY) {
    for (let d = 0; d < band; d += Math.max(1, Math.floor(band / 4))) {
      push(d, y);
      push(w - 1 - d, y);
    }
  }
  if (!samples.length) return corners({ data, width: w, height: h });
  const neutral = samples.filter((s) => s[3] < 36);
  const pool = neutral.length >= samples.length * 0.45 ? neutral : samples;
  return [0, 1, 2].map((c) => {
    const vals = pool.map((s) => s[c]).sort((a, b) => a - b);
    return vals[Math.floor(vals.length / 2)];
  });
}

// Keep only the dominant central connected foreground component while preserving inner holes and edge feathering.
function retainCentralComponent(out, w, h) {
  const n = w * h;
  const labels = new Int32Array(n);
  const stack = new Int32Array(n);
  let nextLabel = 0;
  let bestLabel = 0;
  let bestScore = -1;
  for (let start = 0; start < n; start++) {
    if (labels[start] !== 0 || out[start * 4 + 3] < 128) continue;
    nextLabel++;
    let top = 0;
    stack[top++] = start;
    labels[start] = nextLabel;
    let area = 0,
      sumX = 0,
      sumY = 0;
    while (top > 0) {
      const p = stack[--top];
      const y = (p / w) | 0;
      const x = p - y * w;
      area++;
      sumX += x;
      sumY += y;
      if (x > 0 && labels[p - 1] === 0 && out[(p - 1) * 4 + 3] >= 128) {
        labels[p - 1] = nextLabel;
        stack[top++] = p - 1;
      }
      if (x + 1 < w && labels[p + 1] === 0 && out[(p + 1) * 4 + 3] >= 128) {
        labels[p + 1] = nextLabel;
        stack[top++] = p + 1;
      }
      if (y > 0 && labels[p - w] === 0 && out[(p - w) * 4 + 3] >= 128) {
        labels[p - w] = nextLabel;
        stack[top++] = p - w;
      }
      if (y + 1 < h && labels[p + w] === 0 && out[(p + w) * 4 + 3] >= 128) {
        labels[p + w] = nextLabel;
        stack[top++] = p + w;
      }
    }
    const dx = (sumX / area / w - 0.5) * 2;
    const dy = (sumY / area / h - 0.5) * 2;
    const score = area / (1 + 2.5 * (dx * dx + dy * dy));
    if (score > bestScore) {
      bestScore = score;
      bestLabel = nextLabel;
    }
  }
  if (!bestLabel) return;
  // Build a 2-pixel halo around the chosen component so antialiased edges survive while external specks/watermarks drop.
  const keep = new Uint8Array(n);
  for (let p = 0; p < n; p++) if (labels[p] === bestLabel) keep[p] = 1;
  for (let pass = 0; pass < 2; pass++) {
    const prev = Uint8Array.from(keep);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const p = row + x;
        if (prev[p]) continue;
        if (
          (x > 0 && prev[p - 1]) ||
          (x + 1 < w && prev[p + 1]) ||
          (y > 0 && prev[p - w]) ||
          (y + 1 < h && prev[p + w])
        ) {
          keep[p] = 1;
        }
      }
    }
  }
  for (let p = 0; p < n; p++) {
    if (!keep[p]) out[p * 4 + 3] = 0;
  }
}

export function keyPhoto(
  photo,
  { key, tolerance = 30, feather = 12, gains = [1, 1, 1], isolateSubject = false } = {},
  mask
) {
  const { data, width: w, height: h } = photo;
  const bg = key === 'auto' ? (isolateSubject ? edgeBackdrop(photo) : corners(photo)) : key;
  const out = Buffer.from(data);
  const bgLuma = bg ? (bg[0] * 77 + bg[1] * 150 + bg[2] * 29) >> 8 : 0;
  const suppressShadows = Boolean(isolateSubject && bg && bgLuma >= 60);
  const lumGrid = suppressShadows ? new Uint8Array(w * h) : null;
  if (lumGrid) {
    for (let p = 0, i = 0; p < lumGrid.length; p++, i += 4) lumGrid[p] = luma(data, i);
  }
  const chromaLimit = Math.max(18, tolerance * 0.85);
  for (let y = 0, p = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++, i += 4) {
      let a = data[i + 3];
      if (bg) {
        const dr = data[i] - bg[0],
          dg = data[i + 1] - bg[1],
          db = data[i + 2] - bg[2];
        const t = (Math.sqrt(dr * dr + dg * dg + db * db) - tolerance) / feather;
        a *= Math.min(1, Math.max(0, t));
        if (suppressShadows && a > 0) {
          const pl = lumGrid[p];
          if (pl > 18 && pl < bgLuma * 0.96) {
            const sc = bgLuma / pl;
            const cr = data[i] * sc - bg[0],
              cg = data[i + 1] * sc - bg[1],
              cb = data[i + 2] * sc - bg[2];
            const cDist = Math.sqrt(cr * cr + cg * cg + cb * cb);
            if (cDist < chromaLimit) {
              const x0 = Math.max(0, x - 1),
                x1 = Math.min(w - 1, x + 1),
                y0 = Math.max(0, y - 1),
                y1 = Math.min(h - 1, y + 1);
              const tex = Math.max(
                Math.min(Math.abs(lumGrid[y * w + x0] - pl), Math.abs(lumGrid[y * w + x1] - pl)),
                Math.min(Math.abs(lumGrid[y0 * w + x] - pl), Math.abs(lumGrid[y1 * w + x] - pl))
              );
              if (tex < 11) {
                const factor = Math.max(0, Math.min(1, (cDist - chromaLimit * 0.55) / (chromaLimit * 0.45)));
                a *= factor;
              }
            }
          }
        }
      }
      if (mask) a *= ((luma(mask.data, i) / 255) * mask.data[i + 3]) / 255;
      for (let c = 0; c < 3; c++) out[i + c] = byte(data[i + c] * gains[c]);
      out[i + 3] = byte(a);
    }
  }
  if (isolateSubject) retainCentralComponent(out, w, h);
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

function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInHole(x, y, hole) {
  if (Array.isArray(hole)) {
    // [x0, y0, x1, y1] ellipse bounding box, or [[x, y], ...] polygon
    if (hole.length === 4 && hole.every(v => typeof v === 'number')) {
      const [x0, y0, x1, y1] = hole;
      const rx = Math.abs(x1 - x0) / 2;
      const ry = Math.abs(y1 - y0) / 2;
      if (rx <= 0 || ry <= 0) return false;
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      return ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
    }
    return hole.length >= 3 && pointInPolygon(x, y, hole);
  }
  if (hole && typeof hole === 'object') {
    const rx = Number(hole.rx ?? hole.r);
    const ry = Number(hole.ry ?? hole.r);
    if (!(rx > 0 && ry > 0)) return false;
    return ((x - Number(hole.cx)) / rx) ** 2 + ((y - Number(hole.cy)) / ry) ** 2 <= 1;
  }
  return false;
}

function boxBlurChannel(src, w, h, radius) {
  const r = Math.max(1, Math.min(12, Math.round(radius)));
  const tmp = new Float32Array(w * h);
  const dst = new Uint8Array(w * h);
  const win = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += src[row + Math.max(0, Math.min(w - 1, k))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / win;
      sum += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += tmp[Math.max(0, Math.min(h - 1, k)) * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = byte(sum / win);
      sum += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return dst;
}

// Rasterize an explicit polygon outline and optional inner holes (polygons or ellipses) into an RGBA mask plate.
export function rasterizeMask(width, height, { polygon = null, holes = [], maskFeather = 0 } = {}) {
  let alpha = new Uint8Array(width * height);
  const hasPoly = Array.isArray(polygon) && polygon.length >= 3;
  for (let y = 0, idx = 0; y < height; y++) {
    const py = y + 0.5;
    for (let x = 0; x < width; x++, idx++) {
      const px = x + 0.5;
      let keep = hasPoly ? pointInPolygon(px, py, polygon) : true;
      if (keep && holes.length) {
        for (const h of holes) {
          if (pointInHole(px, py, h)) { keep = false; break; }
        }
      }
      alpha[idx] = keep ? 255 : 0;
    }
  }
  if (maskFeather > 0) {
    alpha = boxBlurChannel(alpha, width, height, maskFeather);
  }
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0, p = 0; i < alpha.length; i++, p += 4) {
    const v = alpha[i];
    data[p] = v;
    data[p + 1] = v;
    data[p + 2] = v;
    data[p + 3] = 255;
  }
  return { data, width, height };
}

// Rectify a quadrilateral patch (top-left, top-right, bottom-right, bottom-left) into a flat RGBA strip,
// optionally mirror-tiled and rotated 90 degrees for wrap-around edge textures.
export function warpQuad(photo, quad, [outW, outH], { tileMirror = 1, rotate90 = false, gains = [1, 1, 1] } = {}) {
  const [tl, tr, br, bl] = quad;
  const { data: src, width: sw, height: sh } = photo;
  const base = Buffer.alloc(outW * outH * 4);
  for (let y = 0, p = 0; y < outH; y++) {
    const v = outH > 1 ? y / (outH - 1) : 0;
    for (let x = 0; x < outW; x++, p += 4) {
      const u = outW > 1 ? x / (outW - 1) : 0;
      const sx = (1 - u) * (1 - v) * tl[0] + u * (1 - v) * tr[0] + u * v * br[0] + (1 - u) * v * bl[0];
      const sy = (1 - u) * (1 - v) * tl[1] + u * (1 - v) * tr[1] + u * v * br[1] + (1 - u) * v * bl[1];
      const cx = Math.max(0, Math.min(sw - 1.001, sx));
      const cy = Math.max(0, Math.min(sh - 1.001, sy));
      const ix = Math.floor(cx), iy = Math.floor(cy);
      const fx = cx - ix, fy = cy - iy;
      const i00 = pixel(sw, ix, iy);
      const i10 = pixel(sw, ix + 1, iy);
      const i01 = pixel(sw, ix, iy + 1);
      const i11 = pixel(sw, ix + 1, iy + 1);
      for (let c = 0; c < 4; c++) {
        const val =
          (1 - fx) * (1 - fy) * src[i00 + c] +
          fx * (1 - fy) * src[i10 + c] +
          (1 - fx) * fy * src[i01 + c] +
          fx * fy * src[i11 + c];
        base[p + c] = c < 3 ? byte(val * gains[c]) : byte(val);
      }
    }
  }

  const tiles = Math.max(1, Math.min(8, Math.floor(Number(tileMirror) || 1)));
  let tiled = base;
  let tw = outW;
  let th = outH * tiles;
  if (tiles > 1) {
    tiled = Buffer.alloc(tw * th * 4);
    for (let k = 0; k < tiles; k++) {
      const flip = k % 2 === 1;
      for (let y = 0; y < outH; y++) {
        const srcY = flip ? outH - 1 - y : y;
        const srcOff = srcY * outW * 4;
        const dstOff = (k * outH + y) * outW * 4;
        base.copy(tiled, dstOff, srcOff, srcOff + outW * 4);
      }
    }
  }

  if (!rotate90) return { data: tiled, width: tw, height: th };
  const rot = Buffer.alloc(tw * th * 4);
  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) {
      const sOff = (y * tw + x) * 4;
      const rx = y;
      const ry = tw - 1 - x;
      const dOff = (ry * th + rx) * 4;
      rot[dOff] = tiled[sOff];
      rot[dOff + 1] = tiled[sOff + 1];
      rot[dOff + 2] = tiled[sOff + 2];
      rot[dOff + 3] = tiled[sOff + 3];
    }
  }
  return { data: rot, width: th, height: tw };
}

function sampleBilinear(data, w, h, sx, sy, out, dstOff) {
  if (sx < 0 || sy < 0 || sx > w - 1 || sy > h - 1) {
    out[dstOff] = out[dstOff + 1] = out[dstOff + 2] = out[dstOff + 3] = 0;
    return;
  }
  const ix = Math.min(w - 2, Math.max(0, Math.floor(sx)));
  const iy = Math.min(h - 2, Math.max(0, Math.floor(sy)));
  const fx = sx - ix, fy = sy - iy;
  const i00 = pixel(w, ix, iy);
  const i10 = pixel(w, ix + 1, iy);
  const i01 = pixel(w, ix, iy + 1);
  const i11 = pixel(w, ix + 1, iy + 1);
  const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
  for (let c = 0; c < 4; c++) {
    out[dstOff + c] = byte(data[i00 + c] * w00 + data[i10 + c] * w10 + data[i01 + c] * w01 + data[i11 + c] * w11);
  }
}

function boxBlurFloat(src, w, h, radius) {
  const r = Math.max(1, Math.floor(radius));
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);
  const span = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += src[row + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / span;
      sum += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum / span;
      sum += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return dst;
}

// Rotate an RGBA plate around its subject centre by theta radians (positive moves +Y axis toward +X in source).
function rotateExpanded(photo, thetaRad, pad = 0) {
  const { data, width: w, height: h } = photo;
  const b = subjectBounds(photo);
  if (!b || Math.abs(thetaRad) < 1e-4) return { data: Buffer.from(data), width: w, height: h };
  const [bx, by, bw, bh] = b.box;
  const cx = bx + bw / 2, cy = by + bh / 2;
  const cos = Math.cos(thetaRad), sin = Math.sin(thetaRad);
  const corners = [
    [bx - cx, by - cy],
    [bx + bw - cx, by - cy],
    [bx - cx, by + bh - cy],
    [bx + bw - cx, by + bh - cy]
  ];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [dx, dy] of corners) {
    // Forward transform inverse of (ox = nx*cos + ny*sin, oy = -nx*sin + ny*cos)
    const nx = dx * cos - dy * sin;
    const ny = dx * sin + dy * cos;
    if (nx < minX) minX = nx;
    if (nx > maxX) maxX = nx;
    if (ny < minY) minY = ny;
    if (ny > maxY) maxY = ny;
  }
  const nw = Math.max(16, Math.ceil(maxX - minX) + pad * 2);
  const nh = Math.max(16, Math.ceil(maxY - minY) + pad * 2);
  const ncx = nw / 2, ncy = nh / 2;
  const out = Buffer.alloc(nw * nh * 4);
  for (let y = 0, p = 0; y < nh; y++) {
    const ny = y - ncy;
    for (let x = 0; x < nw; x++, p += 4) {
      const nx = x - ncx;
      const sx = cx + nx * cos + ny * sin;
      const sy = cy - nx * sin + ny * cos;
      sampleBilinear(data, w, h, sx, sy, out, p);
    }
  }
  const rotated = { data: out, width: nw, height: nh };
  const rb = subjectBounds(rotated);
  if (!rb) return rotated;
  const [rx, ry, rw, rh] = rb.box;
  const p = Math.max(0, Math.floor(pad));
  const tw = rw + p * 2, th = rh + p * 2;
  const trimmed = Buffer.alloc(tw * th * 4);
  for (let y = 0; y < rh; y++) {
    const sOff = ((ry + y) * nw + rx) * 4;
    const dOff = ((y + p) * tw + p) * 4;
    out.copy(trimmed, dOff, sOff, sOff + rw * 4);
  }
  return { data: trimmed, width: tw, height: th };
}

// Automatically rotate an elongated subject upright along its principal vertical axis.
export function uprightPhoto(photo, { pad = 16 } = {}) {
  const { data, width: w, height: h } = photo;
  let count = 0, sx = 0, sy = 0;
  for (let y = 0, i = 3; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      if (data[i] >= 128) { count++; sx += x; sy += y; }
    }
  }
  if (count < 32) return { data: Buffer.from(data), width: w, height: h, angle: 0 };
  const mx = sx / count, my = sy / count;
  let cxx = 0, cyy = 0, cxy = 0;
  for (let y = 0, i = 3; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      if (data[i] < 128) continue;
      const dx = x - mx, dy = y - my;
      cxx += dx * dx; cyy += dy * dy; cxy += dx * dy;
    }
  }
  cxx /= count; cyy /= count; cxy /= count;
  const disc = Math.sqrt((cxx - cyy) * (cxx - cyy) + 4 * cxy * cxy);
  const l1 = (cxx + cyy + disc) / 2;
  const l2 = Math.max(1e-6, (cxx + cyy - disc) / 2);
  // Skip near-circular objects (e.g. round coins) so they aren't arbitrarily spun.
  if (l1 / l2 < 1.18) return { data: Buffer.from(data), width: w, height: h, angle: 0 };
  const phi = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  let vx = Math.cos(phi), vy = Math.sin(phi);
  if (vy < 0) { vx = -vx; vy = -vy; }
  const theta = Math.atan2(vx, vy);
  const angle = Number(((-theta * 180) / Math.PI).toFixed(2));
  if (Math.abs(angle) < 0.8) return { data: Buffer.from(data), width: w, height: h, angle: 0 };
  const rotated = rotateExpanded(photo, theta, pad);
  return { ...rotated, angle };
}

// Synthesise a greyscale relief depth map (RGBA, R=G=B=depth, A=255) from surface detail and edge bevel.
export function generateReliefDepth(photo) {
  const { data, width: w, height: h } = photo;
  const n = w * h;
  const lum = new Float32Array(n);
  const alpha = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    lum[i] = (0.24 * data[p] + 0.58 * data[p + 1] + 0.18 * data[p + 2]) / 255;
    alpha[i] = data[p + 3] / 255;
  }
  const rDetail = Math.max(3, Math.min(20, Math.round(Math.min(w, h) * 0.014)));
  const rBevel = Math.max(2, Math.min(10, Math.round(Math.min(w, h) * 0.006)));
  const low = boxBlurFloat(lum, w, h, rDetail);
  const bevel = boxBlurFloat(alpha, w, h, rBevel);
  const depth = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (alpha[i] <= 0.05) { depth[i] = 0; continue; }
    const hi = Math.min(1, Math.max(0, 0.5 + (lum[i] - low[i]) * 2.3));
    const bev = Math.min(1, Math.max(0, bevel[i] * 1.45));
    depth[i] = (0.35 + 0.48 * hi) * bev;
  }
  const smooth = boxBlurFloat(depth, w, h, 1);
  const out = Buffer.alloc(n * 4);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const v = alpha[i] > 0.05 ? byte(smooth[i] * 255) : 0;
    out[p] = v; out[p + 1] = v; out[p + 2] = v; out[p + 3] = 255;
  }
  return { data: out, width: w, height: h };
}

function mirrorHorizontal(photo) {
  const { data, width: w, height: h } = photo;
  const out = Buffer.alloc(data.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = pixel(w, w - 1 - x, y);
      const d = pixel(w, x, y);
      out[d] = data[s]; out[d + 1] = data[s + 1]; out[d + 2] = data[s + 2]; out[d + 3] = data[s + 3];
    }
  }
  return { data: out, width: w, height: h };
}

function resizeAlphaMask(photo, tw, th) {
  const { data, width: w, height: h } = photo;
  const mask = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++) {
    const sy = Math.min(h - 1, Math.floor((y + 0.5) * h / th));
    for (let x = 0; x < tw; x++) {
      const sx = Math.min(w - 1, Math.floor((x + 0.5) * w / tw));
      mask[y * tw + x] = data[pixel(w, sx, sy) + 3] >= 128 ? 1 : 0;
    }
  }
  return mask;
}

// Align a back-face plate onto the exact canvas and mirrored silhouette of `front` for 3D flips.
// The result keeps the orientation of the back photo (mirror: false skips both mirror steps).
export function alignBackPhoto(front, back, { mirror = true, maxAngle = 5, maxShift = 24 } = {}) {
  const fb = subjectBounds(front);
  const bb = subjectBounds(back);
  if (!fb || !bb) return null;
  const baseBack = mirror ? mirrorHorizontal(back) : back;
  const bTrim = trimPhoto(baseBack, subjectBounds(baseBack), 0);
  const fw = front.width, fh = front.height;
  const [fx0, fy0, fbw, fbh] = fb.box;

  // Coarse search on a downsampled mask (width <= 128) for fast, deterministic alignment.
  const ds = Math.max(1, Math.ceil(Math.max(fw, fh) / 160));
  const sw = Math.max(24, Math.round(fw / ds)), sh = Math.max(24, Math.round(fh / ds));
  const fMask = resizeAlphaMask(front, sw, sh);
  const sMaxShift = Math.max(2, Math.round(maxShift / ds));
  const stepA = Math.max(0.5, maxAngle / 5);

  const renderCandidateMask = (rotPlate, dx, dy) => {
    const rb = subjectBounds(rotPlate);
    if (!rb) return 0;
    const [rx0, ry0, rbw, rbh] = rb.box;
    let inter = 0, uni = 0;
    for (let y = 0; y < sh; y++) {
      const fy = (y + 0.5) * fh / sh - dy;
      const v = (fy - fy0) / Math.max(1, fbh);
      for (let x = 0; x < sw; x++) {
        const fm = fMask[y * sw + x];
        let bm = 0;
        if (v >= 0 && v <= 1) {
          const fx = (x + 0.5) * fw / sw - dx;
          const u = (fx - fx0) / Math.max(1, fbw);
          if (u >= 0 && u <= 1) {
            const sx = Math.min(rotPlate.width - 1, Math.max(0, Math.round(rx0 + u * (rbw - 1))));
            const sy = Math.min(rotPlate.height - 1, Math.max(0, Math.round(ry0 + v * (rbh - 1))));
            bm = rotPlate.data[pixel(rotPlate.width, sx, sy) + 3] >= 128 ? 1 : 0;
          }
        }
        if (fm & bm) inter++;
        if (fm | bm) uni++;
      }
    }
    return uni ? inter / uni : 0;
  };

  let bestIou = -1, bestAng = 0, bestDx = 0, bestDy = 0;
  for (let a = -maxAngle; a <= maxAngle + 1e-6; a += stepA) {
    const rot = rotateExpanded(bTrim, (a * Math.PI) / 180, 0);
    for (let dy = -sMaxShift; dy <= sMaxShift; dy += 2) {
      for (let dx = -sMaxShift; dx <= sMaxShift; dx += 2) {
        const iou = renderCandidateMask(rot, dx * ds, dy * ds);
        if (iou > bestIou) { bestIou = iou; bestAng = a; bestDx = dx * ds; bestDy = dy * ds; }
      }
    }
  }

  // Final full-res resample onto front's exact canvas + edge seal using front silhouette.
  const bestRot = rotateExpanded(bTrim, (bestAng * Math.PI) / 180, 0);
  const rb = subjectBounds(bestRot);
  const [rx0, ry0, rbw, rbh] = rb.box;
  const out = Buffer.alloc(fw * fh * 4);
  let rSum = 0, gSum = 0, bSum = 0, cSum = 0;
  for (let i = 0; i < bestRot.data.length; i += 4) {
    if (bestRot.data[i + 3] >= 180) {
      rSum += bestRot.data[i]; gSum += bestRot.data[i + 1]; bSum += bestRot.data[i + 2]; cSum++;
    }
  }
  const med = cSum ? [Math.round(rSum / cSum), Math.round(gSum / cSum), Math.round(bSum / cSum)] : [40, 48, 52];
  const sample = Buffer.alloc(4);
  for (let y = 0, p = 0; y < fh; y++) {
    const v = (y - bestDy - fy0) / Math.max(1, fbh);
    for (let x = 0; x < fw; x++, p += 4) {
      const fa = front.data[p + 3];
      if (fa === 0) continue;
      const u = (x - bestDx - fx0) / Math.max(1, fbw);
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
        const sx = rx0 + u * (rbw - 1);
        const sy = ry0 + v * (rbh - 1);
        sampleBilinear(bestRot.data, bestRot.width, bestRot.height, sx, sy, sample, 0);
        const wBack = sample[3] / 255;
        out[p] = byte(sample[0] * wBack + med[0] * (1 - wBack));
        out[p + 1] = byte(sample[1] * wBack + med[1] * (1 - wBack));
        out[p + 2] = byte(sample[2] * wBack + med[2] * (1 - wBack));
        out[p + 3] = fa;
      } else {
        out[p] = med[0]; out[p + 1] = med[1]; out[p + 2] = med[2]; out[p + 3] = fa;
      }
    }
  }
  // Alignment runs in the front's mirrored frame; productRenderer expects the back as photographed.
  const plate = mirror ? mirrorHorizontal({ data: out, width: fw, height: fh }) : { data: out };
  return {
    data: plate.data,
    width: fw,
    height: fh,
    iou: Number(bestIou.toFixed(3)),
    angle: Number(bestAng.toFixed(2)),
    dx: Math.round(bestDx),
    dy: Math.round(bestDy)
  };
}
