// Pure, zero-dependency parameterized motion recipe contract for OB-Nano & OpenBacklot.
// Validates portable recipe.json manifests, merges typed parameter overrides, builds safe
// window.__obParams / window.__obMeta injection scripts, and formats ob_wiki index notes.
import path from 'node:path';

export const RECIPE_KINDS = Object.freeze(['html', 'product', 'sfx']);
export const PARAM_TYPES = Object.freeze(['string', 'number', 'boolean', 'color', 'enum', 'array', 'object', 'file']);
const VALID_ASPECTS = new Set(['9:16', '16:9', '4:3', '3:4', '21:9', '1:1', '4:5']);
const VALID_RESOLUTIONS = new Set(['540p', '720p', '1080p']);
const COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const MAX_PARAMS_BYTES = 64 * 1024;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message) {
  throw new Error(message);
}

// Reject absolute paths, Windows drive letters, UNC paths, and parent-directory traversal.
export function isSafeRelativeEntry(entry) {
  if (typeof entry !== 'string') return false;
  const trimmed = entry.trim();
  if (!trimmed || trimmed.includes('\0')) return false;
  if (/^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\')) return false;
  if (path.isAbsolute(trimmed)) return false;
  const segments = trimmed.split(/[\\/]+/);
  return segments.every(seg => seg !== '..' && seg !== '');
}

function validateParamSpec(key, spec) {
  if (!isPlainObject(spec)) fail(`paramsSchema.${key} 须为对象`);
  const type = String(spec.type || 'string').trim().toLowerCase();
  if (!PARAM_TYPES.includes(type)) fail(`paramsSchema.${key}.type 须为 ${PARAM_TYPES.join(' / ')}`);
  if (type === 'enum' && (!Array.isArray(spec.values) || spec.values.length === 0)) {
    fail(`paramsSchema.${key} 为 enum 时须提供非空 values 数组`);
  }
  if (spec.min != null && !Number.isFinite(Number(spec.min))) fail(`paramsSchema.${key}.min 须为有限数字`);
  if (spec.max != null && !Number.isFinite(Number(spec.max))) fail(`paramsSchema.${key}.max 须为有限数字`);
  if (spec.min != null && spec.max != null && Number(spec.min) > Number(spec.max)) {
    fail(`paramsSchema.${key}.min 不能大于 max`);
  }
  return {
    type,
    ...(spec.min != null ? { min: Number(spec.min) } : {}),
    ...(spec.max != null ? { max: Number(spec.max) } : {}),
    ...(Array.isArray(spec.values) ? { values: [...spec.values] } : {}),
    ...(spec.required === true ? { required: true } : {}),
    ...(typeof spec.description === 'string' && spec.description.trim() ? { description: spec.description.trim() } : {})
  };
}

export function validateMotionRecipe(raw) {
  if (!isPlainObject(raw)) fail('动效配方须为 JSON 对象');
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || name.length > 64) fail('动效配方缺少合法 name（1–64 字符）');
  const kind = String(raw.kind || 'html').trim().toLowerCase();
  if (!RECIPE_KINDS.includes(kind)) fail(`动效配方 kind 须为 ${RECIPE_KINDS.join(' / ')}`);

  let entry = null;
  if (kind === 'html') {
    if (!isSafeRelativeEntry(raw.entry)) {
      fail('html 动效配方 entry 须为配方目录内的相对路径（不允许绝对路径或 ..）');
    }
    entry = raw.entry.trim();
  } else if (raw.entry != null) {
    if (!isSafeRelativeEntry(raw.entry)) fail('动效配方 entry 须为安全相对路径');
    entry = raw.entry.trim();
  }

  if (raw.aspect != null && !VALID_ASPECTS.has(raw.aspect)) fail(`动效配方 aspect 无效：${raw.aspect}`);
  if (raw.resolution != null && !VALID_RESOLUTIONS.has(raw.resolution)) fail(`动效配方 resolution 无效：${raw.resolution}`);
  if (raw.duration != null) {
    const d = Number(raw.duration);
    if (!Number.isFinite(d) || d < 0.5 || d > 30) fail('动效配方 duration 须在 0.5–30 秒之间');
  }
  if (raw.fps != null) {
    const f = Number(raw.fps);
    if (!Number.isInteger(f) || f < 12 || f > 60) fail('动效配方 fps 须为 12–60 的整数');
  }
  if (raw.transparent != null && typeof raw.transparent !== 'boolean') fail('动效配方 transparent 须为布尔值');
  if (raw.animate != null && typeof raw.animate !== 'boolean') fail('动效配方 animate 须为布尔值');

  let paramsSchema = null;
  if (raw.paramsSchema != null) {
    if (!isPlainObject(raw.paramsSchema)) fail('动效配方 paramsSchema 须为对象');
    paramsSchema = {};
    for (const [k, spec] of Object.entries(raw.paramsSchema)) {
      if (!k || k.length > 64) fail(`paramsSchema 字段名无效：${k}`);
      paramsSchema[k] = validateParamSpec(k, spec);
    }
  }

  const defaults = raw.defaults == null ? {} : (isPlainObject(raw.defaults) ? { ...raw.defaults } : fail('动效配方 defaults 须为对象'));
  const tags = Array.isArray(raw.tags) ? raw.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 16) : [];
  const limits = Array.isArray(raw.limits)
    ? raw.limits.map(s => String(s).trim()).filter(Boolean)
    : (typeof raw.limits === 'string' && raw.limits.trim() ? [raw.limits.trim()] : []);

  return {
    name,
    kind,
    ...(entry ? { entry } : {}),
    ...(typeof raw.description === 'string' && raw.description.trim() ? { description: raw.description.trim() } : {}),
    ...(raw.aspect != null ? { aspect: raw.aspect } : {}),
    ...(raw.resolution != null ? { resolution: raw.resolution } : {}),
    ...(raw.duration != null ? { duration: Number(raw.duration) } : {}),
    ...(raw.fps != null ? { fps: Number(raw.fps) } : {}),
    ...(raw.transparent != null ? { transparent: raw.transparent } : {}),
    ...(raw.animate != null ? { animate: raw.animate } : {}),
    ...(paramsSchema ? { paramsSchema } : {}),
    defaults,
    tags,
    limits
  };
}

