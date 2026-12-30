// Pure, zero-dependency Jianying Pro v5.9+ multi-track draft builder (no filesystem I/O).
// Shared upstream module: syncable by OpenBacklot via `npm run sync:nano`.
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";

function toUs(sec) {
  return Math.max(0, Math.round((Number(sec) || 0) * 1_000_000));
}

function uuidUpper() {
  return crypto.randomUUID().toUpperCase();
}

function ratioLabel(width, height) {
  if (!width || !height) return 'original';
  if (width === height) return '1:1';
  const r = width / height;
  if (Math.abs(r - 9 / 16) < 0.03) return '9:16';
  if (Math.abs(r - 16 / 9) < 0.03) return '16:9';
  if (Math.abs(r - 21 / 9) < 0.05) return '21:9';
  if (Math.abs(r - 4 / 5) < 0.03) return '4:5';
  return `${width}:${height}`;
}

function safeResourceName(srcPath, usedNames) {
  const ext = path.extname(srcPath || '');
  const rawStem = path.basename(srcPath || 'asset', ext);
  const cleanStem = rawStem.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'asset';
  let candidate = `${cleanStem}${ext}`;
  let n = 1;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${cleanStem}_${n++}${ext}`;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

const NAMED_COLORS = {
  white: [1, 1, 1],
  black: [0, 0, 0],
  red: [1, 0, 0],
  green: [0, 0.502, 0],
  blue: [0, 0, 1],
  yellow: [1, 1, 0],
  cyan: [0, 1, 1],
  magenta: [1, 0, 1],
  orange: [1, 0.647, 0]
};

// Parse CSS color string (#rgb, #rrggbb, rgb(...), named) into Jianying [0..1, 0..1, 0..1].
export function parseCssColorRgb(color, fallback = [1, 1, 1]) {
  if (typeof color !== 'string') return fallback;
  const s = color.trim().toLowerCase();
  if (!s) return fallback;
  if (NAMED_COLORS[s]) return NAMED_COLORS[s];
  const hex6 = s.match(/^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/);
  if (hex6) {
    const v = hex6[1];
    return [
      Number((parseInt(v.slice(0, 2), 16) / 255).toFixed(4)),
      Number((parseInt(v.slice(2, 4), 16) / 255).toFixed(4)),
      Number((parseInt(v.slice(4, 6), 16) / 255).toFixed(4))
    ];
  }
  const hex3 = s.match(/^#([0-9a-f]{3})$/);
  if (hex3) {
    const [r, g, b] = hex3[1].split('').map(c => parseInt(c + c, 16) / 255);
    return [Number(r.toFixed(4)), Number(g.toFixed(4)), Number(b.toFixed(4))];
  }
  const rgb = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/);
  if (rgb) {
    return [1, 2, 3].map(i => Number((Math.max(0, Math.min(255, Number(rgb[i]))) / 255).toFixed(4)));
  }
  return fallback;
}

// Pure arithmetic parser (no eval / Function) for simple FFmpeg overlay position expressions
// such as "(W-w)/2", "W-w-40", "40", "0.5*W". Returns null if expression cannot be resolved statically.
export function evalSimpleExpr(expr, vars) {
  if (typeof expr === 'number' && Number.isFinite(expr)) return expr;
  const raw = String(expr ?? '').trim();
  if (!raw) return null;
  if (/^[+-]?\d+(?:\.\d+)?$/.test(raw)) return Number(raw);

  const tokens = [];
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (/\s/.test(ch)) { i++; continue; }
    if ('+-*/()'.includes(ch)) { tokens.push(ch); i++; continue; }
    if (/\d|\./.test(ch)) {
      let j = i;
      while (j < raw.length && /[\d.]/.test(raw[j])) j++;
      const n = Number(raw.slice(i, j));
      if (!Number.isFinite(n)) return null;
      tokens.push(n);
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < raw.length && /[A-Za-z0-9_]/.test(raw[j])) j++;
      const name = raw.slice(i, j);
      if (name === 'W' || name === 'main_w') tokens.push(vars.W);
      else if (name === 'H' || name === 'main_h') tokens.push(vars.H);
      else if (name === 'w' || name === 'overlay_w') tokens.push(vars.w);
      else if (name === 'h' || name === 'overlay_h') tokens.push(vars.h);
      else return null;
      i = j;
      continue;
    }
    return null;
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const parseExpr = () => {
    let val = parseTerm();
    if (val == null) return null;
    while (peek() === '+' || peek() === '-') {
      const op = tokens[pos++];
      const rhs = parseTerm();
      if (rhs == null) return null;
      val = op === '+' ? val + rhs : val - rhs;
    }
    return val;
  };
  const parseTerm = () => {
    let val = parseUnary();
    if (val == null) return null;
    while (peek() === '*' || peek() === '/') {
      const op = tokens[pos++];
      const rhs = parseUnary();
      if (rhs == null || (op === '/' && rhs === 0)) return null;
      val = op === '*' ? val * rhs : val / rhs;
    }
    return val;
  };
  const parseUnary = () => {
    if (peek() === '+') { pos++; return parseUnary(); }
    if (peek() === '-') { pos++; const v = parseUnary(); return v == null ? null : -v; }
    return parseAtom();
  };
  const parseAtom = () => {
    const t = peek();
    if (typeof t === 'number') { pos++; return t; }
    if (t === '(') {
      pos++;
      const v = parseExpr();
      if (peek() !== ')') return null;
      pos++;
      return v;
    }
    return null;
  };

  const result = parseExpr();
  return pos === tokens.length && typeof result === 'number' && Number.isFinite(result) ? result : null;
}

// Convert overlay position/size to Jianying clip transform (center=0,0; range [-1,1]; +y is up).
function overlayClipSettings(ov, canvasW, canvasH) {
  const srcW = Number(ov.width) > 0 ? Number(ov.width) : canvasW;
  const srcH = Number(ov.height) > 0 ? Number(ov.height) : canvasH;
  const ovW = ov.displayWidth || srcW;
  const ovH = ov.displayWidth ? Math.max(2, 2 * Math.round(ovW * srcH / srcW / 2)) : srcH;
  // The editor first fits the source to its canvas. Keep native material dimensions.
  const fitScale = ov.displayWidth ? ovW / Math.min(canvasW, canvasH * srcW / srcH) : 1;
  const px = evalSimpleExpr(ov.x, { W: canvasW, H: canvasH, w: ovW, h: ovH });
  const py = evalSimpleExpr(ov.y, { W: canvasW, H: canvasH, w: ovW, h: ovH });
  const cx = px == null ? canvasW / 2 : px + ovW / 2;
  const cy = py == null ? canvasH / 2 : py + ovH / 2;
  const tx = Number(((cx - canvasW / 2) / (canvasW / 2)).toFixed(4));
  const ty = Number(((canvasH / 2 - cy) / (canvasH / 2)).toFixed(4));
  const scaleX = Number(ov.scaleX ?? ov.scale ?? fitScale);
  const scaleY = Number(ov.scaleY ?? ov.scale ?? fitScale);
  const alpha = ov.alpha == null ? 1 : Math.max(0, Math.min(1, Number(ov.alpha)));
  const rotation = Number(ov.rotation ?? 0) || 0;
  return {
    alpha,
    flip: { horizontal: false, vertical: false },
    rotation,
    scale: { x: scaleX, y: scaleY },
    transform: { x: Math.max(-2, Math.min(2, tx)), y: Math.max(-2, Math.min(2, ty)) }
  };
}

const round4 = n => Number(n.toFixed(4)) || 0; // never -0
const lerp = (a, b, k) => a + (b - a) * k;

// Where the renderer's crop puts the picture, in Jianying terms: scale 1 fits the whole source into the canvas,
// x/y move its centre in half canvases, +y is up. t: seconds into the clip.
function framingAt(c, t, canvasW, canvasH) {
  const srcW = Number(c.width) > 0 ? Number(c.width) : canvasW;
  const srcH = Number(c.height) > 0 ? Number(c.height) : canvasH;
  let scale = 1;
  let x = 0;
  let y = 0;
  if (c.fit === 'cover') {
    const fill = Math.max(canvasW / srcW, canvasH / srcH);
    scale = fill / Math.min(canvasW / srcW, canvasH / srcH);
    const points = Array.isArray(c.focus) ? c.focus : (c.focus ? [c.focus] : []);
    if (points.length) {
      const next = points.findIndex(p => (p.at ?? 0) > t);
      const b = points[next < 0 ? points.length - 1 : next];
      const a = next > 0 ? points[next - 1] : b;
      const k = a === b ? 0 : (t - (a.at ?? 0)) / (b.at - (a.at ?? 0));
      const shift = (size, canvas, focus) => {
        const crop = Math.min(size - canvas, Math.max(0, size * focus - canvas / 2));
        return (size - canvas - 2 * crop) / canvas;
      };
      x = shift(srcW * fill, canvasW, lerp(a.x, b.x, k));
      y = -shift(srcH * fill, canvasH, lerp(a.y, b.y, k));
    }
  }
  if (c.motion) {
    const { from, to } = c.motion;
    const k = Math.min(1, Math.max(0, t / Math.max(0.05, Number(c.clipDuration) || 0.05)));
    const zoom = lerp(from.zoom, to.zoom, k);
    x = zoom * x + (zoom - 1) * (1 - 2 * lerp(from.x, to.x, k));
    y = zoom * y - (zoom - 1) * (1 - 2 * lerp(from.y, to.y, k));
    scale *= zoom;
  }
  return { scale: round4(scale), x: round4(x), y: round4(y) };
}

// points: [[seconds into the segment, value], ...]
// Jianying times the keyframes of video and audio on the source file, not on the segment: a trimmed start shifts
// them and speed stretches them. Written in segment time, they end too early or fall outside the clip.
function keyframeTrack(property, points, source, target) {
  const rate = source.duration / target.duration;
  return {
    id: uuidUpper(),
    keyframe_list: points.map(([sec, value]) => ({
      curveType: 'Line',
      graphID: '',
      id: uuidUpper(),
      left_control: { x: 0, y: 0 },
      right_control: { x: 0, y: 0 },
      time_offset: Math.round(source.start + sec * 1_000_000 * rate),
      values: [round4(value)]
    })),
    material_id: '',
    property_type: property
  };
}

// Editable push-ins, pans and timed framing: a still clip setting, plus keyframes only where something moves.
// A constant push-in needs just its two ends, so that it stays easy to change by hand.
function framingKeyframes(c, { source_timerange: source, target_timerange: target }, canvasW, canvasH) {
  const durationSec = target.duration / 1_000_000;
  const start = framingAt(c, 0, canvasW, canvasH);
  const inside = (Array.isArray(c.focus) ? c.focus : []).map(p => p.at ?? 0).filter(t => t > 0.001 && t < durationSec - 0.001);
  const frames = [0, ...inside, durationSec].map(t => [t, framingAt(c, t, canvasW, canvasH)]);
  const moves = key => frames.some(([, f]) => f[key] !== start[key]);
  return {
    start,
    keyframes: [['KFTypeScaleX', 'scale'], ['KFTypePositionX', 'x'], ['KFTypePositionY', 'y']]
      .filter(([, key]) => moves(key))
      .map(([property, key]) => keyframeTrack(property, frames.map(([t, f]) => [t, f[key]]), source, target))
  };
}

// How the renderer's compressor sounds under a normal voice, as a volume envelope someone can edit.
export const DUCK_LEVEL = 0.45;
const DUCK_IN = 0.15;
const DUCK_OUT = 0.35;
const DUCK_MERGE = 0.8; // shorter pauses keep the music down

// ranges: [start, end] of speech in programme seconds. Returns [[seconds into the music, volume], ...], or [].
export function duckingEnvelope(ranges, { start = 0, duration, volume = 1 } = {}) {
  const spoken = [];
  for (const [s, e] of [...(ranges || [])].sort((a, b) => a[0] - b[0])) {
    const from = Math.max(0, s - start);
    const to = Math.min(duration, e - start);
    if (!(to - from > 0.05)) continue;
    const last = spoken.at(-1);
    if (last && from - last[1] < DUCK_MERGE) last[1] = Math.max(last[1], to);
    else spoken.push([from, to]);
  }
  const low = volume * DUCK_LEVEL;
  const points = [];
  for (const [from, to] of spoken) {
    if (from > 0.001) points.push([Math.max(0, from - DUCK_IN), from < DUCK_IN ? lerp(volume, low, 1 - from / DUCK_IN) : volume]);
    points.push([from, low], [to, low]);
    if (to < duration - 0.001) points.push([Math.min(duration, to + DUCK_OUT), lerp(low, volume, Math.min(1, (duration - to) / DUCK_OUT))]);
  }
  return points;
}

const DEFAULT_TEXT_POS = {
  title: [0.5, 0.5],
  subtitle: [0.5, 0.6],
  lower_third: [0.22, 0.76],
  tag: [0.85, 0.08],
  huazi: [0.5, 0.34],
  plain: [0.5, 0.8]
};

const NAMED_TEXT_POS = {
  center: [0.5, 0.5],
  top: [0.5, 0.12],
  bottom: [0.5, 0.8],
  top_left: [0.16, 0.1],
  top_right: [0.84, 0.1],
  bottom_left: [0.2, 0.76],
  bottom_right: [0.8, 0.76]
};

function textClipSettings(t) {
  let nx = 0.5;
  let ny = 0.8;
  if (t.x != null || t.y != null) {
    nx = t.x == null ? 0.5 : Number(t.x);
    ny = t.y == null ? 0.5 : Number(t.y);
  } else if (t.position && NAMED_TEXT_POS[t.position]) {
    [nx, ny] = NAMED_TEXT_POS[t.position];
  } else if (t.style && DEFAULT_TEXT_POS[t.style]) {
    [nx, ny] = DEFAULT_TEXT_POS[t.style];
  }
  const tx = Number(((nx - 0.5) * 2).toFixed(4));
  const ty = Number(((0.5 - ny) * 2).toFixed(4));
  const rotation = Number(t.rotate) || (t.style === 'huazi' ? -4 : 0);
  return {
    alpha: 1,
    flip: { horizontal: false, vertical: false },
    rotation,
    scale: { x: 1, y: 1 },
    transform: { x: tx, y: ty }
  };
}

// Pack timed segments into non-overlapping lanes (Jianying forbids overlapping segments on one track).
function packLanes(items) {
  const sorted = [...items].sort((a, b) => a.startUs - b.startUs || a.endUs - b.endUs);
  const lanes = [];
  for (const item of sorted) {
    let placed = false;
    for (const lane of lanes) {
      const last = lane[lane.length - 1];
      if (last.endUs <= item.startUs) {
        lane.push(item);
        placed = true;
        break;
      }
    }
    if (!placed) lanes.push([item]);
  }
  return lanes;
}

function buildTextMaterialContent(text, { colorRgb = [1, 1, 1], sizePt = 8, bold = false, strokeRgb = null, strokeWidth = 0 } = {}) {
  const style = {
    fill: {
      alpha: 1,
      content: {
        render_type: 'solid',
        solid: { alpha: 1, color: colorRgb }
      }
    },
    font: { id: '', path: '' },
    range: [0, text.length],
    size: sizePt,
    ...(bold ? { bold: true } : {}),
    ...(strokeRgb ? {
      strokes: [{
        content: { solid: { alpha: 1, color: strokeRgb } },
        width: strokeWidth || 0.08
      }]
    } : {})
  };
  return JSON.stringify({ styles: [style], text });
}

function rgbToHex(rgb = [1, 1, 1]) {
  const ch = i => Math.max(0, Math.min(255, Math.round((Number(rgb[i]) || 0) * 255))).toString(16).padStart(2, '0').toUpperCase();
  return `#${ch(0)}${ch(1)}${ch(2)}`;
}

