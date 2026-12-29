// Standalone zero-dependency local redaction validation and FFmpeg filtergraph builder.
// Shared with OpenBacklot via `npm run sync:nano` (zero relative imports).

export const REDACT_MODES = Object.freeze(['solid', 'mosaic', 'blur']);
const HEX_COLOR = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const MAX_REDACTIONS = 64;

function fail(message) {
  const err = new Error(message);
  err.code = 'INVALID';
  throw err;
}

function normalizeColor(raw, where) {
  if (raw == null) return '#000000';
  const s = String(raw).trim();
  const m = HEX_COLOR.exec(s);
  if (!m) fail(`${where}.color 须为十六进制颜色，例如 #000000 或 #111827`);
  const hex = m[1].length === 3 ? [...m[1]].map(ch => ch + ch).join('') : m[1];
  return `#${hex.toLowerCase()}`;
}

/**
 * Validate and normalize an array of normalized-coordinate redactions.
 * Coordinates use [x, y, w, h] in 0..1 relative to the source frame; times are source seconds.
 */
export function normalizeRedactions(list, where = 'redactions') {
  if (list == null) return [];
  if (!Array.isArray(list)) fail(`${where} 须为数组`);
  if (list.length > MAX_REDACTIONS) fail(`${where} 最多支持 ${MAX_REDACTIONS} 个遮挡区域`);
  return list.map((item, idx) => {
    const label = `${where}[${idx}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail(`${label} 须为对象`);
    if (!Array.isArray(item.rect) || item.rect.length !== 4) fail(`${label}.rect 须为 [x, y, w, h] 归一化坐标`);
    const [x, y, w, h] = item.rect.map(Number);
    if (![x, y, w, h].every(Number.isFinite)) fail(`${label}.rect 坐标须为有限数字`);
    if (x < 0 || x >= 1 || y < 0 || y >= 1 || w <= 0 || w > 1 || h <= 0 || h > 1) {
      fail(`${label}.rect 坐标须满足 0 <= x,y < 1 且 0 < w,h <= 1`);
    }
    if (x + w > 1.001 || y + h > 1.001) fail(`${label}.rect 超出画面范围（x+w 与 y+h 须 <= 1）`);

    const mode = item.mode == null ? 'solid' : String(item.mode);
    if (!REDACT_MODES.includes(mode)) {
      fail(`${label}.mode 不支持：${mode}（可用：${REDACT_MODES.join(' / ')}）`);
    }
    const color = normalizeColor(item.color, label);
    const strength = item.strength == null ? 16 : Math.round(Number(item.strength));
    if (!Number.isFinite(strength) || strength < 4 || strength > 64) {
      fail(`${label}.strength 须在 4–64 之间`);
    }

    const start = item.start == null ? null : Number(item.start);
    const end = item.end == null ? null : Number(item.end);
    if (start != null && (!Number.isFinite(start) || start < 0)) fail(`${label}.start 须为非负秒数`);
    if (end != null && (!Number.isFinite(end) || end <= 0)) fail(`${label}.end 须为正秒数`);
    if (start != null && end != null && end <= start + 0.01) fail(`${label} 的 end 须大于 start`);

    return {
      rect: [
        Number(x.toFixed(6)),
        Number(y.toFixed(6)),
        Number(Math.min(w, 1 - x).toFixed(6)),
        Number(Math.min(h, 1 - y).toFixed(6))
      ],
      mode,
      color,
      strength,
      start: start == null ? null : Number(start.toFixed(3)),
      end: end == null ? null : Number(end.toFixed(3))
    };
  });
}

/**
 * Return redactions whose time range overlaps [from, to].
 */
export function filterRedactionsInRange(redactions, from, to) {
  if (!Array.isArray(redactions) || !redactions.length) return [];
  return redactions.filter(r => {
    if (r.end != null && r.end <= from - 1e-4) return false;
    if (r.start != null && r.start >= to + 1e-4) return false;
    return true;
  });
}

/**
 * Convert a normalized [x, y, w, h] box into clamped integer pixels inside width x height.
 */
export function rectToPixels(rect, width, height) {
  const W = Math.max(2, Math.round(Number(width) || 0));
  const H = Math.max(2, Math.round(Number(height) || 0));
  const px = Math.max(0, Math.min(W - 2, Math.round(rect[0] * W)));
  const py = Math.max(0, Math.min(H - 2, Math.round(rect[1] * H)));
  const pw = Math.max(2, Math.min(W - px, Math.round(rect[2] * W)));
  const ph = Math.max(2, Math.min(H - py, Math.round(rect[3] * H)));
  return { px, py, pw, ph };
}

/**
 * Build a deterministic FFmpeg filtergraph segment applying all redactions to `inLabel` -> `outLabel`.
 * Assumes stream PTS `t` is in source seconds (before setpts=PTS-STARTPTS), unless ignoreTime=true (still images).
 */
export function redactionGraph(redactions, { inLabel, outLabel, width, height, tag = 'rd', ignoreTime = false }) {
  if (!Array.isArray(redactions) || !redactions.length) {
    return `[${inLabel}]null[${outLabel}]`;
  }
  const parts = [];
  let cur = inLabel;
  for (let i = 0; i < redactions.length; i++) {
    const r = redactions[i];
    const next = i === redactions.length - 1 ? outLabel : `${tag}_${i}`;
    const { px, py, pw, ph } = rectToPixels(r.rect, width, height);
    let enable = '';
    if (!ignoreTime) {
      if (r.start != null && r.end != null) enable = `:enable='between(t,${r.start.toFixed(3)},${r.end.toFixed(3)})'`;
      else if (r.start != null) enable = `:enable='gte(t,${r.start.toFixed(3)})'`;
      else if (r.end != null) enable = `:enable='lte(t,${r.end.toFixed(3)})'`;
    }
    if (r.mode === 'solid') {
      parts.push(`[${cur}]drawbox=x=${px}:y=${py}:w=${pw}:h=${ph}:color=0x${r.color.slice(1)}@1:t=fill${enable}[${next}]`);
    } else if (r.mode === 'mosaic') {
      const mw = Math.max(1, Math.round(pw / r.strength));
      const mh = Math.max(1, Math.round(ph / r.strength));
      const p = `${tag}m${i}`;
      parts.push(`[${cur}]split[${p}b][${p}s]`);
      parts.push(`[${p}s]crop=${pw}:${ph}:${px}:${py},format=rgba,scale=${mw}:${mh}:flags=area,scale=${pw}:${ph}:flags=neighbor[${p}p]`);
      parts.push(`[${p}b][${p}p]overlay=x=${px}:y=${py}${enable}:format=auto[${next}]`);
    } else {
      const sigma = Math.max(2, Math.min(40, Number((r.strength * 0.6).toFixed(2))));
      const p = `${tag}g${i}`;
      parts.push(`[${cur}]split[${p}b][${p}s]`);
      parts.push(`[${p}s]crop=${pw}:${ph}:${px}:${py},format=rgba,gblur=sigma=${sigma}:steps=2[${p}p]`);
      parts.push(`[${p}b][${p}p]overlay=x=${px}:y=${py}${enable}:format=auto[${next}]`);
    }
    cur = next;
  }
  return parts.join(';');
}

export function summarizeRedactions(redactions) {
  if (!Array.isArray(redactions) || !redactions.length) return null;
  const modes = [...new Set(redactions.map(r => r.mode))];
  return `redact(${redactions.length}:${modes.join(',')})`;
}