function checkParamValue(key, value, spec) {
  if (value === undefined || value === null) {
    if (spec.required) fail(`缺少必填动效参数：${key}`);
    return value;
  }
  switch (spec.type) {
    case 'string':
      if (typeof value !== 'string') fail(`动效参数 ${key} 须为字符串`);
      return value;
    case 'file': // a picture or sound; ob_synth resolves the path and hands the page a file:// address
      if (typeof value !== 'string' || !value.trim()) fail(`动效参数 ${key} 须为文件路径`);
      return value.trim();
    case 'number': {
      const n = Number(value);
      if (typeof value !== 'number' || !Number.isFinite(n)) fail(`动效参数 ${key} 须为有限数字`);
      if (spec.min != null && n < spec.min) fail(`动效参数 ${key} 不能小于 ${spec.min}`);
      if (spec.max != null && n > spec.max) fail(`动效参数 ${key} 不能大于 ${spec.max}`);
      return n;
    }
    case 'boolean':
      if (typeof value !== 'boolean') fail(`动效参数 ${key} 须为布尔值`);
      return value;
    case 'color':
      if (typeof value !== 'string' || !COLOR_RE.test(value.trim())) {
        fail(`动效参数 ${key} 须为 #RGB / #RRGGBB / #RRGGBBAA 颜色值`);
      }
      return value.trim();
    case 'enum':
      if (!spec.values.includes(value)) fail(`动效参数 ${key} 须为 ${spec.values.join(' / ')} 之一`);
      return value;
    case 'array':
      if (!Array.isArray(value)) fail(`动效参数 ${key} 须为数组`);
      return value;
    case 'object':
      if (!isPlainObject(value)) fail(`动效参数 ${key} 须为对象`);
      return value;
    default:
      return value;
  }
}

