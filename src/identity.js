// Zero-dependency character consistency & continuity checks (L1 pixel/chroma drift, seam check,
// cast-ref resolution, per-character cast_sheet, and optional local face-embedding bridge).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findAppearanceShift, SHIFT_FPS, SHIFT_SIDE } from './appearance-shift.js';
import { probeMedia, runFfmpeg } from './ffmpeg.js';
import { assertDistinctOutput, commitTempOutput, need, readJsonFile, resolveSafePath, tempOutputSibling, withTempDir } from './security.js';
import { findTakes, loadShots } from './takes.js';

const PATCH_SIDE = 64;
const HIST_BINS = 8; // 8x8 Cb/Cr 2D chroma bins -> 64 bins
const INTRA_DRIFT_WARN = 0.44;
const REF_DRIFT_WARN = 0.56;
const SEAM_DRIFT_WARN = 0.36;
const FACE_SIM_WARN = 0.55;
const round = (x, d = 3) => Number(Number(x).toFixed(d));

// Pure pixel fingerprint: 64-bit dHash + 8x8 YCbCr chroma histogram + 3x3 focal RGB palette.
// YCbCr chroma is largely invariant to luminance shifts across daylight/night shots.
export function computeVisualPatch(rgb, side = PATCH_SIDE) {
  const expected = side * side * 3;
  if (!rgb || rgb.length < expected) return null;

  // 1) 9x8 downsampled luma for 64-bit difference hash
  const gw = 9;
  const gh = 8;
  const luma = new Float64Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    const y0 = Math.floor((gy * side) / gh);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * side) / gh));
    for (let gx = 0; gx < gw; gx++) {
      const x0 = Math.floor((gx * side) / gw);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * side) / gw));
      let acc = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const o = (y * side + x) * 3;
          acc += 0.299 * rgb[o] + 0.587 * rgb[o + 1] + 0.114 * rgb[o + 2];
          count++;
        }
      }
      luma[gy * gw + gx] = count ? acc / count : 0;
    }
  }
  let bits = '';
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw - 1; x++) {
      bits += luma[y * gw + x] > luma[y * gw + x + 1] ? '1' : '0';
    }
  }
  const dhash = BigInt(`0b${bits}`);

  // 2) Focal region (center 64% width, top 75% height) YCbCr chroma histogram & 3x3 palette
  const fx0 = Math.floor(side * 0.18);
  const fx1 = Math.ceil(side * 0.82);
  const fy0 = Math.floor(side * 0.04);
  const fy1 = Math.ceil(side * 0.79);
  const hist = new Float64Array(HIST_BINS * HIST_BINS);
  let histTotal = 0;
  for (let y = fy0; y < fy1; y++) {
    for (let x = fx0; x < fx1; x++) {
      const o = (y * side + x) * 3;
      const r = rgb[o];
      const g = rgb[o + 1];
      const b = rgb[o + 2];
      const cb = Math.max(0, Math.min(255, 128 - 0.168736 * r - 0.331264 * g + 0.5 * b));
      const cr = Math.max(0, Math.min(255, 128 + 0.5 * r - 0.418688 * g - 0.081312 * b));
      const bi = Math.min(HIST_BINS - 1, Math.floor((cb / 256) * HIST_BINS));
      const ri = Math.min(HIST_BINS - 1, Math.floor((cr / 256) * HIST_BINS));
      hist[bi * HIST_BINS + ri]++;
      histTotal++;
    }
  }
  if (histTotal > 0) {
    for (let i = 0; i < hist.length; i++) hist[i] /= histTotal;
  }

  // 3) 3x3 focal RGB palette
  const palette = [];
  const fw = Math.max(1, fx1 - fx0);
  const fh = Math.max(1, fy1 - fy0);
  for (let by = 0; by < 3; by++) {
    const y0 = fy0 + Math.floor((by * fh) / 3);
    const y1 = Math.max(y0 + 1, fy0 + Math.floor(((by + 1) * fh) / 3));
    for (let bx = 0; bx < 3; bx++) {
      const x0 = fx0 + Math.floor((bx * fw) / 3);
      const x1 = Math.max(x0 + 1, fx0 + Math.floor(((bx + 1) * fw) / 3));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const o = (y * side + x) * 3;
          r += rgb[o];
          g += rgb[o + 1];
          b += rgb[o + 2];
          n++;
        }
      }
      palette.push(n ? r / n : 0, n ? g / n : 0, n ? b / n : 0);
    }
  }

  return { dhash, hist, palette };
}

