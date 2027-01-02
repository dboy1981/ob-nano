// Shared visual-effect vocabulary for the renderer, the timeline editor and the cut reviewer:
// overlap transitions (xfade), frame fitting, keyframed push-in/pan (Ken Burns) and colour grading.
import path from 'node:path';
import { need } from './security.js';

// transitionIn.type -> xfade transition. All of these overlap the previous clip.
// ("fadeblack" keeps its original meaning: this clip fades in from black, no overlap.)
const XFADE_ALIASES = { dissolve: 'fade', crossfade: 'fade', dipblack: 'fadeblack', dipwhite: 'fadewhite' };
const XFADE_NATIVE = [
  'fadewhite', 'wipeleft', 'wiperight', 'wipeup', 'wipedown',
  'slideleft', 'slideright', 'slideup', 'slidedown',
  'smoothleft', 'smoothright', 'smoothup', 'smoothdown',
  'circleopen', 'circleclose', 'radial', 'zoomin', 'pixelize', 'hblur', 'distance',
  'squeezeh', 'squeezev', 'diagtl', 'diagbr', 'hlslice', 'hrslice'
];
export const TRANSITIONS = Object.freeze([...Object.keys(XFADE_ALIASES), ...XFADE_NATIVE, 'fadeblack', 'cut']);

export function xfadeName(trans) {
  const type = trans?.type;
  if (!type) return null;
  if (XFADE_ALIASES[type]) return XFADE_ALIASES[type];
  return XFADE_NATIVE.includes(type) ? type : null;
}

export function assertTransition(trans, where) {
  if (!trans) return;
  need(TRANSITIONS.includes(trans.type), `${where} transitionIn.type 不支持：${trans.type}（可用：${TRANSITIONS.join(', ')}）`);
}

// Overlap length of a transition into a clip of `clipDuration` seconds (same rule everywhere).
export function overlapDuration(trans, clipDuration, index) {
  if (index === 0 || !xfadeName(trans)) return 0;
  return Math.min(clipDuration * 0.4, Math.max(0.1, Number(trans.duration) || 0.25));
}

// ---- Fitting a source into the output frame --------------------------------------------------
export const FIT_MODES = Object.freeze(['contain', 'cover', 'blur']);

export function normalizeFocus(value, fit) {
  if (value == null) return null;
  need(fit === 'cover', 'focus 需要 fit: "cover"');
  const points = Array.isArray(value) ? value : [{ at: 0, ...value }];
  need(points.length >= 1 && points.length <= 64, 'focus 需要 1–64 个取景点');
  return points.map((p, i) => {
    need([p?.x, p?.y].every(v => Number.isFinite(v) && v >= 0 && v <= 1), 'focus.x/y 须在 0–1 之间');
    need(Number.isFinite(p.at) && p.at >= 0 && (!i || p.at > points[i - 1].at), 'focus.at 须按片段秒数递增');
    return { at: p.at, x: p.x, y: p.y };
  });
}

// A focus is a point in the uncropped image, not a fraction of the excess width.
// Sum the clamped deltas so the expression stays linear in the number of keyframes.
function focusAxis(points, axis, localFrom) {
  const t = `(t+${localFrom.toFixed(6)})`;
  return points.map((p, i) => {
    if (!i) return String(p[axis]);
    const prev = points[i - 1];
    return `+(${p[axis] - prev[axis]})*clip((${t}-${prev.at})/${p.at - prev.at},0,1)`;
  }).join('');
}

export function fitGraph(fit, inLabel, outLabel, W, H, tag, focus = null, localFrom = 0) {
  const mode = fit || 'contain';
  if (mode === 'cover') {
    const offset = focus
      ? `:x='clip(iw*(${focusAxis(focus, 'x', localFrom)})-ow/2,0,iw-ow)':y='clip(ih*(${focusAxis(focus, 'y', localFrom)})-oh/2,0,ih-oh)'`
      : '';
    return `[${inLabel}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}${offset},setsar=1[${outLabel}]`;
  }
  if (mode === 'blur') {
    // Blurred, darkened full-frame copy behind the whole picture (vertical video from landscape footage).
    return [
      `[${inLabel}]split[${tag}bg][${tag}fg]`,
      `[${tag}bg]scale=${Math.max(2, Math.round(W / 4 / 2) * 2)}:${Math.max(2, Math.round(H / 4 / 2) * 2)}:force_original_aspect_ratio=increase,crop=${Math.max(2, Math.round(W / 4 / 2) * 2)}:${Math.max(2, Math.round(H / 4 / 2) * 2)},boxblur=10:2,eq=brightness=-0.06,scale=${W}:${H}[${tag}bgb]`,
      `[${tag}fg]scale=${W}:${H}:force_original_aspect_ratio=decrease[${tag}fgs]`,
      `[${tag}bgb][${tag}fgs]overlay=(W-w)/2:(H-h)/2,setsar=1[${outLabel}]`
    ].join(';');
  }
  return `[${inLabel}]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black,setsar=1[${outLabel}]`;
}

