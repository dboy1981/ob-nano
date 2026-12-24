// Zero-dependency presentation engine: pure OOXML (.pptx) writer & parser,
// studio-grade visual themes & layouts, interactive/single-slide HTML renderer, and storyboard-to-deck converter.
// Standalone pure module (Node built-ins only, zero relative imports) for OB-Nano & OB reuse.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const EMU_PER_INCH = 914400;

export const PPT_THEMES = Object.freeze({
  business: Object.freeze({
    name: 'business',
    bg: '#F5F7FB',
    surface: '#FFFFFF',
    surfaceAlt: '#EEF2F8',
    border: '#E2E8F0',
    text: '#0F172A',
    muted: '#526077',
    accent: '#2563EB',
    accentSoft: '#DBEAFE',
    accent2: '#0EA5E9',
    onAccent: '#FFFFFF',
    heroBg: '#0B132B',
    heroSurface: '#15203E',
    heroBorder: '#24345C',
    heroText: '#F8FAFC',
    heroMuted: '#9FB0CE',
    heroAccent: '#38BDF8',
    heroSoft: '#162C4F',
    dark: false,
    font: 'Helvetica Neue',
    eastAsianFont: 'PingFang SC'
  }),
  cinema: Object.freeze({
    name: 'cinema',
    bg: '#0A0D16',
    surface: '#141B2D',
    surfaceAlt: '#1B243B',
    border: '#26324E',
    text: '#F8FAFC',
    muted: '#94A3B8',
    accent: '#F59E0B',
    accentSoft: '#2E2414',
    accent2: '#38BDF8',
    onAccent: '#0A0D16',
    heroBg: '#070910',
    heroSurface: '#121829',
    heroBorder: '#24304B',
    heroText: '#FFFBEB',
    heroMuted: '#94A3B8',
    heroAccent: '#FBBF24',
    heroSoft: '#2B2212',
    dark: true,
    font: 'Helvetica Neue',
    eastAsianFont: 'PingFang SC'
  }),
  editorial: Object.freeze({
    name: 'editorial',
    bg: '#F7F4EE',
    surface: '#FFFFFF',
    surfaceAlt: '#EFEAE0',
    border: '#E5DDD0',
    text: '#181512',
    muted: '#5C554C',
    accent: '#0F766E',
    accentSoft: '#CCFBF1',
    accent2: '#C2410C',
    onAccent: '#FFFFFF',
    heroBg: '#161B19',
    heroSurface: '#212926',
    heroBorder: '#323E39',
    heroText: '#FAF7F2',
    heroMuted: '#A8B3AE',
    heroAccent: '#2DD4BF',
    heroSoft: '#193531',
    dark: false,
    font: 'Georgia',
    eastAsianFont: 'PingFang SC'
  }),
  tech: Object.freeze({
    name: 'tech',
    bg: '#09090B',
    surface: '#18181B',
    surfaceAlt: '#222226',
    border: '#27272A',
    text: '#FAFAFA',
    muted: '#A1A1AA',
    accent: '#6366F1',
    accentSoft: '#1E1B4B',
    accent2: '#38BDF8',
    onAccent: '#FFFFFF',
    heroBg: '#050508',
    heroSurface: '#14141A',
    heroBorder: '#272732',
    heroText: '#FFFFFF',
    heroMuted: '#A1A1AA',
    heroAccent: '#818CF8',
    heroSoft: '#1E1B4B',
    dark: true,
    font: 'Helvetica Neue',
    eastAsianFont: 'PingFang SC'
  }),
  mint_modern: Object.freeze({
    name: 'mint_modern',
    bg: '#F6FBF8',
    surface: '#FFFFFF',
    surfaceAlt: '#EAF5EF',
    border: '#D6E9DF',
    text: '#072E23',
    muted: '#49685E',
    accent: '#059669',
    accentSoft: '#D1FAE5',
    accent2: '#0D9488',
    onAccent: '#FFFFFF',
    heroBg: '#042F2E',
    heroSurface: '#0B3F3D',
    heroBorder: '#165855',
    heroText: '#F0FDF4',
    heroMuted: '#99C7BE',
    heroAccent: '#34D399',
    heroSoft: '#0D4A3E',
    dark: false,
    font: 'Helvetica Neue',
    eastAsianFont: 'PingFang SC'
  }),
  terracotta: Object.freeze({
    name: 'terracotta',
    bg: '#FBF7F2',
    surface: '#FFFFFF',
    surfaceAlt: '#F3EAE0',
    border: '#E9DDD0',
    text: '#1F1A17',
    muted: '#6B5E54',
    accent: '#C2410C',
    accentSoft: '#FFEDD5',
    accent2: '#D97706',
    onAccent: '#FFFFFF',
    heroBg: '#1C1411',
    heroSurface: '#2A1E19',
    heroBorder: '#402E27',
    heroText: '#FFF7ED',
    heroMuted: '#C4B1A5',
    heroAccent: '#FB923C',
    heroSoft: '#3B2217',
    dark: false,
    font: 'Georgia',
    eastAsianFont: 'PingFang SC'
  }),
  // Non-corporate scrapbook / work-diary aesthetic (pastel lavender + warm cream cards + washi tape & tilted stickers)
  diary: Object.freeze({
    name: 'diary',
    style: 'scrapbook',
    lightHero: true,
    bg: '#EFEAF9',
    surface: '#FFFDF8',
    surfaceAlt: '#F6F2FC',
    border: '#E5DFEF',
    offsetShadow: '#DDD5EA',
    text: '#231F32',
    muted: '#66607B',
    accent: '#7C3AED',
    accentSoft: '#EDE9FE',
    accent2: '#F472B6',
    onAccent: '#FFFFFF',
    tape: '#FEF08A',
    tape2: '#FBCFE8',
    stickers: Object.freeze([
      Object.freeze({ bg: '#C6F1DC', fg: '#1E5B42' }),
      Object.freeze({ bg: '#FADCE9', fg: '#7C2D53' }),
      Object.freeze({ bg: '#FEF08A', fg: '#6B5300' }),
      Object.freeze({ bg: '#D6EBFF', fg: '#1E4E79' })
    ]),
    heroBg: '#E6DDFB',
    heroSurface: '#FFFDF8',
    heroBorder: '#D5C7F4',
    heroText: '#231F32',
    heroMuted: '#5B4E7A',
    heroAccent: '#7C3AED',
    heroSoft: '#FFFDF8',
    dark: false,
    font: 'Helvetica Neue',
    eastAsianFont: 'PingFang SC'
  }),
  // Warm cream notebook & matcha sticker aesthetic
  matcha_diary: Object.freeze({
    name: 'matcha_diary',
    style: 'scrapbook',
    lightHero: true,
    bg: '#F4EFE4',
    surface: '#FFFDF8',
    surfaceAlt: '#EFE9DB',
    border: '#E3DAC8',
    offsetShadow: '#DFD6C2',
    text: '#1F2922',
    muted: '#5E6B61',
    accent: '#2F6F4E',
    accentSoft: '#DCF2E4',
    accent2: '#E07A5F',
    onAccent: '#FFFFFF',
    tape: '#FDE68A',
    tape2: '#FED7AA',
    stickers: Object.freeze([
      Object.freeze({ bg: '#D5F0DF', fg: '#1B4D35' }),
      Object.freeze({ bg: '#FDE2D2', fg: '#8A3B1E' }),
      Object.freeze({ bg: '#FEF3C7', fg: '#78500E' }),
      Object.freeze({ bg: '#E0ECF8', fg: '#1F4B75' })
    ]),
    heroBg: '#E1EFE4',
    heroSurface: '#FFFDF8',
    heroBorder: '#C7DFCD',
    heroText: '#1F2922',
    heroMuted: '#4A6352',
    heroAccent: '#2F6F4E',
    heroSoft: '#FFFDF8',
    dark: false,
    font: 'Helvetica Neue',
    eastAsianFont: 'PingFang SC'
  }),
  // Risograph indie zine / playful neo-brutalist sticker poster aesthetic
  pop_zine: Object.freeze({
    name: 'pop_zine',
    style: 'zine',
    lightHero: true,
    bg: '#FFF9EC',
    surface: '#FFFFFF',
    surfaceAlt: '#FEF3C7',
    border: '#18181B',
    offsetShadow: '#18181B',
    text: '#18181B',
    muted: '#52525B',
    accent: '#F43F5E',
    accentSoft: '#FFE4E6',
    accent2: '#3B82F6',
    onAccent: '#FFFFFF',
    tape: '#FDE047',
    tape2: '#86EFAC',
    stickers: Object.freeze([
      Object.freeze({ bg: '#86EFAC', fg: '#14532D' }),
      Object.freeze({ bg: '#FDE047', fg: '#18181B' }),
      Object.freeze({ bg: '#F9A8D4', fg: '#18181B' }),
      Object.freeze({ bg: '#93C5FD', fg: '#1E3A8A' })
    ]),
    heroBg: '#FDE047',
    heroSurface: '#FFFFFF',
    heroBorder: '#18181B',
    heroText: '#18181B',
    heroMuted: '#3F3F46',
    heroAccent: '#E11D48',
    heroSoft: '#FFFFFF',
    dark: false,
    font: 'Helvetica Neue',
    eastAsianFont: 'PingFang SC'
  })
});

const THEME_ALIASES = {
  executive: 'business',
  clean: 'business',
  light: 'business',
  dark: 'cinema',
  pitch: 'cinema',
  editorial_pro: 'editorial',
  warm: 'editorial',
  apple_dark: 'tech',
  slate: 'tech',
  mint: 'mint_modern',
  saas: 'mint_modern',
  brand: 'terracotta',
  creative: 'terracotta',
  scrapbook: 'diary',
  pastel: 'diary',
  lavender: 'diary',
  handcraft: 'diary',
  work_diary: 'diary',
  cream: 'matcha_diary',
  fresh: 'matcha_diary',
  notebook: 'matcha_diary',
  matcha: 'matcha_diary',
  zine: 'pop_zine',
  neo_brutal: 'pop_zine',
  playful: 'pop_zine',
  poster: 'pop_zine'
};