// Combined normalized drift distance in [0, 1].
export function visualDrift(a, b) {
  if (!a || !b) return null;
  let x = a.dhash ^ b.dhash;
  let ham = 0;
  while (x) {
    ham += Number(x & 1n);
    x >>= 1n;
  }
  const hashDist = ham / 64;

  let histL1 = 0;
  for (let i = 0; i < a.hist.length; i++) histL1 += Math.abs(a.hist[i] - b.hist[i]);
  const chromaDist = Math.min(1, histL1 / 2);

  let palL1 = 0;
  for (let i = 0; i < a.palette.length; i++) palL1 += Math.abs(a.palette[i] - b.palette[i]);
  const palDist = palL1 / (a.palette.length * 255);

  return round(0.42 * hashDist + 0.38 * chromaDist + 0.20 * palDist, 3);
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
    const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', '-threads', '1', '-t', '30', '-i', file, '-an', '-map', '0:v:0',
      '-vf', `fps=${SHIFT_FPS},scale=${SHIFT_SIDE}:${SHIFT_SIDE}:flags=area,format=rgb24`, '-f', 'rawvideo', '-'], { step: 'identity_shift', timeoutMs: 45_000 });
    const size = SHIFT_SIDE * SHIFT_SIDE * 3;
    return findAppearanceShift(Array.from({ length: Math.floor(stdout.length / size) }, (_, i) => stdout.subarray(i * size, (i + 1) * size)));
  } catch {
    return null;
  }
}

// Optional zero-dependency local face-check bridge (same pattern as Kokoro / Whisper; never auto-installed).
export function findFaceBridge({ env = process.env, platform = process.platform, homeDir = os.homedir() } = {}) {
  const rawCmd = String(env.OB_NANO_FACE_CMD || '').trim();
  if (rawCmd) {
    const resolved = path.resolve(rawCmd);
    if (fs.existsSync(resolved)) return { kind: 'cmd', bin: resolved, args: [] };
  }
  const faceRoot = path.join(homeDir, '.ob-nano', 'face');
  const script = path.join(faceRoot, 'check.py');
  const pyFromEnv = String(env.OB_NANO_FACE_PYTHON || '').trim();
  const pyCandidate = pyFromEnv
    ? path.resolve(pyFromEnv)
    : (platform === 'win32'
      ? path.join(faceRoot, 'Scripts', 'python.exe')
      : path.join(faceRoot, 'bin', 'python3'));
  if (fs.existsSync(script) && fs.existsSync(pyCandidate)) {
    return { kind: 'python', bin: pyCandidate, args: [script] };
  }
  return null;
}

