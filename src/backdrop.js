// ob_fix backdrop: put the subject of a plain-backdrop clip in front of another picture or video.
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { analyseBackdrop, createKeyer } from './backdrop-core.js';
import { BT709_TAGS, bt709Filter, probeMedia, runFfmpeg, runFfmpegWithCodecFallback } from './ffmpeg.js';
import { NanoError, assertDistinctOutput, commitTempOutput, need, removeSafe, resolveSafePath, tempOutputSibling } from './security.js';

const MAX_SECONDS = 60;
const SAMPLES = 24;
const STILL = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const REASONS = {
  dark: '原背景太暗，分不清人物和背景；请用中等亮度以上的纯色背景重新生成',
  not_plain: '原背景不是干净的纯色（有景物、渐变过大或人物占满画面），无法抠像',
  empty: '没有在纯色背景前找到人物'
};

// Whole raw frames from FFmpeg, decoded only as fast as they are used.
async function* rawFrames(args, bytes) {
  const ready = [];
  let frame = new Uint8Array(bytes), filled = 0;
  let wake = null, release = null, ended = false, stopped = false, failure = null;
  const run = runFfmpeg(args, {
    step: 'backdrop_decode',
    onStdout: chunk => {
      if (stopped) return null;
      for (let at = 0; at < chunk.length;) {
        const n = Math.min(chunk.length - at, bytes - filled);
        frame.set(chunk.subarray(at, at + n), filled);
        at += n;
        filled += n;
        if (filled === bytes) {
          ready.push(frame);
          frame = new Uint8Array(bytes);
          filled = 0;
        }
      }
      if (ready.length) wake?.();
      return ready.length > 3 ? new Promise(resolve => { release = resolve; }) : null;
    }
  }).catch(err => { failure = err; }).finally(() => { ended = true; wake?.(); });
  try {
    for (;;) {
      if (ready.length) {
        const next = ready.shift();
        if (ready.length < 2) { release?.(); release = null; }
        yield next;
      } else if (ended) break;
      else await new Promise(resolve => { wake = resolve; });
    }
    if (failure) throw failure;
  } finally {
    stopped = true;
    release?.();
    await run;
  }
}

function keyerPool(options, size) {
  const jobs = new Map();
  let seq = 0, failure = null;
  const fail = err => {
    failure = err;
    for (const { reject } of jobs.values()) reject(err);
    jobs.clear();
  };
  const workers = Array.from({ length: size }, () => {
    const worker = new Worker(new URL('./backdrop-worker.js', import.meta.url), { workerData: options });
    worker.on('message', ({ id, rgba, weak }) => {
      jobs.get(id)?.resolve({ rgba: Buffer.from(rgba), weak });
      jobs.delete(id);
    });
    worker.on('error', fail);
    return worker;
  });
  return {
    size,
    run: frame => new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      const id = seq++;
      jobs.set(id, { resolve, reject });
      workers[id % size].postMessage({ id, frame: frame.buffer }, [frame.buffer]);
    }),
    close: () => Promise.all(workers.map(w => w.terminate()))
  };
}