export function resolveRecipeParams(schema = null, defaults = null, overrides = null) {
  if (defaults != null && !isPlainObject(defaults)) fail('defaults 须为 JSON 对象');
  if (overrides != null && !isPlainObject(overrides)) fail('params 须为 JSON 对象');
  const merged = { ...(defaults || {}), ...(overrides || {}) };

  let serialized;
  try {
    serialized = JSON.stringify(merged);
  } catch {
    fail('params 包含无法序列化的内容（如循环引用）');
  }
  if (Buffer.byteLength(serialized, 'utf8') > MAX_PARAMS_BYTES) {
    fail(`params 体积超过 ${MAX_PARAMS_BYTES} 字节上限`);
  }
  const cloned = JSON.parse(serialized);

  if (schema != null) {
    if (!isPlainObject(schema)) fail('paramsSchema 须为对象');
    for (const [key, rawSpec] of Object.entries(schema)) {
      const spec = validateParamSpec(key, rawSpec);
      if (Object.prototype.hasOwnProperty.call(cloned, key)) {
        cloned[key] = checkParamValue(key, cloned[key], spec);
      } else if (spec.required) {
        fail(`缺少必填动效参数：${key}`);
      }
    }
  }
  return cloned;
}

// Escape characters that could break out of <script> blocks or JS string/line parsing.
function safeJsonForScript(value) {
  return JSON.stringify(value ?? {})
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

// Build a deterministic init script injected before any page script executes.
export function buildHtmlParamsScript(params = {}, meta = null) {
  const safeParams = isPlainObject(params) ? params : {};
  const safeMeta = isPlainObject(meta) ? {
    ...(Number.isFinite(Number(meta.width)) ? { width: Number(meta.width) } : {}),
    ...(Number.isFinite(Number(meta.height)) ? { height: Number(meta.height) } : {}),
    ...(Number.isFinite(Number(meta.fps)) ? { fps: Number(meta.fps) } : {}),
    ...(Number.isFinite(Number(meta.duration)) ? { duration: Number(meta.duration) } : {}),
    ...(typeof meta.transparent === 'boolean' ? { transparent: meta.transparent } : {})
  } : {};
  return `(() => {
  window.__obParams = ${safeJsonForScript(safeParams)};
  window.__obMeta = ${safeJsonForScript(safeMeta)};
})();`;
}

export function formatRecipeWikiNote(rawRecipe, { recipePath = '', previewPath = '' } = {}) {
  const recipe = validateMotionRecipe(rawRecipe);
  const lines = [];
  if (recipe.description) lines.push(recipe.description, '');
  lines.push(`- 类型：\`${recipe.kind}\``);
  if (recipe.entry) lines.push(`- 入口：\`${recipe.entry}\``);
  if (recipePath) lines.push(`- 配方文件：\`${recipePath}\``);
  if (previewPath) lines.push(`- 预览图/视频：\`${previewPath}\``);
  const specs = [
    recipe.aspect && `画幅 ${recipe.aspect}`,
    recipe.resolution && `分辨率 ${recipe.resolution}`,
    recipe.duration != null && `时长 ${recipe.duration}s`,
    recipe.fps != null && `${recipe.fps}fps`,
    recipe.transparent && '透明通道'
  ].filter(Boolean);
  if (specs.length) lines.push(`- 默认规格：${specs.join(' · ')}`);

  const schemaEntries = Object.entries(recipe.paramsSchema || {});
  if (schemaEntries.length) {
    lines.push('', '## 可调参数', '', '| 参数 | 类型 | 默认值 | 说明 |', '|---|---|---|---|');
    for (const [key, spec] of schemaEntries) {
      const def = Object.prototype.hasOwnProperty.call(recipe.defaults, key)
        ? `\`${JSON.stringify(recipe.defaults[key])}\``
        : (spec.required ? '（必填）' : '-');
      const range = [
        spec.min != null ? `min=${spec.min}` : '',
        spec.max != null ? `max=${spec.max}` : '',
        spec.values ? spec.values.join('/') : ''
      ].filter(Boolean).join(', ');
      const desc = [spec.description || '', range].filter(Boolean).join('；') || '-';
      lines.push(`| \`${key}\` | ${spec.type} | ${def} | ${desc} |`);
    }
  }

  if (recipe.kind === 'html') {
    const example = {
      mode: 'html',
      htmlPath: recipePath || 'recipe.json',
      out: 'out.mp4',
      ...(Object.keys(recipe.defaults).length ? { params: recipe.defaults } : {})
    };
    lines.push('', '## 调用示例', '', '```json', JSON.stringify(example), '```');
  }

  if (recipe.limits.length) {
    lines.push('', '## 适用边界与限制');
    for (const lim of recipe.limits) lines.push(`- ${lim}`);
  }
  return lines.join('\n');
}
