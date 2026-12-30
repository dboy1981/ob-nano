// Timeline text layers (titles, lower thirds, corner tags, 花字): each layer is laid out once by headless
// Chrome as a transparent full-frame PNG (cached), then faded / slid in by FFmpeg over the picture.
import fs from 'node:fs';
import path from 'node:path';
import { TEXT_ANCHORS } from './visual-review.js';
import { hashKey } from './cache.js';
import { pathToFileURL } from 'node:url';
import { locateTools, runBinary } from './ffmpeg.js';
import { captureHtmlBatch } from './html-motion.js';
import { need, removeSafe, renameSafe } from './security.js';

export const TEXT_STYLES = ['title', 'subtitle', 'lower_third', 'tag', 'huazi', 'plain'];
export const TEXT_POSITIONS = ['center', 'top', 'bottom', 'top_left', 'top_right', 'bottom_left', 'bottom_right'];
export const TEXT_ANIMATIONS = ['fade', 'slide_up', 'none'];

const FONT = '"PingFang SC","Noto Sans CJK SC","Source Han Sans SC","Microsoft YaHei",sans-serif';

export function normalizeTexts(texts, totalDuration) {
  if (texts == null) return [];
  need(Array.isArray(texts), 'texts 须为数组');
  return texts.map((t, i) => {
    const where = `texts[${i}]`;
    need(t && (typeof t.text === 'string' || typeof t.html === 'string'), `${where} 需要 text 或 html`);
    const start = Math.max(0, Number(t.start ?? 0));
    const end = Math.min(totalDuration, t.end == null ? start + 3 : Number(t.end));
    need(Number.isFinite(start) && Number.isFinite(end), `${where}.start/end 须为成片秒数`);
    const style = t.style || 'plain';
    need(TEXT_STYLES.includes(style), `${where}.style 须为 ${TEXT_STYLES.join(' / ')}`);
    const animation = t.animation || 'fade';
    need(TEXT_ANIMATIONS.includes(animation), `${where}.animation 须为 ${TEXT_ANIMATIONS.join(' / ')}`);
    if (t.position != null) need(TEXT_POSITIONS.includes(t.position), `${where}.position 须为 ${TEXT_POSITIONS.join(' / ')}`);
    for (const k of ['x', 'y']) if (t[k] != null) need(Number(t[k]) >= 0 && Number(t[k]) <= 1, `${where}.${k} 须在 0–1（画面比例）`);
    if (t.size != null) need(Number(t.size) >= 8 && Number(t.size) <= 400, `${where}.size 须在 8–400 像素`);
    if (t.rotate != null) need(Math.abs(Number(t.rotate)) <= 45, `${where}.rotate 须在 -45–45 度`);
    if (t.vertical != null) need(typeof t.vertical === 'boolean', `${where}.vertical 须为布尔值`);
    if (t.letterSpacing != null) need(Number.isFinite(Number(t.letterSpacing)) && Number(t.letterSpacing) >= 0 && Number(t.letterSpacing) <= 80, `${where}.letterSpacing 须在 0–80 像素`);
    for (const k of ['color', 'bg', 'accent', 'font']) {
      if (t[k] != null) need(typeof t[k] === 'string' && /^[\w\s#(),.%"'-]{1,80}$/u.test(t[k]), `${where}.${k} 格式无效`);
    }
    const dur = end - start;
    return {
      index: i,
      text: t.text == null ? null : String(t.text),
      html: t.html == null ? null : String(t.html),
      start,
      end,
      style,
      position: t.position || null,
      x: t.x == null ? null : Number(t.x),
      y: t.y == null ? null : Number(t.y),
      size: t.size == null ? null : Number(t.size),
      color: t.color || null,
      bg: t.bg || null,
      accent: t.accent || null,
      font: t.font || null,
      rotate: Number(t.rotate) || 0,
      vertical: Boolean(t.vertical),
      letterSpacing: t.letterSpacing == null ? null : Number(t.letterSpacing),
      animation,
      fade: animation === 'none' ? 0 : Math.min(dur / 3, Math.max(0.05, Number(t.fade ?? 0.3))),
      valid: dur > 0.04
    };
  }).filter(t => t.valid);
}

const BASE_SIZE = { title: 96, subtitle: 48, lower_third: 46, tag: 34, huazi: 92, plain: 50 };

// About where a text layer lies, [x0, y0, x1, y1] in pixels, without starting Chrome. null when only a page knows.
export function textBox(t, W, H) {
  if (t.text == null || !t.text.trim()) return null;
  const u = Math.min(W, H) / 1080;
  const m = Math.min(W, H) * 0.05;
  const size = t.size || BASE_SIZE[t.style] * u;
  const spacing = t.letterSpacing ?? 0;
  const lengths = t.text.split(/\r?\n/).map(l => [...l].reduce((n, ch) => n + (ch.codePointAt(0) < 128 ? 0.55 : 1) * size + spacing, 0));
  const pad = t.style === 'lower_third' ? [27, 16] : t.style === 'tag' ? [20, 8] : t.bg ? [18, 8] : [0, 0];
  let w, h;
  if (t.vertical) {
    [w, h] = [lengths.length * size * 1.3, Math.max(...lengths)];
  } else {
    const max = W * 0.88 - 2 * pad[0] * u;
    const lines = lengths.reduce((n, l) => n + Math.max(1, Math.ceil(l / max)), 0);
    [w, h] = [Math.min(max, Math.max(...lengths)), lines * size * 1.3];
  }
  w += 2 * pad[0] * u;
  h += 2 * pad[1] * u;
  const p = t.x != null || t.y != null ? [t.x ?? 0.5, t.y ?? 0.5] : (t.position || TEXT_ANCHORS[t.style]);
  const [x, y] = Array.isArray(p) ? [p[0] * W - w / 2, p[1] * H - h / 2] : {
    center: [(W - w) / 2, (H - h) / 2],
    top: [(W - w) / 2, H * 0.12],
    bottom: [(W - w) / 2, H * 0.8 - h],
    top_left: [m, m],
    top_right: [W - m - w, m],
    bottom_left: [m, H * 0.76 - h],
    bottom_right: [W - m - w, H * 0.76 - h]
  }[p];
  return [x, y, x + w, y + h];
}

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function textHtml(t, W, H, scale = 1) {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const u = Math.min(W, H) / 1080;
  const px = v => `${Math.round(v * u)}px`;
  const m = Math.round(Math.min(W, H) * 0.05);
  const base = BASE_SIZE[t.style];
  const size = t.size ? `${Math.max(8, Math.round(t.size * s))}px` : px(base);
  const color = t.color || { huazi: '#ffe14d', tag: '#ffffff' }[t.style] || '#ffffff';
  const accent = t.accent || { huazi: '#e53935', lower_third: '#ffcc00' }[t.style] || '#e53935';
  const font = t.font ? `"${t.font.replace(/"/g, '')}",${FONT}` : FONT;
  const rot = t.rotate || (t.style === 'huazi' ? -4 : 0);

  let pos;
  const p = t.x != null || t.y != null ? [t.x ?? 0.5, t.y ?? 0.5] : (t.position || TEXT_ANCHORS[t.style]);
  if (Array.isArray(p)) pos = `left:${Math.round(p[0] * W)}px;top:${Math.round(p[1] * H)}px;transform:translate(-50%,-50%) rotate(${rot}deg);text-align:center;`;
  else pos = {
    center: `left:50%;top:50%;transform:translate(-50%,-50%) rotate(${rot}deg);text-align:center;`,
    top: `left:50%;top:${Math.round(H * 0.12)}px;transform:translateX(-50%) rotate(${rot}deg);text-align:center;`,
    bottom: `left:50%;bottom:${Math.round(H * 0.2)}px;transform:translateX(-50%) rotate(${rot}deg);text-align:center;`,
    top_left: `left:${m}px;top:${m}px;transform:rotate(${rot}deg);transform-origin:left top;`,
    top_right: `right:${m}px;top:${m}px;transform:rotate(${rot}deg);transform-origin:right top;text-align:right;`,
    bottom_left: `left:${m}px;bottom:${Math.round(H * 0.24)}px;transform:rotate(${rot}deg);transform-origin:left bottom;`,
    bottom_right: `right:${m}px;bottom:${Math.round(H * 0.24)}px;transform:rotate(${rot}deg);transform-origin:right bottom;text-align:right;`
  }[p];

  const lines = (t.text || '').split(/\r?\n/).map(esc);
  const body = t.html != null ? t.html : (t.style === 'lower_third'
    ? `<div class="l1">${lines[0] || ''}</div>${lines.slice(1).map(l => `<div class="l2">${l}</div>`).join('')}`
    : lines.join('<br>'));
  const styleCss = {
    title: `color:${color};font-weight:900;letter-spacing:0.06em;text-shadow:0 ${px(4)} ${px(18)} rgba(0,0,0,.85),0 0 ${px(2)} rgba(0,0,0,.9);`,
    subtitle: `color:${color};font-weight:600;letter-spacing:0.04em;text-shadow:0 ${px(2)} ${px(10)} rgba(0,0,0,.85);`,
    lower_third: `color:${color};background:${t.bg || 'rgba(0,0,0,.58)'};border-left:${px(10)} solid ${accent};padding:${px(16)} ${px(30)} ${px(16)} ${px(24)};border-radius:${px(6)};`,
    tag: `color:${color};background:${t.bg || accent};font-weight:800;padding:${px(8)} ${px(20)};border-radius:${px(10)};`,
    huazi: `color:${color};font-weight:900;-webkit-text-stroke:${px(7)} #161616;paint-order:stroke fill;text-shadow:${px(6)} ${px(8)} 0 ${accent};letter-spacing:0.02em;`,
    plain: `color:${color};font-weight:700;text-shadow:0 ${px(2)} ${px(8)} rgba(0,0,0,.9);${t.bg ? `background:${t.bg};padding:${px(8)} ${px(18)};border-radius:${px(8)};` : ''}`
  }[t.style];
  const extraCss = [
    t.vertical ? 'writing-mode:vertical-rl;text-orientation:upright;' : '',
    t.letterSpacing != null ? `letter-spacing:${Math.round(t.letterSpacing * s)}px;` : ''
  ].join('');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;width:${W}px;height:${H}px;background:transparent;overflow:hidden;}
.t{position:absolute;${pos}width:max-content;max-width:${Math.round(W * 0.88)}px;font:${size}/1.3 ${font};${styleCss}${extraCss}white-space:pre-wrap;word-break:break-word;text-wrap:balance;}
.l1{font-weight:800;}.l2{font-size:0.7em;opacity:.9;margin-top:0.15em;}
</style></head><body><div class="t">${body}</div></body></html>`;
}

function textPngPath(html, W, H, dir) {
  return path.join(dir, `text-${hashKey({ v: 1, html, W, H }, 16)}.png`);
}

// Render all uncached text layers in one headless Chrome CDP session so N layers never cold-start Chrome N times.
export async function prewarmTextPngs(texts, W, H, dir, scale = 1) {
  if (!Array.isArray(texts) || texts.length === 0) return 0;
  const { chrome } = locateTools();
  if (!chrome) return 0;
  const pending = new Map();
  for (const t of texts) {
    const html = textHtml(t, W, H, scale);
    const png = textPngPath(html, W, H, dir);
    if (!fs.existsSync(png) && !pending.has(png)) pending.set(png, html);
  }
  if (pending.size === 0) return 0;
  fs.mkdirSync(dir, { recursive: true });
  const items = [...pending.entries()].map(([png, html]) => ({ png, html }));
  await captureHtmlBatch(items, {
    width: W,
    height: H,
    transparent: true,
    chromeBin: chrome,
    onCapture: (buf, i, item) => {
      const tmp = `${item.png}.${process.pid}.${i}.tmp.png`;
      try {
        fs.writeFileSync(tmp, buf);
        renameSafe(tmp, item.png);
      } finally {
        try { removeSafe(tmp); } catch {}
      }
    }
  });
  return items.length;
}

// Cached transparent PNG for a text layer, or null when no Chrome is available.
export async function textPng(t, W, H, dir, scale = 1) {
  const { chrome } = locateTools();
  if (!chrome) return null;
  const html = textHtml(t, W, H, scale);
  const png = textPngPath(html, W, H, dir);
  if (fs.existsSync(png)) return png;
  fs.mkdirSync(dir, { recursive: true });
  const htmlPath = `${png}.${process.pid}.html`;
  const tmpPng = `${png}.${process.pid}.tmp.png`;
  try {
    fs.writeFileSync(htmlPath, html, 'utf8');
    await runBinary(chrome, [
      '--headless=new', '--disable-gpu', '--hide-scrollbars', `--window-size=${W},${H}`,
      '--default-background-color=00000000', `--screenshot=${tmpPng}`, pathToFileURL(htmlPath).href
    ], { step: 'chrome_text_png', timeoutMs: 30_000 });
    if (!fs.existsSync(tmpPng)) return null;
    renameSafe(tmpPng, png);
    return png;
  } finally {
    try { removeSafe(htmlPath); } catch {}
    try { removeSafe(tmpPng); } catch {}
  }
}
