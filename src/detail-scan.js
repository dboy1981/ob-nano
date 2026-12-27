import path from 'node:path';
import { detailSample, detailReport } from './sharpness.js';
import { cachedJson, fileFingerprint } from './cache.js';
import { runFfmpeg, probeMedia } from './ffmpeg.js';
import { need, resolveSafePath } from './security.js';
import { throwIfCancelled } from './cancel.js';

export function detailOptions(value, cwd) {
  if (value == null || value === false) return null;
  const o = value === true ? {} : value;
  need(
    o &&
      typeof o === 'object' &&
      !Array.isArray(o) &&
      Object.keys(o).every((k) => ['roi', 'threshold', 'ignore', 'reference'].includes(k)),
    'sharpness 仅支持 roi, threshold, ignore, reference'
  );
  const { roi = [0, 0, 1, 1], threshold = 12, ignore = [], reference } = o;
  need(
    Array.isArray(roi) &&
      roi.length === 4 &&
      roi.every((v) => Number.isFinite(v) && v >= 0) &&
      roi[2] > 0 &&
      roi[3] > 0 &&
      roi[0] + roi[2] <= 1.000001 &&
      roi[1] + roi[3] <= 1.000001,
    'sharpness.roi 须为画面内归一化 [x,y,w,h]'
  );
  need(Number.isFinite(threshold) && threshold >= 0 && threshold <= 100, 'sharpness.threshold 须为 0–100');
  need(
    Array.isArray(ignore) &&
      ignore.length <= 64 &&
      ignore.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && p[0] >= 0 && p[1] > p[0]),
    'sharpness.ignore 须为 [[开始秒,结束秒],...]'
  );
  return {
    roi,
    threshold,
    ignore,
    ...(reference != null && { reference: resolveSafePath(reference, { cwd, mustExist: true }) })
  };
}

// Cap the number and size of patches. Cut out the protected region BEFORE scaling.
async function patches(file, info, roi, firstOnly) {
  const { width, height } = info.video;
  const [x, y, rw, rh] = roi.map((v, i) => Math.floor(v * (i % 2 ? height : width)));
  const dur = firstOnly || info.kind === 'image' ? 0 : Number(info.video.duration ?? info.duration);
  const period = Math.max(0.5, dur / 64);
  if (rw < 16 || rh < 16) return { samples: [], period, duration: dur };
  const scale = Math.min(1, 512 / Math.max(rw, rh));
  const w = Math.round(rw * scale),
    h = Math.round(rh * scale);
  if (w < 16 || h < 16) return { samples: [], period, duration: dur };
  const vf = [
    ...(dur > 0 ? ['fps=1/' + period.toFixed(6) + ':start_time=0:round=up'] : []),
    'format=gray',
    'crop=' + [rw, rh, x, y].join(':'),
    'scale=' + w + ':' + h + ':flags=area'
  ].join(',');
  const { stdout } = await runFfmpeg(
    [
      '-nostdin',
      '-v',
      'error',
      '-threads',
      '1',
      '-i',
      file,
      '-map',
      '0:v:0',
      '-an',
      '-vf',
      vf,
      '-frames:v',
      dur > 0 ? '64' : '1',
      '-threads',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      '-'
    ],
    { step: 'detail_scan', timeoutMs: 90000 }
  );
  const samples = [];
  for (let k = 0; k + w * h <= stdout.length; k += w * h)
    samples.push(detailSample(stdout.subarray(k, k + w * h), w, h));
  return { samples, period, duration: dur, native: scale === 1 && x % 8 === 0 && y % 8 === 0 };
}

export async function scanDetail(file, info, options, automatic = false) {
  const { roi, threshold, ignore, reference } = options;
  try {
    const scan = await cachedJson(
      path.dirname(file),
      'analysis',
      { kind: 'sharpness', v: 1, file: fileFingerprint(file), roi },
      () => patches(file, info, roi, false)
    );
    let ref;
    if (reference) {
      const ri = await probeMedia(reference);
      need(ri.video, '参考图缺少画面');
      ref = (await patches(reference, ri, roi, true)).samples[0]?.score;
    }
    const { summary, issues } = detailReport(scan.samples, { ...scan, threshold, ignore, reference: ref });
    if (automatic) {
      // Always-on triage is conservative. Never reject flat graphics or deliberate defocus on its own.
      if (summary.measured < 2 || summary.measured < summary.samples * 0.75 || summary.best >= 5) return { issues: [] };
      return { issues: issues.filter((i) => i.code === 'LOW_SHARPNESS') };
    }
    if (reference && ref == null) summary.referenceUnmeasured = true;
    return { sharpness: { roi, ...summary }, issues };
  } catch (err) {
    throwIfCancelled();
    return automatic
      ? { issues: [] }
      : {
          sharpness: { unmeasured: true },
          issues: [{ code: 'CHECK_INCOMPLETE', msg: '未能测量锐度：' + err.message.slice(0, 160) }]
        };
  }
}
