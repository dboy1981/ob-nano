// Standalone zero-dependency letterbox/pillarbox detection & proportional refill filter helpers.
// Shared with OpenBacklot via `npm run sync:nano` (zero relative imports).

export const CROPDETECT_FILTER = 'cropdetect=limit=20:round=2:reset=0';

// Letterbox (top + bottom) or pillarbox (left + right) bars from FFmpeg cropdetect (reset=0 unions all frames).
// Requires bars on both opposite edges while the orthogonal axis stays full-span, avoiding dark skies, floors or studio backdrops.
export function parseBlackBars(stderr, width, height) {
  if (!width || !height || width < 64 || height < 64) return null;
  let last = null;
  for (const m of String(stderr || '').matchAll(/\bcrop=(-?\d+):(-?\d+):(-?\d+):(-?\d+)/g)) last = m;
  if (!last) return null;
  const [, w, h, x, y] = last.map(Number);
  if (![w, h, x, y].every(Number.isFinite) || w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > width || y + h > height) return null;
  const top = y;
  const bottom = height - (y + h);
  const left = x;
  const right = width - (x + w);
  const minV = Math.max(8, Math.round(height * 0.02));
  const minH = Math.max(8, Math.round(width * 0.02));
  if (top >= minV && bottom >= minV && top + bottom >= height * 0.05 && h >= height * 0.5 &&
      left < minH && right < minH && w >= width * 0.94) {
    return {
      kind: 'letterbox',
      crop: [width, h, 0, y],
      top,
      bottom,
      left: 0,
      right: 0,
      share: Math.round(((top + bottom) / height) * 1000) / 1000
    };
  }
  if (left >= minH && right >= minH && left + right >= width * 0.05 && w >= width * 0.5 &&
      top < minV && bottom < minV && h >= height * 0.94) {
    return {
      kind: 'pillarbox',
      crop: [w, height, x, 0],
      top: 0,
      bottom: 0,
      left,
      right,
      share: Math.round(((left + right) / width) * 1000) / 1000
    };
  }
  return null;
}

// Strip detected black bars and refill the target frame proportionally (zero stretching, square SAR).
export function buildCropBarsFilter(bars, width, height) {
  if (!bars?.crop || !width || !height) return null;
  const [cw, ch, cx, cy] = bars.crop.map(Number);
  if (![cw, ch, cx, cy].every(Number.isFinite) || cw <= 0 || ch <= 0 || cx < 0 || cy < 0) return null;
  const tw = Math.max(2, Math.floor(Number(width) / 2) * 2);
  const th = Math.max(2, Math.floor(Number(height) / 2) * 2);
  return `crop=${cw}:${ch}:${cx}:${cy},scale=${tw}:${th}:force_original_aspect_ratio=increase,crop=${tw}:${th},setsar=1`;
}

export function describeBlackBars(bars, { fixHint = 'ob_fix({cropBars:true})' } = {}) {
  if (!bars) return null;
  const pct = Math.round((bars.share || 0) * 100);
  const desc = bars.kind === 'letterbox'
    ? `上下有隐形黑边（顶 ${bars.top}px、底 ${bars.bottom}px，占画面 ${pct}%）`
    : `左右有隐形黑边（左 ${bars.left}px、右 ${bars.right}px，占画面 ${pct}%）`;
  return fixHint ? `${desc}，可用 ${fixHint} 裁切满屏` : desc;
}
