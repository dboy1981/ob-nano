// Zero-dependency presentation engine: pure OOXML (.pptx) writer & parser,
// interactive/single-slide HTML renderer, and storyboard-to-deck converter.
// Standalone pure module (Node built-ins only, zero relative imports) for OB-Nano & OB reuse.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const EMU_PER_INCH = 914400;

export const PPT_THEMES = Object.freeze({
  business: Object.freeze({
    name: 'business',
    bg: '#F8FAFC',
    surface: '#FFFFFF',
    surfaceAlt: '#F1F5F9',
    border: '#CBD5E1',
    text: '#0F172A',
    muted: '#475569',
    accent: '#2563EB',
    accentSoft: '#DBEAFE',
    accent2: '#0EA5E9',
    onAccent: '#FFFFFF',
    font: 'Helvetica Neue',
    eastAsianFont: 'PingFang SC'
  }),
  cinema: Object.freeze({
    name: 'cinema',
    bg: '#0B0F19',
    surface: '#131B2E',
    surfaceAlt: '#1B2540',
    border: '#2B395B',
    text: '#F8FAFC',
    muted: '#94A3B8',
    accent: '#F59E0B',
    accentSoft: '#2E2514',
    accent2: '#38BDF8',
    onAccent: '#0B0F19',
    font: 'Helvetica Neue',
    eastAsianFont: 'PingFang SC'
  }),
  editorial: Object.freeze({
    name: 'editorial',
    bg: '#FAF7F2',
    surface: '#FFFFFF',
    surfaceAlt: '#F3ECE1',
    border: '#E2D6C5',
    text: '#1C1917',
    muted: '#57534E',
    accent: '#C2410C',
    accentSoft: '#FFEDD5',
    accent2: '#0F766E',
    onAccent: '#FFFFFF',
    font: 'Georgia',
    eastAsianFont: 'PingFang SC'
  }),
  tech: Object.freeze({
    name: 'tech',
    bg: '#0F172A',
    surface: '#1E293B',
    surfaceAlt: '#263449',
    border: '#334155',
    text: '#F1F5F9',
    muted: '#94A3B8',
    accent: '#38BDF8',
    accentSoft: '#0C2D48',
    accent2: '#818CF8',
    onAccent: '#0F172A',
    font: 'Helvetica Neue',
    eastAsianFont: 'PingFang SC'
  })
});

const THEME_ALIASES = {
  clean: 'business',
  light: 'business',
  dark: 'cinema',
  pitch: 'cinema',
  warm: 'editorial',
  slate: 'tech'
};

export const PPT_LAYOUTS = Object.freeze([
  'cover',
  'section',
  'bullets',
  'two_col',
  'metrics',
  'table',
  'cards',
  'image',
  'timeline',
  'bars',
  'closing'
]);

const LAYOUT_ALIASES = {
  title: 'cover',
  divider: 'section',
  chapter: 'section',
  content: 'bullets',
  list: 'bullets',
  compare: 'two_col',
  comparison: 'two_col',
  kpi: 'metrics',
  stats: 'metrics',
  grid: 'cards',
  gallery: 'image',
  roadmap: 'timeline',
  chart: 'bars',
  quote: 'closing',
  end: 'closing'
};

export function resolveSlideAspect(aspect = '16:9') {
  const a = String(aspect || '16:9').trim();
  if (a === '4:3') {
    return { aspect: '4:3', widthIn: 10, heightIn: 7.5, cx: 9144000, cy: 6858000, sldSzType: 'screen4x3', pxW: 1440, pxH: 1080 };
  }
  if (a === '9:16') {
    return { aspect: '9:16', widthIn: 7.5, heightIn: 13.333333, cx: 6858000, cy: 12192000, sldSzType: null, pxW: 1080, pxH: 1920 };
  }
  return { aspect: '16:9', widthIn: 13.333333, heightIn: 7.5, cx: 12192000, cy: 6858000, sldSzType: null, pxW: 1920, pxH: 1080 };
}

function cleanHex(color, fallback = '0F172A') {
  const m = /^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.exec(String(color || '').trim());
  if (!m) return fallback;
  const raw = m[1];
  return (raw.length === 3 ? raw.split('').map(c => c + c).join('') : raw).toUpperCase();
}

export function resolveTheme(themeInput) {
  if (!themeInput) return { ...PPT_THEMES.business };
  if (typeof themeInput === 'string') {
    const key = THEME_ALIASES[themeInput.toLowerCase()] || themeInput.toLowerCase();
    return { ...(PPT_THEMES[key] || PPT_THEMES.business) };
  }
  const baseKey = THEME_ALIASES[String(themeInput.base || themeInput.name || '').toLowerCase()]
    || String(themeInput.base || themeInput.name || 'business').toLowerCase();
  const base = PPT_THEMES[baseKey] || PPT_THEMES.business;
  const out = { ...base };
  for (const k of ['bg', 'surface', 'surfaceAlt', 'border', 'text', 'muted', 'accent', 'accentSoft', 'accent2', 'onAccent']) {
    if (typeof themeInput[k] === 'string' && themeInput[k].trim()) {
      out[k] = '#' + cleanHex(themeInput[k], cleanHex(base[k]));
    }
  }
  if (typeof themeInput.font === 'string' && themeInput.font.trim()) out.font = themeInput.font.trim();
  if (typeof themeInput.eastAsianFont === 'string' && themeInput.eastAsianFont.trim()) out.eastAsianFont = themeInput.eastAsianFont.trim();
  return out;
}