function makeTextMaterial({
  id,
  text,
  type = 'text',
  colorRgb = [1, 1, 1],
  sizePt = 8,
  bold = false,
  strokeRgb = null,
  strokeWidth = 0,
  align = 1,
  letterSpacing = 0,
  lineMaxWidth = 0.82
}) {
  return {
    add_type: type === 'subtitle' ? 2 : 0,
    alignment: align,
    background_alpha: 1,
    background_color: '',
    background_height: 0.14,
    background_horizontal_offset: 0,
    background_round_radius: 0,
    background_style: 0,
    background_vertical_offset: 0,
    background_width: 0.14,
    bold_width: bold ? 0.008 : 0,
    border_alpha: 1,
    border_color: strokeRgb ? rgbToHex(strokeRgb) : '',
    border_width: strokeWidth || 0.08,
    check_flag: 7,
    content: buildTextMaterialContent(text, { colorRgb, sizePt, bold, strokeRgb, strokeWidth }),
    font_category_id: '',
    font_category_name: '',
    font_id: '',
    font_name: '',
    font_path: '',
    font_resource_id: '',
    font_size: sizePt,
    font_source_platform: 0,
    font_team_id: '',
    font_title: 'none',
    font_url: '',
    fonts: [],
    force_apply_line_max_width: false,
    global_alpha: 1,
    group_id: '',
    has_shadow: true,
    id,
    initial_scale: 1,
    is_rich_text: false,
    italic_degree: 0,
    ktv_color: '',
    language: '',
    layer_weight: 1,
    letter_spacing: letterSpacing,
    line_feed: 1,
    line_max_width: lineMaxWidth,
    line_spacing: 0.02,
    name: '',
    original_size: [],
    preset_category: '',
    preset_category_id: '',
    preset_has_set_alignment: false,
    preset_id: '',
    preset_index: 0,
    preset_name: '',
    recognize_task_id: '',
    recognize_type: 0,
    relevance_segment: [],
    shadow_alpha: 0.85,
    shadow_angle: -45,
    shadow_color: '#000000',
    shadow_distance: 5,
    shadow_point: { x: 0.6364, y: -0.6364 },
    shadow_smoothing: 0.45,
    shape_clip_x: false,
    shape_clip_y: false,
    style_name: '',
    sub_type: 0,
    subtitle_keywords: null,
    text_alpha: 1,
    text_color: rgbToHex(colorRgb),
    text_curve: null,
    text_preset_resource_id: '',
    text_size: 30,
    text_to_audio_ids: [],
    tts_auto_update: false,
    type,
    typesetting: 0,
    underline: false,
    underline_offset: 0.22,
    underline_width: 0.05,
    use_effect_default_color: true,
    words: { end_time: [], start_time: [], text: [] }
  };
}

