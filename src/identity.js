// Zero-dependency character consistency & continuity checks (L1 pixel/chroma drift, seam check,
// cast-ref resolution, per-character cast_sheet, and optional local face-embedding bridge).
import fs from 'node:fs';
import path from 'node:path';
import { findAppearanceShift, SHIFT_FPS, SHIFT_SIDE } from './appearance-shift.js';
import { cachedJson, fileFingerprint } from './cache.js';
import { findFaceBridge, readTakeFaces, runFaceBridge } from './face.js';
import { probeMedia, runFfmpeg } from './ffmpeg.js';
import {
  PATCH_SIDE,
  compareTakeFaces,
  computeVisualPatch,
  evaluateIdentityPatches,
  pickCharacterRefSpec,
  visualDrift
} from './identity-core.js';
import { assertDistinctOutput, commitTempOutput, need, readJsonFile, resolveSafePath, tempOutputSibling, withTempDir } from './security.js';
import { findTakes, loadShots } from './takes.js';

export { findFaceBridge, runFaceBridge } from './face.js';
export { computeVisualPatch, evaluateIdentityPatches, pickCharacterRefSpec, visualDrift } from './identity-core.js';

const round = (x, d = 3) => Number(Number(x).toFixed(d));

function brightness(rgb) {
  let sum = 0;
  for (let o = 0; o < rgb.length; o += 3) sum += 0.299 * rgb[o] + 0.587 * rgb[o + 1] + 0.114 * rgb[o + 2];
  return sum / (rgb.length / 3);
}

// Black frames and the dark part of a fade show nobody, so they cannot show somebody else.
function litFrames(frames) {
  const light = frames.map(f => (f ? brightness(f) : 0));
  const least = Math.max(14, Math.max(...light) * 0.45);
  return frames.map((f, i) => (light[i] > least ? f : null));
}