export async function replaceBackdrop(input, out) {
  const opts = input.backdrop;
  need(opts && typeof opts === 'object' && !Array.isArray(opts) && Object.keys(opts).every(k => ['src', 'shadow', 'match'].includes(k)),
    'backdrop 须为 {src, shadow?, match?}');
  const { shadow = 0.6, match = 0.4 } = opts;
  need([shadow, match].every(v => Number.isFinite(v) && v >= 0 && v <= 1), 'backdrop.shadow 与 match 取 0–1');
  need(input.src, 'backdrop 需要 src 输入视频');
  need(opts.src, 'backdrop.src 须为新背景图片或视频');
  const src = resolveSafePath(input.src, { mustExist: true });
  const scenePath = resolveSafePath(opts.src, { mustExist: true });
  assertDistinctOutput(out, [src, scenePath]);
  const [info, sceneInfo] = await Promise.all([probeMedia(src), probeMedia(scenePath)]);
  need(info.kind === 'video', 'backdrop 的 src 须为视频');
  need(sceneInfo.video, 'backdrop.src 须为图片或视频');

  const length = info.video.duration ?? info.duration;
  let start = 0, end = length;
  if (input.trim != null) {
    need(Array.isArray(input.trim) && input.trim.length === 2, 'trim 须为 [入点秒, 出点秒]，例如 [0.5, 3.2]');
    start = Math.max(0, Number(input.trim[0]) || 0);
    end = Math.min(length, Number(input.trim[1]));
    need(Number.isFinite(end) && end > start + 0.05, 'trim 区间无效');
  }
  const still = STILL.has(path.extname(out).toLowerCase());
  const seconds = end - start;
  need(still || seconds <= MAX_SECONDS, `backdrop 一次最多处理 ${MAX_SECONDS} 秒，请用 trim 分段`);
  const w = info.video.width - (info.video.width % 2), h = info.video.height - (info.video.height % 2);
  need(w >= 64 && h >= 64 && w * h <= 3840 * 2160, 'backdrop 支持 64 像素至 4K 的画面');
  const fps = info.video.fps || 24;
  const cut = ['-ss', start.toFixed(3), '-t', seconds.toFixed(3), '-i', src];
  // Untagged HD is BT.709, while FFmpeg would read it as BT.601.
  const rgb = info.video.colorSpace || Math.min(w, h) < 720 ? 'format=rgb24' : 'scale=in_color_matrix=bt709,format=rgb24';

  const sw = Math.max(32, Math.round(w / 4)), sh = Math.max(32, Math.round(h / 4));
  const small = [];
  for await (const f of rawFrames(['-nostdin', '-v', 'error', '-i', src, '-map', '0:v:0', '-an',
    '-vf', `fps=${(SAMPLES / Math.max(length, 0.5)).toFixed(4)},scale=${sw}:${sh}:flags=area${rgb.startsWith('scale') ? ':in_color_matrix=bt709' : ''},format=rgb24`,
    '-f', 'rawvideo', '-'], sw * sh * 3)) small.push(f);
  const backdrop = analyseBackdrop(small, sw, sh);
  if (!backdrop.ok) throw new NanoError('UNSUPPORTED', REASONS[backdrop.reason], { reason: backdrop.reason });

  const cover = (cw, ch) => `scale=${cw}:${ch}:force_original_aspect_ratio=increase:flags=lanczos,crop=${cw}:${ch},setsar=1`;
  const { stdout: tint } = await runFfmpeg(['-nostdin', '-v', 'error', '-i', scenePath, '-map', '0:v:0', '-an',
    '-vf', `${cover(sw, sh)},format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-'], { step: 'backdrop_scene', timeoutMs: 60_000 });
  need(tint.length === sw * sh * 3, '读不出新背景的画面');
  const options = { width: w, height: h, backdrop, shadow, match, scene: { data: new Uint8Array(tint), width: sw, height: sh } };

  const weak = [];
  const crop = `crop=${w}:${h}:0:0`;
  const layer = ['-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${w}x${h}`, '-framerate', String(fps), '-i', 'pipe:0'];
  const compose = `[1:v]${sceneInfo.kind === 'image' ? '' : `fps=${fps},`}${cover(w, h)},format=gbrp[b];[b][0:v]overlay=format=gbrp:shortest=1`;
  const tmp = tempOutputSibling(out, still ? path.extname(out).toLowerCase() : '.mp4');
  let pool = null, frames = 0;
  try {
    if (still) {
      const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', ...cut, '-map', '0:v:0', '-vf', `${crop},${rgb}`,
        '-frames:v', '1', '-f', 'rawvideo', '-'], { step: 'backdrop_decode', timeoutMs: 60_000 });
      need(stdout.length === w * h * 3, '读不出该时刻的画面');
      const stats = {};
      const rgba = createKeyer(options)(stdout, stats);
      weak.push(stats.weak);
      await runFfmpeg(['-nostdin', '-v', 'error', '-y', ...layer, '-i', scenePath, '-filter_complex', `${compose}[v]`, '-map', '[v]',
        '-frames:v', '1', '-update', '1', tmp], { input: Buffer.from(rgba.buffer), step: 'ob_fix_backdrop', timeoutMs: 60_000 });
    } else {
      const cpus = os.availableParallelism ? os.availableParallelism() : os.cpus().length;
      pool = keyerPool(options, Math.max(1, Math.min(w * h > 2200000 ? 2 : 4, cpus - 1)));
      const keyed = async function* () {
        frames = 0;
        const pending = [];
        const next = async () => {
          const done = await pending.shift();
          weak.push(done.weak);
          frames++;
          return done.rgba;
        };
        for await (const frame of rawFrames(['-nostdin', '-v', 'error', ...cut, '-map', '0:v:0', '-an',
          '-vf', `fps=${fps},${crop},${rgb}`, '-f', 'rawvideo', '-'], w * h * 3)) {
          const job = pool.run(frame);
          job.catch(() => {}); // reported when its turn comes
          pending.push(job);
          if (pending.length >= pool.size * 2) yield await next();
        }
        while (pending.length) yield await next();
      };
      await runFfmpegWithCodecFallback(codec => ['-nostdin', '-v', 'error', '-y', ...layer,
        ...(sceneInfo.kind === 'image' ? ['-loop', '1', '-framerate', String(fps)] : ['-stream_loop', '-1']), '-i', scenePath,
        ...(info.audio ? cut : []),
        '-filter_complex', `${compose},${bt709Filter()}[v]`, '-map', '[v]',
        ...(info.audio ? ['-map', '2:a:0', '-af', 'aresample=async=1:first_pts=0', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'] : []),
        ...codec, ...BT709_TAGS, '-t', seconds.toFixed(3), '-movflags', '+faststart', tmp],
      { input: keyed, step: 'ob_fix_backdrop', hwAccel: input.hwAccel ?? 'auto', crf: 16, bitrate: '14M' });
    }
    commitTempOutput(tmp, out);
  } finally {
    await pool?.close();
    removeSafe(tmp);
  }
  const made = await probeMedia(out);
  const close = weak.reduce((a, b) => a + b, 0) / Math.max(1, weak.length);
  return {
    out,
    duration: still ? 0 : Number((made.video?.duration ?? made.duration ?? 0).toFixed(3)),
    appliedOps: [`backdrop(${sceneInfo.kind},shadow=${shadow},match=${match})`],
    ...(close > 0.3 && { warnings: [`人物边缘约 ${Math.round(close * 100)}% 和原背景颜色接近，请放大检查是否缺边或残留背景`] }),
    verified: Boolean(made.video && (still || Math.abs((made.video.duration ?? 0) - frames / fps) < 0.15))
  };
}
