import path from 'node:path';
import { probeMedia, runFfmpeg } from './ffmpeg.js';
import {
  need,
  resolveSafePath,
  assertDistinctOutput,
  commitTempOutput,
  removeSafe,
  tempOutputSibling
} from './security.js';
import {
  alignBackPhoto,
  fusePhotos,
  generateReliefDepth,
  keyPhoto,
  rasterizeMask,
  subjectBounds,
  trimPhoto,
  uprightPhoto,
  warpQuad
} from './photo-core.js';

export async function readPlate(src, expected, limit = 16777216, minSide = 16) {
  const info = await probeMedia(src);
  need(info.kind === 'image' && info.video, '需要本地静态图片');
  const { width, height } = info.video;
  need(width >= minSide && height >= minSide && width * height <= limit, '图片尺寸超出当前处理范围，请先裁切或缩小');
  if (expected) need(width === expected.width && height === expected.height, '同组照片、遮罩或深度图必须和原图同尺寸');
  const { stdout: data } = await runFfmpeg(
    [
      '-nostdin',
      '-v',
      'error',
      '-i',
      src,
      '-frames:v',
      '1',
      '-threads',
      '1',
      '-pix_fmt',
      'rgba',
      '-f',
      'rawvideo',
      '-'
    ],
    { step: 'photo_decode' }
  );
  need(data.length === width * height * 4, '图片像素尺寸不符，请导出为方向已校正的 PNG');
  return { data, width, height };
}