async function sampleRgbFrame(file, seconds = 0, side = PATCH_SIDE) {
  const args = ['-nostdin', '-v', 'error', '-threads', '1'];
  if (seconds > 0) args.push('-ss', seconds.toFixed(3));
  args.push('-i', file, '-an', '-map', '0:v:0', '-vf', `scale=${side}:${side}:flags=area,format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-');
  try {
    const { stdout } = await runFfmpeg(args, { step: 'identity_patch', timeoutMs: 25_000 });
    const expected = side * side * 3;
    return stdout.length >= expected ? stdout.subarray(0, expected) : null;
  } catch {
    return null;
  }
}

// Whole take (first 30 s) as small frames in one decode.
async function sampleShift(file) {
  try {
    return await cachedJson(path.dirname(file), 'analysis', { kind: 'shift', v: 2, file: fileFingerprint(file) }, async () => {
      const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', '-threads', '1', '-t', '30', '-i', file, '-an', '-map', '0:v:0',
        '-vf', `fps=${SHIFT_FPS},scale=${SHIFT_SIDE}:${SHIFT_SIDE}:flags=area,format=rgb24`, '-f', 'rawvideo', '-'], { step: 'identity_shift', timeoutMs: 45_000 });
      const size = SHIFT_SIDE * SHIFT_SIDE * 3;
      return findAppearanceShift(Array.from({ length: Math.floor(stdout.length / size) }, (_, i) => stdout.subarray(i * size, (i + 1) * size)));
    }, { keep: Boolean });
  } catch {
    return null;
  }
}

// Resolve cast.json automatically from explicit castPath, same dir as shots.json, or parent project dir.
export function loadCastNearShots(shotsDir, explicitCastPath = null) {
  const candidates = [];
  if (explicitCastPath) {
    candidates.push(resolveSafePath(explicitCastPath, { cwd: shotsDir, mustExist: true }));
  } else {
    candidates.push(path.join(shotsDir, 'cast.json'));
    const parent = path.dirname(shotsDir);
    if (parent !== shotsDir) candidates.push(path.join(parent, 'cast.json'));
  }
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const raw = readJsonFile(file);
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const dict = (raw.characters && typeof raw.characters === 'object' && !Array.isArray(raw.characters))
          ? raw.characters
          : raw;
        return { castPath: file, castDir: path.dirname(file), castDict: dict };
      }
    } catch {}
  }
  return { castPath: null, castDir: null, castDict: {} };
}

export function resolveCharacterRef(charInfo, { wear = '', castDir = null } = {}) {
  const ref = pickCharacterRefSpec(charInfo, { wear });
  if (!ref) return null;
  try {
    const abs = resolveSafePath(ref, { cwd: castDir || process.cwd(), mustExist: false });
    return fs.existsSync(abs) ? abs : null;
  } catch {
    return null;
  }
}

export function resolveShotPrimaryRef(shot, { castDict = {}, castDir = null } = {}) {
  const chars = Array.isArray(shot?.characters) ? shot.characters.filter(Boolean) : [];
  if (!chars.length) return { character: null, refPath: null };
  const wear = shot.wear && typeof shot.wear === 'object' ? shot.wear : {};
  // Prefer speaker when present in shot, otherwise first character with an existing ref.
  const ordered = shot.speaker && chars.includes(shot.speaker)
    ? [shot.speaker, ...chars.filter(c => c !== shot.speaker)]
    : chars;
  for (const name of ordered) {
    const refPath = resolveCharacterRef(castDict[name], { wear: wear[name] || '', castDir });
    if (refPath) return { character: name, refPath };
  }
  return { character: ordered[0] || null, refPath: null };
}

// What the face comparison could not do for one take, or null when it did everything.
function faceGap({ bridge, hasPerson, refPath, duration, seen, face }) {
  if (!bridge) return hasPerson ? 'not_installed' : null;
  if (!hasPerson) return 'no_person';
  if (bridge.kind !== 'sface') return !refPath ? 'needs_ref' : face ? null : 'unclear';
  if (duration < 1) return 'short';
  if (!seen) return 'failed';
  if (face?.faceKept == null) return face?.faceSim == null ? 'unclear' : 'ref_only';
  return refPath && face.faceSim == null ? 'ref_unclear' : null;
}

export async function measureIdentity({
  file,
  duration = 0,
  refPath = null,
  prevTakePath = null,
  prevDuration = null,
  hasPerson = Boolean(refPath),
  bridge = findFaceBridge()
} = {}) {
  const dur = Math.max(0, Number(duration) || 0);
  const t0 = dur > 0.2 ? 0.08 : 0;
  const tMid = dur * 0.5;
  const tTail = Math.max(t0, dur - 0.12);

  const [head, mid, tail, rgbRef, appearanceShift] = await Promise.all([
    sampleRgbFrame(file, t0),
    dur > 0.4 ? sampleRgbFrame(file, tMid) : Promise.resolve(null),
    dur > 0.8 ? sampleRgbFrame(file, tTail) : Promise.resolve(null),
    refPath ? sampleRgbFrame(refPath, 0) : Promise.resolve(null),
    hasPerson ? sampleShift(file) : Promise.resolve(null)
  ]);

  const [rgb0, rgbMid, rgbTail] = litFrames([head, mid, tail]);
  const p0 = computeVisualPatch(rgb0);
  const pMid = computeVisualPatch(rgbMid);
  const pTail = computeVisualPatch(rgbTail);
  const pRef = computeVisualPatch(rgbRef);

  let prevTailPatch = null;
  if (prevTakePath && fs.existsSync(prevTakePath) && p0) {
    let pDur = prevDuration;
    if (pDur == null) {
      try { pDur = (await probeMedia(prevTakePath)).duration ?? 0; } catch { pDur = 0; }
    }
    const prevTailRgb = await sampleRgbFrame(prevTakePath, Math.max(0, (pDur || 0) - 0.08));
    prevTailPatch = computeVisualPatch(prevTailRgb);
  }

  let face = null;
  let seen = null;
  if (bridge?.kind === 'sface') {
    seen = hasPerson ? await readTakeFaces(bridge, file, { duration: dur, refPath }).catch(() => null) : null;
    face = seen && compareTakeFaces(seen);
  } else if (bridge && refPath && fs.existsSync(refPath)) {
    await withTempDir('facecheck', async dir => {
      const probeFrame = path.join(dir, 'mid.jpg');
      await runFfmpeg([
        '-nostdin', '-v', 'error', '-y', '-ss', tMid.toFixed(3), '-i', file,
        '-frames:v', '1', '-q:v', '3', probeFrame
      ], { step: 'face_probe_frame', timeoutMs: 25_000 }).catch(() => {}); // no frame, no comparison
      if (fs.existsSync(probeFrame)) {
        const res = await runFaceBridge(bridge, refPath, probeFrame);
        if (res) face = { faceSim: res.similarity };
      }
    });
  }

  const result = evaluateIdentityPatches({
    headPatch: p0,
    midPatch: pMid,
    tailPatch: pTail,
    refPatch: pRef,
    prevTailPatch,
    refName: refPath ? path.basename(refPath) : null,
    faceSim: face?.faceSim,
    faceKept: face?.faceKept,
    faceChangedAt: face?.changedAt,
    appearanceShift
  });
  return {
    ...result,
    faceCheck: {
      checked: face?.faceSim != null || face?.faceKept != null,
      gap: faceGap({ bridge, hasPerson, refPath, duration: dur, seen, face })
    }
  };
}

// ob_frame mode="cast_sheet": per-character horizontal comparison grid [ref | shot1 | shot2 ...] across an episode.
export async function buildCastSheet(input = {}) {
  const rawSrc = resolveSafePath(input.src, { mustExist: true });
  const shotsPath = fs.statSync(rawSrc).isDirectory() ? path.join(rawSrc, 'shots.json') : rawSrc;
  const board = loadShots(shotsPath);
  const { castPath, castDir, castDict } = loadCastNearShots(board.dir, input.compareSrc || null);
  const found = findTakes(board);
  const out = resolveSafePath(input.out);
  const tileWidth = Math.max(120, Math.min(640, Math.round(Number(input.width) || 320)));
  const bridge = findFaceBridge();

  const charRows = new Map();
  for (const shot of board.shots) {
    const take = found.files.get(shot.id);
    if (!take) continue;
    const chars = Array.isArray(shot.characters) ? shot.characters.filter(Boolean) : [];
    const wear = shot.wear && typeof shot.wear === 'object' ? shot.wear : {};
    for (const name of chars) {
      if (!charRows.has(name)) {
        charRows.set(name, {
          name,
          refPath: resolveCharacterRef(castDict[name], { castDir }),
          shots: []
        });
      }
      const row = charRows.get(name);
      const shotRef = resolveCharacterRef(castDict[name], { wear: wear[name] || '', castDir }) || row.refPath;
      row.shots.push({ id: shot.id, take, refPath: shotRef });
    }
  }

  const rows = [...charRows.values()].filter(r => r.shots.length > 0);
  need(rows.length > 0, '未找到带角色信息的已拍镜头，请确认 shots.json 中填写了 characters 且 takes/ 或 fixed/ 已有素材');

  const allInputs = rows.flatMap(r => [r.refPath, ...r.shots.map(s => s.take)]).filter(Boolean);
  assertDistinctOutput(out, allInputs);

  const maxShots = Math.min(8, Math.max(...rows.map(r => r.shots.length)));
  const cols = maxShots + 1; // col 0 = ref portrait, cols 1..maxShots = episode shot mid-frames
  const tmpOut = tempOutputSibling(out, path.extname(out) || '.jpg');
  const reportChars = [];

  try {
    await withTempDir('cast_sheet', async dir => {
      let tw = tileWidth;
      let th = Math.round(tileWidth * 9 / 16);
      // Lock uniform cell aspect ratio from the first available take before rendering any tiles.
      const sampleTake = rows[0]?.shots[0]?.take || rows[0]?.refPath;
      if (sampleTake) {
        const sInfo = await probeMedia(sampleTake);
        if (sInfo.video?.width && sInfo.video?.height) {
          th = Math.max(64, Math.round((tileWidth * sInfo.video.height) / sInfo.video.width / 2) * 2);
        }
      }
      let cellIdx = 0;

      const makeBlankTile = async dest => {
        await runFfmpeg([
          '-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x18181b:s=${tw}x${th}`,
          '-vf', 'setsar=1,format=yuvj420p', '-pix_fmt', 'yuvj420p',
          '-frames:v', '1', '-q:v', '4', dest
        ], { step: 'cast_blank', timeoutMs: 20_000 });
      };

      const renderCell = async (srcFile, seekSec, dest) => {
        const args = ['-nostdin', '-v', 'error', '-y'];
        if (seekSec > 0) args.push('-ss', seekSec.toFixed(3));
        args.push('-i', srcFile,
          '-vf', `scale=${tw}:${th}:force_original_aspect_ratio=decrease,pad=${tw}:${th}:(ow-iw)/2:(oh-ih)/2:0x18181b,setsar=1,format=yuvj420p`,
          '-pix_fmt', 'yuvj420p', '-frames:v', '1', '-q:v', '4', dest);
        await runFfmpeg(args, { step: 'cast_cell', timeoutMs: 30_000 });
      };

      for (const row of rows) {
        const shotsSlice = row.shots.slice(0, maxShots);
        const refCell = path.join(dir, `c_${String(++cellIdx).padStart(4, '0')}.jpg`);
        if (row.refPath) await renderCell(row.refPath, 0, refCell);
        else await makeBlankTile(refCell);

        const refRgb = row.refPath ? await sampleRgbFrame(row.refPath, 0) : null;
        const refPatch = computeVisualPatch(refRgb);
        const shotReports = [];

        for (let k = 0; k < maxShots; k++) {
          const dest = path.join(dir, `c_${String(++cellIdx).padStart(4, '0')}.jpg`);
          if (k >= shotsSlice.length) {
            await makeBlankTile(dest);
            continue;
          }
          const s = shotsSlice[k];
          const info = await probeMedia(s.take);
          const mid = Math.max(0, (info.duration || 1) * 0.5);
          await renderCell(s.take, mid, dest);

          const midRgb = await sampleRgbFrame(s.take, mid);
          const refDrift = refPatch ? visualDrift(refPatch, computeVisualPatch(midRgb)) : null;
          let faceSim = null;
          if (bridge && s.refPath) {
            const r = await runFaceBridge(bridge, s.refPath, dest);
            if (r) faceSim = r.similarity;
          }
          shotReports.push({
            id: s.id,
            take: path.basename(s.take),
            ...(refDrift != null ? { refDrift } : {}),
            ...(faceSim != null ? { faceSim } : {})
          });
        }

        reportChars.push({
          name: row.name,
          ref: row.refPath ? path.basename(row.refPath) : null,
          shots: shotReports
        });
      }

      const pattern = path.join(dir, 'c_%04d.jpg');
      await runFfmpeg([
        '-nostdin', '-v', 'error', '-y', '-framerate', '1', '-i', pattern,
        '-vf', `tile=${cols}x${rows.length}:padding=6:margin=6:color=0x18181b`,
        '-frames:v', '1', '-q:v', '4', tmpOut
      ], { step: 'cast_sheet_tile', timeoutMs: 45_000 });
    });
    commitTempOutput(tmpOut, out);
    return {
      ok: true,
      mode: 'cast_sheet',
      out,
      castPath,
      cols,
      rows: rows.length,
      characters: reportChars
    };
  } catch (err) {
    try { fs.rmSync(tmpOut, { force: true }); } catch {}
    throw err;
  }
}
