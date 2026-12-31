// Motion recipes that ship with OB-Nano: ob_synth({mode:"html", htmlPath:"recipe:compare", params:{...}}).
// Same contract as a recipe.json of your own; kept as a module so that every package carries them.
// Pictures and marks stay between the title and the subtitle band (see STAGE), so burnt-in subtitles have room.

const COMMON_SCHEMA = {
  title: { type: 'string', description: '标题，留空不显示' },
  note: { type: 'string', description: '图下说明，如图片来源' },
  bg: { type: 'color', description: '底色' },
  ink: { type: 'color', description: '文字颜色' },
  accent: { type: 'color', description: '强调色' }
};
const COMMON_DEFAULTS = { title: '', note: '', bg: '#14110D', ink: '#F6EEDC', accent: '#E2B04A' };

const STYLE = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;font-family:"PingFang SC","Noto Sans CJK SC","Source Han Sans SC","Microsoft YaHei",sans-serif}
body *{position:absolute;box-sizing:border-box}
.text{white-space:pre;font-weight:700;line-height:1.3}
.frame{overflow:hidden}
img{max-width:none}
</style></head><body></body>`;

// Helpers shared by the three pages. Everything on screen is a pure function of t.
const KIT = `
const P = window.__obParams || {};
const W = window.__obMeta?.width || innerWidth, H = window.__obMeta?.height || innerHeight, D = window.__obMeta?.duration || 4;
const U = Math.min(W, H) / 1080, TALL = H > W;
document.body.style.background = P.bg;
const clamp = x => Math.min(1, Math.max(0, x));
const ease = x => { x = clamp(x); return x * x * (3 - 2 * x); };
const put = (el, box) => { for (const k of ['left', 'top', 'width', 'height']) if (box[k] != null) el.style[k] = box[k] + 'px'; return el; };
const node = (tag, parent = document.body, cls = '') => { const el = document.createElement(tag); el.className = cls; parent.append(el); return el; };
// One line of text that shrinks until it fits.
function line(text, { size, max, color = P.ink, parent = document.body }) {
  const el = node('div', parent, 'text');
  el.textContent = text;
  el.style.color = color;
  let px = size * U;
  el.style.fontSize = px + 'px';
  if (el.offsetWidth > max) el.style.fontSize = (px *= max / el.offsetWidth) + 'px';
  return el;
}
const centre = (el, x, y) => put(el, { left: x - el.offsetWidth / 2, top: y - el.offsetHeight / 2 });
// The picture area: below the platform's top bar, above the subtitle band.
const PAD = 60 * U;
const STAGE = { left: PAD, width: W - 2 * PAD, top: H * (TALL ? 0.13 : 0.07), bottom: H * (TALL ? 0.64 : 0.76) };
if (P.title) {
  const el = line(P.title, { size: 76, max: STAGE.width });
  put(el, { left: (W - el.offsetWidth) / 2, top: STAGE.top });
  STAGE.top += el.offsetHeight + 28 * U;
}
if (P.note) {
  const el = line(P.note, { size: 30, max: STAGE.width });
  el.style.opacity = 0.75;
  put(el, { left: (W - el.offsetWidth) / 2, top: STAGE.bottom - el.offsetHeight });
  STAGE.bottom -= el.offsetHeight + 18 * U;
}
STAGE.height = STAGE.bottom - STAGE.top;
// A picture shown whole inside box; returns the element and where it lies.
async function picture(src, box, parent = document.body) {
  const frame = node('div', parent, 'frame');
  const img = node('img', frame);
  img.src = src;
  try { await img.decode(); } catch { console.error('图片打不开：' + decodeURIComponent(String(src).split('/').pop())); }
  const iw = img.naturalWidth || 1, ih = img.naturalHeight || 1;
  const k = Math.min(box.width / iw, box.height / ih);
  const at = { width: iw * k, height: ih * k };
  at.left = box.left + (box.width - at.width) / 2;
  at.top = box.top + (box.height - at.height) / 2;
  put(frame, at).style.borderRadius = 18 * U + 'px';
  put(img, { left: 0, top: 0, width: at.width, height: at.height });
  return { frame, img, at };
}
`;

const page = script => `${STYLE}<script type="module">${KIT}${script}</script></html>`;

const COMPARE = page(`
const gap = 28 * U, labelH = 78 * U;
const cellOf = side => side
  ? i => ({ left: STAGE.left + i * (STAGE.width + gap) / 2, top: STAGE.top, width: (STAGE.width - gap) / 2, height: STAGE.height })
  : i => ({ left: STAGE.left, top: STAGE.top + i * (STAGE.height + gap) / 2, width: STAGE.width, height: (STAGE.height - gap) / 2 });