function xmlEsc(s) {
  return String(s ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function htmlEsc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function xmlUnesc(s) {
  return String(s ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

// ---------- Minimal Zero-Dependency ZIP Writer & Reader ----------

function dosDateTime(date = new Date()) {
  const d = new Date(Math.max(date.getTime(), Date.UTC(1980, 0, 1)));
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const day = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, day };
}

export function packZipBuffers(entries, mtime = new Date(Date.UTC(2026, 0, 1))) {
  const sorted = [...entries]
    .map(e => ({
      name: String(e.name).replace(/\\/g, '/').replace(/^\/+/, ''),
      data: Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data ?? ''), 'utf8')
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const chunks = [];
  const central = [];
  let offset = 0;
  const { time, day } = dosDateTime(mtime);

  for (const item of sorted) {
    const nameBuf = Buffer.from(item.name, 'utf8');
    const raw = item.data;
    const deflated = zlib.deflateRawSync(raw, { level: 6 });
    const useDeflate = deflated.length < raw.length;
    const body = useDeflate ? deflated : raw;
    const crc = zlib.crc32(raw);
    const flags = /[^\x20-\x7e]/.test(item.name) ? 0x0800 : 0;
    const method = useDeflate ? 8 : 0;
    const external = ((0o100644 << 16) >>> 0);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, body);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE((3 << 8) | 20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(flags, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(time, 12);
    cen.writeUInt16LE(day, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(raw.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt16LE(0, 30);
    cen.writeUInt16LE(0, 32);
    cen.writeUInt16LE(0, 34);
    cen.writeUInt16LE(0, 36);
    cen.writeUInt32LE(external, 38);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);

    offset += local.length + nameBuf.length + body.length;
  }

  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(sorted.length, 8);
  end.writeUInt16LE(sorted.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}

export function unpackZipBuffers(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error('无效的 ZIP/PPTX 文件：文件过短');
  }
  const minPos = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('无效的 ZIP/PPTX 文件：找不到中央目录结尾');

  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  let ptr = cdOffset;

  for (let i = 0; i < count; i++) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error('无效的 ZIP/PPTX 文件：中央目录头损坏');
    }
    const method = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOffset = buf.readUInt32LE(ptr + 42);
    const name = buf.toString('utf8', ptr + 46, ptr + 46 + nameLen);
    ptr += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`无效的 ZIP/PPTX 文件：条目 ${name} 本地头损坏`);
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const slice = buf.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = Buffer.from(slice);
    else if (method === 8) data = zlib.inflateRawSync(slice);
    else throw new Error(`不支持的 ZIP 压缩方式 (${method})：${name}`);
    entries.set(name, data);
  }
  return entries;
}

// ---------- Image Inspection (PNG / JPEG / GIF) ----------

export function inspectImageBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 10) return null;
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf.length >= 24) {
    return { ext: 'png', mime: 'image/png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // GIF
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf.length >= 10) {
    return { ext: 'gif', mime: 'image/gif', width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      while (i < buf.length && buf[i] === 0xff) i++;
      if (i >= buf.length) break;
      const marker = buf[i++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (i + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(i);
      if (segLen < 2 || i + segLen > buf.length) break;
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        if (i + 7 <= buf.length) {
          return { ext: 'jpeg', mime: 'image/jpeg', height: buf.readUInt16BE(i + 3), width: buf.readUInt16BE(i + 5) };
        }
      }
      i += segLen;
    }
    return { ext: 'jpeg', mime: 'image/jpeg', width: 1600, height: 900 };
  }
  return null;
}

function loadImageInput(src, { baseDir = process.cwd(), resolveImage = null } = {}) {
  if (!src) return null;
  if (typeof src === 'object' && Buffer.isBuffer(src.data)) {
    const info = inspectImageBuffer(src.data);
    return info ? { ...info, data: src.data, filePath: null } : null;
  }
  const str = String(typeof src === 'object' ? (src.src || src.path || '') : src).trim();
  if (!str) return null;
  const dataUri = /^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/.exec(str);
  if (dataUri) {
    const data = Buffer.from(dataUri[2], 'base64');
    const info = inspectImageBuffer(data);
    return info ? { ...info, data, filePath: null } : null;
  }
  const resolved = resolveImage
    ? resolveImage(str, baseDir)
    : (path.isAbsolute(str) ? path.resolve(str) : path.resolve(baseDir, str));
  if (!resolved || !fs.existsSync(resolved)) return null;
  const data = fs.readFileSync(resolved);
  const info = inspectImageBuffer(data);
  if (!info) return null;
  return { ...info, data, filePath: resolved };
}

function computeImagePlacement(imgW, imgH, boxX, boxY, boxW, boxH, fit = 'contain') {
  const iw = Math.max(1, imgW || 16);
  const ih = Math.max(1, imgH || 9);
  const imgRatio = iw / ih;
  const boxRatio = boxW / boxH;
  if (fit === 'cover') {
    let l = 0, r = 0, t = 0, b = 0;
    if (imgRatio > boxRatio) {
      const keep = boxRatio / imgRatio;
      const crop = Math.round(((1 - keep) / 2) * 100000);
      l = crop; r = crop;
    } else if (imgRatio < boxRatio) {
      const keep = imgRatio / boxRatio;
      const crop = Math.round(((1 - keep) / 2) * 100000);
      t = crop; b = crop;
    }
    return { x: boxX, y: boxY, w: boxW, h: boxH, srcRect: { l, t, r, b } };
  }
  let w = boxW;
  let h = boxH;
  if (imgRatio > boxRatio) {
    h = Math.round(boxW / imgRatio);
  } else {
    w = Math.round(boxH * imgRatio);
  }
  const x = Math.round(boxX + (boxW - w) / 2);
  const y = Math.round(boxY + (boxH - h) / 2);
  return { x, y, w, h, srcRect: null };
}

// ---------- Deck Normalization ----------

function normalizeLayout(slide, index) {
  const raw = String(slide?.layout || '').trim().toLowerCase();
  if (raw) {
    const mapped = LAYOUT_ALIASES[raw] || raw;
    if (PPT_LAYOUTS.includes(mapped)) return mapped;
  }
  if (index === 0 && !slide?.bullets && !slide?.items && !slide?.table && !slide?.metrics && !slide?.cards && !slide?.steps && !slide?.bars && !slide?.left) {
    return 'cover';
  }
  if (slide?.table || (slide?.headers && slide?.rows)) return 'table';
  if (Array.isArray(slide?.metrics) && slide.metrics.length) return 'metrics';
  if (Array.isArray(slide?.bars) && slide.bars.length) return 'bars';
  if (Array.isArray(slide?.steps) && slide.steps.length) return 'timeline';
  if (Array.isArray(slide?.cards) && slide.cards.length) return 'cards';
  if (slide?.left || slide?.right || (Array.isArray(slide?.columns) && slide.columns.length >= 2)) return 'two_col';
  if ((slide?.image || (Array.isArray(slide?.images) && slide.images.length)) && !(slide?.bullets?.length || slide?.items?.length)) return 'image';
  if (slide?.quote) return 'closing';
  return 'bullets';
}

function normalizeBullets(items) {
  if (!Array.isArray(items)) return [];
  return items
    .map(it => {
      if (typeof it === 'string') return { lead: '', text: it.trim() };
      if (it && typeof it === 'object') {
        const lead = String(it.title || it.lead || it.label || '').trim();
        const text = String(it.text || it.desc || it.detail || it.body || '').trim();
        return { lead, text };
      }
      return null;
    })
    .filter(x => x && (x.lead || x.text));
}

export function normalizeDeck(deckInput = {}) {
  if (!deckInput || typeof deckInput !== 'object') {
    throw new Error('deck 必须是包含 slides 数组的对象');
  }
  const rawSlides = Array.isArray(deckInput.slides) ? deckInput.slides : [];
  if (!rawSlides.length) throw new Error('deck.slides 不能为空，至少需要 1 页幻灯片');
  if (rawSlides.length > 100) throw new Error('单份 PPT 最多支持 100 页');

  const theme = resolveTheme(deckInput.theme);
  const aspectInfo = resolveSlideAspect(deckInput.aspect || '16:9');
  const title = String(deckInput.title || rawSlides[0]?.title || 'Presentation').trim();
  const author = String(deckInput.author || '').trim();
  const footer = deckInput.footer !== undefined ? String(deckInput.footer).trim() : title;
  const showSlideNumbers = deckInput.showSlideNumbers !== false;
  const defaultDuration = Math.max(1, Math.min(30, Number(deckInput.defaultDuration) || 4.5));

  const slides = rawSlides.map((s, idx) => {
    const slide = s && typeof s === 'object' ? s : { title: String(s || '') };
    const layout = normalizeLayout(slide, idx);
    const notes = String(slide.notes ?? slide.narration ?? slide.script ?? '').trim();
    const duration = Number(slide.duration) > 0 ? Math.max(0.8, Math.min(60, Number(slide.duration))) : null;
    return {
      ...slide,
      layout,
      eyebrow: String(slide.eyebrow || slide.kicker || slide.tag || '').trim(),
      title: String(slide.title || '').trim(),
      subtitle: String(slide.subtitle || slide.lead || '').trim(),
      meta: String(slide.meta || (idx === 0 ? [author, deckInput.date].filter(Boolean).join(' · ') : '')).trim(),
      bullets: normalizeBullets(slide.bullets || slide.items),
      notes,
      duration,
      transition: slide.transition ? String(slide.transition).trim() : null
    };
  });

  return {
    title,
    subtitle: String(deckInput.subtitle || '').trim(),
    author,
    date: String(deckInput.date || '').trim(),
    footer,
    showSlideNumbers,
    defaultDuration,
    aspect: aspectInfo.aspect,
    aspectInfo,
    theme,
    slides
  };
}

// ---------- OOXML Shape & Slide Primitives ----------

function emu(inches) {
  return Math.round(inches * EMU_PER_INCH);
}

function makeRunXml(text, { sizePt = 16, bold = false, italic = false, color = '0F172A', font = 'Helvetica Neue', eastAsianFont = 'PingFang SC' } = {}) {
  return `<a:r><a:rPr lang="zh-CN" sz="${Math.round(sizePt * 100)}"${bold ? ' b="1"' : ''}${italic ? ' i="1"' : ''} dirty="0"><a:solidFill><a:srgbClr val="${cleanHex(color)}"/></a:solidFill><a:latin typeface="${xmlEsc(font)}"/><a:ea typeface="${xmlEsc(eastAsianFont)}"/><a:cs typeface="${xmlEsc(font)}"/></a:rPr><a:t>${xmlEsc(text)}</a:t></a:r>`;
}

function makeParagraphXml(runs, { align = 'l', spaceBeforePt = 0, spaceAfterPt = 4, linePct = 122, bullet = false, bulletColor = null, indentPt = 0 } = {}) {
  const marL = bullet ? Math.round((indentPt || 18) * 12700) : Math.round(indentPt * 12700);
  const indentAttr = bullet ? ` marL="${marL}" indent="${-Math.round(14 * 12700)}"` : (marL ? ` marL="${marL}"` : '');
  const spcBef = spaceBeforePt ? `<a:spcBef><a:spcPts val="${Math.round(spaceBeforePt * 100)}"/></a:spcBef>` : '';
  const spcAft = spaceAfterPt ? `<a:spcAft><a:spcPts val="${Math.round(spaceAfterPt * 100)}"/></a:spcAft>` : '';
  const lnSpc = `<a:lnSpc><a:spcPct val="${Math.round(linePct * 1000)}"/></a:lnSpc>`;
  const bu = bullet
    ? `${bulletColor ? `<a:buClr><a:srgbClr val="${cleanHex(bulletColor)}"/></a:buClr>` : ''}<a:buChar char="•"/>`
    : '<a:buNone/>';
  const body = runs.length ? runs.join('') : '<a:endParaRPr lang="zh-CN"/>';
  return `<a:p><a:pPr algn="${align}"${indentAttr}>${lnSpc}${spcBef}${spcAft}${bu}</a:pPr>${body}</a:p>`;
}

function makeShapeXml(id, name, {
  x, y, w, h,
  geom = 'rect',
  roundAdj = 6000,
  fill = null,
  border = null,
  borderWidthPt = 1,
  paragraphs = [],
  valign = 't',
  pad = { l: 0.08, r: 0.08, t: 0.06, b: 0.06 }
}) {
  const prst = geom === 'roundRect'
    ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${roundAdj}"/></a:avLst></a:prstGeom>`
    : `<a:prstGeom prst="${geom}"><a:avLst/></a:prstGeom>`;
  const fillXml = fill ? `<a:solidFill><a:srgbClr val="${cleanHex(fill)}"/></a:solidFill>` : '<a:noFill/>';
  const lnXml = border
    ? `<a:ln w="${Math.round(borderWidthPt * 12700)}"><a:solidFill><a:srgbClr val="${cleanHex(border)}"/></a:solidFill></a:ln>`
    : '<a:ln><a:noFill/></a:ln>';
  const bodyXml = paragraphs.length
    ? `<p:txBody><a:bodyPr wrap="square" lIns="${emu(pad.l)}" tIns="${emu(pad.t)}" rIns="${emu(pad.r)}" bIns="${emu(pad.b)}" anchor="${valign}"/><a:lstStyle/>${paragraphs.join('')}</p:txBody>`
    : '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="zh-CN"/></a:p></p:txBody>';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.max(1, Math.round(w))}" cy="${Math.max(1, Math.round(h))}"/></a:xfrm>${prst}${fillXml}${lnXml}</p:spPr>${bodyXml}</p:sp>`;
}

function makePictureXml(id, name, relId, { x, y, w, h, srcRect = null, border = null }) {
  const cropXml = srcRect && (srcRect.l || srcRect.t || srcRect.r || srcRect.b)
    ? `<a:srcRect l="${srcRect.l}" t="${srcRect.t}" r="${srcRect.r}" b="${srcRect.b}"/>`
    : '';
  const lnXml = border
    ? `<a:ln w="12700"><a:solidFill><a:srgbClr val="${cleanHex(border)}"/></a:solidFill></a:ln>`
    : '<a:ln><a:noFill/></a:ln>';
  return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${relId}"/>${cropXml}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.max(1, Math.round(w))}" cy="${Math.max(1, Math.round(h))}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${lnXml}</p:spPr></p:pic>`;
}

function makeTableXml(id, name, { x, y, w, h, headers, rows, theme }) {
  const allRows = [];
  if (Array.isArray(headers) && headers.length) allRows.push({ isHeader: true, cells: headers });
  for (const r of (rows || [])) {
    allRows.push({ isHeader: false, cells: Array.isArray(r) ? r : [String(r ?? '')] });
  }
  const colCount = Math.max(1, ...allRows.map(r => r.cells.length));
  const colW = Math.floor(w / colCount);
  const rowCount = Math.max(1, allRows.length);
  const rowH = Math.min(emu(0.78), Math.max(emu(0.36), Math.floor(h / rowCount)));
  const fontSize = rowCount > 8 ? 11 : (colCount > 5 ? 12 : 13);

  const gridCols = Array.from({ length: colCount }, (_, c) =>
    `<a:gridCol w="${c === colCount - 1 ? w - colW * (colCount - 1) : colW}"/>`
  ).join('');

  const borderXml = `<a:solidFill><a:srgbClr val="${cleanHex(theme.border)}"/></a:solidFill>`;
  const tcBorders = `<a:lnL w="6350">${borderXml}</a:lnL><a:lnR w="6350">${borderXml}</a:lnR><a:lnT w="6350">${borderXml}</a:lnT><a:lnB w="6350">${borderXml}</a:lnB>`;

  const trs = allRows.map((row, rIdx) => {
    const tcs = Array.from({ length: colCount }, (_, cIdx) => {
      const val = String(row.cells[cIdx] ?? '').trim();
      const fillHex = row.isHeader
        ? cleanHex(theme.accent)
        : (rIdx % 2 === 0 ? cleanHex(theme.surface) : cleanHex(theme.surfaceAlt));
      const textColor = row.isHeader ? theme.onAccent : theme.text;
      const run = makeRunXml(val, { sizePt: fontSize, bold: row.isHeader || cIdx === 0, color: textColor, font: theme.font, eastAsianFont: theme.eastAsianFont });
      const p = makeParagraphXml([run], { align: 'l', spaceAfterPt: 0, linePct: 112 });
      return `<a:tc><a:txBody><a:bodyPr wrap="square" anchor="ctr"/><a:lstStyle/>${p}</a:txBody><a:tcPr marL="91440" marR="91440" marT="55000" marB="55000" anchor="ctr">${tcBorders}<a:solidFill><a:srgbClr val="${fillHex}"/></a:solidFill></a:tcPr></a:tc>`;
    }).join('');
    return `<a:tr h="${rowH}">${tcs}</a:tr>`;
  }).join('');

  const actualH = Math.min(h, rowH * rowCount);
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.round(w)}" cy="${Math.round(actualH)}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${gridCols}</a:tblGrid>${trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

// ---------- Slide Layout Builder (OOXML) ----------

function buildSlideElements(slide, slideIdx, totalSlides, deck, addImage) {
  const { cx: W, cy: H, aspect } = deck.aspectInfo;
  const theme = deck.theme;
  const isPortrait = aspect === '9:16';
  const marginX = Math.round(W * 0.06);
  const topY = Math.round(H * 0.075);
  const footerH = Math.round(H * 0.055);
  const contentW = W - marginX * 2;
  const contentBottom = H - footerH - Math.round(H * 0.025);
  const shapes = [];
  let nextId = 2;
  const uid = () => nextId++;

  const run = (text, opts = {}) => makeRunXml(text, { font: theme.font, eastAsianFont: theme.eastAsianFont, color: theme.text, ...opts });

  const addHeader = (eyebrow, title, subtitle) => {
    let curY = topY;
    if (eyebrow) {
      shapes.push(makeShapeXml(uid(), 'Eyebrow', {
        x: marginX, y: curY, w: contentW, h: Math.round(H * 0.045),
        paragraphs: [makeParagraphXml([run(eyebrow.toUpperCase(), { sizePt: isPortrait ? 13 : 11, bold: true, color: theme.accent })], { spaceAfterPt: 0 })],
        pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
      curY += Math.round(H * 0.042);
    }
    if (title) {
      const titleH = Math.round(H * (isPortrait ? 0.095 : 0.11));
      shapes.push(makeShapeXml(uid(), 'Title', {
        x: marginX, y: curY, w: contentW, h: titleH,
        paragraphs: [makeParagraphXml([run(title, { sizePt: isPortrait ? 30 : 28, bold: true, color: theme.text })], { spaceAfterPt: 0, linePct: 112 })],
        pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
      curY += Math.round(H * (isPortrait ? 0.088 : 0.105));
    }
    if (subtitle) {
      const subH = Math.round(H * 0.062);
      shapes.push(makeShapeXml(uid(), 'Subtitle', {
        x: marginX, y: curY, w: contentW, h: subH,
        paragraphs: [makeParagraphXml([run(subtitle, { sizePt: isPortrait ? 16 : 15, color: theme.muted })], { spaceAfterPt: 0, linePct: 120 })],
        pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
      curY += Math.round(H * 0.068);
    }
    // Thin accent divider
    shapes.push(makeShapeXml(uid(), 'Divider', {
      x: marginX, y: curY, w: Math.round(contentW * 0.08), h: emu(0.045),
      fill: theme.accent
    }));
    return curY + Math.round(H * 0.032);
  };

  const addFooter = () => {
    if (slide.layout === 'cover' || slide.layout === 'section' || slide.layout === 'closing') return;
    const fy = H - footerH;
    shapes.push(makeShapeXml(uid(), 'FooterRule', {
      x: marginX, y: fy, w: contentW, h: emu(0.012), fill: theme.border
    }));
    if (deck.footer) {
      shapes.push(makeShapeXml(uid(), 'FooterText', {
        x: marginX, y: fy + emu(0.06), w: Math.round(contentW * 0.78), h: footerH - emu(0.08),
        paragraphs: [makeParagraphXml([run(deck.footer, { sizePt: 10, color: theme.muted })], { spaceAfterPt: 0 })],
        pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
    }
    if (deck.showSlideNumbers) {
      shapes.push(makeShapeXml(uid(), 'SlideNumber', {
        x: marginX + Math.round(contentW * 0.8), y: fy + emu(0.06), w: Math.round(contentW * 0.2), h: footerH - emu(0.08),
        paragraphs: [makeParagraphXml([run(`${slideIdx + 1} / ${totalSlides}`, { sizePt: 10, bold: true, color: theme.muted })], { align: 'r', spaceAfterPt: 0 })],
        pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
    }
  };

  const addBulletsBox = (bullets, box, sizePt = 16) => {
    if (!bullets.length) return;
    const adjSize = bullets.length > 7 ? Math.max(12, sizePt - 3) : (bullets.length > 5 ? Math.max(13, sizePt - 2) : sizePt);
    const ps = bullets.map(b => {
      const runs = [];
      if (b.lead) runs.push(run(b.text ? `${b.lead}：` : b.lead, { sizePt: adjSize, bold: true, color: theme.text }));
      if (b.text) runs.push(run(b.text, { sizePt: adjSize, color: b.lead ? theme.muted : theme.text }));
      return makeParagraphXml(runs, { bullet: true, bulletColor: theme.accent, spaceAfterPt: bullets.length > 6 ? 6 : 10, linePct: 128 });
    });
    shapes.push(makeShapeXml(uid(), 'Bullets', { ...box, paragraphs: ps, pad: { l: 0.04, r: 0.04, t: 0.04, b: 0.04 } }));
  };

  const placeImage = (imgInput, box, fit = 'contain', border = null) => {
    const img = addImage(imgInput);
    if (!img) return false;
    const placed = computeImagePlacement(img.width, img.height, box.x, box.y, box.w, box.h, fit);
    shapes.push(makePictureXml(uid(), `Image_${slideIdx + 1}`, img.relId, { ...placed, border }));
    return true;
  };

  if (slide.layout === 'cover') {
    // Left vertical accent stripe
    shapes.push(makeShapeXml(uid(), 'CoverAccent', {
      x: 0, y: 0, w: Math.round(W * 0.018), h: H, fill: theme.accent
    }));
    const hasImg = Boolean(slide.image);
    const textW = hasImg && !isPortrait ? Math.round(contentW * 0.56) : contentW;
    const textY = Math.round(H * (hasImg && isPortrait ? 0.1 : 0.24));
    const ps = [];
    if (slide.eyebrow) {
      ps.push(makeParagraphXml([run(slide.eyebrow.toUpperCase(), { sizePt: 13, bold: true, color: theme.accent })], { spaceAfterPt: 12 }));
    }
    ps.push(makeParagraphXml([run(slide.title || deck.title, { sizePt: isPortrait ? 40 : 42, bold: true, color: theme.text })], { spaceAfterPt: 16, linePct: 112 }));
    if (slide.subtitle || deck.subtitle) {
      ps.push(makeParagraphXml([run(slide.subtitle || deck.subtitle, { sizePt: isPortrait ? 19 : 20, color: theme.muted })], { spaceAfterPt: 22, linePct: 130 }));
    }
    if (slide.meta) {
      ps.push(makeParagraphXml([run(slide.meta, { sizePt: 13, color: theme.muted })], { spaceBeforePt: 8, spaceAfterPt: 0 }));
    }
    shapes.push(makeShapeXml(uid(), 'CoverTitle', {
      x: marginX, y: textY, w: textW, h: Math.round(H * (hasImg && isPortrait ? 0.36 : 0.56)),
      paragraphs: ps, valign: 'ctr', pad: { l: 0, r: 0.1, t: 0, b: 0 }
    }));
    if (hasImg) {
      const imgBox = isPortrait
        ? { x: marginX, y: Math.round(H * 0.5), w: contentW, h: Math.round(H * 0.38) }
        : { x: marginX + Math.round(contentW * 0.6), y: Math.round(H * 0.14), w: Math.round(contentW * 0.4), h: Math.round(H * 0.72) };
      placeImage(slide.image, imgBox, slide.fit || 'cover', theme.border);
    }
    return shapes;
  }

  if (slide.layout === 'section') {
    shapes.push(makeShapeXml(uid(), 'SectionBand', {
      x: 0, y: 0, w: W, h: Math.round(H * 0.02), fill: theme.accent
    }));
    const ps = [];
    const numLabel = slide.number || slide.eyebrow || String(slideIdx + 1).padStart(2, '0');
    ps.push(makeParagraphXml([run(String(numLabel), { sizePt: 22, bold: true, color: theme.accent })], { spaceAfterPt: 14 }));
    ps.push(makeParagraphXml([run(slide.title, { sizePt: isPortrait ? 38 : 40, bold: true, color: theme.text })], { spaceAfterPt: 14, linePct: 112 }));
    if (slide.subtitle) {
      ps.push(makeParagraphXml([run(slide.subtitle, { sizePt: 18, color: theme.muted })], { spaceAfterPt: 0, linePct: 130 }));
    }
    shapes.push(makeShapeXml(uid(), 'SectionBody', {
      x: marginX, y: Math.round(H * 0.25), w: contentW, h: Math.round(H * 0.5),
      paragraphs: ps, valign: 'ctr', pad: { l: 0, r: 0, t: 0, b: 0 }
    }));
    return shapes;
  }

  if (slide.layout === 'closing') {
    shapes.push(makeShapeXml(uid(), 'ClosingAccent', {
      x: Math.round(W * 0.42), y: Math.round(H * 0.24), w: Math.round(W * 0.16), h: emu(0.06), fill: theme.accent
    }));
    const mainText = slide.quote || slide.title || 'Thank You';
    const ps = [
      makeParagraphXml([run(mainText, { sizePt: slide.quote ? 28 : 40, bold: true, italic: Boolean(slide.quote), color: theme.text })], { align: 'ctr', spaceAfterPt: 16, linePct: 125 })
    ];
    if (slide.subtitle) {
      ps.push(makeParagraphXml([run(slide.subtitle, { sizePt: 17, color: theme.muted })], { align: 'ctr', spaceAfterPt: 14 }));
    }
    if (slide.meta || slide.attribution) {
      ps.push(makeParagraphXml([run(slide.meta || slide.attribution, { sizePt: 13, bold: true, color: theme.accent })], { align: 'ctr', spaceAfterPt: 0 }));
    }
    shapes.push(makeShapeXml(uid(), 'ClosingText', {
      x: marginX, y: Math.round(H * 0.28), w: contentW, h: Math.round(H * 0.48),
      paragraphs: ps, valign: 'ctr'
    }));
    return shapes;
  }

  const bodyY = addHeader(slide.eyebrow, slide.title, slide.subtitle);
  const bodyH = Math.max(emu(1.8), contentBottom - bodyY);

  if (slide.layout === 'bullets') {
    const hasSide = Boolean(slide.image || slide.callout);
    if (hasSide && !isPortrait) {
      const leftW = Math.round(contentW * 0.56);
      const rightX = marginX + leftW + Math.round(contentW * 0.04);
      const rightW = contentW - leftW - Math.round(contentW * 0.04);
      addBulletsBox(slide.bullets, { x: marginX, y: bodyY, w: leftW, h: bodyH }, 16);
      if (slide.image) {
        placeImage(slide.image, { x: rightX, y: bodyY, w: rightW, h: bodyH }, slide.fit || 'contain', theme.border);
      } else if (slide.callout) {
        const cTitle = typeof slide.callout === 'object' ? String(slide.callout.title || '') : '';
        const cText = typeof slide.callout === 'object' ? String(slide.callout.text || '') : String(slide.callout);
        const ps = [];
        if (cTitle) ps.push(makeParagraphXml([run(cTitle, { sizePt: 16, bold: true, color: theme.accent })], { spaceAfterPt: 8 }));
        ps.push(makeParagraphXml([run(cText, { sizePt: 15, color: theme.text })], { linePct: 135, spaceAfterPt: 0 }));
        shapes.push(makeShapeXml(uid(), 'Callout', {
          x: rightX, y: bodyY, w: rightW, h: bodyH,
          geom: 'roundRect', fill: theme.surface, border: theme.accent, borderWidthPt: 1.5,
          paragraphs: ps, valign: 'ctr', pad: { l: 0.24, r: 0.24, t: 0.2, b: 0.2 }
        }));
      }
    } else if (hasSide && isPortrait) {
      const topH = Math.round(bodyH * 0.52);
      addBulletsBox(slide.bullets, { x: marginX, y: bodyY, w: contentW, h: topH }, 16);
      if (slide.image) {
        placeImage(slide.image, { x: marginX, y: bodyY + topH + Math.round(H * 0.02), w: contentW, h: bodyH - topH - Math.round(H * 0.02) }, slide.fit || 'contain', theme.border);
      }
    } else {
      addBulletsBox(slide.bullets, { x: marginX, y: bodyY, w: contentW, h: bodyH }, 17);
    }
  } else if (slide.layout === 'two_col') {
    const cols = Array.isArray(slide.columns) && slide.columns.length >= 2
      ? slide.columns.slice(0, 2)
      : [slide.left || {}, slide.right || {}];
    const gap = Math.round(contentW * 0.03);
    const colW = isPortrait ? contentW : Math.round((contentW - gap) / 2);
    const colH = isPortrait ? Math.round((bodyH - gap) / 2) : bodyH;
    cols.forEach((col, i) => {
      const cx = isPortrait ? marginX : marginX + i * (colW + gap);
      const cy = isPortrait ? bodyY + i * (colH + gap) : bodyY;
      const accentBar = i === 0 ? theme.accent : theme.accent2;
      shapes.push(makeShapeXml(uid(), `ColCard_${i}`, {
        x: cx, y: cy, w: colW, h: colH, geom: 'roundRect', fill: theme.surface, border: theme.border
      }));
      shapes.push(makeShapeXml(uid(), `ColAccent_${i}`, {
        x: cx, y: cy, w: colW, h: emu(0.07), fill: accentBar
      }));
      const ps = [];
      if (col.title) ps.push(makeParagraphXml([run(col.title, { sizePt: 18, bold: true, color: theme.text })], { spaceAfterPt: 10 }));
      if (col.text) ps.push(makeParagraphXml([run(col.text, { sizePt: 14, color: theme.muted })], { spaceAfterPt: 8, linePct: 128 }));
      for (const b of normalizeBullets(col.bullets || col.items)) {
        const runs = [];
        if (b.lead) runs.push(run(b.text ? `${b.lead}：` : b.lead, { sizePt: 14, bold: true, color: theme.text }));
        if (b.text) runs.push(run(b.text, { sizePt: 14, color: b.lead ? theme.muted : theme.text }));
        ps.push(makeParagraphXml(runs, { bullet: true, bulletColor: accentBar, spaceAfterPt: 6, linePct: 125 }));
      }
      const imgH = col.image ? Math.round(colH * 0.44) : 0;
      shapes.push(makeShapeXml(uid(), `ColBody_${i}`, {
        x: cx + emu(0.16), y: cy + emu(0.16), w: colW - emu(0.32), h: colH - imgH - emu(0.28),
        paragraphs: ps, pad: { l: 0.04, r: 0.04, t: 0.02, b: 0.02 }
      }));
      if (col.image) {
        placeImage(col.image, { x: cx + emu(0.16), y: cy + colH - imgH - emu(0.12), w: colW - emu(0.32), h: imgH }, col.fit || 'contain');
      }
    });
  } else if (slide.layout === 'metrics') {
    const metrics = (Array.isArray(slide.metrics) ? slide.metrics : []).slice(0, 4);
    const hasBottom = slide.bullets.length > 0;
    const cardH = Math.round(bodyH * (hasBottom ? 0.48 : 0.62));
    const count = Math.max(1, metrics.length);
    const gap = Math.round(contentW * 0.025);
    const cols = isPortrait ? Math.min(2, count) : count;
    const rows = Math.ceil(count / cols);
    const cw = Math.round((contentW - gap * (cols - 1)) / cols);
    const ch = Math.round((cardH - gap * (rows - 1)) / rows);

    metrics.forEach((m, i) => {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const x = marginX + c * (cw + gap);
      const y = bodyY + r * (ch + gap);
      const ps = [
        makeParagraphXml([run(String(m.label || ''), { sizePt: 13, bold: true, color: theme.muted })], { spaceAfterPt: 8 }),
        makeParagraphXml([run(String(m.value ?? ''), { sizePt: count > 3 ? 30 : 36, bold: true, color: theme.accent })], { spaceAfterPt: 6, linePct: 105 })
      ];
      if (m.delta || m.note) {
        ps.push(makeParagraphXml([run(String(m.delta || m.note), { sizePt: 12, color: theme.text })], { spaceAfterPt: 0, linePct: 120 }));
      }
      shapes.push(makeShapeXml(uid(), `Metric_${i}`, {
        x, y, w: cw, h: ch, geom: 'roundRect', fill: theme.surface, border: theme.border,
        paragraphs: ps, valign: 'ctr', pad: { l: 0.2, r: 0.2, t: 0.14, b: 0.14 }
      }));
    });
    if (hasBottom) {
      addBulletsBox(slide.bullets, { x: marginX, y: bodyY + cardH + Math.round(H * 0.035), w: contentW, h: bodyH - cardH - Math.round(H * 0.035) }, 15);
    }
  } else if (slide.layout === 'table') {
    const tbl = slide.table && typeof slide.table === 'object' ? slide.table : { headers: slide.headers, rows: slide.rows };
    const noteH = slide.note ? Math.round(H * 0.07) : 0;
    shapes.push(makeTableXml(uid(), 'DataTable', {
      x: marginX, y: bodyY, w: contentW, h: bodyH - noteH,
      headers: tbl.headers || [], rows: tbl.rows || [], theme
    }));
    if (slide.note) {
      shapes.push(makeShapeXml(uid(), 'TableNote', {
        x: marginX, y: contentBottom - noteH + emu(0.05), w: contentW, h: noteH,
        paragraphs: [makeParagraphXml([run(String(slide.note), { sizePt: 12, color: theme.muted })], { spaceAfterPt: 0 })],
        pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
    }
  } else if (slide.layout === 'cards') {
    const cards = (Array.isArray(slide.cards) ? slide.cards : []).slice(0, 6);
    const count = Math.max(1, cards.length);
    const cols = isPortrait ? (count <= 2 ? 1 : 2) : (count <= 3 ? count : (count === 4 ? 2 : 3));
    const rows = Math.ceil(count / cols);
    const gap = Math.round(contentW * 0.025);
    const cw = Math.round((contentW - gap * (cols - 1)) / cols);
    const ch = Math.round((bodyH - gap * (rows - 1)) / rows);

    cards.forEach((card, i) => {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const x = marginX + c * (cw + gap);
      const y = bodyY + r * (ch + gap);
      shapes.push(makeShapeXml(uid(), `CardBg_${i}`, {
        x, y, w: cw, h: ch, geom: 'roundRect', fill: theme.surface, border: theme.border
      }));
      let innerY = y + emu(0.12);
      const innerX = x + emu(0.14);
      const innerW = cw - emu(0.28);
      if (card.image) {
        const imgH = Math.round(ch * 0.52);
        placeImage(card.image, { x: innerX, y: innerY, w: innerW, h: imgH }, card.fit || 'cover');
        innerY += imgH + emu(0.08);
      }
      const ps = [];
      if (card.tag) {
        ps.push(makeParagraphXml([run(String(card.tag).toUpperCase(), { sizePt: 10, bold: true, color: theme.accent })], { spaceAfterPt: 2 }));
      }
      if (card.title) {
        ps.push(makeParagraphXml([run(String(card.title), { sizePt: rows > 1 ? 14 : 16, bold: true, color: theme.text })], { spaceAfterPt: 4 }));
      }
      if (card.text) {
        ps.push(makeParagraphXml([run(String(card.text), { sizePt: rows > 1 ? 11.5 : 13, color: theme.muted })], { spaceAfterPt: 4, linePct: 122 }));
      }
      for (const b of normalizeBullets(card.items || card.bullets)) {
        const label = b.lead && b.text ? `${b.lead}：${b.text}` : (b.lead || b.text);
        ps.push(makeParagraphXml([run(label, { sizePt: 11.5, color: theme.muted })], { bullet: true, bulletColor: theme.accent, spaceAfterPt: 3, linePct: 118 }));
      }
      shapes.push(makeShapeXml(uid(), `CardText_${i}`, {
        x: innerX, y: innerY, w: innerW, h: Math.max(emu(0.4), y + ch - innerY - emu(0.08)),
        paragraphs: ps, pad: { l: 0.02, r: 0.02, t: 0.01, b: 0.01 }
      }));
    });
  } else if (slide.layout === 'image') {
    const rawImgs = Array.isArray(slide.images) && slide.images.length
      ? slide.images
      : (slide.image ? [{ src: slide.image, caption: slide.caption || slide.note || '' }] : []);
    const imgs = rawImgs.slice(0, 4);
    const count = Math.max(1, imgs.length);
    const cols = count === 1 ? 1 : (isPortrait && count === 2 ? 1 : 2);
    const rows = Math.ceil(count / cols);
    const gap = Math.round(contentW * 0.025);
    const cw = Math.round((contentW - gap * (cols - 1)) / cols);
    const ch = Math.round((bodyH - gap * (rows - 1)) / rows);

    imgs.forEach((item, i) => {
      const obj = typeof item === 'string' ? { src: item } : item;
      const r = Math.floor(i / cols);
      const c = i % cols;
      const x = marginX + c * (cw + gap);
      const y = bodyY + r * (ch + gap);
      const capH = obj.caption ? emu(0.42) : 0;
      placeImage(obj.src, { x, y, w: cw, h: ch - capH }, obj.fit || slide.fit || 'contain', theme.border);
      if (obj.caption) {
        shapes.push(makeShapeXml(uid(), `Caption_${i}`, {
          x, y: y + ch - capH + emu(0.04), w: cw, h: capH,
          paragraphs: [makeParagraphXml([run(String(obj.caption), { sizePt: 12, color: theme.muted })], { align: 'ctr', spaceAfterPt: 0 })],
          pad: { l: 0.02, r: 0.02, t: 0.02, b: 0 }
        }));
      }
    });
  } else if (slide.layout === 'timeline') {
    const steps = (Array.isArray(slide.steps) ? slide.steps : []).slice(0, 6);
    const count = Math.max(1, steps.length);
    if (isPortrait) {
      const rowH = Math.round(bodyH / count);
      steps.forEach((st, i) => {
        const y = bodyY + i * rowH;
        shapes.push(makeShapeXml(uid(), `StepDot_${i}`, {
          x: marginX, y: y + emu(0.1), w: emu(0.42), h: emu(0.42),
          geom: 'ellipse', fill: theme.accent,
          paragraphs: [makeParagraphXml([run(String(i + 1), { sizePt: 13, bold: true, color: theme.onAccent })], { align: 'ctr', spaceAfterPt: 0 })],
          valign: 'ctr', pad: { l: 0, r: 0, t: 0, b: 0 }
        }));
        const ps = [
          makeParagraphXml([run([st.time, st.title].filter(Boolean).join(' · '), { sizePt: 15, bold: true, color: theme.text })], { spaceAfterPt: 4 }),
          ...(st.desc ? [makeParagraphXml([run(String(st.desc), { sizePt: 12.5, color: theme.muted })], { spaceAfterPt: 0, linePct: 120 })] : [])
        ];
        shapes.push(makeShapeXml(uid(), `StepBody_${i}`, {
          x: marginX + emu(0.6), y, w: contentW - emu(0.6), h: rowH - emu(0.1),
          geom: 'roundRect', fill: theme.surface, border: theme.border, paragraphs: ps, pad: { l: 0.16, r: 0.16, t: 0.1, b: 0.1 }
        }));
      });
    } else {
      const lineY = bodyY + Math.round(bodyH * 0.22);
      shapes.push(makeShapeXml(uid(), 'TimelineLine', {
        x: marginX + emu(0.3), y: lineY, w: contentW - emu(0.6), h: emu(0.05), fill: theme.border
      }));
      const gap = Math.round(contentW * 0.02);
      const cw = Math.round((contentW - gap * (count - 1)) / count);
      steps.forEach((st, i) => {
        const x = marginX + i * (cw + gap);
        shapes.push(makeShapeXml(uid(), `StepBadge_${i}`, {
          x: x + Math.round(cw * 0.5) - emu(0.24), y: lineY - emu(0.21), w: emu(0.48), h: emu(0.48),
          geom: 'ellipse', fill: theme.accent,
          paragraphs: [makeParagraphXml([run(String(i + 1), { sizePt: 14, bold: true, color: theme.onAccent })], { align: 'ctr', spaceAfterPt: 0 })],
          valign: 'ctr', pad: { l: 0, r: 0, t: 0, b: 0 }
        }));
        if (st.time) {
          shapes.push(makeShapeXml(uid(), `StepTime_${i}`, {
            x, y: bodyY, w: cw, h: lineY - bodyY - emu(0.26),
            paragraphs: [makeParagraphXml([run(String(st.time), { sizePt: 12, bold: true, color: theme.accent })], { align: 'ctr', spaceAfterPt: 0 })],
            valign: 'b', pad: { l: 0.02, r: 0.02, t: 0, b: 0 }
          }));
        }
        const ps = [];
        if (st.title) ps.push(makeParagraphXml([run(String(st.title), { sizePt: count > 4 ? 13 : 15, bold: true, color: theme.text })], { align: 'ctr', spaceAfterPt: 6 }));
        if (st.desc) ps.push(makeParagraphXml([run(String(st.desc), { sizePt: count > 4 ? 11 : 12.5, color: theme.muted })], { align: 'ctr', spaceAfterPt: 0, linePct: 122 }));
        shapes.push(makeShapeXml(uid(), `StepCard_${i}`, {
          x, y: lineY + emu(0.42), w: cw, h: Math.max(emu(1.2), bodyY + bodyH - (lineY + emu(0.42))),
          geom: 'roundRect', fill: theme.surface, border: theme.border, paragraphs: ps, pad: { l: 0.12, r: 0.12, t: 0.14, b: 0.12 }
        }));
      });
    }
  } else if (slide.layout === 'bars') {
    const bars = (Array.isArray(slide.bars) ? slide.bars : []).slice(0, 8);
    const maxVal = Math.max(1, ...bars.map(b => Number(b.max) || Number(b.value) || 0));
    const hasBottom = slide.bullets.length > 0;
    const chartH = Math.round(bodyH * (hasBottom ? 0.64 : 0.94));
    const rowH = Math.min(emu(0.75), Math.floor(chartH / Math.max(1, bars.length)));
    const labelW = Math.round(contentW * 0.28);
    const valW = Math.round(contentW * 0.14);
    const trackX = marginX + labelW + emu(0.14);
    const trackW = contentW - labelW - valW - emu(0.28);
    const barH = Math.min(emu(0.34), Math.round(rowH * 0.56));

    bars.forEach((b, i) => {
      const y = bodyY + i * rowH;
      const barY = y + Math.round((rowH - barH) / 2);
      const ratio = Math.max(0.03, Math.min(1, (Number(b.value) || 0) / maxVal));
      shapes.push(makeShapeXml(uid(), `BarLabel_${i}`, {
        x: marginX, y, w: labelW, h: rowH,
        paragraphs: [makeParagraphXml([run(String(b.label || ''), { sizePt: 13.5, bold: true, color: theme.text })], { align: 'r', spaceAfterPt: 0 })],
        valign: 'ctr', pad: { l: 0, r: 0.06, t: 0, b: 0 }
      }));
      shapes.push(makeShapeXml(uid(), `BarTrack_${i}`, {
        x: trackX, y: barY, w: trackW, h: barH, geom: 'roundRect', roundAdj: 50000, fill: theme.surfaceAlt
      }));
      shapes.push(makeShapeXml(uid(), `BarFill_${i}`, {
        x: trackX, y: barY, w: Math.max(emu(0.16), Math.round(trackW * ratio)), h: barH,
        geom: 'roundRect', roundAdj: 50000, fill: i === 0 ? theme.accent : theme.accent2
      }));
      shapes.push(makeShapeXml(uid(), `BarVal_${i}`, {
        x: trackX + trackW + emu(0.12), y, w: valW, h: rowH,
        paragraphs: [makeParagraphXml([run(String(b.display ?? b.value ?? ''), { sizePt: 13.5, bold: true, color: theme.accent })], { align: 'l', spaceAfterPt: 0 })],
        valign: 'ctr', pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
    });
    if (hasBottom) {
      addBulletsBox(slide.bullets, { x: marginX, y: bodyY + chartH + Math.round(H * 0.03), w: contentW, h: bodyH - chartH - Math.round(H * 0.03) }, 14);
    }
  }

  addFooter();
  return shapes;
}

// ---------- Full OOXML PPTX Builder ----------

function buildThemeXml(theme) {
  const dark1 = cleanHex(theme.text);
  const light1 = cleanHex(theme.bg);
  const dark2 = cleanHex(theme.muted);
  const light2 = cleanHex(theme.surface);
  const accent1 = cleanHex(theme.accent);
  const accent2 = cleanHex(theme.accent2);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="OBNanoTheme">
  <a:themeElements>
    <a:clrScheme name="OBNano">
      <a:dk1><a:srgbClr val="${dark1}"/></a:dk1>
      <a:lt1><a:srgbClr val="${light1}"/></a:lt1>
      <a:dk2><a:srgbClr val="${dark2}"/></a:dk2>
      <a:lt2><a:srgbClr val="${light2}"/></a:lt2>
      <a:accent1><a:srgbClr val="${accent1}"/></a:accent1>
      <a:accent2><a:srgbClr val="${accent2}"/></a:accent2>
      <a:accent3><a:srgbClr val="10B981"/></a:accent3>
      <a:accent4><a:srgbClr val="F59E0B"/></a:accent4>
      <a:accent5><a:srgbClr val="EC4899"/></a:accent5>
      <a:accent6><a:srgbClr val="8B5CF6"/></a:accent6>
      <a:hlink><a:srgbClr val="${accent1}"/></a:hlink>
      <a:folHlink><a:srgbClr val="${dark2}"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="OBNano">
      <a:majorFont><a:latin typeface="${xmlEsc(theme.font)}"/><a:ea typeface="${xmlEsc(theme.eastAsianFont)}"/><a:cs typeface="${xmlEsc(theme.font)}"/></a:majorFont>
      <a:minorFont><a:latin typeface="${xmlEsc(theme.font)}"/><a:ea typeface="${xmlEsc(theme.eastAsianFont)}"/><a:cs typeface="${xmlEsc(theme.font)}"/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="OBNano">
      <a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
      <a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
      <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
      <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`;
}

function buildNotesSlideXml(notesText, theme) {
  const lines = String(notesText || '').split(/\r?\n/);
  const ps = lines.map(line =>
    `<a:p><a:r><a:rPr lang="zh-CN" sz="1200" dirty="0"><a:latin typeface="${xmlEsc(theme.font)}"/><a:ea typeface="${xmlEsc(theme.eastAsianFont)}"/></a:rPr><a:t>${xmlEsc(line)}</a:t></a:r></a:p>`
  ).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:lstStyle/>${ps}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:notes>`;
}

export function buildPptxBuffer(deckInput, opts = {}) {
  const deck = normalizeDeck(deckInput);
  const { baseDir = process.cwd(), resolveImage = null } = opts;
  const entries = [];
  const mediaFiles = [];
  const mediaExts = new Set();
  const slideOverrides = [];
  const notesOverrides = [];
  const presRels = [
    { id: 'rId1', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster', target: 'slideMasters/slideMaster1.xml' },
    { id: 'rId2', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps', target: 'presProps.xml' },
    { id: 'rId3', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/viewProps', target: 'viewProps.xml' },
    { id: 'rId4', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles', target: 'tableStyles.xml' },
    { id: 'rId5', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme', target: 'theme/theme1.xml' }
  ];
  let nextPresRelId = 6;
  const hasAnyNotes = deck.slides.some(s => s.notes);
  let notesMasterRelId = null;
  if (hasAnyNotes) {
    notesMasterRelId = `rId${nextPresRelId++}`;
    presRels.push({
      id: notesMasterRelId,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster',
      target: 'notesMasters/notesMaster1.xml'
    });
  }

  const sldIdsXml = [];
  const warnings = [];

  deck.slides.forEach((slide, idx) => {
    const num = idx + 1;
    const slideRels = [
      { id: 'rId1', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout', target: '../slideLayouts/slideLayout1.xml' }
    ];
    let nextSlideRel = 2;

    const addImage = imgInput => {
      const loaded = loadImageInput(imgInput, { baseDir, resolveImage });
      if (!loaded) {
        if (imgInput) warnings.push(`slide ${num}: 无法加载图片 ${typeof imgInput === 'string' ? imgInput : (imgInput.src || '')}`);
        return null;
      }
      const mediaIdx = mediaFiles.length + 1;
      const ext = loaded.ext === 'jpeg' ? 'jpg' : loaded.ext;
      const fileName = `image${mediaIdx}.${ext}`;
      mediaFiles.push({ name: `ppt/media/${fileName}`, data: loaded.data });
      mediaExts.add(ext);
      const relId = `rId${nextSlideRel++}`;
      slideRels.push({
        id: relId,
        type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
        target: `../media/${fileName}`
      });
      return { relId, width: loaded.width, height: loaded.height };
    };

    const shapes = buildSlideElements(slide, idx, deck.slides.length, deck, addImage);
    const bgHex = cleanHex(slide.bg || deck.theme.bg);

    if (slide.notes) {
      const notesRelId = `rId${nextSlideRel++}`;
      slideRels.push({
        id: notesRelId,
        type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide',
        target: `../notesSlides/notesSlide${num}.xml`
      });
      entries.push({
        name: `ppt/notesSlides/notesSlide${num}.xml`,
        data: buildNotesSlideXml(slide.notes, deck.theme)
      });
      entries.push({
        name: `ppt/notesSlides/_rels/notesSlide${num}.xml.rels`,
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="../notesMasters/notesMaster1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${num}.xml"/>
</Relationships>`
      });
      notesOverrides.push(`<Override PartName="/ppt/notesSlides/notesSlide${num}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`);
    }

    const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${shapes.join('\n      ')}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;

    entries.push({ name: `ppt/slides/slide${num}.xml`, data: slideXml });
    entries.push({
      name: `ppt/slides/_rels/slide${num}.xml.rels`,
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${slideRels.map(r => `  <Relationship Id="${r.id}" Type="${r.type}" Target="${r.target}"/>`).join('\n')}
</Relationships>`
    });
    slideOverrides.push(`<Override PartName="/ppt/slides/slide${num}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`);

    const presRelId = `rId${nextPresRelId++}`;
    presRels.push({
      id: presRelId,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
      target: `slides/slide${num}.xml`
    });
    sldIdsXml.push(`<p:sldId id="${256 + idx}" r:id="${presRelId}"/>`);
  });

  for (const mf of mediaFiles) entries.push(mf);

  const extDefaults = [
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    ...(mediaExts.has('png') ? ['<Default Extension="png" ContentType="image/png"/>'] : []),
    ...(mediaExts.has('jpg') ? ['<Default Extension="jpg" ContentType="image/jpeg"/>'] : []),
    ...(mediaExts.has('gif') ? ['<Default Extension="gif" ContentType="image/gif"/>'] : [])
  ];

  entries.push({
    name: '[Content_Types].xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  ${extDefaults.join('\n  ')}
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  <Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>
  <Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>
  <Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
  ${hasAnyNotes ? '<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"/>' : ''}
  ${slideOverrides.join('\n  ')}
  ${notesOverrides.join('\n  ')}
</Types>`
  });

  entries.push({
    name: '_rels/.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`
  });

  const { cx, cy, sldSzType } = deck.aspectInfo;
  entries.push({
    name: 'ppt/presentation.xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  ${notesMasterRelId ? `<p:notesMasterIdLst><p:notesMasterId r:id="${notesMasterRelId}"/></p:notesMasterIdLst>` : ''}
  <p:sldIdLst>${sldIdsXml.join('')}</p:sldIdLst>
  <p:sldSz cx="${cx}" cy="${cy}"${sldSzType ? ` type="${sldSzType}"` : ''}/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`
  });

  entries.push({
    name: 'ppt/_rels/presentation.xml.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${presRels.map(r => `  <Relationship Id="${r.id}" Type="${r.type}" Target="${r.target}"/>`).join('\n')}
</Relationships>`
  });

  entries.push({
    name: 'ppt/slideMasters/slideMaster1.xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="${cleanHex(deck.theme.bg)}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`
  });

  entries.push({
    name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`
  });

  entries.push({
    name: 'ppt/slideLayouts/slideLayout1.xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">
  <p:cSld name="Blank">
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`
  });

  entries.push({
    name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`
  });

  if (hasAnyNotes) {
    entries.push({
      name: 'ppt/notesMasters/notesMaster1.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notesMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
</p:notesMaster>`
    });
    entries.push({
      name: 'ppt/notesMasters/_rels/notesMaster1.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`
    });
  }

  entries.push({ name: 'ppt/theme/theme1.xml', data: buildThemeXml(deck.theme) });
  entries.push({
    name: 'ppt/presProps.xml',
    data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentationPr xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>'
  });
  entries.push({
    name: 'ppt/viewProps.xml',
    data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:viewPr xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" lastView="sldView"/>'
  });
  entries.push({
    name: 'ppt/tableStyles.xml',
    data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>'
  });

  const isoNow = new Date().toISOString();
  entries.push({
    name: 'docProps/core.xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${xmlEsc(deck.title)}</dc:title>
  <dc:creator>${xmlEsc(deck.author || 'OpenBacklot Nano')}</dc:creator>
  <dcterms:created xsi:type="dcterms:W3CDTF">${isoNow}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${isoNow}</dcterms:modified>
</cp:coreProperties>`
  });
  entries.push({
    name: 'docProps/app.xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>OpenBacklot Nano</Application>
  <Slides>${deck.slides.length}</Slides>
</Properties>`
  });

  const buffer = packZipBuffers(entries);
  return { buffer, slideCount: deck.slides.length, aspect: deck.aspect, theme: deck.theme.name, warnings };
}

export function writePptxFile(outPath, deckInput, opts = {}) {
  const res = buildPptxBuffer(deckInput, opts);
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, res.buffer);
  return { out: path.resolve(outPath), slideCount: res.slideCount, aspect: res.aspect, theme: res.theme, bytes: res.buffer.length, warnings: res.warnings };
}

// ---------- Pure OOXML .pptx Parser ----------

function parseRelsMap(xml) {
  const map = new Map();
  if (!xml) return map;
  const re = /<Relationship\b[^>]*>/g;
  for (const [tag] of xml.matchAll(re)) {
    const id = /\bId="([^"]+)"/.exec(tag)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(tag)?.[1];
    const type = /\bType="([^"]+)"/.exec(tag)?.[1] || '';
    if (id && target) map.set(id, { target, type });
  }
  return map;
}

function resolveZipRel(fromFile, target) {
  const parts = fromFile.split('/');
  parts.pop();
  for (const seg of String(target || '').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

function extractParagraphsFromXml(xml) {
  const out = [];
  for (const m of xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
    const runs = [...m[1].matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map(r => xmlUnesc(r[1]));
    const text = runs.join('').trim();
    if (text) out.push(text);
  }
  return out;
}

function extractTablesFromXml(xml) {
  const tables = [];
  for (const tm of xml.matchAll(/<a:tbl\b[^>]*>([\s\S]*?)<\/a:tbl>/g)) {
    const rows = [];
    for (const tr of tm[1].matchAll(/<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/g)) {
      const cells = [];
      for (const tc of tr[1].matchAll(/<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/g)) {
        cells.push(extractParagraphsFromXml(tc[1]).join(' '));
      }
      if (cells.length) rows.push(cells);
    }
    if (rows.length) {
      tables.push({ headers: rows[0], rows: rows.slice(1) });
    }
  }
  return tables;
}

export function parsePptxBuffer(buf, { extractMediaDir = null } = {}) {
  const entries = unpackZipBuffers(buf);
  const presXml = entries.get('ppt/presentation.xml')?.toString('utf8');
  if (!presXml) throw new Error('无效的 .pptx 文件：缺少 ppt/presentation.xml');
  const presRels = parseRelsMap(entries.get('ppt/_rels/presentation.xml.rels')?.toString('utf8'));
  const coreXml = entries.get('docProps/core.xml')?.toString('utf8') || '';
  const docTitle = xmlUnesc(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/.exec(coreXml)?.[1] || '').trim();
  const docAuthor = xmlUnesc(/<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/.exec(coreXml)?.[1] || '').trim();

  const szMatch = /<p:sldSz\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/.exec(presXml);
  let aspect = '16:9';
  if (szMatch) {
    const ratio = Number(szMatch[1]) / Math.max(1, Number(szMatch[2]));
    if (ratio < 0.8) aspect = '9:16';
    else if (ratio < 1.5) aspect = '4:3';
  }

  const slideTargets = [];
  for (const m of presXml.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)) {
    const rel = presRels.get(m[1]);
    if (rel) slideTargets.push(resolveZipRel('ppt/presentation.xml', rel.target));
  }
  if (!slideTargets.length) {
    // Fallback to sorted slide*.xml
    for (const name of [...entries.keys()].filter(k => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]))) {
      slideTargets.push(name);
    }
  }

  if (extractMediaDir) fs.mkdirSync(extractMediaDir, { recursive: true });
  const slides = [];

  slideTargets.forEach((slidePath, idx) => {
    const xml = entries.get(slidePath)?.toString('utf8');
    if (!xml) return;
    const relPath = slidePath.replace(/([^/]+)$/, '_rels/$1.rels');
    const rels = parseRelsMap(entries.get(relPath)?.toString('utf8'));

    // Tables first, then strip tables before collecting body text shapes
    const tables = extractTablesFromXml(xml);
    const xmlWithoutTables = xml.replace(/<a:tbl\b[^>]*>[\s\S]*?<\/a:tbl>/g, '');
    const paragraphs = [];
    for (const sp of xmlWithoutTables.matchAll(/<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/g)) {
      const name = /\bname="([^"]*)"/.exec(sp[1])?.[1] || '';
      if (/^(FooterText|SlideNumber)$/i.test(name)) continue;
      for (const p of extractParagraphsFromXml(sp[1])) paragraphs.push(p);
    }

    // Speaker notes
    let notes = '';
    for (const rel of rels.values()) {
      if (rel.type.includes('notesSlide')) {
        const nPath = resolveZipRel(slidePath, rel.target);
        const nXml = entries.get(nPath)?.toString('utf8') || '';
        const nLines = extractParagraphsFromXml(nXml).filter(l => !/^\d+$/.test(l));
        notes = nLines.join('\n').trim();
        break;
      }
    }

    // Embedded images
    const images = [];
    for (const rel of rels.values()) {
      if (rel.type.includes('/image')) {
        const mPath = resolveZipRel(slidePath, rel.target);
        const data = entries.get(mPath);
        if (!data) continue;
        if (extractMediaDir) {
          const outName = `slide${idx + 1}_${path.basename(mPath)}`;
          const outImg = path.join(extractMediaDir, outName);
          fs.writeFileSync(outImg, data);
          images.push({ src: outImg });
        } else {
          const info = inspectImageBuffer(data);
          if (info) images.push({ src: `data:${info.mime};base64,${data.toString('base64')}` });
        }
      }
    }

    const title = paragraphs[0] || `Slide ${idx + 1}`;
    const rest = paragraphs.slice(1);
    const slideObj = { title, ...(notes ? { notes } : {}) };
    if (tables.length) {
      slideObj.layout = 'table';
      slideObj.table = tables[0];
    } else if (idx === 0 && rest.length <= 2) {
      slideObj.layout = 'cover';
      if (rest[0]) slideObj.subtitle = rest[0];
      if (rest[1]) slideObj.meta = rest[1];
      if (images[0]) slideObj.image = images[0].src;
    } else if (!rest.length && images.length) {
      slideObj.layout = 'image';
      slideObj.images = images;
    } else {
      slideObj.layout = 'bullets';
      slideObj.bullets = rest;
      if (images[0]) slideObj.image = images[0].src;
    }
    slides.push(slideObj);
  });

  return {
    title: docTitle || slides[0]?.title || 'Presentation',
    author: docAuthor,
    aspect,
    slides
  };
}

// ---------- Storyboard / Cast → Deck Converter ----------

export function deckFromShots(shotsInput, castInput = null, opts = {}) {
  const shots = Array.isArray(shotsInput) ? shotsInput : (Array.isArray(shotsInput?.shots) ? shotsInput.shots : []);
  if (!shots.length) throw new Error('shots.json 中没有有效镜头');

  const castDict = castInput && typeof castInput === 'object'
    ? ((castInput.characters && typeof castInput.characters === 'object' && !Array.isArray(castInput.characters)) ? castInput.characters : castInput)
    : {};
  const castEntries = Object.entries(castDict).filter(([, v]) => v && typeof v === 'object');
  const title = String(opts.title || shotsInput?.title || shotsInput?.project || '影视项目提案与分镜汇报').trim();
  const aspect = opts.aspect || shotsInput?.aspect || '16:9';
  const totalSec = shots.reduce((a, s) => a + (Number(s.duration) || 3), 0);
  const slides = [];

  // 1. Cover slide
  const heroImg = opts.coverImage || shots.find(s => s.image || s.ref || s.still)?.image || shots.find(s => s.ref)?.ref || null;
  slides.push({
    layout: 'cover',
    eyebrow: opts.eyebrow || 'PRODUCTION PITCH & STORYBOARD',
    title,
    subtitle: opts.subtitle || `共 ${shots.length} 场/镜 · 预计总时长 ${Math.round(totalSec)} 秒${castEntries.length ? ` · ${castEntries.length} 位角色` : ''}`,
    meta: opts.author || 'OpenBacklot Nano',
    ...(heroImg ? { image: heroImg } : {}),
    notes: `${title}。共包含 ${shots.length} 个镜头，预计总时长 ${Math.round(totalSec)} 秒。`
  });

  // 2. Cast sheet slides (up to 4 characters per slide)
  if (castEntries.length) {
    for (let i = 0; i < castEntries.length; i += 4) {
      const batch = castEntries.slice(i, i + 4);
      slides.push({
        layout: 'cards',
        eyebrow: 'CAST & CHARACTERS',
        title: castEntries.length > 4 ? `角色设定（${Math.floor(i / 4) + 1}）` : '角色设定',
        cards: batch.map(([name, info]) => ({
          tag: info.role || 'CHARACTER',
          title: name,
          text: [info.desc || info.appearance || info.bio || '', info.ttsVoice || info.voice ? `音色：${info.ttsVoice || info.voice}` : ''].filter(Boolean).join(' · '),
          ...(info.ref ? { image: info.ref } : {})
        })),
        notes: `本页介绍主要角色：${batch.map(([n]) => n).join('、')}。`
      });
    }
  }

  // 3. Shot storyboard slides (4 shots per grid card slide, or 1 per slide if opts.perShot)
  if (opts.perShot) {
    for (const shot of shots) {
      const line = String(shot.line || '').trim();
      const action = String(shot.action || shot.prompt || shot.desc || '').trim();
      const bullets = [];
      if (shot.camera || shot.shotType) bullets.push({ title: '景别与运镜', text: [shot.shotType, shot.camera].filter(Boolean).join(' / ') });
      if (action) bullets.push({ title: '画面动作', text: action });
      if (line) bullets.push({ title: shot.speaker ? `台词（${shot.speaker}）` : '台词', text: line });
      if (shot.duration) bullets.push({ title: '时长', text: `${shot.duration}s` });
      slides.push({
        layout: 'bullets',
        eyebrow: `SHOT ${shot.id || ''}`,
        title: shot.title || shot.scene || `镜头 ${shot.id}`,
        bullets: bullets.length ? bullets : [{ title: '镜头说明', text: '待补充分镜细节' }],
        ...(shot.image || shot.still || shot.ref ? { image: shot.image || shot.still || shot.ref } : {}),
        notes: line || action || `镜头 ${shot.id}`,
        ...(Number(shot.duration) > 0 ? { duration: Number(shot.duration) } : {})
      });
    }
  } else {
    for (let i = 0; i < shots.length; i += 4) {
      const batch = shots.slice(i, i + 4);
      const pageNum = Math.floor(i / 4) + 1;
      const totalPages = Math.ceil(shots.length / 4);
      slides.push({
        layout: 'cards',
        eyebrow: `STORYBOARD ${pageNum}/${totalPages}`,
        title: `分镜概览（${batch[0].id || i + 1} - ${batch[batch.length - 1].id || i + batch.length}）`,
        cards: batch.map((s, k) => {
          const line = String(s.line || '').trim();
          const act = String(s.action || s.prompt || s.desc || '').trim();
          return {
            tag: `${s.id || `S${String(i + k + 1).padStart(2, '0')}`}${s.duration ? ` · ${s.duration}s` : ''}`,
            title: s.scene || s.title || (s.speaker ? `${s.speaker}` : `镜头 ${i + k + 1}`),
            text: [act, line ? `「${line}」` : ''].filter(Boolean).join('\n').slice(0, 140),
            ...(s.image || s.still || s.ref ? { image: s.image || s.still || s.ref } : {})
          };
        }),
        notes: batch.map(s => s.line || s.action || s.scene).filter(Boolean).join('。') || `分镜第 ${pageNum} 页。`
      });
    }
  }

  return {
    title,
    aspect,
    theme: opts.theme || 'cinema',
    slides
  };
}

// ---------- HTML Slide & Interactive Deck Renderer ----------

function resolveImgUrlForHtml(imgInput, { baseDir = process.cwd(), embedImages = false, resolveImage = null } = {}) {
  if (!imgInput) return null;
  const raw = typeof imgInput === 'object' ? (imgInput.src || imgInput.path || '') : String(imgInput);
  const str = String(raw || '').trim();
  if (!str) return null;
  if (/^(data:|https?:)/i.test(str)) return str;
  const localStr = /^file:/i.test(str) ? fileURLToPath(str) : str;
  const resolved = resolveImage
    ? resolveImage(localStr, baseDir)
    : (path.isAbsolute(localStr) ? path.resolve(localStr) : path.resolve(baseDir, localStr));
  if (!resolved || !fs.existsSync(resolved)) return null;
  if (embedImages) {
    const data = fs.readFileSync(resolved);
    const info = inspectImageBuffer(data);
    if (info) return `data:${info.mime};base64,${data.toString('base64')}`;
  }
  return pathToFileURL(resolved).href;
}

function slideCss(theme, pxW, pxH) {
  return `
    :root {
      --bg: ${theme.bg};
      --surface: ${theme.surface};
      --surface-alt: ${theme.surfaceAlt};
      --border: ${theme.border};
      --text: ${theme.text};
      --muted: ${theme.muted};
      --accent: ${theme.accent};
      --accent-soft: ${theme.accentSoft};
      --accent2: ${theme.accent2};
      --on-accent: ${theme.onAccent};
      --font: "${theme.font}", "${theme.eastAsianFont}", "Microsoft YaHei", "Noto Sans SC", system-ui, -apple-system, sans-serif;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    .slide {
      width: ${pxW}px; height: ${pxH}px; background: var(--bg); color: var(--text);
      font-family: var(--font); position: relative; overflow: hidden;
      display: flex; flex-direction: column; padding: ${Math.round(pxH * 0.072)}px ${Math.round(pxW * 0.06)}px ${Math.round(pxH * 0.08)}px;
    }
    .eyebrow { color: var(--accent); font-size: ${Math.round(pxH * 0.02)}px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; margin-bottom: ${Math.round(pxH * 0.01)}px; }
    .h1 { font-size: ${Math.round(pxH * 0.052)}px; font-weight: 800; line-height: 1.15; letter-spacing: -0.02em; }
    .sub { color: var(--muted); font-size: ${Math.round(pxH * 0.026)}px; line-height: 1.38; margin-top: ${Math.round(pxH * 0.014)}px; }
    .accent-bar { width: ${Math.round(pxW * 0.06)}px; height: 6px; background: var(--accent); border-radius: 3px; margin: ${Math.round(pxH * 0.022)}px 0 ${Math.round(pxH * 0.028)}px; }
    .body { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: ${Math.round(pxH * 0.024)}px; }
    .footer {
      position: absolute; left: ${Math.round(pxW * 0.06)}px; right: ${Math.round(pxW * 0.06)}px; bottom: ${Math.round(pxH * 0.024)}px;
      border-top: 1px solid var(--border); padding-top: ${Math.round(pxH * 0.012)}px;
      display: flex; justify-content: space-between; font-size: ${Math.round(pxH * 0.017)}px; color: var(--muted);
    }
    .cover { justify-content: center; }
    .cover-stripe { position: absolute; left: 0; top: 0; bottom: 0; width: ${Math.round(pxW * 0.018)}px; background: var(--accent); }
    .cover-grid { display: grid; grid-template-columns: 1.3fr 1fr; gap: ${Math.round(pxW * 0.04)}px; align-items: center; height: 100%; }
    .cover-title { font-size: ${Math.round(pxH * 0.075)}px; font-weight: 800; line-height: 1.12; letter-spacing: -0.025em; }
    .cover-sub { font-size: ${Math.round(pxH * 0.032)}px; color: var(--muted); line-height: 1.4; margin-top: ${Math.round(pxH * 0.024)}px; }
    .cover-meta { font-size: ${Math.round(pxH * 0.022)}px; color: var(--muted); margin-top: ${Math.round(pxH * 0.036)}px; }
    .cover-img { width: 100%; height: ${Math.round(pxH * 0.72)}px; object-fit: cover; border-radius: 16px; border: 1px solid var(--border); }
    .section-band { position: absolute; left: 0; right: 0; top: 0; height: ${Math.round(pxH * 0.02)}px; background: var(--accent); }
    .section-num { font-size: ${Math.round(pxH * 0.04)}px; font-weight: 800; color: var(--accent); margin-bottom: ${Math.round(pxH * 0.018)}px; }
    .bullets { list-style: none; display: flex; flex-direction: column; gap: ${Math.round(pxH * 0.022)}px; font-size: ${Math.round(pxH * 0.028)}px; line-height: 1.45; }
    .bullets li { display: flex; gap: 16px; align-items: flex-start; }
    .bullets li::before { content: ""; width: 10px; height: 10px; border-radius: 50%; background: var(--accent); margin-top: 0.48em; flex: 0 0 auto; }
    .bullets strong { color: var(--text); font-weight: 700; }
    .bullets span.muted { color: var(--muted); }
    .split { display: grid; grid-template-columns: 1.25fr 1fr; gap: ${Math.round(pxW * 0.035)}px; flex: 1; min-height: 0; align-items: center; }
    .callout { background: var(--surface); border: 2px solid var(--accent); border-radius: 18px; padding: ${Math.round(pxH * 0.038)}px; }
    .callout-title { color: var(--accent); font-weight: 700; font-size: ${Math.round(pxH * 0.028)}px; margin-bottom: 12px; }
    .callout-text { font-size: ${Math.round(pxH * 0.025)}px; line-height: 1.5; }
    .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: ${Math.round(pxW * 0.028)}px; flex: 1; min-height: 0; }
    .panel { background: var(--surface); border: 1px solid var(--border); border-top: 6px solid var(--accent); border-radius: 16px; padding: ${Math.round(pxH * 0.03)}px; display: flex; flex-direction: column; gap: 14px; overflow: hidden; }
    .panel.alt { border-top-color: var(--accent2); }
    .panel h3 { font-size: ${Math.round(pxH * 0.032)}px; font-weight: 700; }
    .panel p { color: var(--muted); font-size: ${Math.round(pxH * 0.024)}px; line-height: 1.45; }
    .metrics { display: grid; gap: ${Math.round(pxW * 0.022)}px; }
    .metric-card { background: var(--surface); border: 1px solid var(--border); border-radius: 18px; padding: ${Math.round(pxH * 0.034)}px; display: flex; flex-direction: column; justify-content: center; gap: 10px; }
    .metric-label { font-size: ${Math.round(pxH * 0.022)}px; font-weight: 600; color: var(--muted); }
    .metric-val { font-size: ${Math.round(pxH * 0.068)}px; font-weight: 800; color: var(--accent); line-height: 1.05; }
    .metric-note { font-size: ${Math.round(pxH * 0.02)}px; color: var(--text); }
    table.tbl { width: 100%; border-collapse: collapse; font-size: ${Math.round(pxH * 0.022)}px; background: var(--surface); border-radius: 12px; overflow: hidden; border: 1px solid var(--border); }
    table.tbl th { background: var(--accent); color: var(--on-accent); text-align: left; padding: ${Math.round(pxH * 0.018)}px ${Math.round(pxW * 0.014)}px; font-weight: 700; }
    table.tbl td { padding: ${Math.round(pxH * 0.016)}px ${Math.round(pxW * 0.014)}px; border-top: 1px solid var(--border); }
    table.tbl tr:nth-child(even) td { background: var(--surface-alt); }
    .cards-grid { display: grid; gap: ${Math.round(pxW * 0.02)}px; flex: 1; min-height: 0; }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: ${Math.round(pxH * 0.022)}px; display: flex; flex-direction: column; gap: 8px; overflow: hidden; }
    .card img { width: 100%; height: 52%; object-fit: cover; border-radius: 10px; }
    .card-tag { font-size: ${Math.round(pxH * 0.017)}px; font-weight: 700; color: var(--accent); text-transform: uppercase; }
    .card-title { font-size: ${Math.round(pxH * 0.026)}px; font-weight: 700; }
    .card-text { font-size: ${Math.round(pxH * 0.02)}px; color: var(--muted); line-height: 1.38; white-space: pre-line; }
    .gallery { display: grid; gap: ${Math.round(pxW * 0.02)}px; flex: 1; min-height: 0; }
    .figure { display: flex; flex-direction: column; gap: 10px; min-height: 0; }
    .figure img { width: 100%; flex: 1; min-height: 0; object-fit: contain; border-radius: 14px; border: 1px solid var(--border); background: var(--surface); }
    .figure figcaption { text-align: center; color: var(--muted); font-size: ${Math.round(pxH * 0.02)}px; }
    .timeline { display: grid; gap: ${Math.round(pxW * 0.018)}px; flex: 1; align-items: start; position: relative; padding-top: ${Math.round(pxH * 0.02)}px; }
    .step { display: flex; flex-direction: column; align-items: center; gap: 14px; text-align: center; height: 100%; }
    .step-time { font-size: ${Math.round(pxH * 0.02)}px; font-weight: 700; color: var(--accent); min-height: 1.4em; }
    .step-dot { width: ${Math.round(pxH * 0.056)}px; height: ${Math.round(pxH * 0.056)}px; border-radius: 50%; background: var(--accent); color: var(--on-accent); display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: ${Math.round(pxH * 0.024)}px; }
    .step-card { width: 100%; flex: 1; background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: ${Math.round(pxH * 0.022)}px; display: flex; flex-direction: column; gap: 8px; }
    .step-title { font-size: ${Math.round(pxH * 0.025)}px; font-weight: 700; }
    .step-desc { font-size: ${Math.round(pxH * 0.02)}px; color: var(--muted); line-height: 1.4; }
    .bars { display: flex; flex-direction: column; gap: ${Math.round(pxH * 0.024)}px; justify-content: center; flex: 1; }
    .bar-row { display: grid; grid-template-columns: 26% 1fr 14%; gap: 20px; align-items: center; }
    .bar-label { text-align: right; font-weight: 700; font-size: ${Math.round(pxH * 0.024)}px; }
    .bar-track { height: ${Math.round(pxH * 0.04)}px; background: var(--surface-alt); border-radius: 999px; overflow: hidden; }
    .bar-fill { height: 100%; border-radius: 999px; background: var(--accent); }
    .bar-fill.alt { background: var(--accent2); }
    .bar-val { font-weight: 800; color: var(--accent); font-size: ${Math.round(pxH * 0.024)}px; }
    .closing { justify-content: center; align-items: center; text-align: center; gap: 24px; }
    .closing-bar { width: ${Math.round(pxW * 0.12)}px; height: 8px; border-radius: 4px; background: var(--accent); }
    .closing-main { font-size: ${Math.round(pxH * 0.068)}px; font-weight: 800; line-height: 1.2; max-width: 82%; }
    .closing-quote { font-size: ${Math.round(pxH * 0.046)}px; font-weight: 700; font-style: italic; line-height: 1.35; max-width: 82%; }
  `;
}

function renderSlideMarkup(slide, idx, total, deck, opts) {
  const isPortrait = deck.aspect === '9:16';
  const imgUrl = src => resolveImgUrlForHtml(src, opts);
  const bgStyle = slide.bg ? ` style="background:${htmlEsc(slide.bg)}"` : '';

  const bulletsHtml = list => !list.length ? '' : `<ul class="bullets">${list.map(b =>
    `<li><div>${b.lead ? `<strong>${htmlEsc(b.lead)}${b.text ? '：' : ''}</strong>` : ''}${b.text ? `<span class="${b.lead ? 'muted' : ''}">${htmlEsc(b.text)}</span>` : ''}</div></li>`
  ).join('')}</ul>`;

  if (slide.layout === 'cover') {
    const hero = imgUrl(slide.image);
    return `<section class="slide cover"${bgStyle}><div class="cover-stripe"></div><div class="${hero && !isPortrait ? 'cover-grid' : ''}" style="${hero && isPortrait ? 'display:flex;flex-direction:column;gap:40px;height:100%;justify-content:center;' : ''}">
      <div>
        ${slide.eyebrow ? `<div class="eyebrow">${htmlEsc(slide.eyebrow)}</div>` : ''}
        <div class="cover-title">${htmlEsc(slide.title || deck.title)}</div>
        ${(slide.subtitle || deck.subtitle) ? `<div class="cover-sub">${htmlEsc(slide.subtitle || deck.subtitle)}</div>` : ''}
        ${slide.meta ? `<div class="cover-meta">${htmlEsc(slide.meta)}</div>` : ''}
      </div>
      ${hero ? `<img class="cover-img" src="${htmlEsc(hero)}" alt=""/>` : ''}
    </div></section>`;
  }

  if (slide.layout === 'section') {
    const numLabel = slide.number || slide.eyebrow || String(idx + 1).padStart(2, '0');
    return `<section class="slide cover"${bgStyle}><div class="section-band"></div>
      <div class="section-num">${htmlEsc(numLabel)}</div>
      <div class="cover-title">${htmlEsc(slide.title)}</div>
      ${slide.subtitle ? `<div class="cover-sub">${htmlEsc(slide.subtitle)}</div>` : ''}
    </section>`;
  }

  if (slide.layout === 'closing') {
    return `<section class="slide closing"${bgStyle}>
      <div class="closing-bar"></div>
      <div class="${slide.quote ? 'closing-quote' : 'closing-main'}">${htmlEsc(slide.quote || slide.title || 'Thank You')}</div>
      ${slide.subtitle ? `<div class="cover-sub" style="margin-top:0">${htmlEsc(slide.subtitle)}</div>` : ''}
      ${(slide.meta || slide.attribution) ? `<div class="eyebrow" style="margin-top:8px">${htmlEsc(slide.meta || slide.attribution)}</div>` : ''}
    </section>`;
  }

  const header = `
    ${slide.eyebrow ? `<div class="eyebrow">${htmlEsc(slide.eyebrow)}</div>` : ''}
    ${slide.title ? `<div class="h1">${htmlEsc(slide.title)}</div>` : ''}
    ${slide.subtitle ? `<div class="sub">${htmlEsc(slide.subtitle)}</div>` : ''}
    <div class="accent-bar"></div>`;

  let body = '';
  if (slide.layout === 'bullets') {
    const sideImg = imgUrl(slide.image);
    if ((sideImg || slide.callout) && !isPortrait) {
      const right = sideImg
        ? `<img src="${htmlEsc(sideImg)}" style="width:100%;max-height:100%;object-fit:${slide.fit === 'cover' ? 'cover' : 'contain'};border-radius:14px;border:1px solid var(--border)" alt=""/>`
        : `<div class="callout">${typeof slide.callout === 'object' && slide.callout.title ? `<div class="callout-title">${htmlEsc(slide.callout.title)}</div>` : ''}<div class="callout-text">${htmlEsc(typeof slide.callout === 'object' ? (slide.callout.text || '') : String(slide.callout))}</div></div>`;
      body = `<div class="split"><div>${bulletsHtml(slide.bullets)}</div>${right}</div>`;
    } else {
      body = `${bulletsHtml(slide.bullets)}${sideImg ? `<img src="${htmlEsc(sideImg)}" style="width:100%;max-height:46%;object-fit:contain;border-radius:14px;border:1px solid var(--border)" alt=""/>` : ''}`;
    }
  } else if (slide.layout === 'two_col') {
    const cols = Array.isArray(slide.columns) && slide.columns.length >= 2 ? slide.columns.slice(0, 2) : [slide.left || {}, slide.right || {}];
    body = `<div class="two-col" style="${isPortrait ? 'grid-template-columns:1fr;' : ''}">${cols.map((col, i) => {
      const cImg = imgUrl(col.image);
      return `<div class="panel${i === 1 ? ' alt' : ''}">
        ${col.title ? `<h3>${htmlEsc(col.title)}</h3>` : ''}
        ${col.text ? `<p>${htmlEsc(col.text)}</p>` : ''}
        ${bulletsHtml(normalizeBullets(col.bullets || col.items))}
        ${cImg ? `<img src="${htmlEsc(cImg)}" style="width:100%;max-height:42%;object-fit:contain;border-radius:10px;margin-top:auto" alt=""/>` : ''}
      </div>`;
    }).join('')}</div>`;
  } else if (slide.layout === 'metrics') {
    const metrics = (Array.isArray(slide.metrics) ? slide.metrics : []).slice(0, 4);
    const cols = isPortrait ? Math.min(2, metrics.length || 1) : Math.max(1, metrics.length);
    body = `<div class="metrics" style="grid-template-columns:repeat(${cols},1fr);flex:${slide.bullets.length ? '0 0 54%' : '1'}">${metrics.map(m =>
      `<div class="metric-card"><div class="metric-label">${htmlEsc(m.label || '')}</div><div class="metric-val">${htmlEsc(m.value ?? '')}</div>${(m.delta || m.note) ? `<div class="metric-note">${htmlEsc(m.delta || m.note)}</div>` : ''}</div>`
    ).join('')}</div>${bulletsHtml(slide.bullets)}`;
  } else if (slide.layout === 'table') {
    const tbl = slide.table && typeof slide.table === 'object' ? slide.table : { headers: slide.headers, rows: slide.rows };
    const thead = Array.isArray(tbl.headers) && tbl.headers.length
      ? `<thead><tr>${tbl.headers.map(h => `<th>${htmlEsc(h)}</th>`).join('')}</tr></thead>` : '';
    const tbody = `<tbody>${(tbl.rows || []).map(r =>
      `<tr>${(Array.isArray(r) ? r : [r]).map(c => `<td>${htmlEsc(c)}</td>`).join('')}</tr>`
    ).join('')}</tbody>`;
    body = `<table class="tbl">${thead}${tbody}</table>${slide.note ? `<div class="sub" style="font-size:20px">${htmlEsc(slide.note)}</div>` : ''}`;
  } else if (slide.layout === 'cards') {
    const cards = (Array.isArray(slide.cards) ? slide.cards : []).slice(0, 6);
    const cols = isPortrait ? (cards.length <= 2 ? 1 : 2) : (cards.length <= 3 ? Math.max(1, cards.length) : (cards.length === 4 ? 2 : 3));
    body = `<div class="cards-grid" style="grid-template-columns:repeat(${cols},1fr)">${cards.map(c => {
      const cImg = imgUrl(c.image);
      return `<div class="card">
        ${cImg ? `<img src="${htmlEsc(cImg)}" alt=""/>` : ''}
        ${c.tag ? `<div class="card-tag">${htmlEsc(c.tag)}</div>` : ''}
        ${c.title ? `<div class="card-title">${htmlEsc(c.title)}</div>` : ''}
        ${c.text ? `<div class="card-text">${htmlEsc(c.text)}</div>` : ''}
        ${bulletsHtml(normalizeBullets(c.items || c.bullets))}
      </div>`;
    }).join('')}</div>`;
  } else if (slide.layout === 'image') {
    const rawImgs = Array.isArray(slide.images) && slide.images.length
      ? slide.images
      : (slide.image ? [{ src: slide.image, caption: slide.caption || slide.note || '' }] : []);
    const imgs = rawImgs.slice(0, 4);
    const cols = imgs.length <= 1 ? 1 : (isPortrait && imgs.length === 2 ? 1 : 2);
    body = `<div class="gallery" style="grid-template-columns:repeat(${cols},1fr)">${imgs.map(it => {
      const obj = typeof it === 'string' ? { src: it } : it;
      const u = imgUrl(obj.src);
      return `<figure class="figure">${u ? `<img src="${htmlEsc(u)}" style="object-fit:${(obj.fit || slide.fit) === 'cover' ? 'cover' : 'contain'}" alt=""/>` : '<div style="flex:1;background:var(--surface-alt);border-radius:14px"></div>'}${obj.caption ? `<figcaption>${htmlEsc(obj.caption)}</figcaption>` : ''}</figure>`;
    }).join('')}</div>`;
  } else if (slide.layout === 'timeline') {
    const steps = (Array.isArray(slide.steps) ? slide.steps : []).slice(0, 6);
    body = `<div class="timeline" style="grid-template-columns:repeat(${isPortrait ? 1 : Math.max(1, steps.length)},1fr)">${steps.map((st, i) =>
      `<div class="step"><div class="step-time">${htmlEsc(st.time || '')}</div><div class="step-dot">${i + 1}</div><div class="step-card"><div class="step-title">${htmlEsc(st.title || '')}</div>${st.desc ? `<div class="step-desc">${htmlEsc(st.desc)}</div>` : ''}</div></div>`
    ).join('')}</div>`;
  } else if (slide.layout === 'bars') {
    const bars = (Array.isArray(slide.bars) ? slide.bars : []).slice(0, 8);
    const maxVal = Math.max(1, ...bars.map(b => Number(b.max) || Number(b.value) || 0));
    body = `<div class="bars">${bars.map((b, i) => {
      const pct = Math.max(3, Math.min(100, ((Number(b.value) || 0) / maxVal) * 100));
      return `<div class="bar-row"><div class="bar-label">${htmlEsc(b.label || '')}</div><div class="bar-track"><div class="bar-fill${i > 0 ? ' alt' : ''}" style="width:${pct.toFixed(1)}%"></div></div><div class="bar-val">${htmlEsc(b.display ?? b.value ?? '')}</div></div>`;
    }).join('')}</div>${bulletsHtml(slide.bullets)}`;
  }

  const footer = `<div class="footer"><span>${htmlEsc(deck.footer || '')}</span><span>${deck.showSlideNumbers ? `${idx + 1} / ${total}` : ''}</span></div>`;
  return `<section class="slide"${bgStyle}>${header}<div class="body">${body}</div>${footer}</section>`;
}

export function renderSlideHtml(deckInput, slideIndex = 0, opts = {}) {
  const deck = normalizeDeck(deckInput);
  const idx = Math.max(0, Math.min(deck.slides.length - 1, Number(slideIndex) || 0));
  const { pxW, pxH } = opts.width && opts.height ? { pxW: opts.width, pxH: opts.height } : deck.aspectInfo;
  const markup = renderSlideMarkup(deck.slides[idx], idx, deck.slides.length, deck, opts);
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8"/>
  <title>${htmlEsc(deck.title)} - ${idx + 1}</title>
  <style>html,body{margin:0;padding:0;width:${pxW}px;height:${pxH}px;overflow:hidden;background:${deck.theme.bg};}${slideCss(deck.theme, pxW, pxH)}</style>
</head>
<body>${markup}</body>
</html>`;
}

export function renderDeckHtml(deckInput, opts = {}) {
  const deck = normalizeDeck(deckInput);
  const { pxW, pxH } = deck.aspectInfo;
  const slidesHtml = deck.slides.map((s, i) =>
    `<div class="slide-wrap${i === 0 ? ' active' : ''}" data-idx="${i}" data-notes="${htmlEsc(s.notes || '')}">${renderSlideMarkup(s, i, deck.slides.length, deck, opts)}</div>`
  ).join('\n');

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>${htmlEsc(deck.title)}</title>
  <style>
    ${slideCss(deck.theme, pxW, pxH)}
    html, body { height: 100%; background: #090d16; overflow: hidden; font-family: var(--font); }
    .stage { width: 100vw; height: 100vh; display: flex; align-items: center; justify-content: center; position: relative; }
    .slide-wrap { display: none; transform-origin: center center; box-shadow: 0 24px 80px rgba(0,0,0,0.45); }
    .slide-wrap.active { display: block; }
    .hud { position: fixed; right: 20px; bottom: 16px; display: flex; gap: 8px; align-items: center; background: rgba(15,23,42,0.82); color: #e2e8f0; padding: 6px 12px; border-radius: 999px; font-size: 13px; backdrop-filter: blur(8px); z-index: 20; }
    .hud button { background: transparent; border: 1px solid rgba(255,255,255,0.2); color: inherit; border-radius: 6px; padding: 2px 8px; cursor: pointer; }
    .notes-bar { position: fixed; left: 20px; right: 220px; bottom: 16px; background: rgba(15,23,42,0.9); color: #f8fafc; padding: 12px 16px; border-radius: 12px; font-size: 14px; line-height: 1.5; display: none; max-height: 24vh; overflow: auto; z-index: 20; }
    .notes-bar.open { display: block; }
    @media print {
      html, body { height: auto; overflow: visible; background: none; }
      .stage { display: block; width: auto; height: auto; }
      .slide-wrap { display: block !important; transform: none !important; box-shadow: none; page-break-after: always; }
      .hud, .notes-bar { display: none !important; }
    }
  </style>
</head>
<body>
  <main class="stage">${slidesHtml}</main>
  <aside id="notes" class="notes-bar"></aside>
  <nav class="hud">
    <button onclick="go(-1)">←</button>
    <span id="counter">1 / ${deck.slides.length}</span>
    <button onclick="go(1)">→</button>
    <button onclick="toggleNotes()">备注 (N)</button>
  </nav>
  <script>
    const wraps = [...document.querySelectorAll('.slide-wrap')];
    const counter = document.getElementById('counter');
    const notesEl = document.getElementById('notes');
    let cur = 0, showNotes = false;
    function fit() {
      const s = Math.min((window.innerWidth - 32) / ${pxW}, (window.innerHeight - 32) / ${pxH});
      for (const w of wraps) w.style.transform = 'scale(' + Math.max(0.1, s) + ')';
    }
    function show(i) {
      cur = Math.max(0, Math.min(wraps.length - 1, i));
      wraps.forEach((w, k) => w.classList.toggle('active', k === cur));
      counter.textContent = (cur + 1) + ' / ' + wraps.length;
      notesEl.textContent = wraps[cur].dataset.notes || '（本页无演讲备注）';
    }
    function go(d) { show(cur + d); }
    function toggleNotes() { showNotes = !showNotes; notesEl.classList.toggle('open', showNotes); }
    window.addEventListener('resize', fit);
    window.addEventListener('keydown', e => {
      if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') go(1);
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') go(-1);
      else if (e.key === 'n' || e.key === 'N') toggleNotes();
      else if (e.key === 'f' || e.key === 'F') document.documentElement.requestFullscreen?.();
    });
    fit(); show(0);
  </script>
</body>
</html>`;
}