export const PPT_LAYOUTS = Object.freeze([
  'cover',
  'section',
  'bullets',
  'two_col',
  'metrics',
  'hero_stat',
  'bento',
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
  stat: 'hero_stat',
  spotlight: 'hero_stat',
  big_number: 'hero_stat',
  asymmetric: 'bento',
  overview: 'bento',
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
  for (const k of ['bg', 'surface', 'surfaceAlt', 'border', 'offsetShadow', 'tape', 'tape2', 'text', 'muted', 'accent', 'accentSoft', 'accent2', 'onAccent', 'heroBg', 'heroSurface', 'heroBorder', 'heroText', 'heroMuted', 'heroAccent', 'heroSoft']) {
    if (typeof themeInput[k] === 'string' && themeInput[k].trim()) {
      out[k] = '#' + cleanHex(themeInput[k], cleanHex(base[k]));
    }
  }
  if (typeof themeInput.style === 'string' && ['clean', 'scrapbook', 'zine'].includes(themeInput.style.trim())) {
    out.style = themeInput.style.trim();
  }
  if (typeof themeInput.lightHero === 'boolean') out.lightHero = themeInput.lightHero;
  if (typeof themeInput.font === 'string' && themeInput.font.trim()) out.font = themeInput.font.trim();
  if (typeof themeInput.eastAsianFont === 'string' && themeInput.eastAsianFont.trim()) out.eastAsianFont = themeInput.eastAsianFont.trim();
  return out;
}

function paletteForSlide(slide, theme) {
  const defaultInverted = !theme.lightHero && (slide.layout === 'cover' || slide.layout === 'section' || slide.layout === 'closing');
  const inverted = slide.invert === true || (slide.invert !== false && defaultInverted);
  if (!inverted) {
    return {
      inverted: false,
      dark: Boolean(theme.dark),
      bg: slide.bg || theme.bg,
      surface: theme.surface,
      surfaceAlt: theme.surfaceAlt,
      border: theme.border,
      text: theme.text,
      muted: theme.muted,
      accent: theme.accent,
      accentSoft: theme.accentSoft,
      accent2: theme.accent2,
      onAccent: theme.onAccent
    };
  }
  if (theme.lightHero) {
    return {
      inverted: true,
      dark: true,
      bg: slide.bg || '#231F32',
      surface: '#2F2942',
      surfaceAlt: '#39324F',
      border: '#4C4366',
      text: '#FFFDF8',
      muted: '#C8BFE0',
      accent: theme.tape || theme.accent,
      accentSoft: '#3D3556',
      accent2: theme.accent2,
      onAccent: '#231F32'
    };
  }
  return {
    inverted: true,
    dark: true,
    bg: slide.bg || theme.heroBg || '#0B132B',
    surface: theme.heroSurface || '#15203E',
    surfaceAlt: theme.heroSurface || '#15203E',
    border: theme.heroBorder || '#24345C',
    text: theme.heroText || '#F8FAFC',
    muted: theme.heroMuted || '#94A3B8',
    accent: theme.heroAccent || theme.accent,
    accentSoft: theme.heroSoft || '#1E293B',
    accent2: theme.accent2,
    onAccent: '#0B132B'
  };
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

// Estimate wrapped lines in a text box (CJK ~1.0 em, Latin ~0.55 em) so headers never overlap or leave dead gaps.
function estimateLines(text, boxWidthEmu, fontSizePt) {
  const s = String(text || '').trim();
  if (!s) return 0;
  const widthPt = (boxWidthEmu / EMU_PER_INCH) * 72;
  const maxUnits = Math.max(6, widthPt / Math.max(8, fontSizePt));
  let total = 0;
  for (const para of s.split(/\r?\n/)) {
    let units = 0;
    for (const ch of para) {
      units += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 1.04 : 0.56;
    }
    total += Math.max(1, Math.ceil(units / maxUnits));
  }
  return total;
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
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf.length >= 24) {
    return { ext: 'png', mime: 'image/png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf.length >= 10) {
    return { ext: 'gif', mime: 'image/gif', width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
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
  if (index === 0 && !slide?.bullets && !slide?.items && !slide?.table && !slide?.metrics && !slide?.cards && !slide?.steps && !slide?.bars && !slide?.left && !slide?.bento && !slide?.stat) {
    return 'cover';
  }
  if (slide?.bento) return 'bento';
  if (slide?.stat || (slide?.value !== undefined && slide?.label && !slide?.metrics)) return 'hero_stat';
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

function normalizeBento(slide) {
  if (slide.bento && typeof slide.bento === 'object') {
    return {
      hero: slide.bento.hero || slide.bento.main || slide.bento.featured || (Array.isArray(slide.bento.items) ? slide.bento.items[0] : {}) || {},
      items: Array.isArray(slide.bento.items)
        ? (slide.bento.hero || slide.bento.main || slide.bento.featured ? slide.bento.items : slide.bento.items.slice(1))
        : []
    };
  }
  const cards = Array.isArray(slide.cards) ? slide.cards : [];
  return { hero: cards[0] || {}, items: cards.slice(1) };
}

function normalizeHeroStat(slide) {
  const s = slide.stat && typeof slide.stat === 'object' ? slide.stat : slide;
  return {
    value: String(s.value ?? '').trim(),
    label: String(s.label ?? '').trim(),
    delta: String(s.delta ?? s.badge ?? '').trim(),
    context: String(s.context ?? s.note ?? s.desc ?? '').trim()
  };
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
    eyebrow: String(deckInput.eyebrow || deckInput.kicker || '').trim(),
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

function makeRunXml(text, { sizePt = 16, bold = false, italic = false, color = '0F172A', alpha = null, font = 'Helvetica Neue', eastAsianFont = 'PingFang SC' } = {}) {
  const alphaXml = alpha != null ? `<a:alpha val="${Math.round(alpha * 1000)}"/>` : '';
  return `<a:r><a:rPr lang="zh-CN" sz="${Math.round(sizePt * 100)}"${bold ? ' b="1"' : ''}${italic ? ' i="1"' : ''} dirty="0"><a:solidFill><a:srgbClr val="${cleanHex(color)}">${alphaXml}</a:srgbClr></a:solidFill><a:latin typeface="${xmlEsc(font)}"/><a:ea typeface="${xmlEsc(eastAsianFont)}"/><a:cs typeface="${xmlEsc(font)}"/></a:rPr><a:t>${xmlEsc(text)}</a:t></a:r>`;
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

function makeShadowXml(dark = false) {
  const alpha = dark ? 24000 : 10000;
  return `<a:effectLst><a:outerShdw blurRad="152400" dist="38100" dir="5400000" algn="tl" rotWithShape="0"><a:srgbClr val="0F172A"><a:alpha val="${alpha}"/></a:srgbClr></a:outerShdw></a:effectLst>`;
}

function makeShapeXml(id, name, {
  x, y, w, h,
  geom = 'rect',
  roundAdj = 7000,
  rotDeg = 0,
  fill = null,
  fillAlpha = null,
  border = null,
  borderAlpha = null,
  borderWidthPt = 0.75,
  shadow = false,
  darkShadow = false,
  paragraphs = [],
  valign = 't',
  pad = { l: 0.08, r: 0.08, t: 0.06, b: 0.06 }
}) {
  const prst = geom === 'roundRect'
    ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${roundAdj}"/></a:avLst></a:prstGeom>`
    : `<a:prstGeom prst="${geom}"><a:avLst/></a:prstGeom>`;
  const fAlpha = fillAlpha != null ? `<a:alpha val="${Math.round(fillAlpha * 1000)}"/>` : '';
  const fillXml = fill ? `<a:solidFill><a:srgbClr val="${cleanHex(fill)}">${fAlpha}</a:srgbClr></a:solidFill>` : '<a:noFill/>';
  const bAlpha = borderAlpha != null ? `<a:alpha val="${Math.round(borderAlpha * 1000)}"/>` : '';
  const lnXml = border
    ? `<a:ln w="${Math.round(borderWidthPt * 12700)}"><a:solidFill><a:srgbClr val="${cleanHex(border)}">${bAlpha}</a:srgbClr></a:solidFill></a:ln>`
    : '<a:ln><a:noFill/></a:ln>';
  const effXml = shadow ? makeShadowXml(darkShadow) : '';
  const rotAttr = rotDeg ? ` rot="${Math.round(rotDeg * 60000)}"` : '';
  const bodyXml = paragraphs.length
    ? `<p:txBody><a:bodyPr wrap="square" lIns="${emu(pad.l)}" tIns="${emu(pad.t)}" rIns="${emu(pad.r)}" bIns="${emu(pad.b)}" anchor="${valign}"/><a:lstStyle/>${paragraphs.join('')}</p:txBody>`
    : '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="zh-CN"/></a:p></p:txBody>';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm${rotAttr}><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.max(1, Math.round(w))}" cy="${Math.max(1, Math.round(h))}"/></a:xfrm>${prst}${fillXml}${lnXml}${effXml}</p:spPr>${bodyXml}</p:sp>`;
}

function makePictureXml(id, name, relId, { x, y, w, h, srcRect = null, border = null, shadow = false }) {
  const cropXml = srcRect && (srcRect.l || srcRect.t || srcRect.r || srcRect.b)
    ? `<a:srcRect l="${srcRect.l}" t="${srcRect.t}" r="${srcRect.r}" b="${srcRect.b}"/>`
    : '';
  const lnXml = border
    ? `<a:ln w="9525"><a:solidFill><a:srgbClr val="${cleanHex(border)}"/></a:solidFill></a:ln>`
    : '<a:ln><a:noFill/></a:ln>';
  const effXml = shadow ? makeShadowXml(false) : '';
  return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${xmlEsc(name)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${relId}"/>${cropXml}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.max(1, Math.round(w))}" cy="${Math.max(1, Math.round(h))}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${lnXml}${effXml}</p:spPr></p:pic>`;
}

function makeTableXml(id, name, { x, y, w, h, headers, rows, pal, theme }) {
  const allRows = [];
  if (Array.isArray(headers) && headers.length) allRows.push({ isHeader: true, cells: headers });
  for (const r of (rows || [])) {
    allRows.push({ isHeader: false, cells: Array.isArray(r) ? r : [String(r ?? '')] });
  }
  const colCount = Math.max(1, ...allRows.map(r => r.cells.length));
  const colW = Math.floor(w / colCount);
  const rowCount = Math.max(1, allRows.length);
  const rowH = Math.min(emu(0.82), Math.max(emu(0.42), Math.floor(h / rowCount)));
  const fontSize = rowCount > 8 ? 11 : (colCount > 5 ? 12 : 13.5);

  const gridCols = Array.from({ length: colCount }, (_, c) =>
    `<a:gridCol w="${c === colCount - 1 ? w - colW * (colCount - 1) : colW}"/>`
  ).join('');

  // Modern horizontal-only hairlines (no harsh vertical Excel gridlines).
  const borderXml = `<a:solidFill><a:srgbClr val="${cleanHex(pal.border)}"/></a:solidFill>`;
  const tcBorders = `<a:lnL><a:noFill/></a:lnL><a:lnR><a:noFill/></a:lnR><a:lnT><a:noFill/></a:lnT><a:lnB w="9525">${borderXml}</a:lnB>`;
  const headerBorders = `<a:lnL><a:noFill/></a:lnL><a:lnR><a:noFill/></a:lnR><a:lnT><a:noFill/></a:lnT><a:lnB w="19050"><a:solidFill><a:srgbClr val="${cleanHex(pal.accent)}"/></a:solidFill></a:lnB>`;

  const trs = allRows.map((row, rIdx) => {
    const tcs = Array.from({ length: colCount }, (_, cIdx) => {
      const val = String(row.cells[cIdx] ?? '').trim();
      const fillHex = row.isHeader
        ? cleanHex(pal.accent)
        : (rIdx % 2 === 0 ? cleanHex(pal.surface) : cleanHex(pal.surfaceAlt));
      const textColor = row.isHeader ? pal.onAccent : (cIdx === 0 ? pal.text : pal.muted);
      const run = makeRunXml(val, { sizePt: fontSize, bold: row.isHeader || cIdx === 0, color: textColor, font: theme.font, eastAsianFont: theme.eastAsianFont });
      const p = makeParagraphXml([run], { align: 'l', spaceAfterPt: 0, linePct: 114 });
      return `<a:tc><a:txBody><a:bodyPr wrap="square" anchor="ctr"/><a:lstStyle/>${p}</a:txBody><a:tcPr marL="127000" marR="127000" marT="70000" marB="70000" anchor="ctr">${row.isHeader ? headerBorders : tcBorders}<a:solidFill><a:srgbClr val="${fillHex}"/></a:solidFill></a:tcPr></a:tc>`;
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
  const pal = paletteForSlide(slide, theme);
  const isPortrait = aspect === '9:16';
  const marginX = Math.round(W * 0.062);
  const topY = Math.round(H * 0.068);
  const footerH = Math.round(H * 0.055);
  const contentW = W - marginX * 2;
  const contentBottom = H - footerH - Math.round(H * 0.03);
  const shapes = [];
  let nextId = 2;
  const uid = () => nextId++;

  const run = (text, opts = {}) => makeRunXml(text, { font: theme.font, eastAsianFont: theme.eastAsianFont, color: pal.text, ...opts });
  const craftStyle = theme.style === 'scrapbook' || theme.style === 'zine' ? theme.style : 'clean';
  const isCraft = craftStyle !== 'clean';
  const stickers = Array.isArray(theme.stickers) && theme.stickers.length
    ? theme.stickers
    : [{ bg: pal.accentSoft, fg: pal.accent }];
  const stickerAt = i => stickers[((i % stickers.length) + stickers.length) % stickers.length];

  const addWashiTape = (x, y, w, h, { fill = theme.tape || '#FEF08A', rotDeg = -2.2 } = {}) => {
    shapes.push(makeShapeXml(uid(), 'WashiTape', {
      x, y, w, h,
      geom: 'roundRect', roundAdj: 12000,
      fill,
      fillAlpha: craftStyle === 'zine' ? 100 : 92,
      border: craftStyle === 'zine' ? theme.border : null,
      borderAlpha: 100,
      borderWidthPt: 1.25,
      rotDeg
    }));
  };

  const addStickerPill = (text, x, y, stickerIdx = 0, { rotDeg = -1.6, sizePt = 10.5, maxW = Math.round(contentW * 0.48), uppercase = false } = {}) => {
    const label = String(text || '').trim();
    if (!label) return 0;
    const st = stickerAt(stickerIdx);
    let units = 0;
    for (const ch of label) units += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 1.05 : 0.62;
    const pillW = Math.min(maxW, Math.max(emu(1.05), Math.round(((units * sizePt) / 72 + 0.46) * EMU_PER_INCH)));
    const pillH = emu(0.36);
    shapes.push(makeShapeXml(uid(), 'StickerPill', {
      x, y, w: pillW, h: pillH,
      geom: 'roundRect', roundAdj: 18000,
      fill: st.bg,
      border: craftStyle === 'zine' ? theme.border : null,
      borderAlpha: 100,
      borderWidthPt: 1.25,
      rotDeg,
      paragraphs: [makeParagraphXml([run(uppercase ? label.toUpperCase() : label, { sizePt, bold: true, color: st.fg })], { align: 'ctr', spaceAfterPt: 0, linePct: 100 })],
      valign: 'ctr', pad: { l: 0.12, r: 0.12, t: 0.02, b: 0.02 }
    }));
    return pillH;
  };

  const addStyledCard = (name, {
    x, y, w, h,
    fill = pal.surface,
    border = pal.border,
    borderAlpha = 70,
    borderWidthPt = 0.75,
    roundAdj = 8000,
    shadow = true,
    darkShadow = pal.dark,
    paragraphs = [],
    valign = 't',
    pad = { l: 0.08, r: 0.08, t: 0.06, b: 0.06 }
  }) => {
    if (craftStyle === 'scrapbook') {
      const rAdj = Math.max(roundAdj, 11000);
      if (shadow !== false) {
        shapes.push(makeShapeXml(uid(), 'CardShadow', {
          x: x + emu(0.06), y: y + emu(0.085), w, h,
          geom: 'roundRect', roundAdj: rAdj,
          fill: pal.dark ? '#171422' : (theme.offsetShadow || '#DDD5EA')
        }));
      }
      shapes.push(makeShapeXml(uid(), name, {
        x, y, w, h,
        geom: 'roundRect', roundAdj: rAdj,
        fill, border: pal.dark ? pal.border : null, borderAlpha: 55, borderWidthPt: 0.75,
        shadow: false, paragraphs, valign, pad
      }));
      return;
    }
    if (craftStyle === 'zine') {
      const rAdj = Math.min(roundAdj, 6500);
      if (shadow !== false) {
        shapes.push(makeShapeXml(uid(), 'CardShadow', {
          x: x + emu(0.075), y: y + emu(0.075), w, h,
          geom: 'roundRect', roundAdj: rAdj,
          fill: theme.offsetShadow || '#18181B'
        }));
      }
      shapes.push(makeShapeXml(uid(), name, {
        x, y, w, h,
        geom: 'roundRect', roundAdj: rAdj,
        fill, border: theme.border || '#18181B', borderAlpha: 100, borderWidthPt: 1.75,
        shadow: false, paragraphs, valign, pad
      }));
      return;
    }
    shapes.push(makeShapeXml(uid(), name, {
      x, y, w, h,
      geom: 'roundRect', roundAdj,
      fill, border, borderAlpha, borderWidthPt,
      shadow, darkShadow, paragraphs, valign, pad
    }));
  };

  const addPill = (text, x, y, { fill = pal.accentSoft, color = pal.accent, sizePt = 10.5, align = 'ctr', maxW = Math.round(contentW * 0.45), stickerIdx = 0, rotDeg = -1.5 } = {}) => {
    if (isCraft) return addStickerPill(text, x, y, stickerIdx, { rotDeg, sizePt, maxW });
    const label = String(text || '').trim();
    if (!label) return 0;
    let units = 0;
    for (const ch of label) units += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 1.05 : 0.62;
    const pillW = Math.min(maxW, Math.max(emu(0.95), Math.round(((units * sizePt) / 72 + 0.42) * EMU_PER_INCH)));
    const pillH = emu(0.32);
    shapes.push(makeShapeXml(uid(), 'BadgePill', {
      x, y, w: pillW, h: pillH,
      geom: 'roundRect', roundAdj: 50000, fill,
      paragraphs: [makeParagraphXml([run(label.toUpperCase(), { sizePt, bold: true, color })], { align, spaceAfterPt: 0, linePct: 100 })],
      valign: 'ctr', pad: { l: 0.1, r: 0.1, t: 0.02, b: 0.02 }
    }));
    return pillH;
  };

  const addAmbientDecor = (variant = 'hero') => {
    if (isCraft) return;
    if (variant === 'hero') {
      shapes.push(makeShapeXml(uid(), 'GlowOrb1', {
        x: Math.round(W * 0.72), y: -Math.round(H * 0.18), w: Math.round(W * 0.46), h: Math.round(W * 0.46),
        geom: 'ellipse', fill: pal.accent, fillAlpha: 14
      }));
      shapes.push(makeShapeXml(uid(), 'GlowOrb2', {
        x: -Math.round(W * 0.14), y: Math.round(H * 0.68), w: Math.round(W * 0.34), h: Math.round(W * 0.34),
        geom: 'ellipse', fill: pal.accent2, fillAlpha: 10
      }));
    } else if (pal.dark) {
      shapes.push(makeShapeXml(uid(), 'SubtleGlow', {
        x: Math.round(W * 0.78), y: -Math.round(H * 0.16), w: Math.round(W * 0.32), h: Math.round(W * 0.32),
        geom: 'ellipse', fill: pal.accent, fillAlpha: 8
      }));
    }
  };

  const addHeader = (eyebrow, title, subtitle) => {
    let curY = topY;
    if (isCraft) {
      // Signature scrapbook/zine top-left tilted washi tape + quiet top-right diary kicker
      addWashiTape(marginX, curY - emu(0.08), Math.round(W * 0.13), emu(0.24), { fill: theme.tape, rotDeg: -2.2 });
      const kicker = eyebrow || deck.eyebrow || '';
      if (kicker) {
        shapes.push(makeShapeXml(uid(), 'DiaryKicker', {
          x: marginX + Math.round(contentW * 0.56), y: curY - emu(0.06), w: Math.round(contentW * 0.44), h: emu(0.28),
          paragraphs: [makeParagraphXml([run(kicker.toUpperCase(), { sizePt: 10.5, bold: true, color: pal.muted })], { align: 'r', spaceAfterPt: 0 })],
          valign: 'ctr', pad: { l: 0, r: 0, t: 0, b: 0 }
        }));
      }
      curY += emu(0.28);
    } else if (eyebrow) {
      const ph = addPill(eyebrow, marginX, curY, { sizePt: isPortrait ? 11.5 : 10 });
      curY += ph + emu(0.14);
    }
    if (title) {
      const titlePt = isPortrait ? 28 : (isCraft ? 28 : 27);
      const lines = Math.min(2, Math.max(1, estimateLines(title, contentW, titlePt)));
      const titleH = Math.round(((titlePt * 1.24 * lines) / 72 + 0.06) * EMU_PER_INCH);
      shapes.push(makeShapeXml(uid(), 'Title', {
        x: marginX, y: curY, w: contentW, h: titleH,
        paragraphs: [makeParagraphXml([run(title, { sizePt: titlePt, bold: true, color: pal.text })], { spaceAfterPt: 0, linePct: 116 })],
        pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
      curY += titleH + emu(0.06);
    }
    if (subtitle) {
      const subPt = isPortrait ? 15 : 14;
      const lines = Math.min(2, Math.max(1, estimateLines(subtitle, contentW, subPt)));
      const subH = Math.round(((subPt * 1.32 * lines) / 72 + 0.04) * EMU_PER_INCH);
      shapes.push(makeShapeXml(uid(), 'Subtitle', {
        x: marginX, y: curY, w: contentW, h: subH,
        paragraphs: [makeParagraphXml([run(subtitle, { sizePt: subPt, color: pal.muted })], { spaceAfterPt: 0, linePct: 125 })],
        pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
      curY += subH + emu(0.14);
    } else {
      curY += emu(0.12);
    }
    return curY;
  };

  const addFooter = () => {
    if (slide.layout === 'cover' || slide.layout === 'section' || slide.layout === 'closing') return;
    const fy = H - footerH;
    if (isCraft) {
      // Quiet hairline divider instead of corporate progress bar
      shapes.push(makeShapeXml(uid(), 'DiaryFooterRule', {
        x: marginX, y: fy - emu(0.04), w: contentW, h: emu(0.012),
        fill: pal.border, fillAlpha: craftStyle === 'zine' ? 40 : 100
      }));
    } else {
      // Subtle progress bar along the bottom edge
      const pct = Math.max(0.04, (slideIdx + 1) / Math.max(1, totalSlides));
      shapes.push(makeShapeXml(uid(), 'ProgressTrack', {
        x: 0, y: H - emu(0.045), w: W, h: emu(0.045), fill: pal.border, fillAlpha: 55
      }));
      shapes.push(makeShapeXml(uid(), 'ProgressFill', {
        x: 0, y: H - emu(0.045), w: Math.round(W * pct), h: emu(0.045), fill: pal.accent
      }));
    }
    if (deck.footer) {
      shapes.push(makeShapeXml(uid(), 'FooterText', {
        x: marginX, y: fy + emu(0.04), w: Math.round(contentW * 0.76), h: footerH - emu(0.1),
        paragraphs: [makeParagraphXml([run(deck.footer, { sizePt: 9.5, color: pal.muted })], { spaceAfterPt: 0 })],
        pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
    }
    if (deck.showSlideNumbers) {
      shapes.push(makeShapeXml(uid(), 'SlideNumber', {
        x: marginX + Math.round(contentW * 0.78), y: fy + emu(0.04), w: Math.round(contentW * 0.22), h: footerH - emu(0.1),
        paragraphs: [makeParagraphXml([run(`${String(slideIdx + 1).padStart(2, '0')} / ${String(totalSlides).padStart(2, '0')}`, { sizePt: isCraft ? 10.5 : 9.5, bold: true, color: isCraft ? pal.accent : pal.muted })], { align: 'r', spaceAfterPt: 0 })],
        pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
    }
  };

  // Modern numbered insight strips (instead of bare floating bullet points).
  const addInsightRows = (bullets, box, { maxRows = 6, compact = false } = {}) => {
    const items = bullets.slice(0, maxRows);
    if (!items.length) return;
    const count = items.length;
    const gap = Math.round(box.h * (count >= 5 ? 0.032 : 0.045));
    const maxRowH = compact ? emu(0.95) : emu(1.22);
    const rowH = Math.min(maxRowH, Math.floor((box.h - gap * (count - 1)) / count));
    const totalUsed = rowH * count + gap * (count - 1);
    const startY = box.y + Math.max(0, Math.round((box.h - totalUsed) * 0.25));
    const badgeSize = Math.min(emu(0.42), Math.round(rowH * 0.56));
    const leadPt = count >= 5 ? 13.5 : (compact ? 14 : 15.5);
    const textPt = count >= 5 ? 12.5 : (compact ? 13 : 14);

    items.forEach((b, i) => {
      const ry = startY + i * (rowH + gap);
      addStyledCard(`InsightCard_${i}`, {
        x: box.x, y: ry, w: box.w, h: rowH,
        roundAdj: 10000, fill: pal.surface, border: pal.border, borderAlpha: 70,
        shadow: true, darkShadow: pal.dark
      });
      // Accent number badge
      const bx = box.x + emu(0.18);
      const by = ry + Math.round((rowH - badgeSize) / 2);
      const badgeSt = isCraft ? stickerAt(i) : { bg: pal.accentSoft, fg: pal.accent };
      shapes.push(makeShapeXml(uid(), `InsightNum_${i}`, {
        x: bx, y: by, w: badgeSize, h: badgeSize,
        geom: 'roundRect', roundAdj: 30000, fill: badgeSt.bg,
        border: craftStyle === 'zine' ? theme.border : null, borderWidthPt: 1.25,
        paragraphs: [makeParagraphXml([run(String(i + 1).padStart(2, '0'), { sizePt: 11, bold: true, color: badgeSt.fg })], { align: 'ctr', spaceAfterPt: 0, linePct: 100 })],
        valign: 'ctr', pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
      const tx = bx + badgeSize + emu(0.16);
      const tw = box.w - (tx - box.x) - emu(0.18);
      const ps = [];
      if (b.lead && b.text) {
        ps.push(makeParagraphXml([run(b.lead, { sizePt: leadPt, bold: true, color: pal.text })], { spaceAfterPt: 2, linePct: 112 }));
        ps.push(makeParagraphXml([run(b.text, { sizePt: textPt, color: pal.muted })], { spaceAfterPt: 0, linePct: 120 }));
      } else {
        ps.push(makeParagraphXml([run(b.lead || b.text, { sizePt: leadPt, bold: Boolean(b.lead), color: pal.text })], { spaceAfterPt: 0, linePct: 122 }));
      }
      shapes.push(makeShapeXml(uid(), `InsightText_${i}`, {
        x: tx, y: ry + emu(0.04), w: tw, h: rowH - emu(0.08),
        paragraphs: ps, valign: 'ctr', pad: { l: 0, r: 0.02, t: 0.02, b: 0.02 }
      }));
    });
  };

  const placeImage = (imgInput, box, fit = 'contain', { border = null, shadow = true } = {}) => {
    const img = addImage(imgInput);
    if (!img) return false;
    const placed = computeImagePlacement(img.width, img.height, box.x, box.y, box.w, box.h, fit);
    shapes.push(makePictureXml(uid(), `Image_${slideIdx + 1}`, img.relId, { ...placed, border, shadow }));
    return true;
  };

  // ---- COVER ----
  if (slide.layout === 'cover') {
    addAmbientDecor('hero');
    const hasImg = Boolean(slide.image);
    const titleText = slide.title || deck.title;
    const subText = slide.subtitle || deck.subtitle;
    if (isCraft) {
      const cardX = marginX;
      const cardY = Math.round(H * 0.13);
      const cardW = contentW;
      const cardH = Math.round(H * 0.74);
      addStyledCard('CoverCard', { x: cardX, y: cardY, w: cardW, h: cardH, fill: pal.surface, roundAdj: 12000, shadow: true });
      addWashiTape(cardX + emu(0.36), cardY - emu(0.14), emu(1.85), emu(0.32), { fill: theme.tape, rotDeg: -2.6 });
      addWashiTape(cardX + cardW - emu(1.7), cardY + cardH - emu(0.18), emu(1.35), emu(0.28), { fill: theme.tape2 || theme.tape, rotDeg: -3.2 });
      const innerX = cardX + emu(0.56);
      const innerW = hasImg && !isPortrait ? Math.round((cardW - emu(1.12)) * 0.56) : cardW - emu(1.12);
      let curY = cardY + emu(0.55);
      const coverTag = slide.eyebrow || deck.eyebrow;
      if (coverTag) {
        const ph = addStickerPill(coverTag, innerX, curY, 0, { rotDeg: -1.6, sizePt: 11, maxW: innerW });
        curY += ph + emu(0.32);
      }
      const titlePt = isPortrait ? 38 : (titleText.length > 18 ? 36 : 44);
      const titleLines = Math.min(3, Math.max(1, estimateLines(titleText, innerW, titlePt)));
      const titleH = Math.round(((titlePt * 1.18 * titleLines) / 72 + 0.12) * EMU_PER_INCH);
      shapes.push(makeShapeXml(uid(), 'CoverTitle', {
        x: innerX, y: curY, w: innerW, h: titleH,
        paragraphs: [makeParagraphXml([run(titleText, { sizePt: titlePt, bold: true, color: pal.text })], { spaceAfterPt: 0, linePct: 114 })],
        pad: { l: 0, r: 0.04, t: 0, b: 0 }
      }));
      curY += titleH + emu(0.22);
      if (subText) {
        shapes.push(makeShapeXml(uid(), 'CoverSub', {
          x: innerX, y: curY, w: innerW, h: emu(1.0),
          paragraphs: [makeParagraphXml([run(subText, { sizePt: isPortrait ? 17 : 18, color: pal.muted })], { spaceAfterPt: 0, linePct: 136 })],
          pad: { l: 0, r: 0.04, t: 0, b: 0 }
        }));
      }
      if (slide.meta) {
        shapes.push(makeShapeXml(uid(), 'CoverMeta', {
          x: innerX, y: cardY + cardH - emu(0.72), w: innerW, h: emu(0.42),
          paragraphs: [makeParagraphXml([run(slide.meta, { sizePt: 12.5, bold: true, color: pal.accent })], { spaceAfterPt: 0 })],
          pad: { l: 0, r: 0, t: 0, b: 0 }
        }));
      }
      if (hasImg) {
        const imgBox = isPortrait
          ? { x: innerX, y: cardY + Math.round(cardH * 0.56), w: cardW - emu(1.12), h: Math.round(cardH * 0.36) }
          : { x: innerX + innerW + emu(0.32), y: cardY + emu(0.45), w: cardW - emu(1.44) - innerW, h: cardH - emu(0.9) };
        placeImage(slide.image, imgBox, slide.fit || 'cover', { border: pal.border, shadow: false });
      }
      return shapes;
    }
    shapes.push(makeShapeXml(uid(), 'CoverTopBar', {
      x: 0, y: 0, w: W, h: emu(0.08), fill: pal.accent
    }));
    const textW = hasImg && !isPortrait ? Math.round(contentW * 0.54) : Math.round(contentW * 0.88);
    let curY = Math.round(H * (hasImg && isPortrait ? 0.1 : 0.2));
    if (slide.eyebrow) {
      const ph = addPill(slide.eyebrow, marginX, curY, { fill: pal.accentSoft, color: pal.accent, sizePt: 11 });
      curY += ph + emu(0.26);
    }
    const titlePt = isPortrait ? 40 : (titleText.length > 18 ? 38 : 46);
    const titleLines = Math.min(3, Math.max(1, estimateLines(titleText, textW, titlePt)));
    const titleH = Math.round(((titlePt * 1.18 * titleLines) / 72 + 0.12) * EMU_PER_INCH);
    shapes.push(makeShapeXml(uid(), 'CoverTitle', {
      x: marginX, y: curY, w: textW, h: titleH,
      paragraphs: [makeParagraphXml([run(titleText, { sizePt: titlePt, bold: true, color: pal.text })], { spaceAfterPt: 0, linePct: 112 })],
      pad: { l: 0, r: 0.06, t: 0, b: 0 }
    }));
    curY += titleH + emu(0.2);

    if (subText) {
      const subH = emu(1.0);
      shapes.push(makeShapeXml(uid(), 'CoverSub', {
        x: marginX, y: curY, w: textW, h: subH,
        paragraphs: [makeParagraphXml([run(subText, { sizePt: isPortrait ? 18 : 19, color: pal.muted })], { spaceAfterPt: 0, linePct: 132 })],
        pad: { l: 0, r: 0.06, t: 0, b: 0 }
      }));
      curY += emu(0.85);
    }
    shapes.push(makeShapeXml(uid(), 'CoverAccentBar', {
      x: marginX, y: Math.min(H - emu(1.25), curY + emu(0.1)), w: emu(1.1), h: emu(0.06),
      geom: 'roundRect', roundAdj: 50000, fill: pal.accent
    }));
    if (slide.meta) {
      shapes.push(makeShapeXml(uid(), 'CoverMeta', {
        x: marginX, y: H - emu(0.92), w: textW, h: emu(0.45),
        paragraphs: [makeParagraphXml([run(slide.meta, { sizePt: 12.5, color: pal.muted })], { spaceAfterPt: 0 })],
        pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
    }
    if (hasImg) {
      const imgBox = isPortrait
        ? { x: marginX, y: Math.round(H * 0.54), w: contentW, h: Math.round(H * 0.36) }
        : { x: marginX + Math.round(contentW * 0.58), y: Math.round(H * 0.13), w: Math.round(contentW * 0.42), h: Math.round(H * 0.74) };
      placeImage(slide.image, imgBox, slide.fit || 'cover', { border: pal.border, shadow: true });
    }
    return shapes;
  }

  // ---- SECTION ----
  if (slide.layout === 'section') {
    addAmbientDecor('hero');
    const numLabel = String(slide.number || String(slideIdx + 1).padStart(2, '0'));
    if (isCraft) {
      const cardX = marginX;
      const cardY = Math.round(H * 0.2);
      const cardW = contentW;
      const cardH = Math.round(H * 0.6);
      addStyledCard('SectionCard', { x: cardX, y: cardY, w: cardW, h: cardH, fill: pal.surface, roundAdj: 12000, shadow: true });
      addWashiTape(cardX + emu(0.42), cardY - emu(0.13), emu(1.65), emu(0.3), { fill: theme.tape, rotDeg: -2.4 });
      shapes.push(makeShapeXml(uid(), 'SectionWatermark', {
        x: cardX + Math.round(cardW * 0.6), y: cardY + emu(0.18), w: Math.round(cardW * 0.34), h: cardH - emu(0.36),
        paragraphs: [makeParagraphXml([run(numLabel, { sizePt: 128, bold: true, color: pal.accent, alpha: 14 })], { align: 'r', spaceAfterPt: 0, linePct: 100 })],
        valign: 'ctr', pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
      addStickerPill(slide.eyebrow || `PART ${numLabel}`, cardX + emu(0.56), cardY + emu(0.58), slideIdx % stickers.length, { rotDeg: -1.5, sizePt: 11.5 });
      const ps = [
        makeParagraphXml([run(slide.title, { sizePt: isPortrait ? 36 : 42, bold: true, color: pal.text })], { spaceAfterPt: 14, linePct: 114 })
      ];
      if (slide.subtitle) {
        ps.push(makeParagraphXml([run(slide.subtitle, { sizePt: 17, color: pal.muted })], { spaceAfterPt: 0, linePct: 136 }));
      }
      shapes.push(makeShapeXml(uid(), 'SectionBody', {
        x: cardX + emu(0.56), y: cardY + emu(1.22), w: Math.round(cardW * 0.7), h: cardH - emu(1.6),
        paragraphs: ps, pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
      return shapes;
    }
    // Subtle oversized watermark number on the right
    shapes.push(makeShapeXml(uid(), 'SectionWatermark', {
      x: Math.round(W * 0.58), y: Math.round(H * 0.14), w: Math.round(W * 0.38), h: Math.round(H * 0.65),
      paragraphs: [makeParagraphXml([run(numLabel, { sizePt: 140, bold: true, color: pal.accent, alpha: 14 })], { align: 'r', spaceAfterPt: 0, linePct: 100 })],
      valign: 'ctr', pad: { l: 0, r: 0, t: 0, b: 0 }
    }));
    const pillY = Math.round(H * 0.28);
    addPill(slide.eyebrow || `SECTION ${numLabel}`, marginX, pillY, { fill: pal.accentSoft, color: pal.accent, sizePt: 11.5 });
    const ps = [
      makeParagraphXml([run(slide.title, { sizePt: isPortrait ? 38 : 44, bold: true, color: pal.text })], { spaceAfterPt: 16, linePct: 112 })
    ];
    if (slide.subtitle) {
      ps.push(makeParagraphXml([run(slide.subtitle, { sizePt: 18, color: pal.muted })], { spaceAfterPt: 0, linePct: 132 }));
    }
    shapes.push(makeShapeXml(uid(), 'SectionBody', {
      x: marginX, y: pillY + emu(0.56), w: Math.round(contentW * 0.78), h: Math.round(H * 0.44),
      paragraphs: ps, pad: { l: 0, r: 0, t: 0, b: 0 }
    }));
    return shapes;
  }

  // ---- CLOSING ----
  if (slide.layout === 'closing') {
    addAmbientDecor('hero');
    const mainText = slide.quote || slide.title || 'Thank You';
    if (isCraft) {
      const cardX = Math.round(W * 0.12);
      const cardY = Math.round(H * 0.18);
      const cardW = Math.round(W * 0.76);
      const cardH = Math.round(H * 0.64);
      addStyledCard('ClosingCard', { x: cardX, y: cardY, w: cardW, h: cardH, fill: pal.surface, roundAdj: 12000, shadow: true });
      addWashiTape(cardX + emu(0.32), cardY - emu(0.14), emu(1.55), emu(0.3), { fill: theme.tape, rotDeg: -3.5 });
      addWashiTape(cardX + cardW - emu(1.85), cardY + cardH - emu(0.16), emu(1.45), emu(0.28), { fill: theme.tape2 || theme.tape, rotDeg: -2.8 });
      const ps = [
        makeParagraphXml([run(slide.quote ? `“${mainText}”` : mainText, { sizePt: slide.quote ? 28 : 40, bold: true, italic: Boolean(slide.quote), color: pal.text })], { align: 'ctr', spaceAfterPt: 16, linePct: 126 })
      ];
      if (slide.subtitle) {
        ps.push(makeParagraphXml([run(slide.subtitle, { sizePt: 16.5, color: pal.muted })], { align: 'ctr', spaceAfterPt: 10 }));
      }
      shapes.push(makeShapeXml(uid(), 'ClosingText', {
        x: cardX + emu(0.55), y: cardY + emu(0.55), w: cardW - emu(1.1), h: cardH - emu(1.55),
        paragraphs: ps, valign: 'ctr'
      }));
      if (slide.meta || slide.attribution) {
        const mText = String(slide.meta || slide.attribution);
        const approxW = Math.min(Math.round(cardW * 0.65), Math.max(emu(1.8), Math.round((mText.length * 0.14 + 0.6) * EMU_PER_INCH)));
        addStickerPill(mText, Math.round((W - approxW) / 2), cardY + cardH - emu(0.82), 0, { rotDeg: -1.4, sizePt: 11.5, maxW: Math.round(cardW * 0.72) });
      }
      return shapes;
    }
    shapes.push(makeShapeXml(uid(), 'ClosingAccent', {
      x: Math.round(W * 0.45), y: Math.round(H * 0.24), w: Math.round(W * 0.1), h: emu(0.065),
      geom: 'roundRect', roundAdj: 50000, fill: pal.accent
    }));
    const ps = [
      makeParagraphXml([run(slide.quote ? `“${mainText}”` : mainText, { sizePt: slide.quote ? 30 : 44, bold: true, italic: Boolean(slide.quote), color: pal.text })], { align: 'ctr', spaceAfterPt: 16, linePct: 124 })
    ];
    if (slide.subtitle) {
      ps.push(makeParagraphXml([run(slide.subtitle, { sizePt: 17, color: pal.muted })], { align: 'ctr', spaceAfterPt: 14 }));
    }
    shapes.push(makeShapeXml(uid(), 'ClosingText', {
      x: marginX, y: Math.round(H * 0.29), w: contentW, h: Math.round(H * 0.42),
      paragraphs: ps, valign: 'ctr'
    }));
    if (slide.meta || slide.attribution) {
      const mText = String(slide.meta || slide.attribution);
      const pw = Math.min(Math.round(contentW * 0.6), Math.max(emu(2.2), Math.round((mText.length * 0.14 + 0.6) * EMU_PER_INCH)));
      shapes.push(makeShapeXml(uid(), 'ClosingMetaPill', {
        x: Math.round((W - pw) / 2), y: Math.round(H * 0.72), w: pw, h: emu(0.42),
        geom: 'roundRect', roundAdj: 50000, fill: pal.accentSoft,
        paragraphs: [makeParagraphXml([run(mText, { sizePt: 12.5, bold: true, color: pal.accent })], { align: 'ctr', spaceAfterPt: 0, linePct: 100 })],
        valign: 'ctr', pad: { l: 0.12, r: 0.12, t: 0.02, b: 0.02 }
      }));
    }
    return shapes;
  }

  addAmbientDecor('content');
  const bodyY = addHeader(slide.eyebrow, slide.title, slide.subtitle);
  const bodyH = Math.max(emu(2.0), contentBottom - bodyY);

  // ---- BULLETS (Modern Numbered Insight Strips) ----
  if (slide.layout === 'bullets') {
    const hasSide = Boolean(slide.image || slide.callout);
    if (hasSide && !isPortrait) {
      const leftW = Math.round(contentW * 0.56);
      const rightX = marginX + leftW + Math.round(contentW * 0.035);
      const rightW = contentW - leftW - Math.round(contentW * 0.035);
      addInsightRows(slide.bullets, { x: marginX, y: bodyY, w: leftW, h: bodyH }, { compact: true });
      if (slide.image) {
        placeImage(slide.image, { x: rightX, y: bodyY, w: rightW, h: bodyH }, slide.fit || 'contain', { border: pal.border, shadow: true });
      } else if (slide.callout) {
        const cTitle = typeof slide.callout === 'object' ? String(slide.callout.title || '') : '';
        const cText = typeof slide.callout === 'object' ? String(slide.callout.text || '') : String(slide.callout);
        const cBg = pal.dark ? pal.surface : theme.heroBg;
        const cInk = pal.dark ? pal.text : theme.heroText;
        const cAccent = pal.dark ? pal.accent : theme.heroAccent;
        addStyledCard('CalloutCard', {
          x: rightX, y: bodyY, w: rightW, h: bodyH,
          roundAdj: 10000, fill: cBg, border: pal.dark ? pal.border : null, shadow: true, darkShadow: !isCraft
        });
        if (isCraft) {
          addWashiTape(rightX + emu(0.28), bodyY - emu(0.11), emu(1.2), emu(0.24), { fill: theme.tape2 || theme.tape, rotDeg: 2.1 });
        } else {
          shapes.push(makeShapeXml(uid(), 'CalloutBar', {
            x: rightX + emu(0.28), y: bodyY + emu(0.32), w: emu(0.72), h: emu(0.065),
            geom: 'roundRect', roundAdj: 50000, fill: cAccent
          }));
        }
        const ps = [];
        if (cTitle) ps.push(makeParagraphXml([run(cTitle, { sizePt: 17, bold: true, color: cAccent })], { spaceAfterPt: 12 }));
        ps.push(makeParagraphXml([run(cText, { sizePt: 16.5, color: cInk })], { linePct: 142, spaceAfterPt: 0 }));
        shapes.push(makeShapeXml(uid(), 'CalloutBody', {
          x: rightX + emu(0.28), y: bodyY + emu(0.54), w: rightW - emu(0.56), h: bodyH - emu(0.76),
          paragraphs: ps, valign: 'ctr', pad: { l: 0, r: 0, t: 0, b: 0 }
        }));
      }
    } else if (hasSide && isPortrait) {
      const topH = Math.round(bodyH * 0.54);
      addInsightRows(slide.bullets, { x: marginX, y: bodyY, w: contentW, h: topH }, { compact: true });
      if (slide.image) {
        placeImage(slide.image, { x: marginX, y: bodyY + topH + emu(0.2), w: contentW, h: bodyH - topH - emu(0.2) }, slide.fit || 'contain', { border: pal.border, shadow: true });
      }
    } else {
      addInsightRows(slide.bullets, { x: marginX, y: bodyY, w: contentW, h: bodyH });
    }
  }

  // ---- HERO_STAT (Giant Focal Number + Narrative Right) ----
  else if (slide.layout === 'hero_stat') {
    const stat = normalizeHeroStat(slide);
    const gap = Math.round(contentW * 0.035);
    const leftW = isPortrait ? contentW : Math.round(contentW * 0.43);
    const leftH = isPortrait ? Math.round(bodyH * 0.44) : bodyH;
    const heroBg = pal.dark ? pal.surface : theme.heroBg;
    const heroInk = pal.dark ? pal.text : theme.heroText;
    const heroMuted = pal.dark ? pal.muted : theme.heroMuted;
    const heroAccent = pal.dark ? pal.accent : theme.heroAccent;
    const heroSoft = pal.dark ? pal.accentSoft : theme.heroSoft;

    addStyledCard('HeroStatCard', {
      x: marginX, y: bodyY, w: leftW, h: leftH,
      roundAdj: 10000, fill: heroBg, border: pal.dark ? pal.border : null,
      shadow: true, darkShadow: !isCraft
    });
    if (isCraft) {
      addWashiTape(marginX + emu(0.32), bodyY - emu(0.11), emu(1.35), emu(0.25), { fill: theme.tape2 || theme.tape, rotDeg: -2.5 });
    }
    const statPs = [];
    if (stat.label) statPs.push(makeParagraphXml([run(stat.label.toUpperCase(), { sizePt: 13, bold: true, color: heroMuted })], { spaceAfterPt: 10 }));
    const valPt = stat.value.length > 7 ? 46 : (stat.value.length > 4 ? 58 : 70);
    statPs.push(makeParagraphXml([run(stat.value || '—', { sizePt: valPt, bold: true, color: heroAccent })], { spaceAfterPt: 12, linePct: 104 }));
    if (stat.context) statPs.push(makeParagraphXml([run(stat.context, { sizePt: 14, color: heroInk })], { spaceAfterPt: 0, linePct: 132 }));
    shapes.push(makeShapeXml(uid(), 'HeroStatText', {
      x: marginX + emu(0.32), y: bodyY + emu(0.28), w: leftW - emu(0.64), h: leftH - emu(0.95),
      paragraphs: statPs, valign: 'ctr', pad: { l: 0, r: 0, t: 0, b: 0 }
    }));
    if (stat.delta) {
      addPill(stat.delta, marginX + emu(0.32), bodyY + leftH - emu(0.62), { fill: heroSoft, color: heroAccent, sizePt: 11.5, maxW: leftW - emu(0.64), stickerIdx: 0, rotDeg: -1.4 });
    }

    const rightBox = isPortrait
      ? { x: marginX, y: bodyY + leftH + emu(0.24), w: contentW, h: bodyH - leftH - emu(0.24) }
      : { x: marginX + leftW + gap, y: bodyY, w: contentW - leftW - gap, h: bodyH };
    if (slide.bullets.length) {
      addInsightRows(slide.bullets, rightBox, { compact: true, maxRows: 4 });
    } else if (slide.text) {
      addStyledCard('HeroNarrative', {
        ...rightBox, roundAdj: 10000, fill: pal.surface, border: pal.border, shadow: true,
        paragraphs: [makeParagraphXml([run(String(slide.text), { sizePt: 16, color: pal.text })], { linePct: 142 })],
        valign: 'ctr', pad: { l: 0.28, r: 0.28, t: 0.22, b: 0.22 }
      });
    }
  }

  // ---- BENTO (Apple/Linear Asymmetric Bento Grid) ----
  else if (slide.layout === 'bento') {
    const { hero, items } = normalizeBento(slide);
    const rightItems = items.slice(0, 3);
    const gap = Math.round(contentW * 0.025);
    const leftW = isPortrait ? contentW : Math.round(contentW * 0.46);
    const leftH = isPortrait ? Math.round(bodyH * 0.46) : bodyH;
    const heroBg = hero.accent || (!pal.dark ? theme.heroBg : pal.surface);
    const heroInk = !pal.dark || hero.accent ? theme.heroText : pal.text;
    const heroMuted = !pal.dark || hero.accent ? theme.heroMuted : pal.muted;
    const heroAcc = !pal.dark ? theme.heroAccent : pal.accent;

    addStyledCard('BentoHeroBg', {
      x: marginX, y: bodyY, w: leftW, h: leftH,
      roundAdj: 10000, fill: heroBg, border: pal.dark ? pal.border : null,
      shadow: true, darkShadow: !isCraft
    });
    if (isCraft) {
      addWashiTape(marginX + leftW - emu(1.45), bodyY - emu(0.1), emu(1.15), emu(0.24), { fill: theme.tape, rotDeg: 2.2 });
    }
    let hy = bodyY + emu(0.26);
    if (hero.tag) {
      const ph = addPill(hero.tag, marginX + emu(0.26), hy, { fill: theme.heroSoft, color: heroAcc, sizePt: 10.5, stickerIdx: 0, rotDeg: -1.6 });
      hy += ph + emu(0.18);
    }
    const heroImgH = hero.image ? Math.round(leftH * 0.42) : 0;
    const hPs = [];
    if (hero.value) hPs.push(makeParagraphXml([run(String(hero.value), { sizePt: 40, bold: true, color: heroAcc })], { spaceAfterPt: 8, linePct: 104 }));
    if (hero.title) hPs.push(makeParagraphXml([run(String(hero.title), { sizePt: 22, bold: true, color: heroInk })], { spaceAfterPt: 10, linePct: 118 }));
    if (hero.text) hPs.push(makeParagraphXml([run(String(hero.text), { sizePt: 14, color: heroMuted })], { spaceAfterPt: 0, linePct: 132 }));
    shapes.push(makeShapeXml(uid(), 'BentoHeroBody', {
      x: marginX + emu(0.26), y: hy, w: leftW - emu(0.52), h: Math.max(emu(1), leftH - (hy - bodyY) - heroImgH - emu(0.24)),
      paragraphs: hPs, pad: { l: 0, r: 0, t: 0, b: 0 }
    }));
    if (hero.image) {
      placeImage(hero.image, { x: marginX + emu(0.26), y: bodyY + leftH - heroImgH - emu(0.2), w: leftW - emu(0.52), h: heroImgH }, hero.fit || 'cover', { shadow: false });
    }

    const rightX = isPortrait ? marginX : marginX + leftW + gap;
    const rightY = isPortrait ? bodyY + leftH + gap : bodyY;
    const rightW = isPortrait ? contentW : contentW - leftW - gap;
    const rightH = isPortrait ? bodyH - leftH - gap : bodyH;
    const rCount = rightItems.length;
    if (rCount) {
      const rBoxes = rCount === 3 && !isPortrait
        ? [
            { x: rightX, y: rightY, w: rightW, h: Math.round((rightH - gap) * 0.48) },
            { x: rightX, y: rightY + Math.round((rightH - gap) * 0.48) + gap, w: Math.round((rightW - gap) / 2), h: rightH - Math.round((rightH - gap) * 0.48) - gap },
            { x: rightX + Math.round((rightW - gap) / 2) + gap, y: rightY + Math.round((rightH - gap) * 0.48) + gap, w: rightW - Math.round((rightW - gap) / 2) - gap, h: rightH - Math.round((rightH - gap) * 0.48) - gap }
          ]
        : rightItems.map((_, i) => {
            const rh = Math.round((rightH - gap * (rCount - 1)) / rCount);
            return { x: rightX, y: rightY + i * (rh + gap), w: rightW, h: rh };
          });

      rightItems.forEach((it, i) => {
        const b = rBoxes[i];
        addStyledCard(`BentoCard_${i}`, {
          x: b.x, y: b.y, w: b.w, h: b.h,
          roundAdj: 10000, fill: pal.surface, border: pal.border, borderAlpha: 75,
          shadow: true, darkShadow: pal.dark
        });
        let ty = b.y + emu(0.18);
        if (it.tag && isCraft) {
          const ph = addStickerPill(it.tag, b.x + emu(0.22), ty, i + 1, { rotDeg: i % 2 === 0 ? -1.4 : 1.3, sizePt: 9.5, maxW: b.w - emu(0.44) });
          ty += ph + emu(0.1);
        }
        const ps = [];
        if (it.tag && !isCraft) ps.push(makeParagraphXml([run(String(it.tag).toUpperCase(), { sizePt: 10, bold: true, color: pal.accent })], { spaceAfterPt: 4 }));
        if (it.value) ps.push(makeParagraphXml([run(String(it.value), { sizePt: 26, bold: true, color: pal.accent })], { spaceAfterPt: 4, linePct: 105 }));
        if (it.title) ps.push(makeParagraphXml([run(String(it.title), { sizePt: 15.5, bold: true, color: pal.text })], { spaceAfterPt: 5, linePct: 118 }));
        if (it.text) ps.push(makeParagraphXml([run(String(it.text), { sizePt: 12.5, color: pal.muted })], { spaceAfterPt: 0, linePct: 126 }));
        shapes.push(makeShapeXml(uid(), `BentoText_${i}`, {
          x: b.x + emu(0.22), y: ty, w: b.w - emu(0.44), h: Math.max(emu(0.4), b.y + b.h - ty - emu(0.14)),
          paragraphs: ps, valign: isCraft && it.tag ? 't' : 'ctr', pad: { l: 0, r: 0, t: 0, b: 0 }
        }));
      });
    }
  }

  // ---- TWO_COL ----
  else if (slide.layout === 'two_col') {
    const cols = Array.isArray(slide.columns) && slide.columns.length >= 2
      ? slide.columns.slice(0, 2)
      : [slide.left || {}, slide.right || {}];
    const gap = Math.round(contentW * 0.032);
    const colW = isPortrait ? contentW : Math.round((contentW - gap) / 2);
    const colH = isPortrait ? Math.round((bodyH - gap) / 2) : bodyH;
    cols.forEach((col, i) => {
      const cx = isPortrait ? marginX : marginX + i * (colW + gap);
      const cy = isPortrait ? bodyY + i * (colH + gap) : bodyY;
      if (isCraft) {
        addStyledCard(`ColCard_${i}`, {
          x: cx, y: cy, w: colW, h: colH,
          roundAdj: 12000, fill: pal.surface, shadow: true
        });
        let innerY = cy + emu(0.28);
        const innerX = cx + emu(0.32);
        const innerW = colW - emu(0.64);
        const colTag = col.tag || col.badge || '';
        if (colTag) {
          const ph = addStickerPill(colTag, innerX, innerY, i, { rotDeg: i === 0 ? -1.6 : 1.5, sizePt: 11, maxW: innerW });
          innerY += ph + emu(0.2);
        } else {
          addWashiTape(innerX, innerY, emu(1.05), emu(0.18), { fill: stickerAt(i).bg, rotDeg: i === 0 ? -1.8 : 1.6 });
          innerY += emu(0.32);
        }
        if (col.title) {
          const tLines = Math.min(2, Math.max(1, estimateLines(col.title, innerW, 19)));
          const tH = Math.round(((19 * 1.25 * tLines) / 72 + 0.06) * EMU_PER_INCH);
          shapes.push(makeShapeXml(uid(), `ColTitle_${i}`, {
            x: innerX, y: innerY, w: innerW, h: tH,
            paragraphs: [makeParagraphXml([run(col.title, { sizePt: 19, bold: true, color: pal.text })], { spaceAfterPt: 0, linePct: 118 })],
            pad: { l: 0, r: 0, t: 0, b: 0 }
          }));
          innerY += tH + emu(0.12);
        }
        if (col.text) {
          const pLines = Math.min(2, Math.max(1, estimateLines(col.text, innerW, 13.5)));
          const pH = Math.round(((13.5 * 1.32 * pLines) / 72 + 0.04) * EMU_PER_INCH);
          shapes.push(makeShapeXml(uid(), `ColLead_${i}`, {
            x: innerX, y: innerY, w: innerW, h: pH,
            paragraphs: [makeParagraphXml([run(col.text, { sizePt: 13.5, color: pal.muted })], { spaceAfterPt: 0, linePct: 130 })],
            pad: { l: 0, r: 0, t: 0, b: 0 }
          }));
          innerY += pH + emu(0.12);
        }
        const imgH = col.image ? Math.round(colH * 0.36) : 0;
        const items = normalizeBullets(col.bullets || col.items);
        if (items.length) {
          const availH = Math.max(emu(0.8), cy + colH - imgH - innerY - emu(0.24));
          const rowH = Math.min(emu(0.95), Math.floor(availH / items.length));
          const numW = emu(0.42);
          items.forEach((b, j) => {
            const ry = innerY + j * rowH;
            if (j > 0) {
              shapes.push(makeShapeXml(uid(), `DiaryRule_${i}_${j}`, {
                x: innerX, y: ry - emu(0.03), w: innerW, h: emu(0.012),
                fill: pal.border, fillAlpha: craftStyle === 'zine' ? 35 : 100
              }));
            }
            shapes.push(makeShapeXml(uid(), `DiaryNum_${i}_${j}`, {
              x: innerX, y: ry + emu(0.04), w: numW, h: rowH - emu(0.08),
              paragraphs: [makeParagraphXml([run(String(j + 1).padStart(2, '0'), { sizePt: 12, bold: true, color: pal.accent })], { spaceAfterPt: 0 })],
              pad: { l: 0, r: 0, t: 0.04, b: 0 }
            }));
            const runs = [];
            if (b.lead) runs.push(run(b.text ? `${b.lead}：` : b.lead, { sizePt: 13.5, bold: true, color: pal.text }));
            if (b.text) runs.push(run(b.text, { sizePt: 13.5, color: pal.text }));
            shapes.push(makeShapeXml(uid(), `ColItem_${i}_${j}`, {
              x: innerX + numW, y: ry + emu(0.04), w: innerW - numW, h: rowH - emu(0.08),
              paragraphs: [makeParagraphXml(runs, { spaceAfterPt: 0, linePct: 132 })],
              pad: { l: 0, r: 0, t: 0.02, b: 0 }
            }));
          });
        }
        if (col.image) {
          placeImage(col.image, { x: innerX, y: cy + colH - imgH - emu(0.18), w: innerW, h: imgH }, col.fit || 'contain', { shadow: false });
        }
        return;
      }
      const highlight = i === 1 && !col.muted;
      const accentBar = i === 0 ? pal.muted : pal.accent;
      shapes.push(makeShapeXml(uid(), `ColCard_${i}`, {
        x: cx, y: cy, w: colW, h: colH,
        geom: 'roundRect', roundAdj: 7000,
        fill: highlight ? pal.surface : pal.surfaceAlt,
        border: highlight ? pal.accent : pal.border,
        borderAlpha: highlight ? 55 : 70,
        borderWidthPt: highlight ? 1.25 : 0.75,
        shadow: highlight, darkShadow: pal.dark
      }));
      shapes.push(makeShapeXml(uid(), `ColAccent_${i}`, {
        x: cx + emu(0.22), y: cy + emu(0.18), w: emu(0.65), h: emu(0.06),
        geom: 'roundRect', roundAdj: 50000, fill: accentBar
      }));
      const ps = [];
      if (col.title) ps.push(makeParagraphXml([run(col.title, { sizePt: 18, bold: true, color: pal.text })], { spaceAfterPt: 12 }));
      if (col.text) ps.push(makeParagraphXml([run(col.text, { sizePt: 14, color: pal.muted })], { spaceAfterPt: 10, linePct: 130 }));
      for (const b of normalizeBullets(col.bullets || col.items)) {
        const runs = [];
        if (b.lead) runs.push(run(b.text ? `${b.lead}：` : b.lead, { sizePt: 14, bold: true, color: pal.text }));
        if (b.text) runs.push(run(b.text, { sizePt: 14, color: b.lead ? pal.muted : pal.text }));
        ps.push(makeParagraphXml(runs, { bullet: true, bulletColor: highlight ? pal.accent : pal.muted, spaceAfterPt: 8, linePct: 128 }));
      }
      const imgH = col.image ? Math.round(colH * 0.42) : 0;
      shapes.push(makeShapeXml(uid(), `ColBody_${i}`, {
        x: cx + emu(0.24), y: cy + emu(0.36), w: colW - emu(0.48), h: colH - imgH - emu(0.48),
        paragraphs: ps, valign: imgH ? 't' : 'ctr', pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
      if (col.image) {
        placeImage(col.image, { x: cx + emu(0.22), y: cy + colH - imgH - emu(0.16), w: colW - emu(0.44), h: imgH }, col.fit || 'contain', { shadow: false });
      }
    });
  }

  // ---- METRICS ----
  else if (slide.layout === 'metrics') {
    const metrics = (Array.isArray(slide.metrics) ? slide.metrics : []).slice(0, 4);
    const hasBottom = slide.bullets.length > 0;
    const cardH = Math.round(bodyH * (hasBottom ? 0.5 : 0.66));
    const count = Math.max(1, metrics.length);
    const gap = Math.round(contentW * 0.024);
    const cols = isPortrait ? Math.min(2, count) : count;
    const rows = Math.ceil(count / cols);
    const cw = Math.round((contentW - gap * (cols - 1)) / cols);
    const ch = Math.round((cardH - gap * (rows - 1)) / rows);
    const startY = hasBottom ? bodyY : bodyY + Math.round((bodyH - cardH) * 0.3);

    metrics.forEach((m, i) => {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const x = marginX + c * (cw + gap);
      const y = startY + r * (ch + gap);
      addStyledCard(`MetricBg_${i}`, {
        x, y, w: cw, h: ch,
        roundAdj: 10000, fill: pal.surface, border: pal.border, borderAlpha: 70,
        shadow: true, darkShadow: pal.dark
      });
      if (isCraft) {
        addWashiTape(x + emu(0.22), y + emu(0.16), emu(0.68), emu(0.14), { fill: stickerAt(i).bg, rotDeg: i % 2 === 0 ? -2.0 : 1.8 });
      } else {
        shapes.push(makeShapeXml(uid(), `MetricTop_${i}`, {
          x: x + emu(0.22), y: y + emu(0.18), w: emu(0.42), h: emu(0.055),
          geom: 'roundRect', roundAdj: 50000, fill: i === 0 ? pal.accent : pal.accent2
        }));
      }
      const ps = [
        makeParagraphXml([run(String(m.label || ''), { sizePt: 12.5, bold: true, color: pal.muted })], { spaceAfterPt: 8 }),
        makeParagraphXml([run(String(m.value ?? ''), { sizePt: count > 3 ? 32 : 38, bold: true, color: pal.text })], { spaceAfterPt: 8, linePct: 104 })
      ];
      if (m.delta || m.note) {
        ps.push(makeParagraphXml([run(String(m.delta || m.note), { sizePt: 12, bold: true, color: pal.accent })], { spaceAfterPt: 0, linePct: 120 }));
      }
      shapes.push(makeShapeXml(uid(), `MetricText_${i}`, {
        x: x + emu(0.22), y: y + emu(0.32), w: cw - emu(0.44), h: ch - emu(0.44),
        paragraphs: ps, valign: 'ctr', pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
    });
    if (hasBottom) {
      addInsightRows(slide.bullets, { x: marginX, y: startY + cardH + emu(0.24), w: contentW, h: bodyH - cardH - emu(0.24) }, { compact: true, maxRows: 3 });
    }
  }

  // ---- TABLE ----
  else if (slide.layout === 'table') {
    const tbl = slide.table && typeof slide.table === 'object' ? slide.table : { headers: slide.headers, rows: slide.rows };
    const noteH = slide.note ? emu(0.42) : 0;
    shapes.push(makeTableXml(uid(), 'DataTable', {
      x: marginX, y: bodyY, w: contentW, h: bodyH - noteH,
      headers: tbl.headers || [], rows: tbl.rows || [], pal, theme
    }));
    if (slide.note) {
      shapes.push(makeShapeXml(uid(), 'TableNote', {
        x: marginX, y: contentBottom - noteH + emu(0.06), w: contentW, h: noteH,
        paragraphs: [makeParagraphXml([run(String(slide.note), { sizePt: 11.5, color: pal.muted })], { spaceAfterPt: 0 })],
        pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
    }
  }

  // ---- CARDS ----
  else if (slide.layout === 'cards') {
    const cards = (Array.isArray(slide.cards) ? slide.cards : []).slice(0, 6);
    const count = Math.max(1, cards.length);
    const cols = isPortrait ? (count <= 2 ? 1 : 2) : (count <= 3 ? count : (count === 4 ? 2 : 3));
    const rows = Math.ceil(count / cols);
    const gap = Math.round(contentW * 0.024);
    const cw = Math.round((contentW - gap * (cols - 1)) / cols);
    const ch = Math.round((bodyH - gap * (rows - 1)) / rows);

    cards.forEach((card, i) => {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const x = marginX + c * (cw + gap);
      const y = bodyY + r * (ch + gap);
      addStyledCard(`CardBg_${i}`, {
        x, y, w: cw, h: ch,
        roundAdj: 10000, fill: pal.surface, border: pal.border, borderAlpha: 70,
        shadow: true, darkShadow: pal.dark
      });
      let innerY = y + emu(0.16);
      const innerX = x + emu(0.18);
      const innerW = cw - emu(0.36);
      if (card.image) {
        const imgH = Math.round(ch * 0.52);
        placeImage(card.image, { x: innerX, y: innerY, w: innerW, h: imgH }, card.fit || 'cover', { shadow: false });
        innerY += imgH + emu(0.1);
      }
      if (card.tag) {
        const ph = addPill(card.tag, innerX, innerY, { sizePt: 9.5, maxW: innerW, stickerIdx: i, rotDeg: i % 2 === 0 ? -1.5 : 1.4 });
        innerY += ph + emu(0.08);
      }
      const ps = [];
      if (card.title) ps.push(makeParagraphXml([run(String(card.title), { sizePt: rows > 1 ? 14.5 : 17, bold: true, color: pal.text })], { spaceAfterPt: 5 }));
      if (card.text) ps.push(makeParagraphXml([run(String(card.text), { sizePt: rows > 1 ? 12 : 13.5, color: pal.muted })], { spaceAfterPt: 4, linePct: 124 }));
      for (const b of normalizeBullets(card.items || card.bullets)) {
        const label = b.lead && b.text ? `${b.lead}：${b.text}` : (b.lead || b.text);
        ps.push(makeParagraphXml([run(label, { sizePt: 12, color: pal.muted })], { bullet: true, bulletColor: pal.accent, spaceAfterPt: 3, linePct: 120 }));
      }
      shapes.push(makeShapeXml(uid(), `CardText_${i}`, {
        x: innerX, y: innerY, w: innerW, h: Math.max(emu(0.4), y + ch - innerY - emu(0.1)),
        paragraphs: ps, pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
    });
  }

  // ---- IMAGE ----
  else if (slide.layout === 'image') {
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
      addStyledCard(`ImgFrame_${i}`, {
        x, y, w: cw, h: ch - capH,
        roundAdj: 8000, fill: pal.surface, border: pal.border, borderAlpha: 70,
        shadow: true, darkShadow: pal.dark
      });
      placeImage(obj.src, { x: x + emu(0.08), y: y + emu(0.08), w: cw - emu(0.16), h: ch - capH - emu(0.16) }, obj.fit || slide.fit || 'contain', { shadow: false });
      if (obj.caption) {
        shapes.push(makeShapeXml(uid(), `Caption_${i}`, {
          x, y: y + ch - capH + emu(0.05), w: cw, h: capH,
          paragraphs: [makeParagraphXml([run(String(obj.caption), { sizePt: 12, color: pal.muted })], { align: 'ctr', spaceAfterPt: 0 })],
          pad: { l: 0.02, r: 0.02, t: 0.02, b: 0 }
        }));
      }
    });
  }

  // ---- TIMELINE ----
  else if (slide.layout === 'timeline') {
    const steps = (Array.isArray(slide.steps) ? slide.steps : []).slice(0, 6);
    const count = Math.max(1, steps.length);
    if (isPortrait) {
      const rowH = Math.round(bodyH / count);
      steps.forEach((st, i) => {
        const y = bodyY + i * rowH;
        shapes.push(makeShapeXml(uid(), `StepDot_${i}`, {
          x: marginX, y: y + emu(0.14), w: emu(0.46), h: emu(0.46),
          geom: 'ellipse', fill: pal.accent,
          paragraphs: [makeParagraphXml([run(String(i + 1), { sizePt: 13, bold: true, color: pal.onAccent })], { align: 'ctr', spaceAfterPt: 0 })],
          valign: 'ctr', pad: { l: 0, r: 0, t: 0, b: 0 }
        }));
        const ps = [
          makeParagraphXml([run([st.time, st.title].filter(Boolean).join(' · '), { sizePt: 15, bold: true, color: pal.text })], { spaceAfterPt: 4 }),
          ...(st.desc ? [makeParagraphXml([run(String(st.desc), { sizePt: 12.5, color: pal.muted })], { spaceAfterPt: 0, linePct: 122 })] : [])
        ];
        addStyledCard(`StepBody_${i}`, {
          x: marginX + emu(0.64), y, w: contentW - emu(0.64), h: rowH - emu(0.14),
          roundAdj: 10000, fill: pal.surface, border: pal.border, borderAlpha: 70,
          shadow: true, darkShadow: pal.dark, paragraphs: ps, pad: { l: 0.18, r: 0.18, t: 0.12, b: 0.12 }
        });
      });
    } else {
      const lineY = bodyY + Math.round(bodyH * 0.24);
      shapes.push(makeShapeXml(uid(), 'TimelineRail', {
        x: marginX + emu(0.4), y: lineY, w: contentW - emu(0.8), h: emu(0.055),
        geom: 'roundRect', roundAdj: 50000, fill: pal.border
      }));
      const gap = Math.round(contentW * 0.022);
      const cw = Math.round((contentW - gap * (count - 1)) / count);
      steps.forEach((st, i) => {
        const x = marginX + i * (cw + gap);
        const cx = x + Math.round(cw * 0.5);
        shapes.push(makeShapeXml(uid(), `StepRing_${i}`, {
          x: cx - emu(0.3), y: lineY - emu(0.27), w: emu(0.6), h: emu(0.6),
          geom: 'ellipse', fill: isCraft ? stickerAt(i).bg : pal.accentSoft
        }));
        shapes.push(makeShapeXml(uid(), `StepBadge_${i}`, {
          x: cx - emu(0.22), y: lineY - emu(0.19), w: emu(0.44), h: emu(0.44),
          geom: 'ellipse', fill: pal.accent,
          paragraphs: [makeParagraphXml([run(String(i + 1), { sizePt: 13.5, bold: true, color: pal.onAccent })], { align: 'ctr', spaceAfterPt: 0 })],
          valign: 'ctr', pad: { l: 0, r: 0, t: 0, b: 0 }
        }));
        if (st.time) {
          addPill(st.time, cx - Math.round(Math.min(cw * 0.72, emu(1.4)) / 2), bodyY + emu(0.12), { sizePt: 10.5, maxW: Math.round(cw * 0.85), stickerIdx: i, rotDeg: i % 2 === 0 ? -1.8 : 1.6 });
        }
        const ps = [];
        if (st.title) ps.push(makeParagraphXml([run(String(st.title), { sizePt: count > 4 ? 13.5 : 15.5, bold: true, color: pal.text })], { align: 'ctr', spaceAfterPt: 8 }));
        if (st.desc) ps.push(makeParagraphXml([run(String(st.desc), { sizePt: count > 4 ? 11.5 : 12.5, color: pal.muted })], { align: 'ctr', spaceAfterPt: 0, linePct: 126 }));
        addStyledCard(`StepCard_${i}`, {
          x, y: lineY + emu(0.48), w: cw, h: Math.min(emu(2.5), Math.max(emu(1.6), bodyY + bodyH - (lineY + emu(0.48)))),
          roundAdj: 10000, fill: pal.surface, border: pal.border, borderAlpha: 70,
          shadow: true, darkShadow: pal.dark, paragraphs: ps, valign: 'ctr', pad: { l: 0.16, r: 0.16, t: 0.18, b: 0.16 }
        });
      });
    }
  }

  // ---- BARS ----
  else if (slide.layout === 'bars') {
    const bars = (Array.isArray(slide.bars) ? slide.bars : []).slice(0, 8);
    const maxVal = Math.max(1, ...bars.map(b => Number(b.max) || Number(b.value) || 0));
    const hasBottom = slide.bullets.length > 0;
    const chartH = Math.round(bodyH * (hasBottom ? 0.62 : 0.94));
    addStyledCard('ChartCard', {
      x: marginX, y: bodyY, w: contentW, h: chartH,
      roundAdj: 10000, fill: pal.surface, border: pal.border, borderAlpha: 70,
      shadow: true, darkShadow: pal.dark
    });
    const innerX = marginX + emu(0.28);
    const innerW = contentW - emu(0.56);
    const innerY = bodyY + emu(0.22);
    const innerH = chartH - emu(0.44);
    const rowH = Math.min(emu(0.76), Math.floor(innerH / Math.max(1, bars.length)));
    const labelW = Math.round(innerW * 0.25);
    const valW = Math.round(innerW * 0.14);
    const trackX = innerX + labelW + emu(0.16);
    const trackW = innerW - labelW - valW - emu(0.32);
    const barH = Math.min(emu(0.3), Math.round(rowH * 0.48));
    const offsetY = innerY + Math.max(0, Math.round((innerH - rowH * bars.length) / 2));

    bars.forEach((b, i) => {
      const y = offsetY + i * rowH;
      const barY = y + Math.round((rowH - barH) / 2);
      const ratio = Math.max(0.04, Math.min(1, (Number(b.value) || 0) / maxVal));
      shapes.push(makeShapeXml(uid(), `BarLabel_${i}`, {
        x: innerX, y, w: labelW, h: rowH,
        paragraphs: [makeParagraphXml([run(String(b.label || ''), { sizePt: 13.5, bold: true, color: pal.text })], { align: 'r', spaceAfterPt: 0 })],
        valign: 'ctr', pad: { l: 0, r: 0.06, t: 0, b: 0 }
      }));
      shapes.push(makeShapeXml(uid(), `BarTrack_${i}`, {
        x: trackX, y: barY, w: trackW, h: barH, geom: 'roundRect', roundAdj: 50000, fill: pal.surfaceAlt
      }));
      shapes.push(makeShapeXml(uid(), `BarFill_${i}`, {
        x: trackX, y: barY, w: Math.max(emu(0.18), Math.round(trackW * ratio)), h: barH,
        geom: 'roundRect', roundAdj: 50000, fill: i === 0 ? pal.accent : pal.accent2
      }));
      shapes.push(makeShapeXml(uid(), `BarVal_${i}`, {
        x: trackX + trackW + emu(0.14), y, w: valW, h: rowH,
        paragraphs: [makeParagraphXml([run(String(b.display ?? b.value ?? ''), { sizePt: 13.5, bold: true, color: i === 0 ? pal.accent : pal.text })], { align: 'l', spaceAfterPt: 0 })],
        valign: 'ctr', pad: { l: 0, r: 0, t: 0, b: 0 }
      }));
    });
    if (hasBottom) {
      addInsightRows(slide.bullets, { x: marginX, y: bodyY + chartH + emu(0.2), w: contentW, h: bodyH - chartH - emu(0.2) }, { compact: true, maxRows: 2 });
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
    const pal = paletteForSlide(slide, deck.theme);
    const bgHex = cleanHex(pal.bg);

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
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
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
  for (const [tag] of xml.matchAll(/<Relationship\b[^>]*>/g)) {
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
    if (rows.length) tables.push({ headers: rows[0], rows: rows.slice(1) });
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

    const tables = extractTablesFromXml(xml);
    const xmlWithoutTables = xml.replace(/<a:tbl\b[^>]*>[\s\S]*?<\/a:tbl>/g, '');
    const paragraphs = [];
    for (const sp of xmlWithoutTables.matchAll(/<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/g)) {
      const name = /\bname="([^"]*)"/.exec(sp[1])?.[1] || '';
      if (/^(FooterText|SlideNumber|SectionWatermark|InsightNum_\d+|StepBadge_\d+|StepDot_\d+|BadgePill|WashiTape|CardShadow|StickerPill|DiaryKicker|DiaryNum_\d+_\d+|DiaryRule_\d+_\d+|DiaryFooterRule)$/i.test(name)) continue;
      for (const p of extractParagraphsFromXml(sp[1])) paragraphs.push(p);
    }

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

  return { title, aspect, theme: opts.theme || 'cinema', slides };
}

// ---------- Studio-Grade HTML Slide & Interactive Deck Renderer ----------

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
      --font: "${theme.font}", "${theme.eastAsianFont}", "Microsoft YaHei", "Noto Sans SC", system-ui, -apple-system, sans-serif;
      --hero-bg: ${theme.heroBg};
      --hero-surface: ${theme.heroSurface};
      --hero-border: ${theme.heroBorder};
      --hero-text: ${theme.heroText};
      --hero-muted: ${theme.heroMuted};
      --hero-accent: ${theme.heroAccent};
      --hero-soft: ${theme.heroSoft};
      --offset-shadow: ${theme.offsetShadow || '#DDD5EA'};
      --tape: ${theme.tape || '#FEF08A'};
      --tape2: ${theme.tape2 || '#FBCFE8'};
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    .slide {
      width: ${pxW}px; height: ${pxH}px; background: var(--bg); color: var(--text);
      font-family: var(--font); position: relative; overflow: hidden;
      display: flex; flex-direction: column; padding: ${Math.round(pxH * 0.068)}px ${Math.round(pxW * 0.062)}px ${Math.round(pxH * 0.082)}px;
    }
    .glow-1 { position: absolute; right: -${Math.round(pxW * 0.14)}px; top: -${Math.round(pxH * 0.22)}px; width: ${Math.round(pxW * 0.44)}px; height: ${Math.round(pxW * 0.44)}px; border-radius: 50%; background: radial-gradient(circle, var(--accent) 0%, transparent 68%); opacity: 0.22; pointer-events: none; }
    .glow-2 { position: absolute; left: -${Math.round(pxW * 0.12)}px; bottom: -${Math.round(pxH * 0.22)}px; width: ${Math.round(pxW * 0.34)}px; height: ${Math.round(pxW * 0.34)}px; border-radius: 50%; background: radial-gradient(circle, var(--accent2) 0%, transparent 70%); opacity: 0.16; pointer-events: none; }
    .pill { display: inline-flex; align-items: center; align-self: flex-start; padding: ${Math.round(pxH * 0.008)}px ${Math.round(pxW * 0.013)}px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); font-size: ${Math.round(pxH * 0.0175)}px; font-weight: 700; letter-spacing: 0.09em; text-transform: uppercase; margin-bottom: ${Math.round(pxH * 0.016)}px; }
    .h1 { font-size: ${Math.round(pxH * 0.049)}px; font-weight: 800; line-height: 1.15; letter-spacing: -0.025em; }
    .sub { color: var(--muted); font-size: ${Math.round(pxH * 0.024)}px; line-height: 1.4; margin-top: ${Math.round(pxH * 0.01)}px; }
    .header { margin-bottom: ${Math.round(pxH * 0.028)}px; position: relative; z-index: 2; }
    .body { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: ${Math.round(pxH * 0.022)}px; position: relative; z-index: 2; }
    .footer {
      position: absolute; left: ${Math.round(pxW * 0.062)}px; right: ${Math.round(pxW * 0.062)}px; bottom: ${Math.round(pxH * 0.02)}px;
      display: flex; justify-content: space-between; font-size: ${Math.round(pxH * 0.016)}px; color: var(--muted); z-index: 2;
    }
    .progress-track { position: absolute; left: 0; right: 0; bottom: 0; height: 6px; background: var(--border); opacity: 0.55; }
    .progress-fill { position: absolute; left: 0; bottom: 0; height: 6px; background: var(--accent); }
    .card-elev { background: var(--surface); border: 1px solid var(--border); border-radius: 20px; box-shadow: 0 12px 32px rgba(15,23,42,0.08); }
    .slide.is-dark .card-elev { box-shadow: 0 16px 40px rgba(0,0,0,0.34); }
    .cover { justify-content: center; }
    .cover-top { position: absolute; left: 0; right: 0; top: 0; height: 10px; background: linear-gradient(90deg, var(--accent), var(--accent2)); }
    .cover-grid { display: grid; grid-template-columns: 1.28fr 1fr; gap: ${Math.round(pxW * 0.04)}px; align-items: center; height: 100%; position: relative; z-index: 2; }
    .cover-title { font-size: ${Math.round(pxH * 0.078)}px; font-weight: 800; line-height: 1.1; letter-spacing: -0.03em; }
    .cover-sub { font-size: ${Math.round(pxH * 0.031)}px; color: var(--muted); line-height: 1.42; margin-top: ${Math.round(pxH * 0.024)}px; }
    .cover-bar { width: ${Math.round(pxW * 0.08)}px; height: 7px; border-radius: 999px; background: var(--accent); margin-top: ${Math.round(pxH * 0.036)}px; }
    .cover-meta { position: absolute; left: ${Math.round(pxW * 0.062)}px; bottom: ${Math.round(pxH * 0.055)}px; font-size: ${Math.round(pxH * 0.021)}px; color: var(--muted); z-index: 2; }
    .cover-img { width: 100%; height: ${Math.round(pxH * 0.72)}px; object-fit: cover; border-radius: 22px; border: 1px solid var(--border); box-shadow: 0 24px 60px rgba(0,0,0,0.35); }
    .section-watermark { position: absolute; right: ${Math.round(pxW * 0.05)}px; top: 50%; transform: translateY(-50%); font-size: ${Math.round(pxH * 0.34)}px; font-weight: 900; color: var(--accent); opacity: 0.12; line-height: 1; pointer-events: none; }
    .insights { display: flex; flex-direction: column; gap: ${Math.round(pxH * 0.018)}px; justify-content: center; flex: 1; }
    .insight-row { display: flex; align-items: center; gap: ${Math.round(pxW * 0.016)}px; padding: ${Math.round(pxH * 0.022)}px ${Math.round(pxW * 0.018)}px; }
    .insight-num { width: ${Math.round(pxH * 0.05)}px; height: ${Math.round(pxH * 0.05)}px; border-radius: 12px; background: var(--accent-soft); color: var(--accent); font-weight: 800; font-size: ${Math.round(pxH * 0.02)}px; display: flex; align-items: center; justify-content: center; flex: 0 0 auto; }
    .insight-lead { font-size: ${Math.round(pxH * 0.026)}px; font-weight: 700; color: var(--text); line-height: 1.25; }
    .insight-text { font-size: ${Math.round(pxH * 0.022)}px; color: var(--muted); line-height: 1.4; margin-top: 4px; }
    .split { display: grid; grid-template-columns: 1.25fr 1fr; gap: ${Math.round(pxW * 0.032)}px; flex: 1; min-height: 0; align-items: stretch; }
    .callout-dark { background: var(--hero-bg); color: var(--hero-text); border-radius: 22px; padding: ${Math.round(pxH * 0.045)}px; display: flex; flex-direction: column; justify-content: center; gap: 18px; box-shadow: 0 18px 44px rgba(15,23,42,0.18); }
    .callout-bar { width: 64px; height: 7px; border-radius: 999px; background: var(--hero-accent); }
    .callout-title { color: var(--hero-accent); font-weight: 800; font-size: ${Math.round(pxH * 0.028)}px; }
    .callout-text { font-size: ${Math.round(pxH * 0.026)}px; line-height: 1.5; }
    .hero-stat-grid { display: grid; grid-template-columns: 0.92fr 1.15fr; gap: ${Math.round(pxW * 0.032)}px; flex: 1; min-height: 0; }
    .hero-stat-card { background: var(--hero-bg); color: var(--hero-text); border-radius: 24px; padding: ${Math.round(pxH * 0.048)}px; display: flex; flex-direction: column; justify-content: center; gap: 16px; box-shadow: 0 20px 50px rgba(15,23,42,0.22); }
    .hero-stat-label { font-size: ${Math.round(pxH * 0.021)}px; font-weight: 700; color: var(--hero-muted); letter-spacing: 0.08em; text-transform: uppercase; }
    .hero-stat-val { font-size: ${Math.round(pxH * 0.115)}px; font-weight: 900; color: var(--hero-accent); line-height: 1.02; letter-spacing: -0.03em; }
    .hero-stat-ctx { font-size: ${Math.round(pxH * 0.024)}px; line-height: 1.45; color: var(--hero-text); }
    .bento-grid { display: grid; grid-template-columns: 0.92fr 1.08fr; gap: ${Math.round(pxW * 0.024)}px; flex: 1; min-height: 0; }
    .bento-hero { background: var(--hero-bg); color: var(--hero-text); border-radius: 24px; padding: ${Math.round(pxH * 0.038)}px; display: flex; flex-direction: column; gap: 14px; box-shadow: 0 20px 50px rgba(15,23,42,0.2); overflow: hidden; }
    .bento-hero .bento-val { font-size: ${Math.round(pxH * 0.072)}px; font-weight: 900; color: var(--hero-accent); line-height: 1.05; }
    .bento-hero .bento-title { font-size: ${Math.round(pxH * 0.036)}px; font-weight: 800; line-height: 1.2; }
    .bento-hero .bento-text { font-size: ${Math.round(pxH * 0.023)}px; color: var(--hero-muted); line-height: 1.45; }
    .bento-hero img { width: 100%; height: 42%; object-fit: cover; border-radius: 14px; margin-top: auto; }
    .bento-right { display: grid; gap: ${Math.round(pxW * 0.02)}px; min-height: 0; }
    .bento-right.three { grid-template-columns: 1fr 1fr; grid-template-rows: 0.96fr 1.04fr; }
    .bento-right.three > :first-child { grid-column: 1 / span 2; }
    .bento-card { padding: ${Math.round(pxH * 0.028)}px ${Math.round(pxW * 0.02)}px; display: flex; flex-direction: column; justify-content: center; gap: 8px; }
    .bento-card .bento-val { font-size: ${Math.round(pxH * 0.046)}px; font-weight: 800; color: var(--accent); line-height: 1.08; }
    .bento-card .bento-title { font-size: ${Math.round(pxH * 0.026)}px; font-weight: 700; }
    .bento-card .bento-text { font-size: ${Math.round(pxH * 0.02)}px; color: var(--muted); line-height: 1.4; }
    .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: ${Math.round(pxW * 0.028)}px; flex: 1; min-height: 0; align-items: stretch; }
    .panel { background: var(--surface-alt); border: 1px solid var(--border); border-radius: 22px; padding: ${Math.round(pxH * 0.044)}px ${Math.round(pxW * 0.028)}px; display: flex; flex-direction: column; justify-content: center; gap: ${Math.round(pxH * 0.022)}px; overflow: hidden; }
    .panel.hi { background: var(--surface); border-color: var(--accent); box-shadow: 0 14px 36px rgba(15,23,42,0.09); }
    .panel-bar { width: 56px; height: 6px; border-radius: 999px; background: var(--muted); }
    .panel.hi .panel-bar { background: var(--accent); }
    .panel h3 { font-size: ${Math.round(pxH * 0.035)}px; font-weight: 800; margin-bottom: 4px; }
    .panel p { color: var(--muted); font-size: ${Math.round(pxH * 0.025)}px; line-height: 1.48; }
    .plain-list { list-style: none; display: flex; flex-direction: column; gap: ${Math.round(pxH * 0.024)}px; font-size: ${Math.round(pxH * 0.025)}px; line-height: 1.5; }
    .plain-list li { display: flex; gap: 14px; align-items: flex-start; padding-top: ${Math.round(pxH * 0.014)}px; border-top: 1px solid var(--border); }
    .plain-list li:first-child { padding-top: 0; border-top: none; }
    .plain-list li::before { content: ""; width: 9px; height: 9px; border-radius: 50%; background: var(--accent); margin-top: 0.52em; flex: 0 0 auto; }
    .metrics { display: grid; gap: ${Math.round(pxW * 0.022)}px; }
    .metric-card { padding: ${Math.round(pxH * 0.034)}px ${Math.round(pxW * 0.02)}px; display: flex; flex-direction: column; justify-content: center; gap: 10px; }
    .metric-bar { width: 38px; height: 5px; border-radius: 999px; background: var(--accent); }
    .metric-bar.alt { background: var(--accent2); }
    .metric-label { font-size: ${Math.round(pxH * 0.021)}px; font-weight: 700; color: var(--muted); }
    .metric-val { font-size: ${Math.round(pxH * 0.064)}px; font-weight: 800; color: var(--text); line-height: 1.04; letter-spacing: -0.02em; }
    .metric-note { font-size: ${Math.round(pxH * 0.019)}px; font-weight: 700; color: var(--accent); }
    table.tbl { width: 100%; border-collapse: separate; border-spacing: 0; font-size: ${Math.round(pxH * 0.0245)}px; background: var(--surface); border-radius: 18px; overflow: hidden; box-shadow: 0 12px 32px rgba(15,23,42,0.07); }
    table.tbl th { background: var(--accent); color: var(--on-accent); text-align: left; padding: ${Math.round(pxH * 0.025)}px ${Math.round(pxW * 0.018)}px; font-weight: 700; }
    table.tbl td { padding: ${Math.round(pxH * 0.025)}px ${Math.round(pxW * 0.018)}px; border-bottom: 1px solid var(--border); color: var(--muted); }
    table.tbl td:first-child { font-weight: 700; color: var(--text); }
    table.tbl tr:nth-child(even) td { background: var(--surface-alt); }
    table.tbl tr:last-child td { border-bottom: none; }
    .cards-grid { display: grid; gap: ${Math.round(pxW * 0.022)}px; flex: 1; min-height: 0; }
    .card { padding: ${Math.round(pxH * 0.024)}px; display: flex; flex-direction: column; gap: 10px; overflow: hidden; }
    .card img { width: 100%; height: 52%; object-fit: cover; border-radius: 12px; }
    .card-title { font-size: ${Math.round(pxH * 0.026)}px; font-weight: 800; }
    .card-text { font-size: ${Math.round(pxH * 0.02)}px; color: var(--muted); line-height: 1.42; white-space: pre-line; }
    .gallery { display: grid; gap: ${Math.round(pxW * 0.022)}px; flex: 1; min-height: 0; }
    .figure { display: flex; flex-direction: column; gap: 12px; min-height: 0; }
    .figure-frame { flex: 1; min-height: 0; padding: 12px; display: flex; }
    .figure-frame img { width: 100%; height: 100%; object-fit: contain; border-radius: 12px; }
    .figure figcaption { text-align: center; color: var(--muted); font-size: ${Math.round(pxH * 0.02)}px; }
    .timeline { display: grid; gap: ${Math.round(pxW * 0.022)}px; flex: 1; align-content: center; position: relative; }
    .timeline::before { content: ""; position: absolute; left: 8%; right: 8%; top: calc(50% - ${Math.round(pxH * 0.115)}px); height: 5px; border-radius: 999px; background: var(--border); z-index: 0; }
    .step { display: flex; flex-direction: column; align-items: center; gap: 18px; text-align: center; position: relative; z-index: 1; }
    .step-ring { width: ${Math.round(pxH * 0.076)}px; height: ${Math.round(pxH * 0.076)}px; border-radius: 50%; background: var(--accent-soft); display: flex; align-items: center; justify-content: center; box-shadow: 0 0 0 6px var(--bg); }
    .step-dot { width: ${Math.round(pxH * 0.054)}px; height: ${Math.round(pxH * 0.054)}px; border-radius: 50%; background: var(--accent); color: var(--on-accent); display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: ${Math.round(pxH * 0.023)}px; }
    .step-card { width: 100%; min-height: ${Math.round(pxH * 0.28)}px; padding: ${Math.round(pxH * 0.032)}px ${Math.round(pxW * 0.016)}px; display: flex; flex-direction: column; justify-content: center; gap: 12px; }
    .step-title { font-size: ${Math.round(pxH * 0.028)}px; font-weight: 800; }
    .step-desc { font-size: ${Math.round(pxH * 0.022)}px; color: var(--muted); line-height: 1.48; }
    .bars-card { padding: ${Math.round(pxH * 0.032)}px ${Math.round(pxW * 0.028)}px; display: flex; flex-direction: column; gap: ${Math.round(pxH * 0.022)}px; justify-content: center; flex: 1; }
    .bar-row { display: grid; grid-template-columns: 24% 1fr 14%; gap: 22px; align-items: center; }
    .bar-label { text-align: right; font-weight: 700; font-size: ${Math.round(pxH * 0.023)}px; }
    .bar-track { height: ${Math.round(pxH * 0.036)}px; background: var(--surface-alt); border-radius: 999px; overflow: hidden; }
    .bar-fill { height: 100%; border-radius: 999px; background: var(--accent); }
    .bar-fill.alt { background: var(--accent2); }
    .bar-val { font-weight: 800; color: var(--accent); font-size: ${Math.round(pxH * 0.023)}px; }
    .closing { justify-content: center; align-items: center; text-align: center; gap: 24px; }
    .closing-bar { width: ${Math.round(pxW * 0.08)}px; height: 8px; border-radius: 999px; background: var(--accent); position: relative; z-index: 2; }
    .closing-main { font-size: ${Math.round(pxH * 0.072)}px; font-weight: 800; line-height: 1.18; max-width: 80%; position: relative; z-index: 2; }
    .closing-quote { font-size: ${Math.round(pxH * 0.048)}px; font-weight: 700; font-style: italic; line-height: 1.38; max-width: 82%; position: relative; z-index: 2; }

    /* Non-corporate Scrapbook / Work-Diary & Pop-Zine visual system */
    .diary-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: ${Math.round(pxH * 0.02)}px; }
    .washi-tape { display: inline-block; width: ${Math.round(pxW * 0.135)}px; height: ${Math.round(pxH * 0.032)}px; background: var(--tape); border-radius: 5px; transform: rotate(-2.2deg); opacity: 0.94; flex: 0 0 auto; }
    .washi-tape.sm { width: ${Math.round(pxW * 0.072)}px; height: ${Math.round(pxH * 0.019)}px; border-radius: 4px; }
    .washi-tape.corner-tl { position: absolute; left: ${Math.round(pxW * 0.028)}px; top: -${Math.round(pxH * 0.016)}px; width: ${Math.round(pxW * 0.125)}px; height: ${Math.round(pxH * 0.034)}px; transform: rotate(-2.6deg); z-index: 4; }
    .washi-tape.corner-tr { position: absolute; right: ${Math.round(pxW * 0.03)}px; top: -${Math.round(pxH * 0.014)}px; width: ${Math.round(pxW * 0.095)}px; height: ${Math.round(pxH * 0.028)}px; transform: rotate(2.4deg); z-index: 4; }
    .washi-tape.corner-br { position: absolute; right: ${Math.round(pxW * 0.032)}px; bottom: -${Math.round(pxH * 0.015)}px; width: ${Math.round(pxW * 0.105)}px; height: ${Math.round(pxH * 0.03)}px; background: var(--tape2); transform: rotate(-3.2deg); z-index: 4; }
    .diary-kicker { font-size: ${Math.round(pxH * 0.0175)}px; font-weight: 800; color: var(--muted); letter-spacing: 0.09em; text-transform: uppercase; }
    .sticker-pill { display: inline-flex; align-items: center; align-self: flex-start; padding: ${Math.round(pxH * 0.01)}px ${Math.round(pxW * 0.017)}px; border-radius: 10px; font-size: ${Math.round(pxH * 0.02)}px; font-weight: 800; letter-spacing: 0.02em; transform: rotate(-1.6deg); }
    .sticker-pill.tilt-r { transform: rotate(1.4deg); }
    .diary-list { list-style: none; display: flex; flex-direction: column; margin-top: ${Math.round(pxH * 0.008)}px; }
    .diary-list li { display: grid; grid-template-columns: ${Math.round(pxW * 0.03)}px 1fr; gap: ${Math.round(pxW * 0.008)}px; align-items: start; padding: ${Math.round(pxH * 0.022)}px 0; border-top: 1px solid var(--border); font-size: ${Math.round(pxH * 0.0235)}px; line-height: 1.5; }
    .diary-list li:first-child { border-top: none; padding-top: ${Math.round(pxH * 0.008)}px; }
    .diary-num { font-weight: 800; color: var(--accent); font-size: ${Math.round(pxH * 0.021)}px; padding-top: 0.08em; }
    .craft-card-frame { position: relative; background: var(--surface); border-radius: 38px; box-shadow: 10px 12px 0 var(--offset-shadow); padding: ${Math.round(pxH * 0.068)}px ${Math.round(pxW * 0.048)}px; display: flex; flex-direction: column; justify-content: center; flex: 1; margin: ${Math.round(pxH * 0.05)}px 0; }
    .craft-closing-frame { position: relative; background: var(--surface); border-radius: 38px; box-shadow: 10px 12px 0 var(--offset-shadow); padding: ${Math.round(pxH * 0.07)}px ${Math.round(pxW * 0.06)}px; width: 84%; min-height: 62%; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 24px; text-align: center; }

    .slide.is-scrapbook .card-elev,
    .slide.is-scrapbook .panel,
    .slide.is-scrapbook .hero-stat-card,
    .slide.is-scrapbook .bento-hero,
    .slide.is-scrapbook .callout-dark,
    .slide.is-scrapbook table.tbl {
      border-radius: 36px; border: none; box-shadow: 10px 12px 0 var(--offset-shadow);
    }
    .slide.is-scrapbook .panel,
    .slide.is-scrapbook .panel.hi {
      background: var(--surface); justify-content: flex-start; padding: ${Math.round(pxH * 0.04)}px ${Math.round(pxW * 0.03)}px; gap: ${Math.round(pxH * 0.02)}px;
    }
    .slide.is-scrapbook .hero-stat-card,
    .slide.is-scrapbook .bento-hero,
    .slide.is-scrapbook .callout-dark { position: relative; overflow: visible; }
    .slide.is-scrapbook .insight-row { border-radius: 26px; box-shadow: 7px 9px 0 var(--offset-shadow); }
    .slide.is-scrapbook .step-card { border-radius: 28px; }
    .slide.is-scrapbook .footer { border-top: 1px solid var(--border); padding-top: ${Math.round(pxH * 0.014)}px; bottom: ${Math.round(pxH * 0.022)}px; }
    .slide.is-scrapbook .footer-num { color: var(--accent); font-weight: 800; }
    .slide.is-scrapbook .progress-track,
    .slide.is-scrapbook .progress-fill { display: none; }

    .slide.is-zine .card-elev,
    .slide.is-zine .panel,
    .slide.is-zine .hero-stat-card,
    .slide.is-zine .bento-hero,
    .slide.is-zine .callout-dark,
    .slide.is-zine table.tbl,
    .slide.is-zine .craft-card-frame,
    .slide.is-zine .craft-closing-frame {
      border-radius: 20px; border: 2.5px solid var(--border); box-shadow: 9px 9px 0 var(--offset-shadow);
    }
    .slide.is-zine .panel,
    .slide.is-zine .panel.hi {
      background: var(--surface); justify-content: flex-start; padding: ${Math.round(pxH * 0.04)}px ${Math.round(pxW * 0.03)}px; gap: ${Math.round(pxH * 0.02)}px;
    }
    .slide.is-zine .hero-stat-card,
    .slide.is-zine .bento-hero,
    .slide.is-zine .callout-dark { position: relative; overflow: visible; }
    .slide.is-zine .insight-row { border-radius: 16px; border: 2.5px solid var(--border); box-shadow: 6px 6px 0 var(--offset-shadow); }
    .slide.is-zine .washi-tape,
    .slide.is-zine .sticker-pill { border: 2px solid var(--border); opacity: 1; }
    .slide.is-zine .diary-list li { border-top-color: rgba(24,24,27,0.18); }
    .slide.is-zine .footer { border-top: 2px solid var(--border); padding-top: ${Math.round(pxH * 0.012)}px; bottom: ${Math.round(pxH * 0.02)}px; }
    .slide.is-zine .footer-num { color: var(--accent); font-weight: 900; }
    .slide.is-zine .progress-track,
    .slide.is-zine .progress-fill { display: none; }
  `;
}

function slideVarsStyle(pal) {
  return `--bg:${pal.bg};--surface:${pal.surface};--surface-alt:${pal.surfaceAlt};--border:${pal.border};--text:${pal.text};--muted:${pal.muted};--accent:${pal.accent};--accent-soft:${pal.accentSoft};--accent2:${pal.accent2};--on-accent:${pal.onAccent};`;
}

function renderSlideMarkup(slide, idx, total, deck, opts) {
  const isPortrait = deck.aspect === '9:16';
  const pal = paletteForSlide(slide, deck.theme);
  const imgUrl = src => resolveImgUrlForHtml(src, opts);
  const craftStyle = deck.theme.style === 'scrapbook' || deck.theme.style === 'zine' ? deck.theme.style : 'clean';
  const isCraft = craftStyle !== 'clean';
  const stickers = Array.isArray(deck.theme.stickers) && deck.theme.stickers.length
    ? deck.theme.stickers
    : [{ bg: pal.accentSoft, fg: pal.accent }];
  const stickerAt = i => stickers[((i % stickers.length) + stickers.length) % stickers.length];
  const stickerHtml = (text, i = 0, extraStyle = '') => {
    const label = String(text || '').trim();
    if (!label) return '';
    const st = stickerAt(i);
    const tilt = i % 2 === 1 ? ' tilt-r' : '';
    return `<div class="sticker-pill${tilt}" style="background:${st.bg};color:${st.fg};${extraStyle}">${htmlEsc(label)}</div>`;
  };
  const cls = `${pal.dark ? ' is-dark' : ''}${craftStyle === 'scrapbook' ? ' is-scrapbook' : (craftStyle === 'zine' ? ' is-zine' : '')}`;
  const styleAttr = ` style="${slideVarsStyle(pal)}"`;

  const insightsHtml = list => !list.length ? '' : `<div class="insights">${list.slice(0, 6).map((b, i) => {
    const st = isCraft ? stickerAt(i) : null;
    const numStyle = st ? ` style="background:${st.bg};color:${st.fg};${craftStyle === 'zine' ? 'border:2px solid var(--border);' : ''}"` : '';
    return `<div class="insight-row card-elev"><div class="insight-num"${numStyle}>${String(i + 1).padStart(2, '0')}</div><div>${b.lead ? `<div class="insight-lead">${htmlEsc(b.lead)}</div>` : ''}${b.text ? `<div class="${b.lead ? 'insight-text' : 'insight-lead'}">${htmlEsc(b.text)}</div>` : ''}</div></div>`;
  }).join('')}</div>`;

  const plainBulletsHtml = list => !list.length ? '' : `<ul class="plain-list">${list.map(b =>
    `<li><div>${b.lead ? `<strong>${htmlEsc(b.lead)}${b.text ? '：' : ''}</strong>` : ''}${b.text ? `<span style="color:${b.lead ? 'var(--muted)' : 'var(--text)'}">${htmlEsc(b.text)}</span>` : ''}</div></li>`
  ).join('')}</ul>`;

  const diaryListHtml = list => !list.length ? '' : `<ul class="diary-list">${list.map((b, i) =>
    `<li><span class="diary-num">${String(i + 1).padStart(2, '0')}</span><div>${b.lead ? `<strong>${htmlEsc(b.lead)}${b.text ? '：' : ''}</strong>` : ''}${b.text ? `<span>${htmlEsc(b.text)}</span>` : ''}</div></li>`
  ).join('')}</ul>`;

  if (slide.layout === 'cover') {
    const hero = imgUrl(slide.image);
    if (isCraft) {
      const coverTag = slide.eyebrow || deck.eyebrow;
      return `<section class="slide cover${cls}"${styleAttr}><div class="craft-card-frame"><div class="washi-tape corner-tl"></div><div class="washi-tape corner-br"></div><div class="${hero && !isPortrait ? 'cover-grid' : ''}" style="${hero && isPortrait ? 'display:flex;flex-direction:column;gap:32px;height:100%;justify-content:center;' : ''}">
        <div style="display:flex;flex-direction:column;gap:14px">
          ${coverTag ? stickerHtml(coverTag, 0, 'margin-bottom:8px') : ''}
          <div class="cover-title">${htmlEsc(slide.title || deck.title)}</div>
          ${(slide.subtitle || deck.subtitle) ? `<div class="cover-sub" style="margin-top:6px">${htmlEsc(slide.subtitle || deck.subtitle)}</div>` : ''}
          ${slide.meta ? `<div style="margin-top:28px;font-size:22px;font-weight:800;color:var(--accent)">${htmlEsc(slide.meta)}</div>` : ''}
        </div>
        ${hero ? `<img class="cover-img" style="box-shadow:none;height:100%;max-height:560px" src="${htmlEsc(hero)}" alt=""/>` : ''}
      </div></div></section>`;
    }
    return `<section class="slide cover${cls}"${styleAttr}><div class="cover-top"></div><div class="glow-1"></div><div class="glow-2"></div><div class="${hero && !isPortrait ? 'cover-grid' : ''}" style="${hero && isPortrait ? 'display:flex;flex-direction:column;gap:36px;height:100%;justify-content:center;position:relative;z-index:2;' : 'position:relative;z-index:2;'}">
      <div>
        ${slide.eyebrow ? `<div class="pill">${htmlEsc(slide.eyebrow)}</div>` : ''}
        <div class="cover-title">${htmlEsc(slide.title || deck.title)}</div>
        ${(slide.subtitle || deck.subtitle) ? `<div class="cover-sub">${htmlEsc(slide.subtitle || deck.subtitle)}</div>` : ''}
        <div class="cover-bar"></div>
      </div>
      ${hero ? `<img class="cover-img" src="${htmlEsc(hero)}" alt=""/>` : ''}
    </div>${slide.meta ? `<div class="cover-meta">${htmlEsc(slide.meta)}</div>` : ''}</section>`;
  }

  if (slide.layout === 'section') {
    const numLabel = String(slide.number || String(idx + 1).padStart(2, '0'));
    if (isCraft) {
      return `<section class="slide cover${cls}"${styleAttr}><div class="craft-card-frame" style="margin:12% 0"><div class="washi-tape corner-tl"></div><div class="section-watermark" style="right:48px">${htmlEsc(numLabel)}</div>
        <div style="position:relative;z-index:2;max-width:74%;display:flex;flex-direction:column;gap:14px">
          ${stickerHtml(slide.eyebrow || `PART ${numLabel}`, idx)}
          <div class="cover-title">${htmlEsc(slide.title)}</div>
          ${slide.subtitle ? `<div class="cover-sub" style="margin-top:4px">${htmlEsc(slide.subtitle)}</div>` : ''}
        </div>
      </div></section>`;
    }
    return `<section class="slide cover${cls}"${styleAttr}><div class="glow-1"></div><div class="glow-2"></div>
      <div class="section-watermark">${htmlEsc(numLabel)}</div>
      <div style="position:relative;z-index:2;max-width:78%">
        <div class="pill">${htmlEsc(slide.eyebrow || `SECTION ${numLabel}`)}</div>
        <div class="cover-title">${htmlEsc(slide.title)}</div>
        ${slide.subtitle ? `<div class="cover-sub">${htmlEsc(slide.subtitle)}</div>` : ''}
      </div>
    </section>`;
  }

  if (slide.layout === 'closing') {
    if (isCraft) {
      return `<section class="slide closing${cls}"${styleAttr}><div class="craft-closing-frame"><div class="washi-tape corner-tl"></div><div class="washi-tape corner-br"></div>
        <div class="${slide.quote ? 'closing-quote' : 'closing-main'}" style="max-width:90%">${htmlEsc(slide.quote ? `“${slide.quote}”` : (slide.title || 'Thank You'))}</div>
        ${slide.subtitle ? `<div class="cover-sub" style="margin-top:0">${htmlEsc(slide.subtitle)}</div>` : ''}
        ${(slide.meta || slide.attribution) ? stickerHtml(slide.meta || slide.attribution, 0, 'align-self:center;margin-top:8px') : ''}
      </div></section>`;
    }
    return `<section class="slide closing${cls}"${styleAttr}><div class="glow-1"></div><div class="glow-2"></div>
      <div class="closing-bar"></div>
      <div class="${slide.quote ? 'closing-quote' : 'closing-main'}">${htmlEsc(slide.quote ? `“${slide.quote}”` : (slide.title || 'Thank You'))}</div>
      ${slide.subtitle ? `<div class="cover-sub" style="margin-top:0;position:relative;z-index:2">${htmlEsc(slide.subtitle)}</div>` : ''}
      ${(slide.meta || slide.attribution) ? `<div class="pill" style="align-self:center;margin-top:12px;position:relative;z-index:2">${htmlEsc(slide.meta || slide.attribution)}</div>` : ''}
    </section>`;
  }

  const diaryKicker = slide.eyebrow || deck.eyebrow || '';
  const header = isCraft
    ? `<div class="header">
        <div class="diary-top"><div class="washi-tape"></div>${diaryKicker ? `<div class="diary-kicker">${htmlEsc(diaryKicker)}</div>` : ''}</div>
        ${slide.title ? `<div class="h1">${htmlEsc(slide.title)}</div>` : ''}
        ${slide.subtitle ? `<div class="sub">${htmlEsc(slide.subtitle)}</div>` : ''}
      </div>`
    : `<div class="header">
        ${slide.eyebrow ? `<div class="pill">${htmlEsc(slide.eyebrow)}</div>` : ''}
        ${slide.title ? `<div class="h1">${htmlEsc(slide.title)}</div>` : ''}
        ${slide.subtitle ? `<div class="sub">${htmlEsc(slide.subtitle)}</div>` : ''}
      </div>`;

  let body = '';
  if (slide.layout === 'bullets') {
    const sideImg = imgUrl(slide.image);
    if ((sideImg || slide.callout) && !isPortrait) {
      const right = sideImg
        ? `<img src="${htmlEsc(sideImg)}" style="width:100%;height:100%;object-fit:${slide.fit === 'cover' ? 'cover' : 'contain'};border-radius:24px;border:1px solid var(--border);box-shadow:${isCraft ? '9px 11px 0 var(--offset-shadow)' : '0 14px 36px rgba(15,23,42,0.12)'}" alt=""/>`
        : `<div class="callout-dark">${isCraft ? '<div class="washi-tape corner-tr"></div>' : '<div class="callout-bar"></div>'}${typeof slide.callout === 'object' && slide.callout.title ? `<div class="callout-title">${htmlEsc(slide.callout.title)}</div>` : ''}<div class="callout-text">${htmlEsc(typeof slide.callout === 'object' ? (slide.callout.text || '') : String(slide.callout))}</div></div>`;
      body = `<div class="split">${insightsHtml(slide.bullets)}${right}</div>`;
    } else {
      body = `${insightsHtml(slide.bullets)}${sideImg ? `<img src="${htmlEsc(sideImg)}" style="width:100%;max-height:44%;object-fit:contain;border-radius:18px;border:1px solid var(--border)" alt=""/>` : ''}`;
    }
  } else if (slide.layout === 'hero_stat') {
    const stat = normalizeHeroStat(slide);
    const rightContent = slide.bullets.length
      ? insightsHtml(slide.bullets.slice(0, 4))
      : `<div class="card-elev" style="padding:36px;display:flex;align-items:center;font-size:28px;line-height:1.5">${htmlEsc(slide.text || '')}</div>`;
    body = `<div class="hero-stat-grid" style="${isPortrait ? 'grid-template-columns:1fr;' : ''}">
      <div class="hero-stat-card">
        ${isCraft ? '<div class="washi-tape corner-tl" style="background:var(--tape2)"></div>' : ''}
        ${stat.label ? `<div class="hero-stat-label">${htmlEsc(stat.label)}</div>` : ''}
        <div class="hero-stat-val">${htmlEsc(stat.value || '—')}</div>
        ${stat.context ? `<div class="hero-stat-ctx">${htmlEsc(stat.context)}</div>` : ''}
        ${stat.delta ? (isCraft ? stickerHtml(stat.delta, 0, 'margin-top:8px') : `<div class="pill" style="background:var(--hero-soft);color:var(--hero-accent);margin-top:8px;margin-bottom:0">${htmlEsc(stat.delta)}</div>`) : ''}
      </div>
      ${rightContent}
    </div>`;
  } else if (slide.layout === 'bento') {
    const { hero, items } = normalizeBento(slide);
    const rightItems = items.slice(0, 3);
    const hImg = imgUrl(hero.image);
    body = `<div class="bento-grid" style="${isPortrait ? 'grid-template-columns:1fr;' : ''}">
      <div class="bento-hero">
        ${isCraft ? '<div class="washi-tape corner-tr"></div>' : ''}
        ${hero.tag ? (isCraft ? stickerHtml(hero.tag, 0, 'margin-bottom:4px') : `<div class="pill" style="background:var(--hero-soft);color:var(--hero-accent);margin-bottom:4px">${htmlEsc(hero.tag)}</div>`) : ''}
        ${hero.value ? `<div class="bento-val">${htmlEsc(hero.value)}</div>` : ''}
        ${hero.title ? `<div class="bento-title">${htmlEsc(hero.title)}</div>` : ''}
        ${hero.text ? `<div class="bento-text">${htmlEsc(hero.text)}</div>` : ''}
        ${hImg ? `<img src="${htmlEsc(hImg)}" alt=""/>` : ''}
      </div>
      <div class="bento-right${rightItems.length === 3 && !isPortrait ? ' three' : ''}">${rightItems.map((it, i) =>
        `<div class="bento-card card-elev">
          ${it.tag ? (isCraft ? stickerHtml(it.tag, i + 1, 'margin-bottom:4px') : `<div class="pill" style="margin-bottom:2px">${htmlEsc(it.tag)}</div>`) : ''}
          ${it.value ? `<div class="bento-val">${htmlEsc(it.value)}</div>` : ''}
          ${it.title ? `<div class="bento-title">${htmlEsc(it.title)}</div>` : ''}
          ${it.text ? `<div class="bento-text">${htmlEsc(it.text)}</div>` : ''}
        </div>`
      ).join('')}</div>
    </div>`;
  } else if (slide.layout === 'two_col') {
    const cols = Array.isArray(slide.columns) && slide.columns.length >= 2 ? slide.columns.slice(0, 2) : [slide.left || {}, slide.right || {}];
    body = `<div class="two-col" style="${isPortrait ? 'grid-template-columns:1fr;' : ''}">${cols.map((col, i) => {
      const cImg = imgUrl(col.image);
      const colTag = col.tag || col.badge || '';
      const topChrome = isCraft
        ? (colTag ? stickerHtml(colTag, i) : `<div class="washi-tape sm" style="background:${stickerAt(i).bg};transform:rotate(${i === 0 ? -1.8 : 1.6}deg)"></div>`)
        : '<div class="panel-bar"></div>';
      const listMarkup = isCraft
        ? diaryListHtml(normalizeBullets(col.bullets || col.items))
        : plainBulletsHtml(normalizeBullets(col.bullets || col.items));
      return `<div class="panel${i === 1 ? ' hi' : ''}">${topChrome}
        ${col.title ? `<h3>${htmlEsc(col.title)}</h3>` : ''}
        ${col.text ? `<p>${htmlEsc(col.text)}</p>` : ''}
        ${listMarkup}
        ${cImg ? `<img src="${htmlEsc(cImg)}" style="width:100%;max-height:40%;object-fit:contain;border-radius:16px;margin-top:auto" alt=""/>` : ''}
      </div>`;
    }).join('')}</div>`;
  } else if (slide.layout === 'metrics') {
    const metrics = (Array.isArray(slide.metrics) ? slide.metrics : []).slice(0, 4);
    const cols = isPortrait ? Math.min(2, metrics.length || 1) : Math.max(1, metrics.length);
    body = `<div class="metrics" style="grid-template-columns:repeat(${cols},1fr);flex:${slide.bullets.length ? '0 0 54%' : '1'}">${metrics.map((m, i) =>
      `<div class="metric-card card-elev">${isCraft ? `<div class="washi-tape sm" style="background:${stickerAt(i).bg};transform:rotate(${i % 2 === 0 ? -2 : 1.8}deg)"></div>` : `<div class="metric-bar${i > 0 ? ' alt' : ''}"></div>`}<div class="metric-label">${htmlEsc(m.label || '')}</div><div class="metric-val">${htmlEsc(m.value ?? '')}</div>${(m.delta || m.note) ? `<div class="metric-note">${htmlEsc(m.delta || m.note)}</div>` : ''}</div>`
    ).join('')}</div>${insightsHtml(slide.bullets.slice(0, 3))}`;
  } else if (slide.layout === 'table') {
    const tbl = slide.table && typeof slide.table === 'object' ? slide.table : { headers: slide.headers, rows: slide.rows };
    const thead = Array.isArray(tbl.headers) && tbl.headers.length
      ? `<thead><tr>${tbl.headers.map(h => `<th>${htmlEsc(h)}</th>`).join('')}</tr></thead>` : '';
    const tbody = `<tbody>${(tbl.rows || []).map(r =>
      `<tr>${(Array.isArray(r) ? r : [r]).map(c => `<td>${htmlEsc(c)}</td>`).join('')}</tr>`
    ).join('')}</tbody>`;
    body = `<table class="tbl">${thead}${tbody}</table>${slide.note ? `<div class="sub" style="font-size:19px">${htmlEsc(slide.note)}</div>` : ''}`;
  } else if (slide.layout === 'cards') {
    const cards = (Array.isArray(slide.cards) ? slide.cards : []).slice(0, 6);
    const cols = isPortrait ? (cards.length <= 2 ? 1 : 2) : (cards.length <= 3 ? Math.max(1, cards.length) : (cards.length === 4 ? 2 : 3));
    body = `<div class="cards-grid" style="grid-template-columns:repeat(${cols},1fr)">${cards.map((c, i) => {
      const cImg = imgUrl(c.image);
      return `<div class="card card-elev">
        ${cImg ? `<img src="${htmlEsc(cImg)}" alt=""/>` : ''}
        ${c.tag ? (isCraft ? stickerHtml(c.tag, i, 'margin-bottom:4px') : `<div class="pill" style="margin-bottom:2px">${htmlEsc(c.tag)}</div>`) : ''}
        ${c.title ? `<div class="card-title">${htmlEsc(c.title)}</div>` : ''}
        ${c.text ? `<div class="card-text">${htmlEsc(c.text)}</div>` : ''}
        ${isCraft ? diaryListHtml(normalizeBullets(c.items || c.bullets)) : plainBulletsHtml(normalizeBullets(c.items || c.bullets))}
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
      return `<figure class="figure"><div class="figure-frame card-elev">${u ? `<img src="${htmlEsc(u)}" style="object-fit:${(obj.fit || slide.fit) === 'cover' ? 'cover' : 'contain'}" alt=""/>` : '<div style="flex:1;background:var(--surface-alt);border-radius:12px"></div>'}</div>${obj.caption ? `<figcaption>${htmlEsc(obj.caption)}</figcaption>` : ''}</figure>`;
    }).join('')}</div>`;
  } else if (slide.layout === 'timeline') {
    const steps = (Array.isArray(slide.steps) ? slide.steps : []).slice(0, 6);
    body = `<div class="timeline" style="grid-template-columns:repeat(${isPortrait ? 1 : Math.max(1, steps.length)},1fr)">${steps.map((st, i) =>
      `<div class="step">${st.time ? (isCraft ? stickerHtml(st.time, i, 'align-self:center;margin-bottom:0') : `<div class="pill" style="align-self:center;margin-bottom:0">${htmlEsc(st.time)}</div>`) : ''}<div class="step-ring"${isCraft ? ` style="background:${stickerAt(i).bg}"` : ''}><div class="step-dot">${i + 1}</div></div><div class="step-card card-elev"><div class="step-title">${htmlEsc(st.title || '')}</div>${st.desc ? `<div class="step-desc">${htmlEsc(st.desc)}</div>` : ''}</div></div>`
    ).join('')}</div>`;
  } else if (slide.layout === 'bars') {
    const bars = (Array.isArray(slide.bars) ? slide.bars : []).slice(0, 8);
    const maxVal = Math.max(1, ...bars.map(b => Number(b.max) || Number(b.value) || 0));
    body = `<div class="bars-card card-elev">${bars.map((b, i) => {
      const pct = Math.max(4, Math.min(100, ((Number(b.value) || 0) / maxVal) * 100));
      return `<div class="bar-row"><div class="bar-label">${htmlEsc(b.label || '')}</div><div class="bar-track"><div class="bar-fill${i > 0 ? ' alt' : ''}" style="width:${pct.toFixed(1)}%"></div></div><div class="bar-val">${htmlEsc(b.display ?? b.value ?? '')}</div></div>`;
    }).join('')}</div>${insightsHtml(slide.bullets.slice(0, 2))}`;
  }

  const pct = Math.max(4, ((idx + 1) / Math.max(1, total)) * 100).toFixed(1);
  const footer = `<div class="footer"><span>${htmlEsc(deck.footer || '')}</span><span class="footer-num">${deck.showSlideNumbers ? `${String(idx + 1).padStart(2, '0')} / ${String(total).padStart(2, '0')}` : ''}</span></div><div class="progress-track"></div><div class="progress-fill" style="width:${pct}%"></div>`;
  return `<section class="slide${cls}"${styleAttr}>${pal.dark && !isCraft ? '<div class="glow-1"></div>' : ''}${header}<div class="body">${body}</div>${footer}</section>`;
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
  <style>html,body{margin:0;padding:0;width:${pxW}px;height:${pxH}px;overflow:hidden;}${slideCss(deck.theme, pxW, pxH)}</style>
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
    .slide-wrap { display: none; transform-origin: center center; box-shadow: 0 28px 90px rgba(0,0,0,0.55); border-radius: 10px; overflow: hidden; }
    .slide-wrap.active { display: block; }
    .hud { position: fixed; right: 20px; bottom: 16px; display: flex; gap: 8px; align-items: center; background: rgba(15,23,42,0.86); color: #e2e8f0; padding: 6px 14px; border-radius: 999px; font-size: 13px; backdrop-filter: blur(10px); z-index: 20; border: 1px solid rgba(255,255,255,0.1); }
    .hud button { background: transparent; border: 1px solid rgba(255,255,255,0.2); color: inherit; border-radius: 6px; padding: 2px 9px; cursor: pointer; }
    .notes-bar { position: fixed; left: 20px; right: 220px; bottom: 16px; background: rgba(15,23,42,0.92); color: #f8fafc; padding: 14px 18px; border-radius: 14px; font-size: 14px; line-height: 1.55; display: none; max-height: 24vh; overflow: auto; z-index: 20; border: 1px solid rgba(255,255,255,0.12); }
    .notes-bar.open { display: block; }
    @media print {
      html, body { height: auto; overflow: visible; background: none; }
      .stage { display: block; width: auto; height: auto; }
      .slide-wrap { display: block !important; transform: none !important; box-shadow: none; border-radius: 0; page-break-after: always; }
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

// Render a single-page contact-sheet HTML grid of all slides (with slide numbers) for visual QA & preview.
export function renderDeckContactSheetHtml(deckInput, opts = {}) {
  const deck = normalizeDeck(deckInput);
  const { pxW, pxH } = deck.aspectInfo;
  const cols = Math.max(1, Math.min(4, Number(opts.cols) || (deck.aspect === '9:16' ? 4 : (deck.slides.length <= 4 ? 2 : 3))));
  const rows = Math.ceil(deck.slides.length / cols);
  const tileW = Number(opts.tileWidth) || (deck.aspect === '9:16' ? 360 : 600);
  const scale = tileW / pxW;
  const tileH = Math.round(pxH * scale);
  const gap = 24;
  const pad = 28;
  const labelH = 30;
  const totalW = pad * 2 + cols * tileW + (cols - 1) * gap;
  const totalH = pad * 2 + rows * (tileH + labelH) + (rows - 1) * gap;

  const tiles = deck.slides.map((s, i) => `
    <div class="tile">
      <div class="tile-head"><span>#${String(i + 1).padStart(2, '0')} · ${htmlEsc(s.layout)}</span><span>${htmlEsc((s.title || '').slice(0, 22))}</span></div>
      <div class="tile-frame" style="width:${tileW}px;height:${tileH}px">
        <div class="tile-inner" style="transform:scale(${scale.toFixed(6)})">${renderSlideMarkup(s, i, deck.slides.length, deck, opts)}</div>
      </div>
    </div>`).join('\n');

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8"/>
  <title>${htmlEsc(deck.title)} - Contact Sheet</title>
  <style>
    ${slideCss(deck.theme, pxW, pxH)}
    html, body { margin: 0; padding: 0; width: ${totalW}px; height: ${totalH}px; background: #111827; font-family: var(--font); overflow: hidden; }
    .sheet { display: grid; grid-template-columns: repeat(${cols}, ${tileW}px); gap: ${gap}px; padding: ${pad}px; }
    .tile { display: flex; flex-direction: column; }
    .tile-head { height: ${labelH}px; display: flex; justify-content: space-between; align-items: center; padding: 0 4px; color: #cbd5e1; font-size: 13px; font-weight: 600; }
    .tile-frame { position: relative; overflow: hidden; border-radius: 10px; box-shadow: 0 10px 28px rgba(0,0,0,0.45); border: 1px solid rgba(255,255,255,0.12); }
    .tile-inner { width: ${pxW}px; height: ${pxH}px; transform-origin: top left; }
  </style>
</head>
<body><div class="sheet">${tiles}</div></body>
</html>`;
  return { html, width: totalW, height: totalH, cols, rows };
}