// auto: whichever way shows the two pictures larger.
const sizes = await Promise.all([P.left, P.right].map(async src => { const i = new Image(); i.src = src; try { await i.decode(); } catch {} return [i.naturalWidth || 1, i.naturalHeight || 1]; }));
const area = side => sizes.reduce((n, [w, h], i) => { const b = cellOf(side)(i), k = Math.min(b.width / w, (b.height - labelH) / h); return n + w * h * k * k; }, 0);
const side = P.layout === 'side' || (P.layout === 'auto' && area(true) > area(false));
const cell = cellOf(side);
const panels = await Promise.all([[P.left, P.leftLabel, P.leftAt], [P.right, P.rightLabel, P.rightAt]].map(async ([src, label, at], i) => {
  const box = cell(i), group = node('div');
  put(group, { left: 0, top: 0, width: W, height: H });
  const { at: shown } = await picture(src, { ...box, height: box.height - (label ? labelH : 0) }, group);
  if (label) {
    const el = line(label, { size: 46, max: box.width, color: i ? P.accent : P.ink, parent: group });
    centre(el, box.left + box.width / 2, shown.top + shown.height + labelH / 2); // right under its picture
  }
  return { group, at, dx: side ? (i ? 1 : -1) : 0, dy: side ? 0 : (i ? 1 : -1) };
}));
window.__obSeek = t => {
  for (const { group, at, dx, dy } of panels) {
    const k = at <= 0 ? 1 : ease((t - at) / 0.45);
    group.style.opacity = k;
    group.style.transform = 'translate(' + dx * (1 - k) * 60 * U + 'px,' + dy * (1 - k) * 60 * U + 'px)';
  }
};
window.__obSeek(0);
`);

const ZOOM = page(`
const { frame, img, at } = await picture(P.image, STAGE);
// The frame grows from the whole picture to the stage while the picture moves in on the point.
const scale = P.scale;
const label = P.label ? line(P.label, { size: 50, max: STAGE.width - 60 * U, color: '#111111' }) : null;
if (label) {
  Object.assign(label.style, { background: P.accent, padding: 8 * U + 'px ' + 24 * U + 'px', borderRadius: 12 * U + 'px' });
  put(label, { left: (W - label.offsetWidth) / 2, top: STAGE.top + STAGE.height - label.offsetHeight - 24 * U });
}
const ring = node('div', frame);
const r = P.ring * Math.min(STAGE.width, STAGE.height) / 2;
Object.assign(ring.style, { border: 7 * U + 'px solid ' + P.accent, borderRadius: '50%', display: P.ring > 0 ? 'block' : 'none' });
window.__obSeek = t => {
  const k = ease((t - P.zoomAt) / P.zoomFor);
  const w = at.width + (STAGE.width - at.width) * k, h = at.height + (STAGE.height - at.height) * k;
  put(frame, { left: at.left + (STAGE.left - at.left) * k, top: at.top + (STAGE.top - at.top) * k, width: w, height: h });
  // At the end the picture must cover the frame, also when the point lies near an edge.
  const end = Math.max(scale, STAGE.width / at.width, STAGE.height / at.height);
  const z = Math.pow(end, k), iw = at.width * z, ih = at.height * z;
  const left = Math.min(0, Math.max(w - iw, w / 2 - P.x * iw)), top = Math.min(0, Math.max(h - ih, h / 2 - P.y * ih));
  put(img, { left: left * k, top: top * k, width: iw, height: ih });
  const shown = ease((t - P.zoomAt - P.zoomFor) / 0.35);
  put(ring, { left: left * k + P.x * iw - r, top: top * k + P.y * ih - r, width: 2 * r, height: 2 * r });
  ring.style.opacity = shown;
  ring.style.transform = 'scale(' + (1.25 - 0.25 * shown) + ')';
  if (label) label.style.opacity = shown;
};
window.__obSeek(0);
`);

const CALLOUT = page(`
const { at } = await picture(P.image, STAGE);
const marks = P.marks.filter(m => m && Number.isFinite(m.x) && Number.isFinite(m.y)).slice(0, 8);
if (marks.length < P.marks.length) console.error('marks 每项须有数字 x、y（图片内 0–1），最多 8 项');
const items = marks.map((m, i) => {
  const x = at.left + clamp(m.x) * at.width, y = at.top + clamp(m.y) * at.height;
  const r = clamp(m.r ?? 0.09) * Math.min(at.width, at.height);
  const group = node('div');
  put(group, { left: 0, top: 0, width: W, height: H });
  const ring = put(node('div', group), { left: x - r, top: y - r, width: 2 * r, height: 2 * r });
  Object.assign(ring.style, { border: 7 * U + 'px solid ' + P.accent, borderRadius: m.shape === 'box' ? 12 * U + 'px' : '50%' });
  if (m.text) {
    const el = line(String(m.text), { size: 44, max: STAGE.width * 0.7, color: '#111111', parent: group });
    Object.assign(el.style, { background: P.accent, padding: 6 * U + 'px ' + 20 * U + 'px', borderRadius: 10 * U + 'px' });
    // Below the ring, or above it when there is no room; never outside the picture area.
    const below = y + r + 18 * U;
    const top = below + el.offsetHeight <= STAGE.bottom ? below : y - r - 18 * U - el.offsetHeight;
    put(el, { left: Math.min(W - PAD - el.offsetWidth, Math.max(PAD, x - el.offsetWidth / 2)), top: Math.max(STAGE.top, top) });
  }
  return { group, at: Number.isFinite(m.at) ? m.at : 0.4 + i * Math.max(0.5, (D - 1.2) / marks.length), until: Number.isFinite(m.until) ? m.until : Infinity };
});
window.__obSeek = t => {
  for (const m of items) {
    const k = ease((t - m.at) / 0.35) * (1 - ease((t - m.until) / 0.25));
    m.group.style.opacity = k;
  }
};
window.__obSeek(0);
`);

const PREVIS = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body,canvas{margin:0;width:100%;height:100%;overflow:hidden;display:block}
</style></head><body><canvas id="c"></canvas><script type="module">
const P = window.__obParams || {};
const W = window.__obMeta?.width || innerWidth, H = window.__obMeta?.height || innerHeight, D = window.__obMeta?.duration || 5;
const cv = document.getElementById('c');
cv.width = W; cv.height = H;
const ctx = cv.getContext('2d');
const NEAR = 0.25;
const PALETTE = ['#d9534f', '#3b82f6', '#2e9e6b', '#e09f3e', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316'];

const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const lerp = (a, b, k) => a + (b - a) * k;
const smooth = k => { k = clamp(k); return k * k * (3 - 2 * k); };
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

function hexRgb(hex, fallback = [180, 186, 194]) {
  const m = typeof hex === 'string' && hex.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return fallback;
  const s = m[1].length === 3 ? m[1].split('').map(c => c + c).join('') : m[1];
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}
const shade = (rgb, k) => 'rgb(' + rgb.map(v => clamp(Math.round(v * k), 0, 255)).join(',') + ')';

function parsePoint(pt) {
  if (Array.isArray(pt)) {
    if (pt.length >= 3 && pt.every(Number.isFinite)) return { x: pt[0], y: pt[1], z: pt[2], t: null };
    if (pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) return { x: pt[0], y: 0, z: pt[1], t: null };
    return null;
  }
  if (pt && typeof pt === 'object' && Number.isFinite(pt.x) && Number.isFinite(pt.z)) {
    return { x: pt.x, y: Number.isFinite(pt.y) ? pt.y : 0, z: pt.z, t: Number.isFinite(pt.t) ? pt.t : null };
  }
  return null;
}

const actors = (Array.isArray(P.actors) ? P.actors : []).slice(0, 8).map((a, i) => {
  if (!a || typeof a !== 'object') return null;
  const rawPath = Array.isArray(a.path) && a.path.length
    ? a.path
    : (a.pos ? [a.pos] : (Number.isFinite(a.x) && Number.isFinite(a.z) ? [{ x: a.x, y: a.y || 0, z: a.z }] : []));
  const pts = rawPath.map(parsePoint).filter(Boolean);
  if (!pts.length) return null;
  const hasT = pts.every(p => p.t !== null);
  const keys = pts.map((p, idx) => ({
    ...p,
    t: hasT ? p.t : (pts.length === 1 ? 0 : (idx / (pts.length - 1)) * D)
  })).sort((u, v) => u.t - v.t);
  return {
    name: String(a.name || ('actor' + (i + 1))),
    rgb: hexRgb(a.color, hexRgb(PALETTE[i % PALETTE.length])),
    height: clamp(Number(a.height) || 1.7, 0.4, 4),
    radius: clamp(Number(a.radius) || 0.3, 0.12, 1.2),
    ease: Boolean(a.ease),
    keys
  };
}).filter(Boolean);

if (!actors.length) console.error('actors 至少需要 1 个带有效位置或 path 的角色');

const props = (Array.isArray(P.props) ? P.props : []).slice(0, 32).map(p => {
  if (!p || typeof p !== 'object' || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return null;
  return {
    x: p.x, y: Number.isFinite(p.y) ? p.y : 0, z: p.z,
    w: Math.max(0.1, Number(p.w) || 1), h: Math.max(0.1, Number(p.h) || 2.5), d: Math.max(0.1, Number(p.d) || 1),
    rgb: hexRgb(p.color, [226, 229, 233])
  };
}).filter(Boolean);

function sampleActorPos(actor, t) {
  const keys = actor.keys;
  if (keys.length === 1 || t <= keys[0].t) return keys[0];
  if (t >= keys[keys.length - 1].t) return keys[keys.length - 1];
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (t >= a.t && t <= b.t) {
      const span = b.t - a.t;
      const raw = span > 1e-6 ? (t - a.t) / span : 0;
      const k = actor.ease ? smooth(raw) : raw;
      return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), z: lerp(a.z, b.z, k) };
    }
  }
  return keys[keys.length - 1];
}

function sampleActor(actor, t) {
  const pos = sampleActorPos(actor, t);
  const p0 = sampleActorPos(actor, Math.max(0, t - 0.05));
  const p1 = sampleActorPos(actor, Math.min(D, t + 0.05));
  const dx = p1.x - p0.x, dz = p1.z - p0.z;
  const yaw = Math.hypot(dx, dz) > 1e-4 ? Math.atan2(dx, dz) : 0;
  return { ...pos, yaw };
}

function resolveLook(spec, actorStates) {
  if (Array.isArray(spec) && spec.length >= 3 && spec.every(Number.isFinite)) return spec.slice(0, 3);
  if (typeof spec === 'string' && spec.trim()) {
    const found = actorStates.find(s => s.actor.name === spec.trim());
    if (found) return [found.x, found.y + found.actor.height * 0.62, found.z];
  }
  if (actorStates.length) {
    const lead = actorStates[0];
    return [lead.x, lead.y + lead.actor.height * 0.62, lead.z];
  }
  return [0, 1, 0];
}

function sampleCamera(t, actorStates) {
  const c = P.camera && typeof P.camera === 'object' ? P.camera : {};
  const mode = String(c.mode || 'static').toLowerCase();
  const fov = clamp(Number(c.fov) || 45, 20, 90);
  const frac = D > 1e-6 ? clamp(t / D) : 0;
  const k = c.ease ? smooth(frac) : frac;
  const target = resolveLook(c.lookAt ?? c.target, actorStates);
  const from = Array.isArray(c.from) && c.from.length >= 3 && c.from.every(Number.isFinite) ? c.from : [1.8, 1.8, 6.5];
  const to = Array.isArray(c.to) && c.to.length >= 3 && c.to.every(Number.isFinite) ? c.to : null;
  let pos = from;
  if (mode === 'orbit') {
    const dist = Number.isFinite(c.distance) ? c.distance : Math.max(1.5, Math.hypot(from[0] - target[0], from[2] - target[2]));
    const baseAngle = Math.atan2(from[0] - target[0], from[2] - target[2]);
    const sweep = (Number.isFinite(c.orbitDeg) ? c.orbitDeg : 90) * Math.PI / 180;
    const ang = baseAngle + sweep * k;
    const h = Number.isFinite(c.height) ? c.height : from[1];
    pos = [target[0] + Math.sin(ang) * dist, h, target[2] + Math.cos(ang) * dist];
  } else if (mode === 'follow') {
    const off = Array.isArray(c.offset) && c.offset.length >= 3 && c.offset.every(Number.isFinite) ? c.offset : [1.8, 1.6, 5.5];
    pos = [target[0] + off[0], Math.max(0.3, off[1]), target[2] + off[2]];
  } else if (to) {
    pos = [lerp(from[0], to[0], k), lerp(from[1], to[1], k), lerp(from[2], to[2], k)];
  } else if (mode === 'track' && actorStates.length) {
    const p0 = sampleActorPos(actorStates[0].actor, 0);
    const pNow = actorStates[0];
    pos = [from[0] + (pNow.x - p0.x), from[1] + (pNow.y - p0.y), from[2] + (pNow.z - p0.z)];
  }
  const fwd = norm(sub(target, pos));
  const worldUp = Math.abs(fwd[1]) > 0.98 ? [0, 0, -1] : [0, 1, 0];
  const right = norm(cross(fwd, worldUp));
  const up = cross(right, fwd);
  const focal = (H * 0.5) / Math.tan((fov * Math.PI) / 360);
  const toCam = p => { const d = sub(p, pos); return [dot(d, right), dot(d, up), dot(d, fwd)]; };
  const proj = v => [W * 0.5 + (v[0] / v[2]) * focal, H * 0.5 - (v[1] / v[2]) * focal];
  return { pos, focal, toCam, proj };
}

function clipLine(a, b) {
  if (a[2] < NEAR && b[2] < NEAR) return null;
  let u = a, v = b;
  if (u[2] < NEAR) { const t = (NEAR - u[2]) / (v[2] - u[2]); u = [lerp(u[0], v[0], t), lerp(u[1], v[1], t), NEAR]; }
  else if (v[2] < NEAR) { const t = (NEAR - v[2]) / (u[2] - v[2]); v = [lerp(v[0], u[0], t), lerp(v[1], u[1], t), NEAR]; }
  return [u, v];
}

function clipPoly(pts) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const inA = a[2] >= NEAR, inB = b[2] >= NEAR;
    if (inA && inB) out.push(b);
    else if (inA && !inB) { const t = (NEAR - a[2]) / (b[2] - a[2]); out.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t), NEAR]); }
    else if (!inA && inB) { const t = (NEAR - a[2]) / (b[2] - a[2]); out.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t), NEAR], b); }
  }
  return out;
}

const LIGHT = norm([0.45, 0.85, 0.35]);
const CUBE_FACES = [
  { idx: [0, 1, 2, 3], n: [0, 0, 1] },
  { idx: [5, 4, 7, 6], n: [0, 0, -1] },
  { idx: [4, 0, 3, 7], n: [-1, 0, 0] },
  { idx: [1, 5, 6, 2], n: [1, 0, 0] },
  { idx: [3, 2, 6, 7], n: [0, 1, 0] },
  { idx: [4, 5, 1, 0], n: [0, -1, 0] }
];

function drawPoly(cam, worldPts, fill, stroke) {
  const clipped = clipPoly(worldPts.map(cam.toCam));
  if (clipped.length < 3) return;
  ctx.beginPath();
  clipped.forEach((v, i) => { const [sx, sy] = cam.proj(v); i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
  ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); }
}

function drawGround(cam, actorStates) {
  let minX = -14, maxX = 14, minZ = -24, maxZ = 14;
  for (const s of actorStates) { minX = Math.min(minX, s.x - 10); maxX = Math.max(maxX, s.x + 10); minZ = Math.min(minZ, s.z - 14); maxZ = Math.max(maxZ, s.z + 10); }
  for (const p of props) { minX = Math.min(minX, p.x - 8); maxX = Math.max(maxX, p.x + 8); minZ = Math.min(minZ, p.z - 8); maxZ = Math.max(maxZ, p.z + 8); }
  minX = Math.max(-50, Math.floor(minX)); maxX = Math.min(50, Math.ceil(maxX));
  minZ = Math.max(-60, Math.floor(minZ)); maxZ = Math.min(50, Math.ceil(maxZ));
  drawPoly(cam, [[minX - 30, 0, minZ - 30], [maxX + 30, 0, minZ - 30], [maxX + 30, 0, maxZ + 30], [minX - 30, 0, maxZ + 30]], P.ground || '#b8bec6');
  if (P.grid === false) return;
  const line3 = (a, b, major) => {
    const seg = clipLine(cam.toCam(a), cam.toCam(b));
    if (!seg) return;
    const [x0, y0] = cam.proj(seg[0]), [x1, y1] = cam.proj(seg[1]);
    ctx.strokeStyle = major ? 'rgba(60,68,78,0.28)' : 'rgba(60,68,78,0.13)';
    ctx.lineWidth = major ? 1.4 : 1;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
  };
  for (let x = minX; x <= maxX; x += 1) line3([x, 0.005, minZ], [x, 0.005, maxZ], x % 5 === 0);
  for (let z = minZ; z <= maxZ; z += 1) line3([minX, 0.005, z], [maxX, 0.005, z], z % 5 === 0);
}

function drawBox(cam, b) {
  const hx = b.w * 0.5, hz = b.d * 0.5, y0 = b.y, y1 = b.y + b.h;
  const v = [
    [b.x - hx, y0, b.z + hz], [b.x + hx, y0, b.z + hz], [b.x + hx, y1, b.z + hz], [b.x - hx, y1, b.z + hz],
    [b.x - hx, y0, b.z - hz], [b.x + hx, y0, b.z - hz], [b.x + hx, y1, b.z - hz], [b.x - hx, y1, b.z - hz]
  ];
  for (const f of CUBE_FACES) {
    const pts = f.idx.map(i => v[i]);
    const center = [(pts[0][0] + pts[2][0]) * 0.5, (pts[0][1] + pts[2][1]) * 0.5, (pts[0][2] + pts[2][2]) * 0.5];
    if (dot(f.n, sub(cam.pos, center)) <= 0) continue;
    const lum = 0.72 + 0.32 * Math.max(0, dot(f.n, LIGHT));
    drawPoly(cam, pts, shade(b.rgb, lum), 'rgba(70,78,88,0.18)');
  }
}

function drawActor(cam, st) {
  const { actor, x, y, z, yaw } = st;
  const r = actor.radius, h = actor.height;
  // Ground contact shadow anchors weight and prevents floating look.
  const shadow = [];
  for (let i = 0; i < 12; i++) {
    const ang = (i / 12) * Math.PI * 2;
    shadow.push([x + Math.cos(ang) * r * 1.15, 0.01, z + Math.sin(ang) * r * 1.15]);
  }
  drawPoly(cam, shadow, 'rgba(30,36,44,0.22)');

  const cBot = cam.toCam([x, y + r, z]);
  const cTop = cam.toCam([x, y + h - r, z]);
  const cMid = cam.toCam([x, y + h * 0.5, z]);
  if (cMid[2] < NEAR) return;
  const pBot = cam.proj([cBot[0], cBot[1], Math.max(NEAR, cBot[2])]);
  const pTop = cam.proj([cTop[0], cTop[1], Math.max(NEAR, cTop[2])]);
  const pr = Math.max(3, (r / cMid[2]) * cam.focal);
  const dx = pTop[0] - pBot[0], dy = pTop[1] - pBot[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;

  const grad = ctx.createLinearGradient(pBot[0] - nx * pr, pBot[1] - ny * pr, pBot[0] + nx * pr, pBot[1] + ny * pr);
  grad.addColorStop(0, shade(actor.rgb, 0.72));
  grad.addColorStop(0.4, shade(actor.rgb, 1.08));
  grad.addColorStop(1, shade(actor.rgb, 0.82));

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(pBot[0] - nx * pr, pBot[1] - ny * pr);
  ctx.lineTo(pTop[0] - nx * pr, pTop[1] - ny * pr);
  ctx.arc(pTop[0], pTop[1], pr, Math.atan2(-ny, -nx), Math.atan2(ny, nx));
  ctx.lineTo(pBot[0] + nx * pr, pBot[1] + ny * pr);
  ctx.arc(pBot[0], pBot[1], pr, Math.atan2(ny, nx), Math.atan2(-ny, -nx));
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(20,24,30,0.22)';
  ctx.lineWidth = Math.max(1, pr * 0.06);
  ctx.stroke();

  // Facing nose dot so screen direction reads clearly without leaking stiff limbs.
  const cNose = cam.toCam([x + Math.sin(yaw) * r * 0.92, y + h * 0.74, z + Math.cos(yaw) * r * 0.92]);
  if (cNose[2] >= NEAR && cNose[2] <= cMid[2] + r * 0.35) {
    const [nx2, ny2] = cam.proj(cNose);
    ctx.fillStyle = shade(actor.rgb, 0.55);
    ctx.beginPath();
    ctx.arc(nx2, ny2, Math.max(2.5, pr * 0.24), 0, Math.PI * 2);
    ctx.fill();
  }

  if (P.labels === true) {
    const cHead = cam.toCam([x, y + h + 0.28, z]);
    if (cHead[2] >= NEAR) {
      const [lx, ly] = cam.proj(cHead);
      const fs = Math.round(Math.max(16, Math.min(W, H) * 0.026));
      ctx.font = '700 ' + fs + 'px "PingFang SC","Noto Sans CJK SC","Microsoft YaHei",sans-serif';
      const tw = ctx.measureText(actor.name).width;
      const padX = fs * 0.45, padY = fs * 0.28;
      ctx.fillStyle = 'rgba(20,24,30,0.75)';
      ctx.fillRect(lx - tw * 0.5 - padX, ly - fs - padY, tw + padX * 2, fs + padY * 2);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(actor.name, lx, ly + padY * 0.35);
    }
  }
}

window.__obSeek = t => {
  ctx.fillStyle = P.bg || '#cfd4da';
  ctx.fillRect(0, 0, W, H);
  const actorStates = actors.map(actor => ({ actor, ...sampleActor(actor, t) }));
  const cam = sampleCamera(t, actorStates);
  drawGround(cam, actorStates);
  const drawables = [
    ...props.map(b => ({ kind: 'box', item: b, z: cam.toCam([b.x, b.y + b.h * 0.5, b.z])[2] })),
    ...actorStates.map(s => ({ kind: 'actor', item: s, z: cam.toCam([s.x, s.y + s.actor.height * 0.5, s.z])[2] }))
  ].filter(d => d.z > NEAR - 2).sort((a, b) => b.z - a.z);
  for (const d of drawables) d.kind === 'box' ? drawBox(cam, d.item) : drawActor(cam, d.item);
  if (P.labels === true) {
    const fs = Math.round(Math.max(18, Math.min(W, H) * 0.028));
    ctx.font = '700 ' + fs + 'px monospace';
    const text = 't = ' + Number(t).toFixed(2) + 's';
    const tw = ctx.measureText(text).width;
    ctx.fillStyle = 'rgba(20,24,30,0.72)';
    ctx.fillRect(18, 18, tw + 20, fs + 14);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(text, 28, 24);
  }
};
window.__obSeek(0);
</script></body></html>`;

