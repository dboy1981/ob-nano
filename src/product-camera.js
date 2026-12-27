// A small software rasterizer for textured reliefs. No browser, native code or
// hidden asset generation. Lengths are fractions of the front plate's long side.
const rad = Math.PI / 180;
const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const lerp = (a, b, t) => a + (b - a) * t;
const start = {
  at: 0,
  x: 0.5,
  y: 0.5,
  zoom: 1,
  yaw: 0,
  pitch: 0,
  roll: 0,
  distance: 3,
  focus: 0.5,
  aperture: 0,
  sweep: 0,
  light: 0
};
const bounds = {
  x: [0, 1],
  y: [0, 1],
  zoom: [0.1, 8],
  yaw: [-720, 720],
  pitch: [-75, 75],
  roll: [-720, 720],
  distance: [1.5, 16],
  focus: [0, 1],
  aperture: [0, 1],
  sweep: [-2, 2],
  light: [0, 2]
};
const presets = {
  orbit: [
    { yaw: -35, pitch: -9, zoom: 0.92 },
    { yaw: 35, pitch: 8, zoom: 1.06 }
  ],
  dolly: [
    { distance: 6, zoom: 0.78 },
    { distance: 1.8, zoom: 1.6 }
  ],
  macro: [
    { x: 0.34, y: 0.59, zoom: 1.7, yaw: -16 },
    { x: 0.66, y: 0.41, zoom: 2, yaw: 12 }
  ],
  crane: [
    { pitch: -36, y: 0.72, zoom: 1.25 },
    { pitch: 10, y: 0.44, zoom: 0.9 }
  ],
  rack_focus: [
    { yaw: 32, focus: 0.2, aperture: 0.8 },
    { yaw: 32, focus: 0.8, aperture: 0.8 }
  ],
  turntable: [{ yaw: 0 }, { yaw: 180 }],
  reveal: [
    { yaw: -54, pitch: -9, zoom: 1.62, roll: -12 },
    { yaw: 0, zoom: 1, pitch: 0, roll: 0 }
  ],
  parallax: [
    { x: 0.44, yaw: -12, zoom: 1.14 },
    { x: 0.56, yaw: 12, zoom: 1.14 }
  ]
};

export function cameraPath(opts, duration) {
  const preset = opts.preset ?? 'reveal';
  if (typeof preset !== 'string' || !Number.isFinite(duration) || duration <= 0) throw Error('preset 或时长无效');
  if (!Object.hasOwn(presets, preset) || (opts.preset && opts.keys))
    throw Error('使用 preset 或 keys 之一，预设可选 ' + Object.keys(presets).join(', '));
  const keys = opts.keys ?? presets[preset].map((k, i) => ({ ...k, at: i * duration }));
  if (!Array.isArray(keys) || keys.length < 2 || keys.length > 64) throw Error('keys 需要 2–64 个关键帧');
  const result = [];
  for (const k of keys) {
    const prev = result.at(-1);
    if (!k || !Number.isFinite(k.at) || (prev ? k.at <= prev.at : k.at !== 0) || k.at > duration)
      throw Error('keys.at 须从 0 秒开始递增，不能超出时长');
    for (const [field, v] of Object.entries(k)) {
      if (field === 'at') continue;
      if (field === 'ease' && ['linear', 'smooth', 'in', 'out'].includes(v)) continue;
      if (!Object.hasOwn(bounds, field) || !Number.isFinite(v) || v < bounds[field][0] || v > bounds[field][1])
        throw Error('关键帧参数无效：' + field);
    }
    result.push({ ...start, ...prev, ...k, ease: k.ease ?? 'smooth' });
  }
  return result;
}

export function cameraAt(keys, time, duration) {
  const i = keys.findIndex((k) => k.at >= time);
  const b = i < 0 ? keys.at(-1) : keys[i],
    a = i <= 0 ? b : keys[i - 1];
  const t = a === b ? 1 : clamp((time - a.at) / (b.at - a.at));
  const e = b.ease === 'linear' ? t : b.ease === 'in' ? t * t : b.ease === 'out' ? t * (2 - t) : t * t * (3 - 2 * t);
  const p = {};
  for (const f of Object.keys(bounds)) p[f] = lerp(a[f], b[f], e);
  p.sweep += 2.6 * (time / duration - 0.5);
  return p;
}