// ---- Keyframed push-in / pan (Ken Burns) -----------------------------------------------------
const clamp = (v, lo, hi, fb) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb;
};

// motion: { from: {zoom, x, y}, to: {zoom, x, y}, ease: 'linear'|'inout' }; x/y = focus point 0..1.
export function normalizeMotion(motion) {
  if (!motion || typeof motion !== 'object') return null;
  const point = (p, fb) => ({ zoom: clamp(p?.zoom, 1, 3, fb.zoom), x: clamp(p?.x, 0, 1, fb.x), y: clamp(p?.y, 0, 1, fb.y) });
  const from = point(motion.from, { zoom: 1, x: 0.5, y: 0.5 });
  const to = point(motion.to, from);
  if (from.zoom === 1 && to.zoom === 1) return null; // nothing to pan across at 1x
  return { from, to, ease: motion.ease === 'linear' ? 'linear' : 'inout' };
}

// Filters for a piece that starts `localFrom` seconds into a clip of `clipDuration` seconds.
export function motionFilters(motion, { W, H, localFrom, clipDuration }) {
  const m = normalizeMotion(motion);
  if (!m) return [];
  const P = `clip((t+${localFrom.toFixed(4)})/${Math.max(0.05, clipDuration).toFixed(4)},0,1)`;
  const E = m.ease === 'linear' ? P : `(${P})*(${P})*(3-2*(${P}))`;
  const lerp = (a, b) => (a === b ? `${a}` : `(${a}+(${b - a})*${E})`);
  const Z = lerp(m.from.zoom, m.to.zoom);
  return [
    `scale=w='2*trunc(${W}*${Z}/2)':h='2*trunc(${H}*${Z}/2)':eval=frame`,
    `crop=${W}:${H}:x='(iw-${W})*${lerp(m.from.x, m.to.x)}':y='(ih-${H})*${lerp(m.from.y, m.to.y)}'`
  ];
}

// ---- Seam alignment: start a clip lined up with the one before, then ease back to its own framing -----------
// align: { zoom, x, y, brightness, cb, cr, ease, at } as ob_frame join suggests it. Zoom is about the picture centre;
// x/y shift the picture by a fraction of its size (right/down positive); ease = seconds until the clip is itself again;
// at = seconds already eased, for the second half of a split clip.
const ALIGN_RANGES = {
  zoom: [0.8, 1.25, 1], x: [-0.2, 0.2, 0], y: [-0.2, 0.2, 0], brightness: [0.7, 1.4, 1], cb: [-24, 24, 0], cr: [-24, 24, 0],
  ease: [0.2, 10, 2.5], at: [0, 10, 0]
};

export function normalizeAlign(align, where = 'clip') {
  if (align == null) return null;
  need(typeof align === 'object' && !Array.isArray(align), `${where}.align 须为对象，如 {zoom:1.05,x:-0.04,y:-0.04,ease:2.5}`);
  for (const key of Object.keys(align)) need(Object.hasOwn(ALIGN_RANGES, key), `${where}.align 不支持字段：${key}（可用：${Object.keys(ALIGN_RANGES).join(', ')}）`);
  const out = {};
  for (const [key, [lo, hi, fallback]] of Object.entries(ALIGN_RANGES)) {
    const v = align[key] ?? fallback;
    need(Number.isFinite(v) && v >= lo && v <= hi, `${where}.align.${key} 须在 ${lo}–${hi} 之间`);
    out[key] = v;
  }
  const neutral = ['zoom', 'x', 'y', 'brightness', 'cb', 'cr'].every(key => out[key] === ALIGN_RANGES[key][2]);
  return neutral || out.at >= out.ease ? null : out;
}

// The rest of a clip after `seconds` of it have played, so that a split does not show.
export function continueAlign(clip, seconds) {
  if (!clip.align) return clip;
  const at = Number(((clip.align.at ?? 0) + seconds).toFixed(3));
  if (at < (clip.align.ease ?? ALIGN_RANGES.ease[2])) return { ...clip, align: { ...clip.align, at } };
  const { align, ...rest } = clip;
  return rest;
}

