// Standalone, zero-dependency pure algorithms for L1 character consistency & continuity QC:
// 64-bit dHash + 8x8 YCbCr chroma histogram + 3x3 focal RGB palette, drift distance,
// outfit reference selection, and deterministic identity/seam verdict evaluation.
// Designed for lock-version vendor sync into OpenBacklot without internal relative imports.

export const PATCH_SIDE = 64;
export const HIST_BINS = 8; // 8x8 Cb/Cr 2D chroma bins -> 64 bins
export const INTRA_DRIFT_WARN = 0.44;
export const REF_DRIFT_WARN = 0.56;
export const SEAM_DRIFT_WARN = 0.36;
export const FACE_SIM_WARN = 0.55;
// Measured with SFace on look-alikes: the same person from start to end stays above 0.76, a swap below 0.74.
export const FACE_CHANGE_WARN = 0.75;
export const FACE_SAMPLES = 20;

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

export function faceSimilarity(a, b) {
  return round(Math.max(0, a.reduce((sum, v, i) => sum + v * b[i], 0)));
}

function meanFace(list) {
  const sum = list[0].map((_, i) => list.reduce((acc, v) => acc + v[i], 0));
  const len = Math.hypot(...sum) || 1;
  return sum.map(v => v / len);
}

// Does a take show the reference person, and the same person from start to end?
// faces: unit vectors at evenly spaced moments, null where no clear frontal face was seen.
// Single frames vary with expression and light, so averages of several are compared.
export function compareTakeFaces({ ref = null, faces = [], step = 1 } = {}) {
  const seen = faces.filter(Boolean);
  if (!seen.length) return null;
  const out = {};
  if (ref) out.faceSim = Math.max(...seen.map(f => faceSimilarity(ref, f)));
  const head = faces.slice(0, Math.round(faces.length * 0.15)).filter(Boolean);
  const tail = faces.slice(Math.round(faces.length * 0.75)).filter(Boolean);
  if (head.length && tail.length >= 2) {
    const start = meanFace(ref && faceSimilarity(ref, meanFace(head)) >= FACE_SIM_WARN ? [ref, ...head] : head);
    const end = meanFace(tail);
    out.faceKept = faceSimilarity(start, end);
    if (out.faceKept < FACE_CHANGE_WARN) {
      const i = faces.findIndex(f => f && faceSimilarity(f, end) > faceSimilarity(f, start));
      out.changedAt = round(Math.max(0, i) * step, 1);
    }
  }
  return out;
}

// Pure character reference path selector (outfit-specific ref falls back to character default ref).
export function pickCharacterRefSpec(charInfo, { wear = '' } = {}) {
  if (!charInfo || typeof charInfo !== 'object') return null;
  if (wear && charInfo.outfits && typeof charInfo.outfits === 'object' && Object.hasOwn(charInfo.outfits, wear)) {
    const outfit = charInfo.outfits[wear];
    if (typeof outfit === 'string' && outfit.trim()) return outfit.trim();
    if (outfit && typeof outfit === 'object' && typeof outfit.ref === 'string' && outfit.ref.trim()) {
      return outfit.ref.trim();
    }
  }
  if (typeof charInfo.ref === 'string' && charInfo.ref.trim()) return charInfo.ref.trim();
  return null;
}

// Pure deterministic evaluator for head/mid/tail/ref/prevTail visual patches + optional face similarity
// (faceSim against the reference, faceKept from start to end, both from compareTakeFaces)
// and optional appearanceShift (the result of findAppearanceShift in appearance-shift.js).
export function evaluateIdentityPatches({
  headPatch = null,
  midPatch = null,
  tailPatch = null,
  refPatch = null,
  prevTailPatch = null,
  refName = null,
  faceSim = null,
  faceKept = null,
  faceChangedAt = null,
  appearanceShift = null,
  thresholds = {}
} = {}) {
  const intraWarn = Number.isFinite(Number(thresholds.intraDriftWarn)) ? Number(thresholds.intraDriftWarn) : INTRA_DRIFT_WARN;
  const refWarn = Number.isFinite(Number(thresholds.refDriftWarn)) ? Number(thresholds.refDriftWarn) : REF_DRIFT_WARN;
  const seamWarn = Number.isFinite(Number(thresholds.seamDriftWarn)) ? Number(thresholds.seamDriftWarn) : SEAM_DRIFT_WARN;
  const faceWarn = Number.isFinite(Number(thresholds.faceSimWarn)) ? Number(thresholds.faceSimWarn) : FACE_SIM_WARN;

  const intraVals = [visualDrift(headPatch, midPatch), visualDrift(headPatch, tailPatch)].filter(v => v != null);
  const intraDrift = intraVals.length ? Math.max(...intraVals) : null;

  const refVals = refPatch
    ? [headPatch, midPatch, tailPatch].map(p => visualDrift(refPatch, p)).filter(v => v != null)
    : [];
  const refDrift = refVals.length ? Math.min(...refVals) : null;

  const seamDrift = prevTailPatch && headPatch ? visualDrift(prevTailPatch, headPatch) : null;

  const issues = [];
  const sameFace = faceKept != null && faceChangedAt == null;
  if (faceChangedAt != null) {
    issues.push({
      code: 'IDENTITY_DRIFT',
      msg: `约 ${faceChangedAt.toFixed(1)}s 起脸像是换了一个人（开头与结尾的脸相似度 ${faceKept}），请对比前后画面，确认后重拍或只留前半段`
    });
  } else if (appearanceShift?.changed) {
    issues.push({
      code: 'IDENTITY_DRIFT',
      msg: `约 ${appearanceShift.at.toFixed(1)}s 处人物外观突变（头部 ${appearanceShift.head}，身体 ${appearanceShift.body}），${sameFace
        ? '比对过脸仍是同一人，可能是发型、服装或光线变了'
        : '可能中途换了人、发型或服装'}，请看联系表`
    });
  } else if (intraDrift != null && intraDrift >= intraWarn) {
    issues.push({
      code: 'IDENTITY_DRIFT',
      msg: `镜内主体变化过大（intraDrift=${intraDrift}），可能存在中途变脸或换装，请检查联系表`
    });
  }
  if (refDrift != null && refDrift >= refWarn) {
    issues.push({
      code: 'REF_DRIFT',
      msg: `画面与角色定妆照偏差较大（refDrift=${refDrift}），请核对人物造型与色域`
    });
  }
  if (seamDrift != null && seamDrift >= seamWarn) {
    issues.push({
      code: 'SEAM_MISMATCH',
      msg: `与前镜尾帧衔接偏差较大（seamDrift=${seamDrift}），可能出现跳脸或切口突变`
    });
  }
  if (faceSim != null && faceSim < faceWarn) {
    issues.push({
      code: 'FACE_MISMATCH',
      msg: `人脸相似度偏低（faceSim=${faceSim}），请对照定妆照复查或重拍`
    });
  }

  const identity = {};
  if (intraDrift != null) identity.intraDrift = intraDrift;
  if (faceChangedAt != null) identity.shiftAt = faceChangedAt;
  else if (appearanceShift?.changed) identity.shiftAt = appearanceShift.at;
  if (refDrift != null) identity.refDrift = refDrift;
  if (seamDrift != null) identity.seamDrift = seamDrift;
  if (faceSim != null) identity.faceSim = faceSim;
  if (faceKept != null) identity.faceKept = faceKept;
  if (refName) identity.ref = refName;

  return {
    identity: Object.keys(identity).length ? identity : null,
    issues
  };
}
