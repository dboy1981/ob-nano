// Source time <-> clip time for constant speeds and speed ramps. One map is shared by the renderer,
// the timeline editor, the cut reviewer and subtitles, so they always agree on where a frame lands.
import { need } from './security.js';

export const SPEED_MIN = 0.1;
export const SPEED_MAX = 10;
const K_EPS = 1e-9;

// ramp: [[sourceSecond, speed], ...] (or [{at, speed}]); piecewise linear, constant beyond the ends.
// The clip's `speed` multiplies the curve, so retime still works on ramped clips.
export function normalizeRamp(ramp, where = 'clip') {
  if (ramp == null) return null;
  need(Array.isArray(ramp) && ramp.length >= 1, `${where}.ramp 须为 [[源素材秒, 速度], ...]`);
  const pts = ramp.map(p => (Array.isArray(p) ? { s: Number(p[0]), v: Number(p[1]) } : { s: Number(p?.at), v: Number(p?.speed) }));
  for (const [i, p] of pts.entries()) {
    need(Number.isFinite(p.s) && p.s >= 0, `${where}.ramp[${i}] 的源素材秒数无效`);
    need(Number.isFinite(p.v) && p.v >= SPEED_MIN && p.v <= SPEED_MAX, `${where}.ramp[${i}] 速度须在 ${SPEED_MIN}–${SPEED_MAX}`);
    if (i > 0) need(p.s > pts[i - 1].s + 1e-3, `${where}.ramp 的源素材秒数须递增`);
  }
  return pts;
}

const round3 = x => Number(x.toFixed(3));
const n = x => `(${Math.abs(x) < 1e-12 ? 0 : Number(x.toPrecision(12))})`;

export function clipTimeMap({ trimStart, trimEnd, speed = 1, ramp = null }) {
  if (!ramp || ramp.length === 0) {
    return {
      constant: true,
      duration: round3((trimEnd - trimStart) / speed),
      out: s => (s - trimStart) / speed,
      src: t => trimStart + t * speed,
      speedAt: () => speed,
      // setpts expression: output seconds counted from source time `from`.
      setpts: from => `(PTS-${from.toFixed(6)}/TB)/${speed.toFixed(4)}`
    };
  }

  // Segments (-inf, p0], [p_i, p_i+1], [p_last, +inf). Speed in a segment is v(s) = vA + k (s - sA);
  // TA is the clip time at sA.
  const pts = ramp.map(p => ({ s: p.s, v: p.v * speed }));
  const segs = [{ lo: -Infinity, hi: pts[0].s, sA: pts[0].s, vA: pts[0].v, k: 0 }];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    segs.push({ lo: a.s, hi: b.s, sA: a.s, vA: a.v, k: (b.v - a.v) / (b.s - a.s) });
  }
  const last = pts[pts.length - 1];
  segs.push({ lo: last.s, hi: Infinity, sA: last.s, vA: last.v, k: 0 });

  const g = (seg, x) => (Math.abs(seg.k) < K_EPS
    ? (x - seg.sA) / seg.vA
    : Math.log((seg.vA + seg.k * (x - seg.sA)) / seg.vA) / seg.k);
  segs[0].TA = 0;
  for (let i = 1; i < segs.length; i++) {
    const prev = segs[i - 1];
    segs[i].TA = i === 1 ? 0 : prev.TA + g(prev, prev.hi);
  }
  const segOf = s => segs.find(seg => s < seg.hi) || segs[segs.length - 1];
  const rawOut = s => { const seg = segOf(s); return seg.TA + g(seg, s); };
  const zero = rawOut(trimStart);
  for (const seg of segs) seg.TA -= zero;

  const out = s => { const seg = segOf(s); return seg.TA + g(seg, s); };
  const src = t => {
    let seg = segs[0];
    for (let i = 1; i < segs.length; i++) if (t >= segs[i].TA) seg = segs[i];
    const dt = t - seg.TA;
    return Math.abs(seg.k) < K_EPS ? seg.sA + seg.vA * dt : seg.sA + seg.vA * (Math.exp(seg.k * dt) - 1) / seg.k;
  };
  const speedAt = s => { const seg = segOf(s); return seg.vA + seg.k * (s - seg.sA); };

  const segExpr = seg => (Math.abs(seg.k) < K_EPS
    ? `(${n(seg.TA)}+(T-${n(seg.sA)})/${n(seg.vA)})`
    : `(${n(seg.TA)}+log((${n(seg.vA)}+${n(seg.k)}*(T-${n(seg.sA)}))/${n(seg.vA)})/${n(seg.k)})`);
  let expr = segExpr(segs[segs.length - 1]);
  for (let i = segs.length - 2; i >= 0; i--) expr = `if(lt(T,${n(segs[i].hi)}),${segExpr(segs[i])},${expr})`;

  return {
    constant: false,
    duration: round3(out(trimEnd)),
    out,
    src,
    speedAt,
    setpts: from => `(${expr}-${n(out(from))})/TB`
  };
}

// Validated speed, ramp and time map for a clip spec (renderer and editor share this).
export function clipTiming(clip, trimStart, trimEnd, where = 'clip') {
  const speed = clip.speed != null ? Number(clip.speed) : 1;
  need(Number.isFinite(speed) && speed >= 0.25 && speed <= 4, `${where}.speed 须在 0.25–4.0`);
  const ramp = normalizeRamp(clip.ramp, where);
  for (const p of ramp || []) {
    need(p.v * speed >= SPEED_MIN && p.v * speed <= SPEED_MAX, `${where}.ramp 乘以 speed 后须在 ${SPEED_MIN}–${SPEED_MAX}`);
  }
  return { speed, ramp, map: clipTimeMap({ trimStart, trimEnd, speed, ramp }) };
}