// pictureW/H: size of the whole picture inside the W x H frame (larger than the frame with cover).
export function alignFilters(align, { W, H, pictureW = W, pictureH = H, fps, localFrom = 0 }) {
  const a = normalizeAlign(align);
  if (!a) return [];
  const from = localFrom + a.at;
  if (from >= a.ease) return [];
  const left = clock => {
    const P = `clip((${clock}+${from.toFixed(6)})/${a.ease.toFixed(6)},0,1)`;
    return `(1-${P}*${P}*(3-2*${P}))`;
  };
  const out = [];
  if (a.zoom !== 1 || a.x || a.y) {
    // perspective samples between pixels and repeats the outermost ones, so a slow move neither shakes nor shows a gap.
    const E = left(`(on-1)/${fps}`);
    const Z = `(1+${(a.zoom - 1).toFixed(6)}*${E})`;
    const axis = (size, shift) => edge => `${size}/2+(${edge === 0 ? '-' : ''}${size}/2-(${shift.toFixed(4)})*${E})/${Z}`;
    const X = axis('W', a.x * pictureW);
    const Y = axis('H', a.y * pictureH);
    out.push(`perspective=x0='${X(0)}':y0='${Y(0)}':x1='${X(1)}':y1='${Y(0)}':x2='${X(0)}':y2='${Y(1)}':x3='${X(1)}':y3='${Y(1)}':interpolation=cubic:eval=frame`);
  }
  if (a.brightness !== 1 || a.cb || a.cr) {
    const E = left('t');
    // eq works on YUV: contrast plus a matching offset scales luma from black; gamma_b/gamma_r bend only the chroma planes.
    // A gamma a hair off 1 selects its exact lookup table (the fast path rounds brightness to whole percents).
    // That table maps level i to trunc(256 * f(i / 255)); the constants make it round, and leave neutral colours untouched.
    const k = (a.brightness - 1).toFixed(6);
    const chroma = offset => `pow(log(128/255)/log((128.5+(${offset})*${E})/256),2)`;
    out.push(`eq=contrast='(1+(${k})*${E})*255/256':brightness='(${k})*${E}*111.5/256':gamma=1.000001:gamma_b='${chroma(a.cb)}':gamma_r='${chroma(a.cr)}':eval=frame`);
  }
  return out;
}

// ---- Colour: presets, adjustments, LUTs ------------------------------------------------------
export const LOOK_PRESETS = Object.freeze({
  natural_film: 'eq=contrast=1.04:saturation=1.06,curves=r=\'0/0 0.5/0.51 1/1\':b=\'0/0 0.5/0.49 1/1\'',
  noir: 'eq=contrast=1.16:saturation=0.55:brightness=-0.03,colorbalance=bs=0.06:bm=0.03',
  warm_drama: 'eq=contrast=1.06:saturation=1.08,colorbalance=rs=0.04:rm=0.05:bm=-0.04',
  teal_orange: 'eq=contrast=1.08:saturation=1.1,colorbalance=rs=0.05:gs=-0.01:bs=-0.06:rh=-0.04:bh=0.06',
  vivid: 'eq=contrast=1.08:saturation=1.3',
  bleach: 'eq=contrast=1.2:saturation=0.6:brightness=0.02',
  none: null
});
const LUT_EXT = new Set(['.cube', '.3dl', '.dat', '.m3d', '.csp']);

export function assertLook(look, where) {
  if (!look) return;
  need(look.grade == null || Object.hasOwn(LOOK_PRESETS, look.grade), `${where} look.grade 不支持：${look.grade}（可用：${Object.keys(LOOK_PRESETS).join(', ')}）`);
  if (look.lut != null) need(LUT_EXT.has(path.extname(String(look.lut)).toLowerCase()), `${where} look.lut 须为 .cube/.3dl/.dat/.m3d/.csp 文件`);
}

// adjust: { exposure -1..1, contrast 0.5..2, saturation 0..3, gamma 0.5..2, temperature 2000..12000 K }
// `lutFile` is a name relative to the encode's working directory (copied there to avoid escaping).
export function gradeFilters(look, lutFile = null) {
  if (!look) return [];
  const out = [];
  const preset = LOOK_PRESETS[look.grade || 'none'];
  if (preset) out.push(preset);
  if (lutFile) out.push(`lut3d=file=${lutFile}:interp=tetrahedral`);
  const a = look.adjust || {};
  const eq = [];
  if (a.exposure != null) eq.push(`brightness=${clamp(a.exposure, -1, 1, 0) * 0.25}`);
  if (a.contrast != null) eq.push(`contrast=${clamp(a.contrast, 0.5, 2, 1)}`);
  if (a.saturation != null) eq.push(`saturation=${clamp(a.saturation, 0, 3, 1)}`);
  if (a.gamma != null) eq.push(`gamma=${clamp(a.gamma, 0.5, 2, 1)}`);
  if (eq.length) out.push(`eq=${eq.join(':')}`);
  if (a.temperature != null) out.push(`colortemperature=temperature=${Math.round(clamp(a.temperature, 2000, 12000, 6500))}`);
  return out;
}
