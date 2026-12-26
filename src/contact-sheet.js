// One review picture for a whole batch: labelled frames of every clip side by side. Its size stays within what
// chat models accept (Claude refuses more than 8000 px on a side) and see without shrinking it much.
import fs from 'node:fs';
import path from 'node:path';
import { mapConcurrent, runFfmpeg } from './ffmpeg.js';
import { commitTempOutput, removeSafe, tempOutputSibling } from './security.js';

const MAX_EDGE = 2560;
const MAX_AREA = 4_000_000;
const TILE_GAP = 4;
const CLIP_GAP = 16;
const PARALLEL = 8;
const BESIDE = 0.35; // seconds before and after a moment that needs a look
const BACKGROUND = [0x18, 0x18, 0x1b];
const LABEL_COLOUR = { ok: [0xd4, 0xd4, 0xd8], review: [0xfb, 0xbf, 0x24] };

// 3x5 pixel letters, one octal digit per row: labels need neither a font file nor a drawtext filter.
const LETTERS = {
  0: '75557', 1: '26227', 2: '71747', 3: '71717', 4: '55711', 5: '74717', 6: '74757', 7: '71122', 8: '75757', 9: '75717',
  A: '25755', B: '65656', C: '34443', D: '65556', E: '74647', F: '74644', G: '34553', H: '55755', I: '72227', J: '11152',
  K: '55655', L: '44447', M: '57755', N: '65555', O: '25552', P: '65644', Q: '25563', R: '65655', S: '34216', T: '72222',
  U: '55557', V: '55552', W: '55775', X: '55255', Y: '55222', Z: '71247', '-': '00700', _: '00007', '.': '00002', '#': '57575', ' ': '00000'
};
const even = n => Math.max(2, Math.floor(n / 2) * 2);
const drawable = text => [...text].every(ch => LETTERS[ch]);

// Every clip gets the same number of tiles. As many clips share a row as keeps the tiles largest;
// between equals the squarest sheet wins.
export function planSheet({ clips, tiles, aspect, tileWidth }) {
  let best = null;
  for (let perRow = 1; perRow <= clips; perRow++) {
    for (let w = even(tileWidth); w >= 32; w -= 2) {
      const h = even(w / aspect);
      const dot = Math.max(2, Math.round(w / 52));
      const clipWidth = tiles * (w + TILE_GAP) - TILE_GAP + CLIP_GAP;
      const rowHeight = dot * 7 + h + CLIP_GAP;
      const width = even(CLIP_GAP + perRow * clipWidth);
      const height = even(CLIP_GAP + Math.ceil(clips / perRow) * rowHeight);
      if (Math.max(width, height) > MAX_EDGE || width * height > MAX_AREA) continue;
      const shape = Math.max(width / height, height / width);
      if (!best || w > best.w || (w === best.w && shape < best.shape)) best = { perRow, w, h, dot, clipWidth, rowHeight, width, height, shape };
      break;
    }
  }
  return best;
}

// Evenly spread over the part worth keeping. look: a sudden change, shown by the frames right before and after it.
export function sampleTimes({ from = 0, to, count, look = null }) {
  const times = Array.from({ length: count }, (_, k) => from + ((to - from) * (k + 0.5)) / count);
  if (look == null || count < 2 || look <= from || look >= to) return times;
  const others = times.sort((a, b) => Math.abs(b - look) - Math.abs(a - look)).slice(0, -2);
  return [...others, Math.max(from, look - BESIDE), Math.min(to - 0.05, look + BESIDE)].sort((a, b) => a - b);
}

function drawText(canvas, canvasWidth, { label, dot, x, y, colour }) {
  [...label].forEach((ch, i) => {
    [...LETTERS[ch]].forEach((bits, row) => {
      for (let col = 0; col < 3; col++) {
        if (!(Number(bits) & (4 >> col))) continue;
        for (let p = 0; p < dot * dot; p++) {
          const px = x + (i * 4 + col) * dot + (p % dot);
          const py = y + row * dot + Math.floor(p / dot);
          canvas.set(colour, (py * canvasWidth + px) * 3);
        }
      }
    });
  });
}

// One frame at tile size, or null when there is none at that second.
async function grab({ file, at }, { w, h }) {
  const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', '-threads', '1', ...(at == null ? [] : ['-ss', at.toFixed(3)]), '-i', file,
    '-map', '0:V:0', '-vf', `scale=${w}:${h}:force_original_aspect_ratio=decrease,setsar=1,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,format=rgb24`,
    '-frames:v', '1', '-f', 'rawvideo', '-'], { step: 'sheet_frame', timeoutMs: 30_000 }).catch(() => ({ stdout: [] }));
  return stdout.length >= w * h * 3 ? stdout : null;
}

