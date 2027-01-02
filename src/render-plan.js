// Pure render window planner and distributed chunk specification (zero I/O, zero relative imports).
// Inspired by Remotion Lambda's deterministic chunking so external workers can render window ranges in parallel.

const EPS = 1e-6;

// Split the timeline into frame-counted windows. Boundaries prefer clip boundaries, never
// fall strictly inside a dissolve overlap, and land on the frame grid when inside a clip.
export function planRenderWindows(clips, totalDuration, fps, { targetSec = 10 } = {}) {
  const maxSec = targetSec * 1.5;
  const minSec = Math.min(2, targetSec / 2);
  const q = t => Math.round(t * fps);
  const totalFrames = Math.max(1, q(totalDuration));
  const forbidden = clips
    .filter(c => c.dissolveDur > 0)
    .map(c => [c.timelineStart, c.timelineStart + c.dissolveDur]);
  const insideDissolve = t => forbidden.some(([a, b]) => t > a + EPS && t < b - EPS);

  const clipBounds = [];
  for (let i = 1; i < clips.length; i++) {
    const t = clips[i].timelineStart;
    if (!(clips[i].dissolveDur > 0) && !insideDissolve(t) && q(t) > 0 && q(t) < totalFrames) clipBounds.push(t);
  }

  const windows = [];
  let start = 0;
  while (q(start) < totalFrames) {
    if (totalDuration - start <= maxSec + EPS) {
      windows.push([start, totalDuration]);
      break;
    }
    let pick = null;
    for (const t of clipBounds) {
      if (t >= start + minSec - EPS && t <= start + maxSec + EPS && (pick === null || t > pick)) pick = t;
    }
    if (pick === null) {
      // For a single normal-speed take, anchoring to the source grid leaves the
      // following windows reusable after a head trim. Never introduce a fractional-frame shift.
      const c = clips[0];
      const offset = clips.length === 1 && c.speed === 1 && !c.ramp && !c.motion && !c.align &&
        Math.abs(q(c.trimStart) - c.trimStart * fps) < EPS ? c.trimStart : 0;
      const nextMark = (Math.floor((offset + start + EPS) / targetSec) + 1) * targetSec;
      let f = offset ? q(nextMark - offset) : q(start + targetSec);
      for (let guard = 0; guard < forbidden.length + 1; guard++) {
        const hit = forbidden.find(([a, b]) => f / fps > a + EPS && f / fps < b - EPS);
        if (!hit) break;
        f = Math.ceil(hit[1] * fps - EPS);
      }
      pick = f >= totalFrames ? totalDuration : f / fps;
    }
    if (q(pick) <= q(start)) pick = Math.min(totalDuration, (q(start) + 1) / fps);
    windows.push([start, pick]);
    start = pick;
  }
  return windows.map(([s, e], index) => {
    const startFrame = q(s);
    const endFrame = index === windows.length - 1 ? totalFrames : q(e);
    return { index, start: Number(s.toFixed(6)), end: Number(e.toFixed(6)), startFrame, endFrame, frames: endFrame - startFrame };
  });
}

// Validate inclusive 0-based windowRange: either an integer index or [from, to].
export function parseWindowRange(range, totalWindows) {
  if (range == null) return null;
  if (!Number.isInteger(totalWindows) || totalWindows <= 0) {
    throw new Error('渲染窗口总数无效');
  }
  let from, to;
  if (Number.isInteger(range)) {
    from = range;
    to = range;
  } else if (Array.isArray(range) && range.length === 2 && range.every(Number.isInteger)) {
    [from, to] = range;
  } else {
    throw new Error('windowRange 须为整数索引或 [startIndex, endIndex]（从 0 开始，含端点）');
  }
  if (from < 0 || to < from || to >= totalWindows) {
    throw new Error(`windowRange [${from}, ${to}] 超出窗口范围 0..${totalWindows - 1}`);
  }
  return [from, to];
}

export function buildRenderPlan({ windows, keys = null, width, height, fps, totalDuration, preview = false }) {
  return {
    windowCount: windows.length,
    width,
    height,
    fps,
    totalDuration: Number(Number(totalDuration || 0).toFixed(3)),
    preview: Boolean(preview),
    windows: windows.map((w, i) => ({
      index: w.index,
      start: w.start,
      end: w.end,
      startFrame: w.startFrame,
      endFrame: w.endFrame,
      frames: w.frames,
      ...(keys?.[i] ? { key: keys[i] } : {})
    }))
  };
}
