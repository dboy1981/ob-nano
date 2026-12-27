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
import { fusePhotos, keyPhoto, subjectBounds, trimPhoto } from './photo-core.js';

export async function readPlate(src, expected, limit = 16777216) {
  const info = await probeMedia(src);
  need(info.kind === 'image' && info.video, '需要本地静态图片');
  const { width, height } = info.video;
  need(width >= 16 && height >= 16 && width * height <= limit, '图片尺寸超出当前处理范围，请先裁切或缩小');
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
        ['key', 'tolerance', 'feather', 'mask', 'gains', 'merge', 'blend', 'trim', 'targetWidth'].includes(k)
      ),
    'photo 参数无效，详见实物摄影 Skill'
  );
  const { merge = [], blend = 'focus', gains = [1, 1, 1], tolerance = 30, feather = 12, targetWidth = 1080 } = o;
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
  need(Number.isInteger(targetWidth) && targetWidth > 0 && targetWidth <= 16384, 'targetWidth 无效');
  need(o.trim == null || typeof o.trim === 'boolean', 'photo.trim 须为布尔值');
  const key = o.key == null || o.key === 'auto' ? o.key : rgbColor(o.key);
  const resolve = (p) => resolveSafePath(p, { mustExist: true });
  const src = resolve(input.src),
    mask = o.mask ? resolve(o.mask) : null,
    files = merge.map(resolve);
  const out = input.out ? resolveSafePath(input.out) : null;
  if (out) {
    need(path.extname(out).toLowerCase() === '.png', 'photo 输出须为 .png');
    assertDistinctOutput(out, [src, mask, ...files]);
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
  const plate = keyPhoto(pic, { key, gains, tolerance, feather }, mask ? await readPlate(mask, pic) : null);
  const bounds = subjectBounds(plate);
  need(bounds, '没有保留可见主体，请检查背景色与遮罩');
  const image = o.trim ? trimPhoto(plate, bounds) : plate;
  if (out) {
    const tmp = tempOutputSibling(out, '.png');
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
          image.width + 'x' + image.height,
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
        { input: image.data, step: 'photo_export' }
      );
      commitTempOutput(tmp, out);
    } finally {
      removeSafe(tmp);
    }
  }
  const scale = targetWidth / bounds.box[2];
  return {
    mode: 'photo',
    ...(out && { out }),
    size,
    ...bounds,
    background: plate.background,
    offsets,
    targetWidth,
    scale: +scale.toFixed(2),
    ...(scale > 2 && { warnings: ['主体需放大超过 2 倍，建议补拍近照'] })
  };
}
