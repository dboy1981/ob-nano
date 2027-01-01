import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { throwIfCancelled } from './cancel.js';
import { BT709_TAGS, bt709Filter, runFfmpeg, runFfmpegWithCodecFallback, synthTag } from './ffmpeg.js';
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

const STILL_EXT = /\.(png|jpe?g)$/i;
const MAX_STILLS = 60;

// Minimal 5x7 bitmap glyphs for timestamp headers on pure-JS contact sheets (no Chrome / drawtext needed).
const GLYPHS = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  's': ['00000', '00000', '01111', '10000', '01110', '00001', '11110']
};

function drawLabel(buf, bufW, bufH, text, ox, oy, scale = 2) {
  let cursor = ox;
  for (const ch of text) {
    const rows = GLYPHS[ch];
    if (!rows) {
      cursor += 4 * scale;
      continue;
    }
    for (let gy = 0; gy < rows.length; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (rows[gy][gx] !== '1') continue;
        for (let sy = 0; sy < scale; sy++) {
          const py = oy + gy * scale + sy;
          if (py < 0 || py >= bufH) continue;
          for (let sx = 0; sx < scale; sx++) {
            const px = cursor + gx * scale + sx;
            if (px < 0 || px >= bufW) continue;
            const o = (py * bufW + px) * 3;
            buf[o] = 242;
            buf[o + 1] = 242;
            buf[o + 2] = 245;
          }
        }
      }
    }
    cursor += 6 * scale;
  }
}

function composeProductSheet(frames, srcW, srcH) {
  const tall = srcH > srcW;
  const cols = frames.length <= (tall ? 5 : 3) ? frames.length : (tall ? 6 : 3);
  const rows = Math.ceil(frames.length / cols);
  const gap = 12;
  const labelH = 30;
  const cellW = Math.max(64, Math.floor(Math.min(tall ? 360 : 720, (2400 - gap) / cols - gap)));
  const cellH = Math.max(64, Math.round((cellW * srcH) / srcW));
  const sheetW = cols * (cellW + gap) + gap;
  const sheetH = rows * (cellH + labelH + gap) + gap;
  const out = Buffer.alloc(sheetW * sheetH * 3);
  for (let i = 0; i < out.length; i += 3) {
    out[i] = 27;
    out[i + 1] = 27;
    out[i + 2] = 31;
  }
  for (let idx = 0; idx < frames.length; idx++) {
    const { t, rgb } = frames[idx];
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x0 = gap + col * (cellW + gap);
    const y0 = gap + row * (cellH + labelH + gap);
    drawLabel(out, sheetW, sheetH, `${t.toFixed(2)}s`, x0 + 2, y0 + 8, 2);
    const imgY = y0 + labelH;
    for (let dy = 0; dy < cellH; dy++) {
      const sy = Math.min(srcH - 1, ((dy + 0.5) * srcH) / cellH - 0.5);
      const sy0 = Math.max(0, Math.floor(sy));
      const sy1 = Math.min(srcH - 1, sy0 + 1);
      const fy = Math.max(0, sy - sy0);
      for (let dx = 0; dx < cellW; dx++) {
        const sx = Math.min(srcW - 1, ((dx + 0.5) * srcW) / cellW - 0.5);
        const sx0 = Math.max(0, Math.floor(sx));
        const sx1 = Math.min(srcW - 1, sx0 + 1);
        const fx = Math.max(0, sx - sx0);
        const o00 = (sy0 * srcW + sx0) * 3;
        const o10 = (sy0 * srcW + sx1) * 3;
        const o01 = (sy1 * srcW + sx0) * 3;
        const o11 = (sy1 * srcW + sx1) * 3;
        const dstO = ((imgY + dy) * sheetW + (x0 + dx)) * 3;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;
        out[dstO] = Math.round(rgb[o00] * w00 + rgb[o10] * w10 + rgb[o01] * w01 + rgb[o11] * w11);
        out[dstO + 1] = Math.round(rgb[o00 + 1] * w00 + rgb[o10 + 1] * w10 + rgb[o01 + 1] * w01 + rgb[o11 + 1] * w11);
        out[dstO + 2] = Math.round(rgb[o00 + 2] * w00 + rgb[o10 + 2] * w10 + rgb[o01 + 2] * w01 + rgb[o11 + 2] * w11);
      }
    }
  }
  return { rgb: out, width: sheetW, height: sheetH };
}

export async function shootProduct(input, out, { width, height }) {
  const { product: o = {}, duration = 3.5, fps = 24 } = input;
  const wantStills = input.times != null;
  need(input.motion == null, 'product 运镜请用 product.preset 或 product.keys');
  if (wantStills) {
    need(STILL_EXT.test(out), 'product 传 times 时只出静帧，out 须为 .png 或 .jpg');
  } else {
    need(path.extname(out).toLowerCase() === '.mp4', 'product 输出须为 .mp4；要出静帧试拍请加 times，如 times:[0.5, 1.5]');
  }
  need(
    Number.isFinite(duration) && duration >= 0.5 && duration <= 30 && Number.isInteger(fps) && fps >= 12 && fps <= 60,
    '时长 0.5–30 秒，帧率 12–60'
  );
  let sampleTimes = null;
  if (wantStills) {
    need(
      Array.isArray(input.times) &&
        input.times.length > 0 &&
        input.times.length <= MAX_STILLS &&
        input.times.every((t) => Number.isFinite(Number(t)) && Number(t) >= 0),
      `times 须为 1–${MAX_STILLS} 个非负秒数数组，如 [0.5, 1.5]`
    );
    sampleTimes = input.times.map(Number);
    const late = sampleTimes.filter((t) => t > duration + 1e-6);
    need(!late.length, `times 里的 ${late.join('、')} 秒超过了时长 ${duration} 秒`);
  }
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

  if (wantStills) {
    const rendered = [];
    for (const rawT of sampleTimes) {
      throwIfCancelled();
      const t = Math.max(0, Math.min(duration, rawT));
      rendered.push({ t: Number(t.toFixed(3)), rgb: render(cameraAt(keys, t, duration), t) });
      await setImmediate();
    }
    const composed = rendered.length === 1
      ? { rgb: rendered[0].rgb, width, height }
      : composeProductSheet(rendered, width, height);
    const ext = path.extname(out).toLowerCase();
    const tmp = tempOutputSibling(out, ext);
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
          'rgb24',
          '-video_size',
          `${composed.width}x${composed.height}`,
          '-i',
          'pipe:0',
          '-frames:v',
          '1',
          ...(ext === '.png' ? [] : ['-q:v', '3']),
          '-update',
          '1',
          tmp
        ],
        { input: composed.rgb, step: 'product_stills', timeoutMs: 30_000 }
      );
      commitTempOutput(tmp, out);
      const frameBox = render.subjectBox?.();
      return {
        mode: 'product',
        out,
        res,
        times: rendered.map((r) => r.t),
        frames: rendered.length,
        duration,
        peakScale: +scale.toFixed(2),
        ...(frameBox && { subjectBox: frameBox }),
        ...(warnings.length && { warnings })
      };
    } finally {
      removeSafe(tmp);
    }
  }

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