function mipmap(plate) {
  const chain = [plate];
  for (let l = 0; l < 5; l++) {
    const { data, width: w, height: h } = chain.at(-1);
    if (Math.min(w, h) < 4) break;
    const width = w >> 1,
      height = h >> 1,
      dst = new Uint8Array(width * height * 4);
    for (let y = 0, p = 0; y < height; y++)
      for (let x = 0; x < width; x++, p += 4) {
        const i = (2 * y * w + 2 * x) * 4;
        const j = i + w * 4;
        const sum = data[i + 3] + data[i + 7] + data[j + 3] + data[j + 7];
        dst[p + 3] = (sum + 2) >> 2;
        if (sum)
          for (let k = 0; k < 3; k++) {
            dst[p + k] = Math.round(
              (data[i + k] * data[i + 3] +
                data[i + k + 4] * data[i + 7] +
                data[j + k] * data[j + 3] +
                data[j + k + 4] * data[j + 7]) /
                sum
            );
          }
      }
    chain.push({ data: dst, width, height });
  }
  return chain;
}

// Bilinear interpolation in premultiplied alpha prevents the background
// colour of a keyed plate from spilling into the edge of a drilled hole.
function sample(tex, u, v, out) {
  const q = tex.data;
  const x = clamp(u * tex.width - 0.5, 0, tex.width - 1.001),
    y = clamp(v * tex.height - 0.5, 0, tex.height - 1.001);
  const ix = Math.floor(x),
    iy = Math.floor(y),
    sx = x - ix,
    sy = y - iy;
  const i = 4 * (ix + iy * tex.width),
    j = i + tex.width * 4;
  const a = (1 - sx) * (1 - sy) * q[i + 3],
    b = sx * (1 - sy) * q[i + 7],
    c = (1 - sx) * sy * q[j + 3],
    d = sx * sy * q[j + 7];
  out[3] = a + b + c + d;
  for (let k = 0; k < 3; k++) out[k] = a * q[i + k] + b * q[i + k + 4] + c * q[j + k] + d * q[j + k + 4];
}

// Precompute a relief light response and alpha-boundary segments once. Use
// the supplied height field for displacement. Luma alone only affects shading.
function surface(plate, depth) {
  const { data, width: w, height: h } = plate;
  const relief = new Int8Array(w * h),
    rim = new Uint8Array(w * h);
  const src = depth?.data ?? data;
  const l = (i) => (src[i] + src[i + 1] * 2 + src[i + 2]) * 0.25;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) {
      const j = i * 4;
      const dx = l(j + 4) - l(j - 4),
        dy = l(j + 4 * w) - l(j - 4 * w);
      relief[i] = clamp(0.47 * dx + 0.76 * dy, -115, 115);
      if (data[j + 3] >= 128 && Math.min(data[j - 1], data[j + 7], data[j + 3 - w * 4], data[j + 3 + w * 4]) < 128)
        rim[i] = 1;
    }
  return { w, h, relief, rim, levels: mipmap(plate) };
}

// Extract both outer and internal walls. Bound complexity on noisy mattes.
function silhouette(plate) {
  const { data, width: w, height: h } = plate;
  const segments = [];
  const sx = Math.max(1, Math.ceil(w / 1100)),
    sy = Math.max(1, Math.ceil(h / 1100));
  const solid = (x, y) => x >= 0 && x < w && y >= 0 && y < h && data[(y * w + x) * 4 + 3] >= 128;
  for (let y = 0; y < h; y += sy)
    for (let x = 0; x < w; x += sx) {
      if (!solid(x, y)) continue;
      const a = x / w,
        b = y / h,
        c = Math.min(w, x + sx) / w,
        d = Math.min(h, y + sy) / h;
      const k = (y * w + x) * 4;
      if (!solid(x - sx, y)) segments.push([a, b, a, d, k]);
      if (!solid(x + sx, y)) segments.push([c, b, c, d, k]);
      if (!solid(x, y - sy)) segments.push([a, b, c, b, k]);
      if (!solid(x, y + sy)) segments.push([a, d, c, d, k]);
      if (segments.length > 60000) throw Error('边缘过于零碎，请使用干净的透明遮罩');
    }
  return segments;
}

export const BACKGROUND_PRESETS = Object.freeze(['museum_dark', 'obsidian', 'warm_slate']);

