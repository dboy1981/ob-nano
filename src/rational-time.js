// Pure rational-time and frame-grid utilities (inspired by OTIO opentime; zero I/O, zero relative imports).
// Eliminates cumulative floating-point drift across 23.976 / 29.97 / 24 / 30 / 60 fps timelines.

const KNOWN_RATES = Object.freeze([
  [23.976, 24000, 1001],
  [29.97, 30000, 1001],
  [47.952, 48000, 1001],
  [59.94, 60000, 1001],
  [119.88, 120000, 1001]
]);

function gcd(a, b) {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

export function normalizeRate(fps = 24) {
  if (fps && typeof fps === 'object' && Number.isInteger(fps.num) && Number.isInteger(fps.den)) {
    if (fps.num <= 0 || fps.den <= 0) throw new Error('帧率分子和分母须为正整数');
    const g = gcd(fps.num, fps.den);
    return { num: fps.num / g, den: fps.den / g };
  }
  if (typeof fps === 'string' && fps.includes('/')) {
    const [a, b] = fps.split('/').map(s => Number(s.trim()));
    if (!Number.isInteger(a) || !Number.isInteger(b) || a <= 0 || b <= 0) {
      throw new Error(`无效的有理数帧率：${fps}`);
    }
    const g = gcd(a, b);
    return { num: a / g, den: b / g };
  }
  const n = Number(fps);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`无效的帧率：${fps}`);
  for (const [approx, num, den] of KNOWN_RATES) {
    if (Math.abs(n - approx) < 0.005 || Math.abs(n - num / den) < 0.001) {
      return { num, den };
    }
  }
  if (Math.abs(n - Math.round(n)) < 1e-6) {
    return { num: Math.round(n), den: 1 };
  }
  const scale = 1000;
  const num = Math.round(n * scale);
  const g = gcd(num, scale);
  return { num: num / g, den: scale / g };
}

export function rateToNumber(rate) {
  const r = normalizeRate(rate);
  return r.num / r.den;
}

export function secondsToFrames(seconds, rate = 24, mode = 'round') {
  const s = Number(seconds);
  if (!Number.isFinite(s)) throw new Error(`无效的秒数：${seconds}`);
  const r = normalizeRate(rate);
  const exact = (s * r.num) / r.den;
  if (mode === 'floor') return Math.floor(exact + 1e-9);
  if (mode === 'ceil') return Math.ceil(exact - 1e-9);
  return Math.round(exact);
}

export function framesToSeconds(frames, rate = 24, decimals = 6) {
  const f = Number(frames);
  if (!Number.isFinite(f)) throw new Error(`无效的帧数：${frames}`);
  const r = normalizeRate(rate);
  const sec = (f * r.den) / r.num;
  return decimals == null ? sec : Number(sec.toFixed(decimals));
}

export function snapSeconds(seconds, rate = 24, mode = 'round') {
  return framesToSeconds(secondsToFrames(seconds, rate, mode), rate);
}

export function rationalRange(startSec, endSec, rate = 24) {
  const r = normalizeRate(rate);
  const startFrame = Math.max(0, secondsToFrames(startSec, r, 'round'));
  const endFrame = Math.max(startFrame, secondsToFrames(endSec, r, 'round'));
  const frames = endFrame - startFrame;
  return {
    rate: r,
    startFrame,
    endFrame,
    frames,
    startSec: framesToSeconds(startFrame, r),
    endSec: framesToSeconds(endFrame, r),
    durationSec: framesToSeconds(frames, r)
  };
}

export function formatTimecode(frames, rate = 24) {
  const r = normalizeRate(rate);
  const nominal = Math.max(1, Math.round(r.num / r.den));
  const total = Math.max(0, Math.round(Number(frames) || 0));
  const ff = total % nominal;
  const totalSec = Math.floor(total / nominal);
  const ss = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mm = totalMin % 60;
  const hh = Math.floor(totalMin / 60);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

export function toOtioRationalTime(frames, rate = 24) {
  const r = normalizeRate(rate);
  return {
    OTIO_SCHEMA: 'RationalTime.1',
    rate: Number((r.num / r.den).toFixed(6)),
    value: Math.round(Number(frames) || 0)
  };
}

export function fromOtioRationalTime(rt) {
  if (!rt || typeof rt !== 'object') return 0;
  const rate = Number(rt.rate);
  const value = Number(rt.value);
  if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(value)) return 0;
  return framesToSeconds(value, rate);
}