// items: what ob_inspect found, in order. A label is the clip's id and the second in the file; "#3" stands for the
// third item when its id has letters this font lacks or is too long. Clips that need a look have amber labels.
export async function buildContactSheet(items, outPath, { framesPerClip = 4, tileWidth = 320 } = {}) {
  const clips = items.map((item, i) => ({ ...item, n: i + 1 }))
    .filter(c => c.verdict !== 'hard_fail' && c.res && (c.kind === 'video' || c.kind === 'image'));
  if (!clips.length) return null;
  const hasRef = c => Boolean(c.refPath && fs.existsSync(c.refPath));
  const refs = clips.some(hasRef) ? 1 : 0;
  const lead = clips.find(c => c.kind === 'video') ?? clips[0];
  const frames = lead.kind === 'video' ? Math.max(1, Math.min(8, Math.round(Number(framesPerClip)) || 4)) : 1;
  const [rw, rh] = lead.res.split('x').map(Number);
  const sheet = planSheet({
    clips: clips.length, tiles: refs + frames, aspect: Math.max(0.2, Math.min(5, rw / rh)),
    tileWidth: Math.max(64, Math.min(1280, Number(tileWidth) || 320))
  });
  const canvas = Buffer.alloc(sheet.width * sheet.height * 3, Buffer.from(BACKGROUND));

  const jobs = clips.flatMap((clip, i) => {
    const left = CLIP_GAP + (i % sheet.perRow) * sheet.clipWidth;
    const top = CLIP_GAP + Math.floor(i / sheet.perRow) * sheet.rowHeight;
    const [from, to] = clip.suggestedFix?.keep ?? [0, Math.max(0.2, clip.duration || 0)];
    const noteLength = Math.max(4, to.toFixed(1).length);
    const dotFor = name => Math.min(sheet.dot, Math.floor(sheet.w / ((name.length + 1 + noteLength) * 4)));
    const id = clip.id.toUpperCase();
    const name = drawable(id) && dotFor(id) >= Math.max(2, sheet.dot * 0.6) ? id : `#${clip.n}`;
    const tile = (k, file, at, note) => ({
      file, at, label: `${name} ${note}`, dot: Math.max(1, dotFor(name)), x: left + k * (sheet.w + TILE_GAP), y: top,
      colour: LABEL_COLOUR[clip.verdict] ?? LABEL_COLOUR.ok
    });
    return [
      ...(hasRef(clip) ? [tile(0, clip.refPath, null, 'REF')] : []),
      ...(clip.kind === 'image' ? [tile(refs, clip.absPath, null, '')]
        : sampleTimes({ from, to, count: frames, look: clip.look }).map((t, k) => tile(refs + k, clip.absPath, t, t.toFixed(1))))
    ];
  });
  const drawn = await mapConcurrent(jobs, PARALLEL, async job => {
    const rgb = await grab(job, sheet);
    if (!rgb) return false;
    drawText(canvas, sheet.width, job);
    for (let row = 0; row < sheet.h; row++) {
      rgb.copy(canvas, ((job.y + sheet.dot * 7 + row) * sheet.width + job.x) * 3, row * sheet.w * 3, (row + 1) * sheet.w * 3);
    }
    return true;
  });
  if (!drawn.some(Boolean)) return null;

  const tmpOut = tempOutputSibling(outPath, '.jpg');
  try {
    await runFfmpeg(['-v', 'error', '-y', '-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', `${sheet.width}x${sheet.height}`, '-i', '-',
      '-vf', 'format=yuvj420p', '-frames:v', '1', '-q:v', '4', tmpOut], { step: 'sheet_encode', timeoutMs: 45_000, input: canvas });
    commitTempOutput(tmpOut, outPath);
    return outPath;
  } catch (err) {
    try { removeSafe(tmpOut); } catch {}
    throw err;
  }
}