export function runFaceBridge(bridge, refPath, probePath, { timeoutMs = 30_000 } = {}) {
  if (!bridge || !refPath || !probePath) return Promise.resolve(null);
  return new Promise(resolve => {
    const argv = [...bridge.args, '--ref', refPath, '--probe', probePath];
    execFile(bridge.bin, argv, { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null);
      try {
        const parsed = JSON.parse(String(stdout || '').trim());
        const sim = Number(parsed?.similarity);
        if (!Number.isFinite(sim)) return resolve(null);
        resolve({
          similarity: round(Math.max(0, Math.min(1, sim)), 3),
          ...(Number.isFinite(Number(parsed.faces)) ? { faces: Number(parsed.faces) } : {})
        });
      } catch {
        resolve(null);
      }
    });
  });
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
  if (!charInfo || typeof charInfo !== 'object') return null;
  let ref = null;
  if (wear && charInfo.outfits && typeof charInfo.outfits === 'object' && Object.hasOwn(charInfo.outfits, wear)) {
    const outfit = charInfo.outfits[wear];
    if (typeof outfit === 'string') ref = outfit;
    else if (outfit && typeof outfit === 'object' && typeof outfit.ref === 'string') ref = outfit.ref;
  }
  if (!ref && typeof charInfo.ref === 'string') ref = charInfo.ref;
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

  const [rgb0, rgbMid, rgbTail, rgbRef, swap] = await Promise.all([
    sampleRgbFrame(file, t0),
    dur > 0.4 ? sampleRgbFrame(file, tMid) : Promise.resolve(null),
    dur > 0.8 ? sampleRgbFrame(file, tTail) : Promise.resolve(null),
    refPath ? sampleRgbFrame(refPath, 0) : Promise.resolve(null),
    hasPerson ? sampleShift(file) : Promise.resolve(null)
  ]);

  const p0 = computeVisualPatch(rgb0);
  const pMid = computeVisualPatch(rgbMid);
  const pTail = computeVisualPatch(rgbTail);
  const pRef = computeVisualPatch(rgbRef);

  const intraVals = [visualDrift(p0, pMid), visualDrift(p0, pTail)].filter(v => v != null);
  const intraDrift = intraVals.length ? Math.max(...intraVals) : null;

  const refVals = pRef ? [p0, pMid, pTail].map(p => visualDrift(pRef, p)).filter(v => v != null) : [];
  const refDrift = refVals.length ? Math.min(...refVals) : null;

  let seamDrift = null;
  if (prevTakePath && fs.existsSync(prevTakePath) && p0) {
    let pDur = prevDuration;
    if (pDur == null) {
      try { pDur = (await probeMedia(prevTakePath)).duration ?? 0; } catch { pDur = 0; }
    }
    const prevTailRgb = await sampleRgbFrame(prevTakePath, Math.max(0, (pDur || 0) - 0.08));
    seamDrift = visualDrift(computeVisualPatch(prevTailRgb), p0);
  }

  let faceSim = null;
  if (bridge && refPath && fs.existsSync(refPath)) {
    await withTempDir('facecheck', async dir => {
      const probeFrame = path.join(dir, 'mid.jpg');
      await runFfmpeg([
        '-nostdin', '-v', 'error', '-y', '-ss', tMid.toFixed(3), '-i', file,
        '-frames:v', '1', '-q:v', '3', probeFrame
      ], { step: 'face_probe_frame', timeoutMs: 25_000 });
      if (fs.existsSync(probeFrame)) {
        const res = await runFaceBridge(bridge, refPath, probeFrame);
        if (res) faceSim = res.similarity;
      }
    });
  }

  const issues = [];
  if (swap?.changed) {
    issues.push({
      code: 'IDENTITY_DRIFT',
      msg: `约 ${swap.at.toFixed(1)}s 处人物外观突变（头部 ${swap.head}，身体 ${swap.body}），可能中途换了人、发型或服装，请看联系表`
    });
  } else if (intraDrift != null && intraDrift >= INTRA_DRIFT_WARN) {
    issues.push({
      code: 'IDENTITY_DRIFT',
      msg: `镜内主体变化过大（intraDrift=${intraDrift}），可能存在中途变脸或换装，请检查联系表`
    });
  }
  if (refDrift != null && refDrift >= REF_DRIFT_WARN) {
    issues.push({
      code: 'REF_DRIFT',
      msg: `画面与角色定妆照偏差较大（refDrift=${refDrift}），请核对人物造型与色域`
    });
  }
  if (seamDrift != null && seamDrift >= SEAM_DRIFT_WARN) {
    issues.push({
      code: 'SEAM_MISMATCH',
      msg: `与前镜尾帧衔接偏差较大（seamDrift=${seamDrift}），可能出现跳脸或切口突变`
    });
  }
  if (faceSim != null && faceSim < FACE_SIM_WARN) {
    issues.push({
      code: 'FACE_MISMATCH',
      msg: `人脸相似度偏低（faceSim=${faceSim}），请对照定妆照复查或重拍`
    });
  }

  const identity = {};
  if (intraDrift != null) identity.intraDrift = intraDrift;
  if (swap?.changed) identity.shiftAt = swap.at;
  if (refDrift != null) identity.refDrift = refDrift;
  if (seamDrift != null) identity.seamDrift = seamDrift;
  if (faceSim != null) identity.faceSim = faceSim;
  if (refPath) identity.ref = path.basename(refPath);

  return {
    identity: Object.keys(identity).length ? identity : null,
    issues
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
