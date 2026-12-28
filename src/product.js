import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { throwIfCancelled } from './cancel.js';
import { BT709_TAGS, bt709Filter, runFfmpegWithCodecFallback, synthTag } from './ffmpeg.js';
import {
  need,
  resolveSafePath,
  assertDistinctOutput,
  commitTempOutput,
  removeSafe,
  tempOutputSibling
} from './security.js';
import { readPlate, rgbColor } from './photo.js';
import { subjectBounds } from './photo-core.js';
import { BACKGROUND_PRESETS, cameraPath, cameraAt, productRenderer } from './product-camera.js';

export async function shootProduct(input, out, { width, height }) {
  const { product: o = {}, duration = 3.5, fps = 24 } = input;
  need(input.motion == null, 'product 运镜请用 product.preset 或 product.keys');
  need(path.extname(out).toLowerCase() === '.mp4', 'product 输出须为 .mp4');
  need(
    Number.isFinite(duration) && duration >= 0.5 && duration <= 30 && Number.isInteger(fps) && fps >= 12 && fps <= 60,
    '时长 0.5–30 秒，帧率 12–60'
  );
  need(
    ['9:16', '16:9', '4:3', '3:4', '21:9', '1:1', '4:5'].includes(input.aspect ?? '9:16') &&
      ['540p', '720p', '1080p'].includes(input.resolution ?? '1080p'),
    '画幅或分辨率无效'
  );
  need(
    o &&
      typeof o === 'object' &&
      !Array.isArray(o) &&
      Object.keys(o).every((k) =>
        [
          'preset',
          'keys',
          'back',
          'edge',
          'depth',
          'background',
          'color',
          'thickness',
          'relief',
          'light',
          'particles',
          'beam',
          'reflection',
          'vignette',
          'bottomScrim',
          'topScrim'
        ].includes(k)
      ),
    'product 参数无效，请查阅实物摄影 Skill'
  );
  for (const [key, max] of Object.entries({ thickness: 0.5, relief: 0.2, particles: 500, beam: 1, reflection: 1, vignette: 1, bottomScrim: 1, topScrim: 1 })) {
    if (Object.hasOwn(o, key))
      need(
        Number.isFinite(o[key]) && o[key] >= 0 && o[key] <= max && (key !== 'particles' || Number.isInteger(o[key])),
        'product.' + key + ' 超出范围'
      );
  }
  need(['soft', 'raking', 'rim', 'sweep'].includes(o.light ?? 'soft'), 'light 无效');
  let keys;
  try {
    keys = cameraPath(o, duration);
  } catch (err) {
    need(false, err.message);
  }
  need(o.back || !keys.some((k) => Math.abs(k.yaw) > 90), '翻面请提供 product.back 背面照片');
  need(['auto', 'none', 'cpu'].includes(input.hwAccel ?? 'auto'), 'hwAccel 无效');
  const color = rgbColor(o.color ?? '#0e1217');
  const backgroundPreset = typeof o.background === 'string' && BACKGROUND_PRESETS.includes(o.background) ? o.background : null;
  const source = (p) => resolveSafePath(p, { mustExist: true });
  const [img, back, edge, depth, background, audio] = [
    source(input.image),
    ...[o.back, o.edge, o.depth, backgroundPreset ? null : o.background, input.audio].map((p) => (p == null ? null : source(p)))
  ];
  assertDistinctOutput(out, [img, back, edge, depth, background, audio]);
  const front = await readPlate(img);
  const bounds = subjectBounds(front);
  need(bounds, '正面没有可见主体');
  const reverse = back && (await readPlate(back, front));
  need(!reverse || subjectBounds(reverse), '背面没有可见主体');
  const render = productRenderer({
    width,
    height,
    front,
    back: reverse,
    depth: depth && (await readPlate(depth, front)),
    wall: edge && (await readPlate(edge, null, 16777216, 4)),
    background: background && (await readPlate(background)),
    options: { ...o, color, backgroundPreset }
  });
  const frames = Math.round(duration * fps),
    res = width + 'x' + height;
  const warnings = [];
  const scale = 0.82 * Math.min(width / front.width, height / front.height) * Math.max(...keys.map((k) => k.zoom));
  if (scale > 2) warnings.push('峰值放大超过 2 倍，建议用更近的原图');
  if (!edge && (o.thickness ?? 0.035) > 0 && keys.some((k) => Math.abs(k.yaw) > 45))
    warnings.push('侧壁由轮廓近似，未提供侧面纹理');
  async function* pixels({ signal }) {
    for (let i = 0; i < frames; i++) {
      throwIfCancelled();
      if (signal.aborted) return;
      const t = (duration * i) / (frames - 1);
      yield render(cameraAt(keys, t, duration), t);
      await setImmediate();
    }
  }
  const sound = audio ? ['-i', audio] : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'];
  const tmp = tempOutputSibling(out, '.mp4');
  try {
    const result = await runFfmpegWithCodecFallback(
      (codec) => [
        '-nostdin',
        '-v',
        'error',
        '-y',
        '-f',
        'rawvideo',
        '-pixel_format',
        'rgb24',
        '-video_size',
        res,
        '-framerate',
        String(fps),
        '-i',
        'pipe:0',
        ...sound,
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-af',
        'apad',
        '-t',
        String(frames / fps),
        '-vf',
        bt709Filter(),
        ...codec,
        ...BT709_TAGS,
        ...synthTag('product'),
        '-c:a',
        'aac',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-movflags',
        '+faststart',
        tmp
      ],
      { input: pixels, step: 'product', hwAccel: input.hwAccel ?? 'auto', crf: 15, bitrate: '15M' }
    );
    commitTempOutput(tmp, out);
    const frameBox = render.subjectBox?.();
    return {
      mode: 'product',
      out,
      res,
      frames,
      duration: frames / fps,
      encoder: result.encoder,
      peakScale: +scale.toFixed(2),
      ...(frameBox && { subjectBox: frameBox }),
      ...(warnings.length && { warnings })
    };
  } finally {
    removeSafe(tmp);
  }
}