export function rgbColor(s) {
  need(typeof s === 'string' && /^#[a-f0-9]{6}$/i.test(s), '颜色请用 #RRGGBB');
  return [1, 3, 5].map((n) => parseInt(s.slice(n, n + 2), 16));
}

export async function preparePhoto(input) {
  const o = input.photo ?? {};
  need(
    o &&
      typeof o === 'object' &&
      !Array.isArray(o) &&
      Object.keys(o).every((k) =>
        [
          'key',
          'tolerance',
          'feather',
          'mask',
          'polygon',
          'holes',
          'maskFeather',
          'quad',
          'quadSize',
          'tileMirror',
          'rotate90',
          'gains',
          'merge',
          'blend',
          'trim',
          'targetWidth',
          'upright',
          'depthOut',
          'alignBack',
          'isolateSubject'
        ].includes(k)
      ),
    'photo 参数无效，详见实物摄影 Skill'
  );
  const {
    merge = [],
    blend = 'focus',
    gains = [1, 1, 1],
    tolerance = 30,
    feather = 12,
    maskFeather = 0,
    tileMirror = 1,
    rotate90 = false,
    upright = false,
    isolateSubject = false,
    targetWidth = 1080
  } = o;
  need(
    Array.isArray(merge) && merge.length <= 4 && ['mean', 'focus', 'exposure'].includes(blend),
    'merge 最多四张，blend 为 mean / focus / exposure'
  );
  need(
    Array.isArray(gains) && gains.length === 3 && gains.every((v) => Number.isFinite(v) && v >= 0.25 && v <= 4),
    'gains 须为三个 0.25–4 的 RGB 增益'
  );
  need(
    Number.isFinite(tolerance) &&
      tolerance >= 0 &&
      tolerance < 442 &&
      Number.isFinite(feather) &&
      feather > 0 &&
      feather <= 255,
    'tolerance 或 feather 无效'
  );
  need(Number.isFinite(maskFeather) && maskFeather >= 0 && maskFeather <= 12, 'maskFeather 须在 0–12 像素');
  need(Number.isInteger(tileMirror) && tileMirror >= 1 && tileMirror <= 8, 'tileMirror 须为 1–8 整数');
  need(typeof rotate90 === 'boolean', 'rotate90 须为布尔值');
  need(typeof upright === 'boolean', 'photo.upright 须为布尔值');
  need(typeof isolateSubject === 'boolean', 'photo.isolateSubject 须为布尔值');
  need(Number.isInteger(targetWidth) && targetWidth > 0 && targetWidth <= 16384, 'targetWidth 无效');
  need(o.trim == null || typeof o.trim === 'boolean', 'photo.trim 须为布尔值');
  const alignBackSpec = o.alignBack == null
    ? null
    : (typeof o.alignBack === 'string'
      ? { ref: o.alignBack, mirror: true }
      : (o.alignBack && typeof o.alignBack === 'object' && typeof o.alignBack.ref === 'string'
        ? { ref: o.alignBack.ref, mirror: o.alignBack.mirror !== false }
        : null));
  if (o.alignBack != null) need(alignBackSpec && !o.quad, 'photo.alignBack 须为正面参考图路径或 { ref, mirror? }，且不可与 quad 同时使用');
  if (o.depthOut != null) need(typeof o.depthOut === 'string' && path.extname(o.depthOut).toLowerCase() === '.png', 'photo.depthOut 须为 .png 路径');
  const isPoint = p => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
  if (o.polygon != null) {
    need(Array.isArray(o.polygon) && o.polygon.length >= 3 && o.polygon.every(isPoint), 'photo.polygon 须为至少 3 个 [x,y] 顶点');
  }
  if (o.holes != null) {
    need(Array.isArray(o.holes) && o.holes.length <= 16, 'photo.holes 最多 16 个镂空区域');
  }
  if (o.quad != null) {
    need(Array.isArray(o.quad) && o.quad.length === 4 && o.quad.every(isPoint), 'photo.quad 须为 4 个 [x,y] 角点（顺时针）');
    need(
      Array.isArray(o.quadSize) &&
        o.quadSize.length === 2 &&
        o.quadSize.every(v => Number.isInteger(v) && v >= 4 && v <= 4096) &&
        o.quadSize[0] * o.quadSize[1] * tileMirror <= 16777216,
      'photo.quadSize 须为 [宽,高] 正整数'
    );
  }
  const key = o.key == null || o.key === 'auto' ? o.key : rgbColor(o.key);
  const resolve = (p) => resolveSafePath(p, { mustExist: true });
  const src = resolve(input.src),
    mask = o.mask ? resolve(o.mask) : null,
    alignRef = alignBackSpec ? resolve(alignBackSpec.ref) : null,
    files = merge.map(resolve);
  const out = input.out ? resolveSafePath(input.out) : null;
  const depthOut = o.depthOut ? resolveSafePath(o.depthOut) : null;
  const inputs = [src, mask, alignRef, ...files];
  if (out) {
    need(path.extname(out).toLowerCase() === '.png', 'photo 输出须为 .png');
    assertDistinctOutput(out, inputs);
  }
  if (depthOut) {
    assertDistinctOutput(depthOut, [...inputs, out]);
  }
  let pic = await readPlate(src, null, Math.floor(64000000 / (3 + files.length + (mask ? 1 : 0))));
  const size = [pic.width, pic.height];
  if (files.length) {
    const others = [];
    for (const f of files) others.push(await readPlate(f, pic));
    pic = fusePhotos(pic, others, blend);
    need(pic, '无法可靠配准，请使用同角度、同尺寸、偏移不超过 24 像素的照片');
  }
  const offsets = pic.offsets;
  let image;
  let bounds;
  let background;
  let uprightAngle;
  let backAlign;
  if (o.quad) {
    image = warpQuad(pic, o.quad, o.quadSize, { tileMirror, rotate90, gains });
    bounds = { box: [0, 0, image.width, image.height], coverage: 1 };
    background = undefined;
  } else {
    let combinedMask = mask ? await readPlate(mask, pic) : null;
    if (o.polygon || (Array.isArray(o.holes) && o.holes.length)) {
      const vecMask = rasterizeMask(pic.width, pic.height, { polygon: o.polygon || null, holes: o.holes || [], maskFeather });
      if (combinedMask) {
        const merged = Buffer.alloc(vecMask.data.length);
        for (let i = 0; i < merged.length; i += 4) {
          const v = Math.round((combinedMask.data[i] * vecMask.data[i]) / 255);
          merged[i] = v;
          merged[i + 1] = v;
          merged[i + 2] = v;
          merged[i + 3] = Math.round((combinedMask.data[i + 3] * vecMask.data[i + 3]) / 255);
        }
        combinedMask = { data: merged, width: pic.width, height: pic.height };
      } else {
        combinedMask = vecMask;
      }
    }
    let plate = keyPhoto(pic, { key, gains, tolerance, feather, isolateSubject }, combinedMask);
    bounds = subjectBounds(plate);
    need(bounds, '没有保留可见主体，请检查背景色与遮罩');
    background = plate.background;
    if (upright) {
      const up = uprightPhoto(plate);
      uprightAngle = up.angle;
      plate = { data: up.data, width: up.width, height: up.height };
      bounds = subjectBounds(plate);
      need(bounds, '摆正后没有保留可见主体');
    }
    if (alignRef) {
      const refPlate = await readPlate(alignRef);
      const aligned = alignBackPhoto(refPlate, plate, { mirror: alignBackSpec.mirror });
      need(aligned, '背面与正面参考图无法对齐，请检查两图主体遮罩');
      image = { data: aligned.data, width: aligned.width, height: aligned.height };
      bounds = subjectBounds(image) || bounds;
      backAlign = { iou: aligned.iou, angle: aligned.angle, dx: aligned.dx, dy: aligned.dy };
    } else {
      image = o.trim ? trimPhoto(plate, bounds) : plate;
    }
  }
  const writePng = async (plateObj, targetPath, step) => {
    const tmp = tempOutputSibling(targetPath, '.png');
    try {
      await runFfmpeg(
        [
          '-nostdin',
          '-v',
          'error',
          '-y',
          '-f',
          'rawvideo',
          '-pixel_format',
          'rgba',
          '-video_size',
          plateObj.width + 'x' + plateObj.height,
          '-i',
          'pipe:0',
          '-frames:v',
          '1',
          '-threads',
          '1',
          '-f',
          'image2',
          '-update',
          '1',
          tmp
        ],
        { input: plateObj.data, step }
      );
      commitTempOutput(tmp, targetPath);
    } finally {
      removeSafe(tmp);
    }
  };
  if (out) await writePng(image, out, 'photo_export');
  if (depthOut) {
    const depthImg = generateReliefDepth(image);
    await writePng(depthImg, depthOut, 'photo_depth_export');
  }
  const scale = targetWidth / bounds.box[2];
  return {
    mode: 'photo',
    ...(out && { out }),
    ...(depthOut && { depthOut }),
    size,
    ...(uprightAngle != null && { uprightAngle }),
    ...(backAlign && { backAlign }),
    ...bounds,
    background,
    offsets,
    targetWidth,
    scale: +scale.toFixed(2),
    ...(scale > 2 && !o.quad && { warnings: ['主体需放大超过 2 倍，建议补拍近照'] })
  };
}