const base = { kind: 'html', entry: 'index.html', aspect: '9:16', fps: 30, animate: true };

export const BUILTIN_RECIPES = Object.freeze({
  compare: {
    html: COMPARE,
    recipe: {
      ...base,
      name: 'compare',
      description: '两张图并排或上下对比，先后出现',
      duration: 4,
      paramsSchema: {
        left: { type: 'file', required: true, description: '先出现的图（在上或在左）' },
        right: { type: 'file', required: true, description: '后出现的图' },
        leftLabel: { type: 'string', description: '第一张图的名称' },
        rightLabel: { type: 'string', description: '第二张图的名称' },
        leftAt: { type: 'number', min: 0, max: 30, description: '第一张出现的秒数，0 = 一开始就在' },
        rightAt: { type: 'number', min: 0, max: 30, description: '第二张出现的秒数' },
        layout: { type: 'enum', values: ['auto', 'stack', 'side'], description: 'auto：选图片显示得更大的排法；stack 上下，side 左右' },
        ...COMMON_SCHEMA
      },
      defaults: { ...COMMON_DEFAULTS, leftLabel: '', rightLabel: '', leftAt: 0, rightAt: 0.8, layout: 'auto' }
    }
  },
  zoom: {
    html: ZOOM,
    recipe: {
      ...base,
      name: 'zoom',
      description: '先看全图，再推近到一处细节并圈出',
      duration: 4,
      paramsSchema: {
        image: { type: 'file', required: true, description: '图片' },
        x: { type: 'number', min: 0, max: 1, description: '细节在图中的横向位置' },
        y: { type: 'number', min: 0, max: 1, description: '细节在图中的纵向位置' },
        scale: { type: 'number', min: 1, max: 12, description: '放大倍数' },
        zoomAt: { type: 'number', min: 0, max: 30, description: '开始推近的秒数' },
        zoomFor: { type: 'number', min: 0.1, max: 10, description: '推近用时' },
        ring: { type: 'number', min: 0, max: 1, description: '圈的大小，0 = 不画' },
        label: { type: 'string', description: '推近后出现的文字' },
        ...COMMON_SCHEMA
      },
      defaults: { ...COMMON_DEFAULTS, x: 0.5, y: 0.5, scale: 3, zoomAt: 0.8, zoomFor: 0.9, ring: 0.5, label: '' },
      limits: ['图片短边除以放大倍数低于约 700 像素时，放大后会发虚']
    }
  },
  callout: {
    html: CALLOUT,
    recipe: {
      ...base,
      name: 'callout',
      description: '在一张图上依次圈出几处并写上说明',
      duration: 5,
      paramsSchema: {
        image: { type: 'file', required: true, description: '图片' },
        marks: { type: 'array', required: true, description: '[{x,y,text,at,until,r,shape}]，x、y、r 为图片内 0–1，at、until 为秒，shape 为 circle 或 box' },
        ...COMMON_SCHEMA
      },
      defaults: { ...COMMON_DEFAULTS }
    }
  },
  previs: {
    html: PREVIS,
    recipe: {
      ...base,
      name: 'previs',
      description: '零依赖 3D 白模走位与运镜预演（无肢体胶囊 + 场景方块 + 轨道/跟随/环绕机位）',
      duration: 5,
      fps: 24,
      resolution: '720p',
      paramsSchema: {
        actors: { type: 'array', required: true, description: '[{name,color,height,radius,path:[[x,z]]或[{t,x,y,z}],ease}]，单位米，最多 8 个角色' },
        props: { type: 'array', description: '[{x,z,y,w,h,d,color}]，场景参照箱体/墙体，最多 32 个' },
        camera: { type: 'object', description: '{mode:static|follow|orbit|track,from:[x,y,z],to:[x,y,z],lookAt:[x,y,z]|角色名,offset:[x,y,z],orbitDeg,distance,height,fov,ease}' },
        grid: { type: 'boolean', description: '是否显示 1m 地面网格（默认 true）' },
        labels: { type: 'boolean', description: '审片时显示角色名与秒数；给视频模型当参考时保持 false（默认）' },
        bg: { type: 'color', description: '背景灰（默认 #cfd4da）' },
        ground: { type: 'color', description: '地面灰（默认 #b8bec6）' }
      },
      defaults: { props: [], camera: { mode: 'static', from: [1.8, 1.8, 6.5], fov: 45 }, grid: true, labels: false, bg: '#cfd4da', ground: '#b8bec6' },
      limits: ['仅用于站位、路线和运镜预演；传给视频模型时请保持 labels:false，并由首帧和提示词决定真实外观与肢体动作']
    }
  }
});

const PREFIX = 'recipe:';

// { recipe, html } for "recipe:<name>"; null for anything that is an ordinary path.
export function builtinRecipe(ref) {
  if (typeof ref !== 'string' || !ref.startsWith(PREFIX)) return null;
  const name = ref.slice(PREFIX.length);
  if (!Object.hasOwn(BUILTIN_RECIPES, name)) {
    throw new Error(`没有自带配方 ${ref}（可用：${Object.keys(BUILTIN_RECIPES).map(n => PREFIX + n).join('、')}）`);
  }
  return BUILTIN_RECIPES[name];
}
