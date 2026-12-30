// Frames nobody meant to show: the clip underneath peeking out between full-screen overlays or beside a cut, and an
// overlay that is gone before it can be seen. Worked out from the plan, so a dry run already finds them. Pure.
import { evalSimpleExpr } from './jianying-draft.js';
import { FLASH_SEC } from './visual-review.js';

const NAMED = 5;
const ALPHA = /^(?:yuva|rgba|bgra|argb|abgr|gbrap|ya\d|pal8)/;
const SLACK = 5e-4; // clip overlays are switched on and off at whole milliseconds, rounded to the nearest
const round = n => Number(n.toFixed(3));

// Does it hide everything below? Unknown positions and pictures that may be transparent do not count.
export function hidesFrame(ov, width, height) {
  if (!(ov.width > 0) || !(ov.height > 0) || ALPHA.test(ov.pixFmt || '')) return false;
  const w = ov.displayWidth || ov.width;
  const h = ov.displayWidth ? 2 * Math.round(w * ov.height / ov.width / 2) : ov.height;
  const at = { W: width, H: height, w, h };
  const x = evalSimpleExpr(ov.x, at);
  const y = evalSimpleExpr(ov.y, at);
  return x != null && y != null && x <= 2 && y <= 2 && x + w >= width - 2 && y + h >= height - 2;
}

// clips: resolved clips with their overlays in clip seconds; overlays: film overlays on whole frames, in programme seconds.
export function overlayFlashes({ clips, overlays = [], width, height, fps, totalDuration }) {
  const total = Math.round(totalDuration * fps);
  const covered = new Uint8Array(total);
  let any = false;
  const cover = (ov, first, end) => {
    if (!hidesFrame(ov, width, height)) return;
    // A video overlay disappears when it runs out.
    const stop = ov.still || !(ov.duration > 0) ? end : Math.min(end, first + Math.round(ov.duration * fps));
    covered.fill(1, Math.max(0, first), Math.max(0, Math.min(total, stop)));
    any = true;
  };
  for (const c of clips) {
    for (const ov of c.overlays ?? []) {
      const from = c.timelineStart + ov.start;
      const to = c.timelineStart + Math.min(ov.end, c.clipDuration);
      cover(ov, Math.ceil((from - SLACK) * fps), Math.floor((to + SLACK) * fps) + 1);
    }
  }
  for (const ov of overlays) cover(ov, Math.round(ov.start * fps), Math.round(ov.end * fps));
  if (!any) return [];

  const shot = new Int32Array(total);
  clips.forEach((c, i) => shot.fill(i, Math.min(total, Math.round(c.timelineStart * fps))));
  const most = Math.max(1, Math.round(FLASH_SEC * fps) - 1);
  const found = [];
  for (let from = 0; from < total;) {
    let to = from + 1;
    while (to < total && covered[to] === covered[from] && (covered[from] || shot[to] === shot[from])) to++;
    const frames = to - from;
    if (frames <= most) {
      const span = { start: round(from / fps), end: round(to / fps), frames };
      // A cover of a few frames at the very start is a choice.
      if (covered[from]) { if (from > 0) found.push({ code: 'OVERLAY_BLINK', ...span }); }
      else if ((from > 0 && covered[from - 1]) || (to < total && covered[to])) found.push({ code: 'OVERLAY_GAP', ...span });
    }
    from = to;
  }
  return found;
}

export function overlayFlashText(found) {
  const list = code => {
    const hits = found.filter(f => f.code === code);
    return hits.length ? `${hits.slice(0, NAMED).map(f => `${f.start}s（${f.frames} 帧）`).join('、')}${hits.length > NAMED ? `，另有 ${hits.length - NAMED} 处` : ''}` : '';
  };
  const gaps = list('OVERLAY_GAP');
  const blinks = list('OVERLAY_BLINK');
  return [
    gaps && `全屏叠层边上会闪出底层画面：${gaps}。请把叠层延到剪口、补足素材时长，或改用跨片段的 timeline.overlays`,
    blinks && `全屏叠层只闪了一下：${blinks}，请延长或去掉`
  ].filter(Boolean).join('；');
}
