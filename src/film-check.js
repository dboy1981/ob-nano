// Watch the finished render once more: faults that only exist in the cut, or that nobody looked for in the takes.
import { hasFfmpegFilter, probeMedia, runFfmpeg } from './ffmpeg.js';
import { measureVideoSignals, midFaults, spanText, TOO_LOUD_LUFS } from './inspect.js';

const EDGE = 0.15;
const LONG_EDGE_BLACK = 2;   // a short fade in or out is normal
const LONG_SILENT_END = 3;
const MAX_SPANS = 5;
const overlaps = ([a, b], [c, d]) => a < d - 0.01 && c < b - 0.01;

// clips: [{ start, end, hasAudio, mute, dipIn, still, titleCard }] and texts: [{ start, end }] in output seconds.
// Returns both human-readable warnings and timestamped alert points for optional contact-sheet review.
export function analyzeFilm(signals, { clips, texts = [], expectsAudio }) {
  const dur = signals.duration;
  const mid = midFaults(signals);
  const during = span => clips.map((c, i) => ({ ...c, n: i + 1 })).filter(c => overlaps(span, [c.start, c.end]));
  const where = span => {
    const n = during(span).map(c => c.n);
    if (!n.length) return spanText(span);
    return `${spanText(span)}（第 ${n.length > 2 ? `${n[0]}–${n.at(-1)}` : n.join('、')} 段）`;
  };
  const say = (what, spans) => (spans.length
    ? [`成片${what}：${spans.slice(0, MAX_SPANS).map(where).join('、')}${spans.length > MAX_SPANS ? `，另有 ${spans.length - MAX_SPANS} 处` : ''}`]
    : []);

  const edgeBlack = signals.blackIntervals.filter(r => !mid.black.includes(r) && r[1] - r[0] >= LONG_EDGE_BLACK);
  const black = [...mid.black, ...edgeBlack]
    .filter(r => !texts.some(t => overlaps(r, [t.start, t.end])) && !(during(r).length && during(r).every(c => c.titleCard)))
    .filter(r => !clips.some(c => c.dipIn && c.start > r[0] - EDGE && c.start < r[1] + EDGE));
  // A still or title card, a shot that is still from cut to cut, or a silent graphic holding its first or last
  // picture is a choice.
  const freeze = mid.freeze.filter(r => during(r).some(c => {
    const from = r[0] <= c.start + EDGE;
    const to = r[1] >= c.end - EDGE;
    return !c.still && !(from && to) && (c.hasAudio || (!from && !to));
  }));

  const warnings = [...say('有黑场', black), ...say('画面定格', freeze)];
  const alerts = [];
  const pushSpans = (label, spans) => {
    for (const [a, b] of spans) {
      const at = Math.max(0, Math.min(Math.max(0, dur - 0.05), (a + b) / 2));
      alerts.push({ label, start: a, end: b, at: Number(at.toFixed(3)) });
    }
  };
  pushSpans('BLK', black);
  pushSpans('FRZ', freeze);
  if (signals.strobe) {
    warnings.push(...say('明暗反复闪烁', [signals.strobe]));
    pushSpans('STR', [signals.strobe]);
  }
  if (expectsAudio) {
    const silent = signals.soundGaps.filter(([a, b]) => a <= EDGE && b >= dur - EDGE);
    if (silent.length) {
      warnings.push('成片从头到尾没有声音');
      pushSpans('MUTE', [[0, dur]]);
    } else {
      const end = signals.soundGaps.filter(r => !mid.sound.includes(r) && r[0] > EDGE && r[1] - r[0] >= LONG_SILENT_END);
      const gaps = [...mid.sound, ...end].filter(r => !during(r).every(c => c.mute));
      warnings.push(...say('完全没有声音', gaps));
      pushSpans('MUTE', gaps);
    }
    if (signals.lufs != null && signals.lufs > TOO_LOUD_LUFS) warnings.push(`成片音量过大（${signals.lufs} LUFS），很可能爆音`);
  }
  alerts.sort((a, b) => a.at - b.at);
  return { warnings, alerts };
}

export function filmFindings(signals, opts) {
  return analyzeFilm(signals, opts).warnings;
}

export async function scanFilm(file, { timeoutMs, visualReview }) {
  return measureVideoSignals(file, await probeMedia(file), { film: true, timeoutMs, visualReview });
}

// Measure perceptual fidelity between a reference video and a re-encoded output via built-in FFmpeg SSIM
// (and optional libvmaf when compiled in). Uses CLI input streams only, avoiding Windows filter path issues.
export async function measureFidelity(refFile, distFile, { timeoutMs = 60_000, vmaf = false } = {}) {
  const result = { ssim: null };
  try {
    const { stderr } = await runFfmpeg([
      '-nostdin', '-v', 'info',
      '-i', distFile, '-i', refFile,
      '-lavfi', '[0:v]setpts=PTS-STARTPTS[d];[1:v]setpts=PTS-STARTPTS[r];[d][r]ssim',
      '-f', 'null', '-'
    ], { step: 'measure_ssim', timeoutMs });
    const m = /All:([0-9.]+)/.exec(stderr || '');
    if (m) result.ssim = Number(Number(m[1]).toFixed(4));
  } catch {}
  if (vmaf && await hasFfmpegFilter('libvmaf')) {
    try {
      const { stderr } = await runFfmpeg([
        '-nostdin', '-v', 'info',
        '-i', distFile, '-i', refFile,
        '-lavfi', '[0:v]setpts=PTS-STARTPTS[d];[1:v]setpts=PTS-STARTPTS[r];[d][r]libvmaf',
        '-f', 'null', '-'
      ], { step: 'measure_vmaf', timeoutMs });
      const m = /VMAF score:\s*([0-9.]+)/i.exec(stderr || '');
      if (m) result.vmaf = Number(Number(m[1]).toFixed(2));
    } catch {}
  }
  return result;
}