function fillBackdropSky(sky, W, H, defaultBg, preset, grain) {
  const palettes = {
    museum_dark: { base: [5, 7, 8], mid: [12, 20, 19], key: [56, 40, 22], rim: [10, 16, 15] },
    obsidian: { base: [4, 5, 8], mid: [10, 14, 22], key: [26, 34, 48], rim: [8, 11, 18] },
    warm_slate: { base: [12, 11, 10], mid: [26, 22, 18], key: [58, 44, 28], rim: [18, 16, 14] }
  };
  const pal = preset && palettes[preset];
  for (let j = 0, k = 0; j < H; j++)
    for (let i = 0; i < W; i++, k += 3) {
      const x = i / W,
        y = j / H;
      if (pal) {
        const gMid = Math.exp(-(((x - 0.44) / 0.46) ** 2 + ((y - 0.5) / 0.48) ** 2));
        const gKey = Math.exp(-(((x - 0.2) / 0.34) ** 2 + ((y - 0.22) / 0.3) ** 2));
        const gRim = Math.exp(-(((x - 0.78) / 0.3) ** 2 + ((y - 0.68) / 0.36) ** 2));
        const n = (grain(k + 17) - 0.5) * 3.2;
        for (let c = 0; c < 3; c++) {
          sky[k + c] = clamp(pal.base[c] + pal.mid[c] * gMid + pal.key[c] * gKey + pal.rim[c] * gRim + n, 0, 255);
        }
      } else {
        const glow = 0.32 + 0.85 * Math.exp(-((x - 0.38) ** 2 * 3.4 + (y - 0.39) ** 2 * 4.6));
        for (let c = 0; c < 3; c++) sky[k + c] = clamp(defaultBg[c] * glow, 0, 255);
      }
    }
}

