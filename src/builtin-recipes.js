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