// Single contact sheet of post-flight alert timestamps from one finished video (up to 12 tiles).
export async function buildAlertContactSheet(videoPath, alerts, outPath, { width = 1080, height = 1920, tileWidth = 320 } = {}) {
  const list = Array.isArray(alerts) ? alerts.filter(a => Number.isFinite(a?.at) && a.at >= 0).slice(0, 12) : [];
  if (!list.length) return null;
  const aspect = Math.max(0.2, Math.min(5, (Number(width) || 1080) / Math.max(1, Number(height) || 1920)));
  const sheet = planSheet({
    clips: list.length,
    tiles: 1,
    aspect,
    tileWidth: Math.max(64, Math.min(1280, Number(tileWidth) || 320))
  });
  const canvas = Buffer.alloc(sheet.width * sheet.height * 3, Buffer.from(BACKGROUND));

  const jobs = list.map((alert, i) => {
    const left = CLIP_GAP + (i % sheet.perRow) * sheet.clipWidth;
    const top = CLIP_GAP + Math.floor(i / sheet.perRow) * sheet.rowHeight;
    const tag = String(alert.label || 'ALERT').toUpperCase().replace(/[^A-Z0-9._#-]/g, '');
    const text = `${tag || 'ALERT'} ${alert.at.toFixed(1)}S`;
    const dot = Math.max(1, Math.min(sheet.dot, Math.floor(sheet.w / (text.length * 4))));
    return {
      file: videoPath,
      at: alert.at,
      label: drawable(text) ? text : `${alert.at.toFixed(1)}S`,
      dot,
      x: left,
      y: top,
      colour: LABEL_COLOUR.review
    };
  });

  const drawn = await mapConcurrent(jobs, PARALLEL, async job => {
    const rgb = await grab(job, sheet);
    if (!rgb) return false;
    drawText(canvas, sheet.width, job);
    for (let row = 0; row < sheet.h; row++) {
      rgb.copy(canvas, ((job.y + sheet.dot * 7 + row) * sheet.width + job.x) * 3, row * sheet.w * 3, (row + 1) * sheet.w * 3);
    }
    return true;
  });
  if (!drawn.some(Boolean)) return null;

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmpOut = tempOutputSibling(outPath, '.jpg');
  try {
    await runFfmpeg(['-v', 'error', '-y', '-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', `${sheet.width}x${sheet.height}`, '-i', '-',
      '-vf', 'format=yuvj420p', '-frames:v', '1', '-q:v', '4', tmpOut], { step: 'alert_sheet_encode', timeoutMs: 45_000, input: canvas });
    commitTempOutput(tmpOut, outPath);
    return outPath;
  } catch (err) {
    try { removeSafe(tmpOut); } catch {}
    throw err;
  }
}

// A horizontal timeline: reduce each sampled image to a single column, then
// label it in source seconds with the same platform-independent digits as QC sheets.
export async function buildTimeStrip(src, out, from, to, fps) {
  const width = 1200, band = 100, rowHeight = 124;
  const rows = Math.min(8, Math.max(1, Math.ceil((to - from) / 120)));
  const height = rows * rowHeight;
  const count = Math.min(rows * width, Math.max(1, Math.round((to - from) * fps)));
  const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', '-ss', String(from), '-t', String(to - from),
    '-i', src, '-map', '0:V:0', '-vf', `trim=duration=${to - from},setpts=PTS-STARTPTS,fps=${count / (to - from)}:start_time=0:round=near,scale=1:${band}:flags=area,format=rgb24`,
    '-frames:v', String(count), '-f', 'rawvideo', '-'], { step: 'time_strip', timeoutMs: 10 * 60_000 });
  const samples = Math.floor(stdout.length / (band * 3));
  if (!samples) throw new Error('未读到画面，请检查 range');
  const canvas = Buffer.alloc(width * height * 3, Buffer.from(BACKGROUND));
  for (let row = 0; row < rows; row++) {
    for (let x = 0; x < width; x++) {
      const i = Math.min(samples - 1, Math.floor((row * width + x) * count / (rows * width)));
      for (let y = 0; y < band; y++) {
        const s = (i * band + y) * 3;
        const d = ((row * rowHeight + y) * width + x) * 3;
        canvas[d] = stdout[s];
        canvas[d + 1] = stdout[s + 1];
        canvas[d + 2] = stdout[s + 2];
      }
      if (x % 150 === 0) {
        const at = from + (to - from) * (row + x / width) / rows;
        drawText(canvas, width, { x, y: row * rowHeight + band + 6, label: at.toFixed(2) + 'S', dot: 2, colour: LABEL_COLOUR.ok });
      }
    }
  }
  const tmp = tempOutputSibling(out);
  try {
    await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-f', 'rawvideo', '-pixel_format', 'rgb24',
      '-video_size', `${width}x${height}`, '-i', '-', '-frames:v', '1', '-q:v', '3', tmp],
    { step: 'strip_encode', timeoutMs: 30_000, input: canvas });
    commitTempOutput(tmp, out);
  } finally { removeSafe(tmp); }
  return { mode: 'strip', out, range: [from, to], rows, samples };
}
