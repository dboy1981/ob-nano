// Pure luminance-domain measurements. Scores describe edge concentration at
// the analysis scale, not optical resolution or a judgement about style.
const round = (n) => Math.round(n * 100) / 100;
export function detailSample(gray, w, h) {
  if (!(gray instanceof Uint8Array) || w < 16 || h < 16 || gray.length !== w * h) return null;
  let fine = 0,
    wide = 0,
    nx = 0,
    ny = 0,
    wx = 0,
    wy = 0,
    edges = 0;
  let seams = 0,
    rest = 0,
    ns = 0,
    nr = 0,
    overshoot = 0;
  // Integrate energy over adjacent pixels and over a four-pixel baseline.
  // Ignore near-flat windows; an empty background has no measurable focus.
  for (let y = 4; y < h - 4; y++) {
    for (let x = 4, k = y * w + x; x < w - 4; x++, k++) {
      const g = gray[k],
        dx = g - gray[k - 1],
        dy = g - gray[k - w];
      const ax = gray[k + 2] - gray[k - 2],
        ay = gray[k + 2 * w] - gray[k - 2 * w];
      if ((x & 7) === 0) {
        seams += Math.abs(dx);
        ns++;
      } else {
        rest += Math.abs(dx);
        nr++;
      }
      if ((y & 7) === 0) {
        seams += Math.abs(dy);
        ns++;
      } else {
        rest += Math.abs(dy);
        nr++;
      }
      if (Math.max(Math.abs(ax), Math.abs(ay), Math.abs(dx), Math.abs(dy)) < 10) continue;
      nx += dx * dx;
      ny += dy * dy;
      wx += ax * ax;
      wy += ay * ay;
      edges++;
      const step = Math.abs(dx) >= Math.abs(dy) ? 1 : w;
      const delta = g - gray[k - step];
      if (
        Math.abs(delta) > 40 &&
        delta * (gray[k + step] - g) < -Math.abs(delta) * 9 &&
        delta * (gray[k - step] - gray[k - 2 * step]) < -Math.abs(delta) * 9
      )
        overshoot++;
    }
  }
  fine = nx + ny;
  wide = wx + wy;
  if (edges < Math.max(16, w * h * 0.001) || wide < 1) return null;
  const score = (a, b) => round(Math.min(100, Math.max(0, 300 * (Math.sqrt(a / Math.max(1, b)) - 0.25))));
  return {
    score: score(fine, wide),
    x: score(nx, wx),
    y: score(ny, wy),
    bidirectional: Math.min(wx, wy) > 0.12 * wide,
    halo: round(overshoot / edges),
    block: round(seams / Math.max(1, ns) / Math.max(1, rest / Math.max(1, nr)))
  };
}

export function detailReport(samples, { period, duration, threshold = 12, reference, native = false, ignore = [] }) {
  const active = samples.map((s, i) => (ignore.some(([a, b]) => i * period >= a && i * period < b) ? null : s));
  const measured = active.filter(Boolean);
  const scores = measured.map((s) => s.score).sort((a, b) => a - b);
  const at = (p) => scores[Math.floor((scores.length - 1) * p)] ?? null;
  const summary = { samples: samples.length, measured: scores.length, min: at(0), median: at(0.5), best: at(1) };
  const issues = [];
  if (!measured.length) return { summary: { ...summary, unmeasured: true }, issues };
  if (reference != null) summary.reference = reference;
  const add = (code, msg, test, minSamples = 2) => {
    let start = -1;
    for (let i = 0; i <= active.length; i++) {
      const s = active[i];
      if (s && test(s)) {
        if (start < 0) start = i;
        continue;
      }
      if (start < 0) continue;
      if (i - start >= Math.min(minSamples, active.length)) {
        const range = [round(start * period), round(Math.min(duration, i * period))];
        issues.push({ code, ...(duration > 0 && { range }), msg: (duration > 0 ? range.join('–') + 's ' : '') + msg });
        break;
      }
      start = -1;
    }
  };
  add('LOW_SHARPNESS', '主体细节偏软，复核原图倍率、焦点和运动拖影', (s) => s.score < threshold);
  const peak = at(0.85);
  if (peak >= 26) add('FOCUS_DRIFT', '局部锐度持续下降，核对是否有意移焦或换景', (s) => s.score < 0.38 * peak);
  if (reference >= 20) add('DETAIL_LOSS', '相对同构图参考图细节下降，请对照原图', (s) => s.score < 0.55 * reference);
  add(
    'DIRECTIONAL_BLUR',
    '方向性锐度差异明显，检查拖影或单向纹理',
    (s) => s.bidirectional && Math.min(s.x, s.y) < 6 && Math.max(s.x, s.y) > 34 && s.score < 25,
    3
  );
  add('EDGE_HALO', '边缘有亮暗反转，检查过度锐化', (s) => s.halo > 0.045, 3);
  if (native) add('BLOCK_EDGES', '像素块边界突出，检查压缩或规则图案', (s) => s.block > 2.35, 3);
  return { summary, issues };
}
