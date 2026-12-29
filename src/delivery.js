// Pure delivery checks. A technical success does not certify every requested property.
export function deliveryChecks({ width, height, fps, duration, maxSeconds, maxMB, lufs, maxTruePeakDb, minSsim, minVmaf }, info, signals) {
  const checks = [];
  const check = (name, target, actual, passes) => {
    const result = actual == null ? 'unmeasured' : passes(actual) ? 'pass' : 'fail';
    checks.push({ name, target, actual: actual ?? null, result });
  };
  const video = info.video;
  check('resolution', `${width}x${height}`, video?.width && video?.height ? `${video.width}x${video.height}` : null,
    v => v === `${width}x${height}`);
  check('fps', fps, video?.fps, v => Math.abs(v - fps) <= 0.05);
  check('duration', duration, info.duration, v => Math.abs(v - duration) <= 1 / fps + 0.06);
  if (maxSeconds != null) check('maxSeconds', maxSeconds, info.duration, v => v <= maxSeconds);
  if (maxMB != null) check('maxBytes', Math.floor(maxMB * 1e6), info.sizeBytes, v => v <= Math.floor(maxMB * 1e6));
  if (lufs != null) check('lufs', lufs, signals?.lufs > -70 ? signals.lufs : null, v => Math.abs(v - lufs) <= 1);
  if (maxTruePeakDb != null) check('maxTruePeakDb', maxTruePeakDb, signals?.truePeakDb, v => v <= maxTruePeakDb);
  if (minSsim != null) check('ssim', minSsim, signals?.ssim, v => v >= minSsim);
  if (minVmaf != null) check('vmaf', minVmaf, signals?.vmaf, v => v >= minVmaf);
  const failed = checks.filter(c => c.result === 'fail').map(c => c.name);
  const unmeasured = checks.filter(c => c.result === 'unmeasured').map(c => c.name);
  return {
    delivery: { result: failed.length ? 'fail' : unmeasured.length ? 'unmeasured' : 'pass', failed, unmeasured },
    deliveryChecks: checks.sort((a, b) => Number(a.result === 'pass') - Number(b.result === 'pass'))
  };
}
