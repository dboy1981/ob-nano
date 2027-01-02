import { need } from './security.js';

// Keep private editorial metadata readable, but never silently apply an entire clip
// when a caller explicitly requested an in/out point in the wrong dialect.
const outputKeys = new Set(
  'path aspect resolution fps fit visualReview verifySheet maxSeconds maxMB maxTruePeakDb hwAccel exportNle nleCopyMedia nleInstall nleDraftName nleReplace nleCover crf quality sharpness'.split(
    ' '
  )
);
const clipKeys = new Set(
  'src trim speed ramp id note reviewed locked audio dialogue transitionIn focus fit motion align look overlays'.split(' ')
);
const profiles = { compact: [24, '3500k'], standard: [19, '6M'], detail: [15, '14M'] };

export function videoSettings(tl, preview, dryRun, warnings) {
  const o = tl.output;
  const unknown = [];
  function check(obj, allowed, where) {
    for (const k of Object.keys(obj)) {
      if (!allowed.has(k) && unknown.length < 10) unknown.push(where + '.' + k.slice(0, 64));
    }
  }
  check(o, outputKeys, 'output');
  for (const [i, c] of tl.clips.entries()) {
    if (!c || typeof c !== 'object') continue;
    check(c, clipKeys, 'clips[' + i + ']');
    if ('start' in c || 'end' in c) {
      const msg = 'clips[' + i + '] 不支持 start/end，请改用 trim:[起点秒,终点秒]';
      need(dryRun, msg);
      if (warnings.length < 8) warnings.push(msg);
    }
    if (c.trim != null)
      need(
        Array.isArray(c.trim) &&
          c.trim.length === 2 &&
          c.trim.every((v) => v == null || (Number.isFinite(v) && v >= 0)),
        'clips[' + i + '].trim 须为 [起点秒,终点秒]'
      );
  }
  if (unknown.length) warnings.push('未识别的字段不会生效：' + unknown.join('、'));
  const quality = o.quality ?? 'standard';
  need(
    typeof quality === 'string' && Object.hasOwn(profiles, quality),
    'output.quality 须为 compact / standard / detail'
  );
  need(o.crf == null || (Number.isInteger(o.crf) && o.crf >= 1 && o.crf <= 51), 'output.crf 须为 1–51 的整数');
  need(o.crf == null || o.quality == null, 'output.crf 和 quality 只能指定一个');
  need(o.fps == null || (Number.isFinite(o.fps) && o.fps >= 12 && o.fps <= 60), 'output.fps 须在 12–60 之间');
  need(
    o.resolution == null || ['540p', '720p', '1080p'].includes(o.resolution),
    'output.resolution 须为 540p / 720p / 1080p'
  );
  need(
    o.aspect == null || ['9:16', '16:9', '4:3', '3:4', '21:9', '1:1', '4:5'].includes(o.aspect),
    'output.aspect 无效'
  );
  need(o.fit == null || ['cover', 'contain', 'blur'].includes(o.fit), 'output.fit 无效');
  need(
    o.hwAccel == null || ['auto', 'cpu', 'none', 'libx264', 'h264_videotoolbox', 'h264_nvenc'].includes(o.hwAccel),
    'output.hwAccel 无效'
  );
  need(
    o.nleInstall == null ||
      typeof o.nleInstall === 'boolean' ||
      (typeof o.nleInstall === 'string' && o.nleInstall.trim().length > 0),
    'output.nleInstall 须为布尔值或目录路径'
  );
  need(o.nleReplace == null || typeof o.nleReplace === 'boolean', 'output.nleReplace 须为布尔值');
  need(
    o.nleDraftName == null || (typeof o.nleDraftName === 'string' && o.nleDraftName.trim().length > 0),
    'output.nleDraftName 须为非空字符串'
  );
  need(
    o.nleCover == null || (typeof o.nleCover === 'string' && o.nleCover.trim().length > 0),
    'output.nleCover 须为封面图片路径'
  );
  if (o.crf != null && !preview) {
    need(
      !o.hwAccel || ['cpu', 'auto', 'none', 'libx264'].includes(o.hwAccel),
      '精确 crf 需要 libx264，请设 hwAccel:cpu'
    );
  }
  const [crf, bitrate] = profiles[quality];
  return preview ? { crf: 26, preset: 'veryfast', bitrate: '2500k' } : { crf: o.crf ?? crf, preset: 'medium', bitrate };
}

export function effectiveEncoding(encoder, settings, limited) {
  if (limited) return { rateControl: 'size-limit', bitrate: limited };
  const { crf, bitrate, preset } = settings;
  if (encoder === 'h264_videotoolbox') return { rateControl: 'bitrate', bitrate };
  if (encoder === 'h264_nvenc') return { rateControl: 'cq', cq: crf, preset: 'p4' };
  return { rateControl: 'crf', crf, preset };
}
