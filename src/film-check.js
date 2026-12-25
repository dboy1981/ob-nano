// Watch the finished render once more: faults that only exist in the cut, or that nobody looked for in the takes.
import { probeMedia } from './ffmpeg.js';
import { measureVideoSignals, midFaults, spanText, TOO_LOUD_LUFS } from './inspect.js';

const EDGE = 0.15;
const LONG_EDGE_BLACK = 2;   // a short fade in or out is normal
const LONG_SILENT_END = 3;
const MAX_SPANS = 5;
const overlaps = ([a, b], [c, d]) => a < d - 0.01 && c < b - 0.01;

// clips: [{ start, end, hasAudio, mute, dipIn, still, titleCard }] and texts: [{ start, end }] in output seconds.
// Returns one sentence per kind of fault; things the timeline asks for are left out.
export function filmFindings(signals, { clips, texts = [], expectsAudio }) {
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

  const out = [...say('有黑场', black), ...say('画面定格', freeze)];
  if (signals.strobe) out.push(...say('明暗反复闪烁', [signals.strobe]));
  if (expectsAudio) {
    const silent = signals.soundGaps.filter(([a, b]) => a <= EDGE && b >= dur - EDGE);
    if (silent.length) out.push('成片从头到尾没有声音');
    else {
      const end = signals.soundGaps.filter(r => !mid.sound.includes(r) && r[0] > EDGE && r[1] - r[0] >= LONG_SILENT_END);
      out.push(...say('完全没有声音', [...mid.sound, ...end].filter(r => !during(r).every(c => c.mute))));
    }
    if (signals.lufs != null && signals.lufs > TOO_LOUD_LUFS) out.push(`成片音量过大（${signals.lufs} LUFS），很可能爆音`);
  }
  return out;
}

export async function scanFilm(file, { timeoutMs }) {
  return measureVideoSignals(file, await probeMedia(file), { film: true, timeoutMs });
}