export function productRenderer({ front, back, depth, wall, background, width: W, height: H, options: o }) {
  const {
    thickness = 0.035,
    relief = 0.025,
    light = 'soft',
    particles = 0,
    reflection = 0,
    beam = 0,
    vignette = 0,
    bottomScrim = 0,
    topScrim = 0,
    backgroundPreset = null
  } = o;
  const fg = surface(front, depth),
    bg = back ? surface(back) : null;
  const outline = thickness ? silhouette(front) : [];
  const longest = Math.max(fg.w, fg.h),
    wx = fg.w / longest,
    hy = fg.h / longest;
  const base = Math.min(W / wx, H / hy) * 0.82;
  const zbuf = new Float32Array(W * H);
  const nearSample = new Float64Array(4),
    farSample = new Float64Array(4);
  const defaultBg = o.color ?? [14, 18, 23];
  const sky = Buffer.alloc(W * H * 3);
  const strength = light === 'soft' ? 0.14 : light === 'raking' ? 0.84 : 0.51;
  const grain = (i) => ((((i * 16807) % 2147483647) * 48271) % 2147483647) / 2147483647;
  fillBackdropSky(sky, W, H, defaultBg, backgroundPreset, grain);
  const postMask = vignette > 0 || bottomScrim > 0 || topScrim > 0 ? new Float32Array(W * H) : null;
  if (postMask) {
    for (let j = 0, idx = 0; j < H; j++) {
      const yn = j / H;
      const scrim = bottomScrim > 0 ? 1 - bottomScrim * 0.82 * Math.exp(-(((yn - 0.85) / 0.16) ** 2)) : 1;
      const tScrim = topScrim > 0 ? 1 - topScrim * 0.78 * Math.exp(-(((yn - 0.14) / 0.14) ** 2)) : 1;
      for (let i = 0; i < W; i++, idx++) {
        const xn = i / W;
        const r2 = ((xn - 0.5) * 1.65) ** 2 + ((yn - 0.48) * 1.45) ** 2;
        const vig = vignette > 0 ? clamp(1 - vignette * 0.48 * r2, 0.25, 1) : 1;
        postMask[idx] = clamp(vig * scrim * tScrim, 0.08, 1);
      }
    }
  }
  function backdrop(dst, p, time) {
    sky.copy(dst);
    if (background || beam) {
      const shift = 0.5 + 0.3 * Math.sin(p.yaw * rad) + 0.26 * (p.x - 0.5);
      const s = background ? Math.min(background.width / W, background.height / H) * 0.86 : 1;
      for (let y = 0, k = 0; y < H; y++) {
        const row = background
          ? Math.floor(y * s + (background.height - H * s) * (0.4 + 0.22 * Math.sin(p.pitch * rad))) * background.width
          : 0;
        for (let x = 0; x < W; x++, k += 3) {
          const pix = background ? 4 * (row + Math.floor(x * s + (background.width - W * s) * shift)) : 0;
          const d = x / W + (0.43 * y) / H - 0.31 - p.sweep * 0.17;
          const light = (beam * 68) / ((1 + 45 * d * d) * (1 + (3 * y) / H));
          for (let c = 0; c < 3; c++)
            dst[k + c] = Math.min(255, (background ? background.data[pix + c] : dst[k + c]) + light * (1 - c * 0.29));
        }
      }
    }
    for (let i = 1; i <= particles; i++) {
      const x = Math.floor(((grain(i * 133 + 1) + time * 0.008 + 1 + 0.08 * Math.sin(p.yaw * rad)) % 1) * W);
      const y = Math.floor(((grain(i * 37 + 7) + 2 - time * 0.017) % 1) * H);
      const r = 1 + Math.floor(grain(i * 2479) * W * 0.004);
      for (let j = -r; j <= r; j++)
        for (let k = -r; k <= r; k++) {
          if (y + j < 0 || y + j >= H || x + k < 0 || x + k >= W) continue;
          const a = Math.max(0, 1 - (j * j + k * k) / (r * r)) * (0.45 + 0.19 * Math.sin(i + time));
          const idx = ((y + j) * W + x + k) * 3;
          for (let c = 0; c < 3; c++) dst[idx + c] = lerp(dst[idx + c], 240 - c * 65, a);
        }
    }
  }
  let allLeft = W,
    allRight = -1,
    allTop = H,
    allBottom = -1;
  const frame = function frame(p, time) {
    const dst = Buffer.allocUnsafe(W * H * 3);
    backdrop(dst, p, time);
    zbuf.fill(Infinity);
    const ca = Math.cos(p.yaw * rad),
      sa = Math.sin(p.yaw * rad),
      cb = Math.cos(p.pitch * rad),
      sb = Math.sin(p.pitch * rad);
    const cr = Math.cos(p.roll * rad),
      sr = Math.sin(p.roll * rad);
    const rear = ca < 0;
    const skin = rear ? bg : fg;
    if (!skin) throw Error('背面需要 back 图片');
    const sign = rear ? -1 : 1;
    const scale = base * p.zoom;
    let cx = W * 0.5,
      cy = H * (reflection ? 0.455 : 0.5);
    const zplane = -sign * thickness * 0.5;
    function project(u, v, z) {
      const x = (u - 0.5) * wx,
        y = (v - 0.5) * hy;
      const a = x * ca - z * sa,
        b = x * sa + z * ca;
      const h = y * cb - b * sb,
        d = p.distance + y * sb + b * cb;
      const f = p.distance / d;
      return {
        x: cx + (a * cr - h * sr) * scale * f,
        y: cy + (a * sr + h * cr) * scale * f,
        f,
        u: (rear ? 1 - u : u) * f,
        v: v * f
      };
    }
    // The orbit pivot stays midway between both faces, including at 90°.
    const target = project(p.x, p.y, 0);
    cx += cx - target.x;
    cy += cy - target.y;
    const focusZ = 1 / project(p.focus, p.y, zplane).f;
    const { w, h, levels } = skin;
    const mip = Math.max(0, Math.log2(longest / scale));
    let left = W,
      right = -1,
      top = H,
      bottom = -1;
    function triangle(a, b, c, edge = -1, sideU = 0, second = false) {
      const den = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
      if (Math.abs(den) < 1e-7) return;
      const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x))),
        x1 = Math.min(W - 1, Math.ceil(Math.max(a.x, b.x, c.x)));
      const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y))),
        y1 = Math.min(H - 1, Math.ceil(Math.max(a.y, b.y, c.y)));
      const ax = (b.y - c.y) / den,
        ay = (c.x - b.x) / den,
        bx = (c.y - a.y) / den,
        by = (a.x - c.x) / den;
      for (let y = y0; y <= y1; y++) {
        let l = ax * (x0 + 0.5 - c.x) + ay * (y + 0.5 - c.y),
          m = bx * (x0 + 0.5 - c.x) + by * (y + 0.5 - c.y);
        for (let x = x0, j = y * W + x0; x <= x1; x++, j++, l += ax, m += bx) {
          const n = 1 - l - m;
          if (l < -0.000001 || m < -0.000001 || n < -0.000001) continue;
          const z = 1 / (a.f * l + b.f * m + c.f * n);
          if (z >= zbuf[j]) continue;
          const u = (l * a.u + m * b.u + n * c.u) * z,
            v = (l * a.v + m * b.v + n * c.v) * z;
          const k = j * 3;
          if (edge >= 0) {
            const s = wall ?? front;
            const t = wall
              ? 4 *
                (Math.floor(clamp(sideU, 0, 0.99999) * s.width) +
                  Math.floor(clamp(second ? 1 - l : n, 0, 0.99999) * s.height) * s.width)
              : edge;
            const gain = 0.45 + 0.41 * (1 - y / H) + 0.16 * Math.cos(p.yaw * rad);
            for (let ch = 0; ch < 3; ch++) dst[k + ch] = s.data[t + ch] * gain;
          } else {
            const ix = clamp(Math.floor(u * w), 0, w - 1),
              iy = clamp(Math.floor(v * h), 0, h - 1),
              index = iy * w + ix;
            const blur = p.aperture * Math.abs(z - focusZ) * scale * 0.36;
            const lod = clamp(mip + Math.log2(1 + blur), 0, levels.length - 1);
            const level = Math.floor(lod),
              fraction = lod - level;
            sample(levels[level], u, v, nearSample);
            if (fraction) sample(levels[level + 1], u, v, farSample);
            const alpha = lerp(nearSample[3], farSample[3], fraction) / 255;
            if (alpha < 0.01) continue;
            const r = skin.relief[index] / 128;
            const d = (u - 0.5) * 1.7 + (v - 0.5) * 0.48 - p.sweep;
            const band = light === 'sweep' ? 0.77 / (1 + 12 * d * d) : 0;
            const rim = light === 'rim' ? skin.rim[index] * 0.72 + 0.33 * Math.abs(sa) : 0;
            const shade = clamp(
              0.89 + p.light + strength * r + 0.12 * (1 - v) + 0.065 * ca + band * (0.81 + r),
              0.12,
              2.6
            );
            for (let ch = 0; ch < 3; ch++) {
              const color = lerp(nearSample[ch], farSample[ch], fraction) / (255 * alpha);
              const val = clamp(color * shade + (rim * 135 + band * 32) * (1 - ch * 0.27), 0, 255);
              dst[k + ch] = lerp(dst[k + ch], val, alpha);
            }
          }
          zbuf[j] = z;
          if (x < left) left = x;
          if (x > right) right = x;
          if (y < top) top = y;
          if (y > bottom) bottom = y;
        }
      }
    }
    // Projection is exact for flat faces. Subdivide when an explicit depth map is supplied.
    const steps = depth && !rear ? 96 : 1;
    let last;
    for (let y = 0; y <= steps; y++) {
      const row = [];
      for (let x = 0; x <= steps; x++) {
        const u = x / steps,
          v = y / steps;
        const t = depth && !rear ? depth.data[4 * (Math.round(v * (h - 1)) * w + Math.round(u * (w - 1)))] / 255 : 0;
        row.push(project(u, v, zplane - t * relief));
        if (x && y) {
          triangle(last[x - 1], last[x], row[x - 1]);
          triangle(row[x - 1], last[x], row[x]);
        }
      }
      last = row;
    }
    if (thickness && Math.abs(sa) + Math.abs(sb) > 0.001) {
      for (const [u, v, x, y, i] of outline) {
        const a = project(u, v, -thickness / 2),
          b = project(x, y, -thickness / 2);
        const c = project(x, y, thickness / 2),
          d = project(u, v, thickness / 2);
        const angle = Math.atan2(v - 0.5, u - 0.5) / (2 * Math.PI) + 0.5;
        triangle(a, b, c, i, angle);
        triangle(a, c, d, i, angle, true);
      }
    }
    if (reflection > 0 && bottom > 0) {
      const size = Math.min(H - bottom - 1, Math.floor(0.25 * H), bottom);
      for (let y = 1; y < size; y++)
        for (let x = 0; x < W; x++) {
          const i = (bottom - y) * W + x;
          if (!Number.isFinite(zbuf[i])) continue;
          const k = ((bottom + y) * W + x) * 3;
          for (let n = 0; n < 3; n++) dst[k + n] = lerp(dst[k + n], dst[3 * i + n], reflection * (1 - y / size) ** 2);
        }
    }
    if (postMask) {
      for (let idx = 0, k = 0; idx < postMask.length; idx++, k += 3) {
        const m = postMask[idx];
        if (m < 0.999) {
          dst[k] = Math.round(dst[k] * m);
          dst[k + 1] = Math.round(dst[k + 1] * m);
          dst[k + 2] = Math.round(dst[k + 2] * m);
        }
      }
    }
    if (right >= left && bottom >= top) {
      if (left < allLeft) allLeft = left;
      if (right > allRight) allRight = right;
      if (top < allTop) allTop = top;
      if (bottom > allBottom) allBottom = bottom;
    }
    return dst;
  };
  frame.subjectBox = () => {
    if (allRight < allLeft || allBottom < allTop) return null;
    const r3 = (v) => Math.round(v * 1000) / 1000;
    const l = r3(allLeft / W);
    const t = r3(allTop / H);
    const r = r3((allRight + 1) / W);
    const b = r3((allBottom + 1) / H);
    return { x: l, y: t, w: r3(Math.max(0, r - l)), h: r3(Math.max(0, b - t)), left: l, top: t, right: r, bottom: b };
  };
  return frame;
}
