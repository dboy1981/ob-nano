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