function formatFallbackSrt(cues) {
  const ts = sec => {
    const ms = Math.max(0, Math.round((Number(sec) || 0) * 1000));
    const h = Math.floor(ms / 3_600_000);
    const m = Math.floor((ms % 3_600_000) / 60_000);
    const s = Math.floor((ms % 60_000) / 1000);
    const r = ms % 1000;
    const p = (n, w = 2) => String(n).padStart(w, '0');
    return `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`;
  };
  return cues
    .map((c, i) => `${i + 1}\n${ts(c.start)} --> ${ts(c.end)}\n${String(c.text || '').trim()}\n`)
    .join('\n');
}

// Detect the default Jianying Pro desktop drafts root for macOS / Windows (injectable for tests).
export function detectJianyingDraftRoot(
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir(),
  { existsSync = null } = {}
) {
  if (env?.OB_JIANYING_DRAFT_DIR) return path.resolve(env.OB_JIANYING_DRAFT_DIR);
  if (platform === 'darwin') {
    const modern = path.join(homeDir, 'Movies', 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft');
    const legacy = path.join(homeDir, 'Movies', 'JianyingPro Drafts');
    if (typeof existsSync === 'function') {
      if (existsSync(modern)) return modern;
      if (existsSync(legacy)) return legacy;
    }
    return legacy;
  }
  if (platform === 'win32') {
    const localAppData = env?.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
    return path.join(localAppData, 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft');
  }
  return null;
}

// Pure builder for a Jianying Pro root_meta_info.json all_draft_store entry.
export function buildRootMetaStoreEntry({
  draftId,
  draftName,
  draftDir,
  rootDir,
  coverFile = '',
  materialsSizeBytes = 0,
  durationUs = 0,
  createdUs = 0,
  modifiedUs = 0,
  newVersion = '110.0.0'
} = {}) {
  const nowUs = modifiedUs || Date.now() * 1000;
  return {
    cloud_draft_cover: false,
    cloud_draft_sync: false,
    draft_cloud_last_action_download: false,
    draft_cloud_purchase_info: '',
    draft_cloud_template_id: '',
    draft_cloud_tutorial_info: '',
    draft_cloud_videocut_purchase_info: '',
    draft_cover: coverFile ? path.join(draftDir, coverFile) : '',
    draft_fold_path: draftDir,
    draft_id: draftId,
    draft_is_ai_shorts: false,
    draft_is_cloud_temp_draft: false,
    draft_is_infinite_canvas_draft: false,
    draft_is_invisible: false,
    draft_is_pippit_draft: false,
    draft_is_web_article_video: false,
    draft_json_file: path.join(draftDir, 'draft_info.json'),
    draft_name: draftName,
    draft_new_version: newVersion,
    draft_root_path: rootDir,
    draft_timeline_materials_size: Math.max(0, Number(materialsSizeBytes) || 0),
    draft_type: '',
    draft_web_article_video_enter_from: '',
    pippit_avatar_url: '',
    pippit_extra_info: '',
    pippit_id: '',
    pippit_user_name: '',
    streaming_edit_draft_ready: true,
    tm_draft_cloud_completed: '',
    tm_draft_cloud_entry_id: -1,
    tm_draft_cloud_modified: 0,
    tm_draft_cloud_parent_entry_id: -1,
    tm_draft_cloud_space_id: -1,
    tm_draft_cloud_user_id: -1,
    tm_draft_create: createdUs || nowUs,
    tm_draft_modified: nowUs,
    tm_draft_removed: 0,
    tm_duration: Math.max(0, Number(durationUs) || 0)
  };
}

// Pure builder for a Jianying Pro v5.9+ multi-track draft package.
// Performs zero filesystem I/O so both OB-Nano (directory writer) and OpenBacklot (ZIP exporter) can share it.
export function buildJianyingDraft({
  name = 'ob-nano-draft',
  clips = [],
  width = 1080,
  height = 1920,
  fps = 24,
  totalDuration = 0,
  voiceover = null,
  bgm = null,
  bgmTracks = null,
  sfx = [],
  texts = [],
  overlays = [],
  cues = [],
  subtitleStyle = null,
  srtText = '',
  coverFile = '',
  materialsSizeBytes = 0,
  copyMedia = false,
  platform = process.platform,
  nowMs = Date.now(),
  draftDirPath = ''
} = {}) {
  const draftId = uuidUpper();
  const draftName = String(name || 'ob-nano-draft');
  const osTag = platform === 'win32' ? 'windows' : 'mac';
  const placeholderPrefix = `##_draftpath_placeholder_${draftId}_##`;

  const resourceMap = new Map();
  const usedResourceNames = new Set();
  const resourceCopies = [];

  const registerPath = absSrc => {
    const resolved = path.resolve(String(absSrc));
    if (!copyMedia) return resolved;
    const key = platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (!resourceMap.has(key)) {
      const fileName = safeResourceName(resolved, usedResourceNames);
      const relPath = `Resources/${fileName}`;
      resourceMap.set(key, `${placeholderPrefix}/${relPath}`);
      resourceCopies.push({ src: resolved, relPath });
    }
    return resourceMap.get(key);
  };

  const materials = {
    ai_translates: [],
    audio_balances: [],
    audio_effects: [],
    audio_fades: [],
    audio_track_indexes: [],
    audios: [],
    beats: [],
    canvases: [],
    chromas: [],
    color_curves: [],
    digital_humans: [],
    drafts: [],
    effects: [],
    flowers: [],
    green_screens: [],
    handwrites: [],
    hsl: [],
    images: [],
    log_color_wheels: [],
    loudnesses: [],
    manual_deformations: [],
    masks: [],
    material_animations: [],
    material_colors: [],
    multi_language_refs: [],
    placeholders: [],
    plugin_effects: [],
    primary_color_wheels: [],
    realtime_denoises: [],
    shapes: [],
    smart_crops: [],
    smart_relights: [],
    sound_channel_mappings: [],
    speeds: [],
    stickers: [],
    tail_leaders: [],
    text_templates: [],
    texts: [],
    time_marks: [],
    transitions: [],
    video_effects: [],
    video_trackings: [],
    videos: [],
    vocal_beautifys: [],
    vocal_separations: []
  };

  const metaMaterials = [];
  const seenMeta = new Set();
  const addMetaMaterial = ({ id, filePath, name: itemName, metetype, durationUs, w = 0, h = 0 }) => {
    const key = `${metetype}:${platform === 'win32' ? filePath.toLowerCase() : filePath}`;
    if (seenMeta.has(key)) return;
    seenMeta.add(key);
    metaMaterials.push({
      create_time: Math.floor(nowMs / 1000),
      duration: durationUs,
      extra_info: itemName,
      file_Path: filePath,
      height: h,
      id,
      import_time: Math.floor(nowMs / 1000),
      import_time_ms: nowMs * 1000,
      md5: '',
      metetype,
      roughcut_time_range: { duration: -1, start: -1 },
      sub_time_range: { duration: -1, start: -1 },
      type: 0,
      width: w
    });
  };

  const addSpeed = speedVal => {
    const id = uuidUpper();
    materials.speeds.push({ curve_speed: null, id, mode: 0, speed: Number(speedVal) || 1, type: 'speed' });
    return id;
  };
  const addCanvas = fitMode => {
    const id = uuidUpper();
    const isBlur = fitMode === 'blur' || fitMode === 'blur_bg';
    materials.canvases.push({
      album_image: '',
      blur: isBlur ? 0.375 : 0,
      color: '',
      id,
      image: '',
      image_id: '',
      image_name: '',
      source_platform: 0,
      team_id: '',
      type: isBlur ? 'canvas_blur' : 'canvas_color'
    });
    return id;
  };
  const addSoundChannel = () => {
    const id = uuidUpper();
    materials.sound_channel_mappings.push({ audio_channel_mapping: 0, id, is_config_open: false, type: '' });
    return id;
  };
  const addVocalSep = () => {
    const id = uuidUpper();
    materials.vocal_separations.push({ choice: 0, id, production_path: '', time_range: null, type: 'vocal_separation' });
    return id;
  };
  const addAudioFade = (fadeInSec, fadeOutSec) => {
    const inUs = toUs(fadeInSec);
    const outUs = toUs(fadeOutSec);
    if (inUs <= 0 && outUs <= 0) return null;
    const id = uuidUpper();
    materials.audio_fades.push({ fade_in_duration: inUs, fade_out_duration: outUs, fade_type: 0, id, type: 'audio_fade' });
    return id;
  };

  const makeVideoMaterial = ({ id, filePath, materialName, isPhoto, w, h, durationUs, hasAudio }) => ({
    aigc_type: 'none',
    audio_fade: null,
    cartoon_path: '',
    category_id: '',
    category_name: 'local',
    check_flag: 63487,
    crop: {
      lower_left_x: 0, lower_left_y: 1,
      lower_right_x: 1, lower_right_y: 1,
      upper_left_x: 0, upper_left_y: 0,
      upper_right_x: 1, upper_right_y: 0
    },
    crop_ratio: 'free',
    crop_scale: 1,
    duration: durationUs,
    extra_type_option: 0,
    formula_id: '',
    freeze: null,
    has_audio: Boolean(hasAudio && !isPhoto),
    height: h,
    id,
    intensifies_audio_path: '',
    intensifies_path: '',
    is_ai_generate_content: false,
    is_copyright: false,
    is_text_edit_overdub: false,
    is_unified_beauty_mode: false,
    local_id: '',
    local_material_id: '',
    material_id: '',
    material_name: materialName,
    material_url: '',
    matting: { flag: 0, has_use_quick_brush: false, has_use_quick_eraser: false, interactiveTime: [], path: '', strokes: [] },
    media_path: '',
    object_locked: null,
    origin_material_id: '',
    path: filePath,
    picture_from: 'none',
    picture_set_category_id: '',
    picture_set_category_name: '',
    request_id: '',
    reverse_intensifies_path: '',
    reverse_path: '',
    smart_motion: null,
    source: 0,
    source_platform: 0,
    stable: null,
    team_id: '',
    type: isPhoto ? 'photo' : 'video',
    video_algorithm: { algorithms: [], deflicker: null, motion_blur_config: null, noise_reduction: null, path: '', quality_enhance: null, time_range: null },
    width: w
  });

  const makeAudioMaterial = ({ id, filePath, materialName, type, durationUs }) => ({
    app_id: 0,
    category_id: '',
    category_name: 'local',
    check_flag: 1,
    copyright_limit_type: 'none',
    duration: durationUs,
    effect_id: '',
    formula_id: '',
    id,
    intensifies_path: '',
    is_ai_clone_tone: false,
    is_text_edit_overdub: false,
    is_ugc: false,
    local_material_id: '',
    music_id: '',
    name: materialName,
    path: filePath,
    query: '',
    request_id: '',
    resource_id: '',
    search_id: '',
    source_from: '',
    source_platform: 0,
    team_id: '',
    text_id: '',
    tone_category_id: '',
    tone_category_name: '',
    tone_effect_id: '',
    tone_effect_name: '',
    tone_platform: '',
    tone_second_category_id: '',
    tone_second_category_name: '',
    tone_speaker: '',
    tone_type: '',
    type,
    video_id: '',
    wave_points: []
  });

  const makeSegment = ({
    materialId,
    sourceRange = null,
    targetRange,
    speed = 1,
    volume = 1,
    clip = null,
    extraRefs = [],
    renderIndex = 0,
    isToneModify = false,
    keyframes = []
  }) => ({
    caption_info: null,
    cartoon: false,
    clip,
    common_keyframes: keyframes,
    enable_adjust: true,
    enable_color_correct_adjust: false,
    enable_color_curves: true,
    enable_color_match_adjust: false,
    enable_color_wheels: true,
    enable_lut: true,
    enable_smart_color_adjust: false,
    extra_material_refs: extraRefs,
    group_id: '',
    hdr_settings: { intensity: 1, mode: 1, nits: 1000 },
    id: uuidUpper(),
    intensifies_audio: false,
    is_placeholder: false,
    is_tone_modify: isToneModify,
    keyframe_refs: [],
    last_nonzero_volume: volume > 0 ? volume : 1,
    material_id: materialId,
    render_index: renderIndex,
    responsive_layout: { enable: false, horizontal_pos_layout: 0, size_layout: 0, target_follow: '', vertical_pos_layout: 0 },
    reverse: false,
    ...(sourceRange ? { source_timerange: sourceRange } : {}),
    speed,
    target_timerange: targetRange,
    template_id: '',
    template_scene: 'default',
    track_attribute: 0,
    track_render_index: 0,
    uniform_scale: { on: true, value: 1 },
    visible: true,
    volume
  });

  const mainVideoSegments = [];
  const mainClips = [];
  const overlayItems = [];
  const filmOverlayItems = [];
  const htmlTextItems = [];
  const addOverlay = (ov, baseSec, lengthSec, items, { muted = false } = {}) => {
    if (!ov?.absSrc) return;
    const ovLocalStart = Math.max(0, Number(ov.start ?? 0));
    const ovLocalEnd = Math.min(lengthSec, ov.end == null ? lengthSec : Number(ov.end));
    let ovDurSec = ovLocalEnd - ovLocalStart;
    if (!ov.still && Number(ov.duration) > 0) ovDurSec = Math.min(ovDurSec, Number(ov.duration));
    if (ovDurSec <= 0.04) return;
    const ovStartUs = toUs(baseSec + ovLocalStart);
    const ovDurUs = Math.max(40_000, toUs(ovDurSec));
    const ovSrcDurUs = ov.still ? Math.max(ovDurUs, 10_800_000_000) : Math.max(ovDurUs, toUs(Number(ov.duration) || ovDurSec));
    const ovFilePath = registerPath(ov.absSrc);
    const ovMatId = uuidUpper();
    const ovW = Number(ov.width) || width;
    const ovH = Number(ov.height) || height;
    const ovName = path.basename(ov.absSrc);

    materials.videos.push(makeVideoMaterial({
      id: ovMatId,
      filePath: ovFilePath,
      materialName: ovName,
      isPhoto: Boolean(ov.still),
      w: ovW,
      h: ovH,
      durationUs: ovSrcDurUs,
      hasAudio: Boolean(ov.hasAudio)
    }));
    addMetaMaterial({ id: ovMatId, filePath: ovFilePath, name: ovName, metetype: ov.still ? 'photo' : 'video', durationUs: ovSrcDurUs, w: ovW, h: ovH });

    items.push({
      startUs: ovStartUs,
      endUs: ovStartUs + ovDurUs,
      make: renderIndex => makeSegment({
        materialId: ovMatId,
        sourceRange: { start: 0, duration: ovDurUs },
        targetRange: { start: ovStartUs, duration: ovDurUs },
        speed: 1,
        volume: ov.hasAudio && !ov.displayWidth && !muted ? 1 : 0,
        clip: overlayClipSettings(ov, width, height),
        extraRefs: [addSpeed(1), addCanvas('contain'), addSoundChannel(), addVocalSep()],
        renderIndex
      })
    });
  };
  const dubItems = [];
  let maxEndUs = toUs(totalDuration);

  // 1) Main video track + per-clip overlays & dub audio
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    if (!c?.absSrc) continue;
    const trimStart = Math.max(0, Number(c.trimStart) || 0);
    const sourceDur = Math.max(0.05, Number(c.sourceDuration) || Number(c.clipDuration) || 1);
    const trimEnd = c.trimEnd != null ? Math.min(sourceDur, Number(c.trimEnd)) : sourceDur;
    const srcSpanSec = Math.max(0.05, trimEnd - trimStart);
    const clipDurSec = Math.max(0.05, Number(c.clipDuration) || srcSpanSec);
    const timelineStartSec = Math.max(0, Number(c.timelineStart) || 0);

    let startUs = toUs(timelineStartSec);
    const durUs = toUs(clipDurSec);
    const srcStartUs = toUs(trimStart);
    const srcDurUs = Math.max(1, toUs(srcSpanSec));
    const avgSpeed = Number((srcSpanSec / clipDurSec).toFixed(4));

    // Keep main video track segments strictly non-overlapping (Jianying forbids overlaps on V1).
    // When an overlapping transition (e.g. dissolve) pulls this clip earlier than the previous clip's end,
    // trim the previous segment's target/source duration by the overlap so total timeline stays in sync
    // with subtitles/audio while preserving the source handle for the Jianying transition.
    if (mainVideoSegments.length > 0) {
      const prev = mainVideoSegments[mainVideoSegments.length - 1];
      const prevEndUs = prev.target_timerange.start + prev.target_timerange.duration;
      if (startUs < prevEndUs) {
        const overlapUs = prevEndUs - startUs;
        if (prev.target_timerange.duration > overlapUs + 40_000) {
          prev.target_timerange.duration -= overlapUs;
          if (prev.source_timerange) {
            const cutSrcUs = Math.round(overlapUs * (prev.speed || 1));
            prev.source_timerange.duration = Math.max(40_000, prev.source_timerange.duration - cutSrcUs);
          }
        } else {
          startUs = prevEndUs;
        }
      }
    }

    maxEndUs = Math.max(maxEndUs, startUs + durUs);

    const isPhoto = Boolean(c.still || c.sourceKind === 'image');
    const filePath = registerPath(c.absSrc);
    const matId = uuidUpper();
    const matW = Number(c.width) || width;
    const matH = Number(c.height) || height;
    const matDurUs = Math.max(srcStartUs + srcDurUs, toUs(sourceDur));
    const matName = c.id ? `${c.id}${path.extname(c.absSrc)}` : path.basename(c.absSrc);

    materials.videos.push(makeVideoMaterial({
      id: matId,
      filePath,
      materialName: matName,
      isPhoto,
      w: matW,
      h: matH,
      durationUs: matDurUs,
      hasAudio: Boolean(c.hasAudio)
    }));
    addMetaMaterial({ id: matId, filePath, name: matName, metetype: isPhoto ? 'photo' : 'video', durationUs: matDurUs, w: matW, h: matH });

    const extraRefs = [addSpeed(avgSpeed), addCanvas(c.fit), addSoundChannel(), addVocalSep()];
    const tr = i > 0 ? c.transitionIn : null;
    if (tr && tr.type && tr.type !== 'none' && tr.type !== 'cut') {
      const trId = uuidUpper();
      const trDurUs = Math.max(100_000, toUs(c.dissolveDur || Number(tr.duration) || 0.25));
      materials.transitions.push({
        category_id: '',
        category_name: '',
        duration: trDurUs,
        effect_id: '',
        id: trId,
        is_overlap: true,
        name: String(tr.type),
        path: '',
        platform: 'all',
        request_id: '',
        resource_id: '',
        type: 'transition'
      });
      extraRefs.push(trId);
    }

    const mutedMain = c.audioMode === 'mute' || c.audioMode === 'dub' || !c.hasAudio;
    mainVideoSegments.push(makeSegment({
      materialId: matId,
      sourceRange: { start: srcStartUs, duration: srcDurUs },
      targetRange: { start: startUs, duration: durUs },
      speed: avgSpeed,
      volume: mutedMain ? 0 : 1,
      clip: { alpha: 1, flip: { horizontal: false, vertical: false }, rotation: 0, scale: { x: 1, y: 1 }, transform: { x: 0, y: 0 } },
      extraRefs,
      renderIndex: 0
    }));
    mainClips.push(c);

    // Per-clip overlays (PiP / transparent alpha .mov / .webm / .png)
    for (const ov of Array.isArray(c.overlays) ? c.overlays : []) addOverlay(ov, timelineStartSec, clipDurSec, overlayItems);

    // Per-clip dub audio (with J/L-cut offsets)
    if (c.absDub) {
      const jLead = Math.max(0, Number(c.jCutSec) || 0);
      const lTail = Math.max(0, Number(c.lCutSec) || 0);
      const dubStartSec = Math.max(0, timelineStartSec - jLead);
      const maxSpanSec = clipDurSec + (timelineStartSec - dubStartSec) + lTail;
      const dubDurSec = Number(c.dubDuration) > 0 ? Math.min(Number(c.dubDuration), maxSpanSec) : maxSpanSec;
      const dubStartUs = toUs(dubStartSec);
      const dubDurUs = Math.max(40_000, toUs(dubDurSec));
      const dubSrcDurUs = Math.max(dubDurUs, toUs(Number(c.dubDuration) || dubDurSec));
      const dubPath = registerPath(c.absDub);
      const dubMatId = uuidUpper();
      const dubName = `${c.id || `c${i + 1}`}-dub${path.extname(c.absDub)}`;
      materials.audios.push(makeAudioMaterial({ id: dubMatId, filePath: dubPath, materialName: dubName, type: 'extract_music', durationUs: dubSrcDurUs }));
      addMetaMaterial({ id: dubMatId, filePath: dubPath, name: dubName, metetype: 'music', durationUs: dubSrcDurUs });

      dubItems.push({
        startUs: dubStartUs,
        endUs: dubStartUs + dubDurUs,
        trackName: '配音',
        make: () => makeSegment({
          materialId: dubMatId,
          sourceRange: { start: 0, duration: dubDurUs },
          targetRange: { start: dubStartUs, duration: dubDurUs },
          speed: 1,
          volume: 1,
          clip: null,
          extraRefs: [addSpeed(1), addSoundChannel(), addVocalSep()],
          renderIndex: 0
        })
      });
    }
  }

  // Framing goes last: a transition into the next clip may have shortened the segment.
  mainVideoSegments.forEach((segment, i) => {
    const { start, keyframes } = framingKeyframes(mainClips[i], segment, width, height);
    segment.clip.scale = { x: start.scale, y: start.scale };
    segment.clip.transform = { x: start.x, y: start.y };
    segment.common_keyframes = keyframes;
  });

  // 1b) Top-level voiceover / narration track(s)
  const voList = Array.isArray(voiceover) ? voiceover : (voiceover?.absSrc || voiceover?.file ? [voiceover] : []);
  for (const vo of voList) {
    const src = vo?.absSrc || vo?.file;
    if (!src) continue;
    const startUs = toUs(vo.at ?? vo.start ?? 0);
    const maxRemUs = Math.max(40_000, maxEndUs - startUs);
    const rawDurUs = Number(vo.duration) > 0 ? toUs(vo.duration) : maxRemUs;
    const durUs = Math.max(40_000, Math.min(rawDurUs, maxRemUs));
    const srcDurUs = Math.max(durUs, rawDurUs);
    const vPath = registerPath(src);
    const vMatId = uuidUpper();
    const vName = vo.name || path.basename(src);
    materials.audios.push(makeAudioMaterial({ id: vMatId, filePath: vPath, materialName: vName, type: 'extract_music', durationUs: srcDurUs }));
    addMetaMaterial({ id: vMatId, filePath: vPath, name: vName, metetype: 'music', durationUs: srcDurUs });

    const extraRefs = [addSpeed(1), addSoundChannel(), addVocalSep()];
    const fadeId = addAudioFade(vo.fadeIn || 0, vo.fadeOut || 0);
    if (fadeId) extraRefs.push(fadeId);

    dubItems.push({
      startUs,
      endUs: startUs + durUs,
      trackName: vo.name || '旁白',
      make: () => makeSegment({
        materialId: vMatId,
        sourceRange: { start: 0, duration: durUs },
        targetRange: { start: startUs, duration: durUs },
        speed: 1,
        volume: Math.max(0, Math.min(2, Number(vo.volume ?? 1))),
        clip: null,
        extraRefs,
        renderIndex: 0
      })
    });
  }

  // Film overlays run on programme time, above the clips and below the titles; the film does not play their sound.
  for (const ov of Array.isArray(overlays) ? overlays : []) addOverlay(ov, 0, totalDuration, filmOverlayItems, { muted: true });

  // 2) Text / Huazi layers (native rich text track; pure HTML layers with rendered PNG go to overlay track)
  const textItems = [];
  for (const t of Array.isArray(texts) ? texts : []) {
    const startUs = toUs(t.start);
    const endUs = toUs(t.end);
    if (endUs - startUs < 40_000) continue;
    const durUs = endUs - startUs;
    if (t.text == null && t.pngPath) {
      const pngFilePath = registerPath(t.pngPath);
      const pngMatId = uuidUpper();
      const pngName = path.basename(t.pngPath);
      const pngDurUs = Math.max(durUs, 10_800_000_000);
      materials.videos.push(makeVideoMaterial({
        id: pngMatId,
        filePath: pngFilePath,
        materialName: pngName,
        isPhoto: true,
        w: width,
        h: height,
        durationUs: pngDurUs,
        hasAudio: false
      }));
      addMetaMaterial({ id: pngMatId, filePath: pngFilePath, name: pngName, metetype: 'photo', durationUs: pngDurUs, w: width, h: height });
      htmlTextItems.push({
        startUs,
        endUs,
        make: renderIndex => makeSegment({
          materialId: pngMatId,
          sourceRange: { start: 0, duration: durUs },
          targetRange: { start: startUs, duration: durUs },
          speed: 1,
          volume: 0,
          clip: { alpha: 1, flip: { horizontal: false, vertical: false }, rotation: 0, scale: { x: 1, y: 1 }, transform: { x: 0, y: 0 } },
          extraRefs: [addSpeed(1), addCanvas('contain'), addSoundChannel(), addVocalSep()],
          renderIndex
        })
      });
      continue;
    }
    const rawText = String(t.text || '').trim();
    if (!rawText) continue;
    const contentText = t.vertical && !rawText.includes('\n') ? [...rawText].join('\n') : rawText;
    const tMatId = uuidUpper();
    const isHuazi = t.style === 'huazi';
    const isTitle = t.style === 'title';
    const defaultRgb = isHuazi ? [1, 0.8824, 0.302] : [1, 1, 1];
    const colorRgb = t.color ? parseCssColorRgb(t.color, defaultRgb) : defaultRgb;
    const sizePt = t.size ? Math.max(4, Math.min(36, Number((Number(t.size) / 6).toFixed(2)))) : (isTitle || isHuazi ? 14 : 8);
    const letterSpacing = Number.isFinite(Number(t.letterSpacing)) && Number(t.letterSpacing) > 0
      ? Number((Number(t.letterSpacing) / 100).toFixed(3))
      : 0;
    materials.texts.push(makeTextMaterial({
      id: tMatId,
      text: contentText,
      type: 'text',
      colorRgb,
      sizePt,
      bold: isTitle || isHuazi || t.style === 'tag',
      strokeRgb: isHuazi ? [0.086, 0.086, 0.086] : null,
      strokeWidth: isHuazi ? 0.12 : 0.08,
      letterSpacing
    }));
    textItems.push({
      startUs,
      endUs,
      make: renderIndex => makeSegment({
        materialId: tMatId,
        targetRange: { start: startUs, duration: durUs },
        clip: textClipSettings(t),
        renderIndex
      })
    });
  }

  // 3) Subtitle track
  const subColorRgb = subtitleStyle?.color ? parseCssColorRgb(subtitleStyle.color, [1, 1, 1]) : [1, 1, 1];
  const subSizePt = subtitleStyle?.sizePt != null && Number.isFinite(Number(subtitleStyle.sizePt))
    ? Math.max(4, Math.min(24, Number(subtitleStyle.sizePt)))
    : (subtitleStyle?.fontSize != null && Number.isFinite(Number(subtitleStyle.fontSize))
      ? Math.max(4, Math.min(24, Number((Number(subtitleStyle.fontSize) / 8).toFixed(2))))
      : 7);
  const subTransformY = subtitleStyle?.y != null && Number.isFinite(Number(subtitleStyle.y))
    ? Number(((0.5 - Number(subtitleStyle.y)) * 2).toFixed(4))
    : (subtitleStyle?.marginBottom != null && Number.isFinite(Number(subtitleStyle.marginBottom))
      ? Number(((Number(subtitleStyle.marginBottom) - 0.5) * 2).toFixed(4))
      : -0.78);
  const subLineMaxWidth = subtitleStyle?.lineMaxWidth != null && Number.isFinite(Number(subtitleStyle.lineMaxWidth))
    ? Math.max(0.4, Math.min(0.98, Number(subtitleStyle.lineMaxWidth)))
    : 0.85;
  const subtitleItems = [];
  for (const cue of Array.isArray(cues) ? cues : []) {
    const contentText = String(cue?.text || '').trim();
    if (!contentText) continue;
    const startUs = toUs(cue.start);
    const endUs = toUs(cue.end);
    if (endUs - startUs < 40_000) continue;
    const durUs = endUs - startUs;
    const sMatId = uuidUpper();
    materials.texts.push(makeTextMaterial({
      id: sMatId,
      text: contentText,
      type: 'subtitle',
      colorRgb: subColorRgb,
      sizePt: subSizePt,
      bold: false,
      strokeRgb: [0, 0, 0],
      strokeWidth: 0.08,
      lineMaxWidth: subLineMaxWidth
    }));
    subtitleItems.push({
      startUs,
      endUs,
      make: renderIndex => makeSegment({
        materialId: sMatId,
        targetRange: { start: startUs, duration: durUs },
        clip: { alpha: 1, flip: { horizontal: false, vertical: false }, rotation: 0, scale: { x: 1, y: 1 }, transform: { x: 0, y: subTransformY } },
        renderIndex
      })
    });
  }

  // 4) SFX tracks
  const sfxItems = [];
  for (const s of Array.isArray(sfx) ? sfx : []) {
    const src = s?.absSrc || s?.file;
    if (!src) continue;
    const startUs = toUs(s.at);
    const durSec = Math.max(0.1, Number(s.duration) || 1.2);
    const durUs = toUs(durSec);
    const sPath = registerPath(src);
    const sMatId = uuidUpper();
    const sName = s.name || s.label || path.basename(src);
    materials.audios.push(makeAudioMaterial({ id: sMatId, filePath: sPath, materialName: sName, type: 'sound', durationUs: durUs }));
    addMetaMaterial({ id: sMatId, filePath: sPath, name: sName, metetype: 'music', durationUs: durUs });

    sfxItems.push({
      startUs,
      endUs: startUs + durUs,
      trackName: s.name || s.label || '',
      make: () => makeSegment({
        materialId: sMatId,
        sourceRange: { start: 0, duration: durUs },
        targetRange: { start: startUs, duration: durUs },
        speed: 1,
        volume: Math.max(0, Math.min(2, Number(s.volume ?? 0.7))),
        clip: null,
        extraRefs: [addSpeed(1), addSoundChannel(), addVocalSep()],
        renderIndex: 0
      })
    });
  }

  // 5) BGM track(s)
  const bgmList = Array.isArray(bgmTracks) && bgmTracks.length
    ? bgmTracks
    : (bgm?.absSrc || bgm?.file ? [bgm] : []);
  const bgmItems = [];
  for (const b of bgmList) {
    const src = b?.absSrc || b?.file;
    if (!src) continue;
    const targetStartUs = toUs(b.start || 0);
    const targetEndUs = b.end != null ? toUs(b.end) : maxEndUs;
    const durUs = Math.max(100_000, targetEndUs - targetStartUs);
    const srcFromUs = toUs(b.from || 0);
    const matDurUs = Math.max(srcFromUs + durUs, toUs(Number(b.duration) || 0));
    const bPath = registerPath(src);
    const bMatId = uuidUpper();
    const bName = b.name || path.basename(src);
    materials.audios.push(makeAudioMaterial({ id: bMatId, filePath: bPath, materialName: bName, type: 'music', durationUs: matDurUs }));
    addMetaMaterial({ id: bMatId, filePath: bPath, name: bName, metetype: 'music', durationUs: matDurUs });

    const extraRefs = [addSpeed(1), addSoundChannel(), addVocalSep()];
    const fadeId = addAudioFade(b.fadeIn || 0, b.fadeOut || 0);
    if (fadeId) extraRefs.push(fadeId);

    const volume = Math.max(0, Math.min(2, Number(b.volume ?? 0.14)));
    const envelope = duckingEnvelope(b.duckRanges, { start: targetStartUs / 1_000_000, duration: durUs / 1_000_000, volume });

    const sourceRange = { start: srcFromUs, duration: durUs };
    const targetRange = { start: targetStartUs, duration: durUs };

    bgmItems.push({
      startUs: targetStartUs,
      endUs: targetStartUs + durUs,
      trackName: b.name || '',
      make: () => makeSegment({
        keyframes: envelope.length ? [keyframeTrack('KFTypeVolume', envelope, sourceRange, targetRange)] : [],
        materialId: bMatId,
        sourceRange,
        targetRange,
        speed: 1,
        volume,
        clip: null,
        extraRefs,
        renderIndex: 0
      })
    });
  }

  // Assemble non-overlapping tracks in Jianying layer order:
  // Main Video (V1) -> Overlay/PiP Videos (V2+) -> Audio (Dub/Voiceover, SFX, BGM) -> Texts -> Subtitles
  const tracks = [];
  const makeTrack = (type, segments, { name = '', flag = 0 } = {}) => ({
    attribute: 0,
    flag,
    id: uuidUpper(),
    is_default_name: !name,
    name,
    segments,
    type
  });
  const laneTrackName = (lane, baseLabel, idx, total) => {
    const custom = [...new Set(lane.map(it => it.trackName).filter(Boolean))];
    if (custom.length === 1) return custom[0];
    return total > 1 ? `${baseLabel} ${idx + 1}` : baseLabel;
  };

  tracks.push(makeTrack('video', mainVideoSegments, { name: '主画面' }));
  const overlayLanes = filmOverlayItems.length
    ? [overlayItems, filmOverlayItems, htmlTextItems].flatMap(items => (items.length ? packLanes(items) : []))
    : packLanes([...overlayItems, ...htmlTextItems]);
  for (let idx = 0; idx < overlayLanes.length; idx++) {
    const rIdx = 11000 + idx;
    tracks.push(makeTrack('video', overlayLanes[idx].map(it => it.make(rIdx)), {
      name: overlayLanes.length > 1 ? `叠加图层 ${idx + 1}` : '叠加图层'
    }));
  }

  const dubLanes = packLanes(dubItems);
  for (let idx = 0; idx < dubLanes.length; idx++) {
    tracks.push(makeTrack('audio', dubLanes[idx].map(it => it.make()), {
      name: laneTrackName(dubLanes[idx], '配音', idx, dubLanes.length)
    }));
  }
  const sfxLanes = packLanes(sfxItems);
  for (let idx = 0; idx < sfxLanes.length; idx++) {
    tracks.push(makeTrack('audio', sfxLanes[idx].map(it => it.make()), {
      name: laneTrackName(sfxLanes[idx], '音效', idx, sfxLanes.length)
    }));
  }
  const bgmLanes = packLanes(bgmItems);
  for (let idx = 0; idx < bgmLanes.length; idx++) {
    tracks.push(makeTrack('audio', bgmLanes[idx].map(it => it.make()), {
      name: laneTrackName(bgmLanes[idx], '配乐', idx, bgmLanes.length)
    }));
  }

  const textLanes = packLanes(textItems);
  for (let idx = 0; idx < textLanes.length; idx++) {
    tracks.push(makeTrack('text', textLanes[idx].map(it => it.make(14000 + idx)), {
      name: textLanes.length > 1 ? `文字 ${idx + 1}` : '文字'
    }));
  }
  const subtitleLanes = packLanes(subtitleItems);
  for (let idx = 0; idx < subtitleLanes.length; idx++) {
    tracks.push(makeTrack('text', subtitleLanes[idx].map(it => it.make(15000 + idx)), {
      name: subtitleLanes.length > 1 ? `字幕 ${idx + 1}` : '字幕'
    }));
  }

  const platformInfo = {
    app_id: 3704,
    app_source: 'lv',
    app_version: '5.9.0',
    os: osTag
  };

  const draftContent = {
    canvas_config: { background: null, height, ratio: ratioLabel(width, height), width },
    color_space: 0,
    config: {
      adjust_max_index: 1,
      attachment_info: [],
      combination_max_index: 1,
      export_range: null,
      extract_audio_last_index: 1,
      lyrics_recognition_id: '',
      lyrics_sync: true,
      lyrics_taskinfo: [],
      maintrack_adsorb: true,
      material_save_mode: 0,
      multi_language_current: 'none',
      multi_language_list: [],
      multi_language_main: 'none',
      multi_language_mode: 'none',
      original_sound_last_index: 1,
      record_audio_last_index: 1,
      sticker_max_index: 1,
      subtitle_keywords_config: null,
      subtitle_recognition_id: '',
      subtitle_sync: true,
      subtitle_taskinfo: [],
      system_font_list: [],
      video_mute: false,
      zoom_info_params: null
    },
    cover: null,
    create_time: Math.floor(nowMs / 1000),
    duration: maxEndUs,
    extra_info: null,
    fps,
    free_render_index_mode_on: false,
    group_container: null,
    id: draftId,
    keyframe_graph_list: [],
    keyframes: { adjusts: [], audios: [], effects: [], filters: [], handwrites: [], stickers: [], texts: [], videos: [] },
    last_modified_platform: platformInfo,
    materials,
    mutable_config: null,
    name: draftName,
    new_version: '110.0.0',
    platform: platformInfo,
    relationships: [],
    render_index_track_mode_on: true,
    retouch_cover: null,
    source: 'default',
    static_cover_image_path: '',
    time_marks: null,
    tracks,
    update_time: Math.floor(nowMs / 1000),
    version: 360000
  };

  const nowUs = nowMs * 1000;
  const draftRootPath = draftDirPath ? path.dirname(draftDirPath) : '';
  const draftMeta = {
    cloud_package_completed_time: '',
    draft_cloud_capcut_purchase_info: '',
    draft_cloud_last_action_download: false,
    draft_cloud_materials: [],
    draft_cloud_purchase_info: '',
    draft_cloud_template_id: '',
    draft_cloud_tutorial_info: '',
    draft_cloud_videocut_purchase_info: '',
    draft_cover: coverFile || '',
    draft_deeplink_url: '',
    draft_enterprise_info: { draft_enterprise_extra: '', draft_enterprise_id: '', draft_enterprise_name: '', enterprise_material: [] },
    draft_fold_path: draftDirPath,
    draft_id: draftId,
    draft_is_ai_packaging_used: false,
    draft_is_ai_shorts: false,
    draft_is_ai_translate: false,
    draft_is_article_video_draft: false,
    draft_is_from_deeplink: 'false',
    draft_is_invisible: false,
    draft_materials: [
      { type: 0, value: metaMaterials },
      { type: 1, value: [] },
      { type: 2, value: [] },
      { type: 3, value: [] },
      { type: 6, value: [] },
      { type: 7, value: [] },
      { type: 8, value: [] }
    ],
    draft_materials_copied_info: [],
    draft_name: draftName,
    draft_new_version: '',
    draft_removable_storage_device: '',
    draft_root_path: draftRootPath,
    draft_segment_extra_info: [],
    draft_timeline_materials_size_: Math.max(0, Number(materialsSizeBytes) || 0),
    draft_type: '',
    tm_draft_cloud_completed: '',
    tm_draft_cloud_modified: 0,
    tm_draft_create: nowUs,
    tm_draft_modified: nowUs,
    tm_draft_removed: 0,
    tm_duration: maxEndUs
  };

  const virtualStore = {
    draft_materials: [],
    draft_virtual_store: [
      { type: 0, value: [{ creation_time: Math.floor(nowMs / 1000), display_name: '', filter_type: 0, id: '', import_time: Math.floor(nowMs / 1000), import_time_us: nowUs, sort_sub_type: 0, sort_type: 0 }] },
      { type: 1, value: [] },
      { type: 2, value: [] }
    ]
  };

  const draftJson = JSON.stringify(draftContent, null, 2) + '\n';
  const metaJson = JSON.stringify(draftMeta, null, 2) + '\n';
  const virtualJson = JSON.stringify(virtualStore, null, 2) + '\n';
  const finalSrt = srtText && srtText.trim()
    ? srtText
    : (Array.isArray(cues) && cues.length ? formatFallbackSrt(cues) : '');

  const moving = mainVideoSegments.filter(s => s.common_keyframes.length).length;
  const ducked = bgmItems.length > 0 && bgmList.some(b => b?.duckRanges?.length);
  const readme = [
    `OpenBacklot Nano 剪映多轨草稿包：${draftName}`,
    '',
    '使用方法：将本草稿文件夹整体复制到剪映专业版草稿目录（或在 timeline.output 中设置 nleInstall: true 自动写入）后，重新打开剪映即可继续精修：',
    '- macOS（新版）：~/Movies/JianyingPro/User Data/Projects/com.lveditor.draft/',
    '- macOS（旧版）：~/Movies/JianyingPro Drafts/',
    '- Windows：%LOCALAPPDATA%\\JianyingPro\\User Data\\Projects\\com.lveditor.draft\\',
    '',
    ...(moving || ducked ? [`可调关键帧：${[moving && `${moving} 段画面的缩放和位置`, ducked && '配乐避让人声的音量'].filter(Boolean).join('、')}。`] : []),
    `包含轨道：主视频 1 轨，画中画/透明叠加 ${overlayLanes.length} 轨，配音 ${dubLanes.length} 轨，音效 ${sfxLanes.length} 轨，BGM ${bgmLanes.length} 轨，文字/花字 ${textLanes.length} 轨，字幕 ${subtitleLanes.length} 轨。`,
    copyMedia
      ? '素材模式：已自包含复制至 Resources/（支持跨机迁移与 macOS 沙盒直接打开）。'
      : '素材模式：引用本机原始素材路径（如需拷贝给他人或规避 macOS 沙盒权限，可在 timeline.output 中开启 nleCopyMedia: true）。',
    ''
  ].join('\n');

  const files = [
    { relPath: 'draft_info.json', content: draftJson },
    { relPath: 'draft_content.json', content: draftJson },
    { relPath: 'draft_meta_info.json', content: metaJson },
    { relPath: 'draft_virtual_store.json', content: virtualJson },
    { relPath: 'README.txt', content: readme },
    ...(finalSrt ? [{ relPath: 'subtitles.srt', content: finalSrt }] : [])
  ];

  return {
    draftId,
    draftName,
    draftContent,
    draftMeta,
    files,
    resourceCopies,
    summary: {
      videoTracks: 1,
      overlayTracks: overlayLanes.length,
      dubTracks: dubLanes.length,
      sfxTracks: sfxLanes.length,
      bgmTracks: bgmLanes.length,
      textTracks: textLanes.length,
      subtitleTracks: subtitleLanes.length,
      materialCount: materials.videos.length + materials.audios.length + materials.texts.length,
      durationUs: maxEndUs,
      copyMedia: Boolean(copyMedia)
    }
  };
}
