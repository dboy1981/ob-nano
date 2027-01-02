// Music analysis for cutting to the beat: tempo, beat grid, bar starts (4/4) and energy sections.
// Spectral-flux onsets -> tempo by autocorrelation with a tempo prior -> dynamic-programming beat
// tracking (Ellis 2007) -> downbeat phase from low-frequency onsets. Zero dependencies; cached.
import path from 'node:path';
import { cachedJson, fileFingerprint } from './cache.js';
import { fft } from './dsp.js';
import { probeMedia, runFfmpeg } from './ffmpeg.js';
import { planMusicVideo } from './music-video.js';
import { assertDistinctOutput, atomicWriteFile, need, resolveSafePath } from './security.js';

const SR = 22050;
const WIN = 1024;
const HOP = 256;
const FPS = SR / HOP;
const MAX_SEC = 600;
const round = (x, d = 3) => Number(x.toFixed(d));

function onsetEnvelopes(samples) {
  const frames = Math.max(0, Math.floor((samples.length - WIN) / HOP) + 1);
  const bins = WIN / 2;
  const lowBins = Math.ceil(160 / (SR / WIN)); // kick / bass band for bar starts
  const hann = Float64Array.from({ length: WIN }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WIN));
  const flux = new Float64Array(frames);
  const low = new Float64Array(frames);
  const rms = new Float64Array(frames);
  const lowPower = new Float64Array(frames);
  const power = new Float64Array(frames);
  let prev = new Float64Array(bins);
  const re = new Float64Array(WIN);
  const im = new Float64Array(WIN);
  for (let f = 0; f < frames; f++) {
    let e = 0;
    for (let i = 0; i < WIN; i++) {
      const v = samples[f * HOP + i];
      re[i] = v * hann[i];
      im[i] = 0;
      e += v * v;
    }
    rms[f] = Math.sqrt(e / WIN);
    fft(re, im);
    const mag = new Float64Array(bins);
    let sum = 0;
    let lowSum = 0;
    for (let b = 1; b < bins; b++) {
      const p = re[b] * re[b] + im[b] * im[b];
      power[f] += p;
      if (b <= lowBins) lowPower[f] += p;
      mag[b] = Math.log1p(100 * Math.sqrt(p));
      const d = mag[b] - prev[b];
      if (d > 0) { sum += d; if (b <= lowBins) lowSum += d; }
    }
    flux[f] = sum;
    low[f] = lowSum;
    prev = mag;
  }
  return { flux: normalize(flux), low: normalize(low), rms, rise: flux.map(v => v / bins), lowRise: low.map(v => v / lowBins), power, lowPower };
}

// Remove the slowly varying part, keep the rises, scale to unit deviation.
function normalize(x) {
  const n = x.length;
  const half = Math.round(FPS * 0.25);
  const out = new Float64Array(n);
  let acc = 0;
  let lo = 0;
  let hi = -1;
  for (let i = 0; i < n; i++) {
    while (hi < Math.min(n - 1, i + half)) acc += x[++hi];
    while (lo < i - half) acc -= x[lo++];
    out[i] = Math.max(0, x[i] - acc / (hi - lo + 1));
  }
  const mean = out.reduce((s, v) => s + v, 0) / (n || 1);
  const sd = Math.sqrt(out.reduce((s, v) => s + (v - mean) ** 2, 0) / (n || 1)) || 1;
  for (let i = 0; i < n; i++) out[i] /= sd;
  return out;
}

function lagStrength(x, lag) {
  const l = Math.round(lag);
  let s = 0;
  for (let i = l; i < x.length; i++) s += x[i] * x[i - l];
  return s / Math.max(1, x.length - l);
}

// Beat period in frames: autocorrelation weighted by a log-normal prior around 120 BPM.
export function estimatePeriod(onset, { minBpm = 60, maxBpm = 200 } = {}) {
  const minLag = Math.floor((60 * FPS) / maxBpm);
  const maxLag = Math.ceil((60 * FPS) / minBpm);
  const n = onset.length;
  const ac = new Float64Array(maxLag * 4 + 4);
  for (let lag = 1; lag < ac.length && lag < n; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += onset[i] * onset[i - lag];
    ac[lag] = s / (n - lag);
  }
  let best = minLag;
  let bestScore = -Infinity;
  const at = x => {
    const i = Math.floor(x);
    const f = x - i;
    return i + 1 < ac.length ? ac[i] * (1 - f) + ac[i + 1] * f : 0;
  };
  // Comb over the first four multiples: the real beat also lines up across half bars and bars,
  // which rules out syncopated patterns (dancehall 3-3-2, swing) that repeat at odd fractions.
  const scoreAt = lag => {
    const bpm = (60 * FPS) / lag;
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 115) / 0.8) ** 2);
    return (at(lag) + 0.75 * at(2 * lag) + 0.5 * at(3 * lag) + 0.5 * at(4 * lag)) * prior;
  };
  for (let lag = minLag; lag <= maxLag; lag++) {
    const sc = scoreAt(lag);
    if (sc > bestScore) { bestScore = sc; best = lag; }
  }
  // Parabolic refinement of the peak.
  const y0 = scoreAt(best - 1);
  const y1 = scoreAt(best);
  const y2 = scoreAt(best + 1);
  const den = y0 - 2 * y1 + y2;
  const frac = den !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / den)) : 0;
  return best + frac;
}

// Dynamic-programming beat tracker: beats on strong onsets, spaced close to the period.
export function trackBeats(onset, period, tightness = 100) {
  const n = onset.length;
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  const lo = Math.round(period / 2);
  const hi = Math.round(period * 2);
  for (let t = 0; t < n; t++) {
    let best = 0;
    let arg = -1;
    for (let p = t - hi; p <= t - lo; p++) {
      if (p < 0) continue;
      const c = score[p] - tightness * Math.log((t - p) / period) ** 2;
      if (arg < 0 || c > best) { best = c; arg = p; }
    }
    score[t] = onset[t] + (arg >= 0 ? best : 0);
    back[t] = arg;
  }
  // End on the best-scoring frame within the last period.
  let t = n - 1;
  for (let i = Math.max(0, n - Math.ceil(period)); i < n; i++) if (score[i] > score[t]) t = i;
  const beats = [];
  while (t >= 0) { beats.push(t); t = back[t]; }
  return beats.reverse();
}

// Snap tracked beats to the nearest strong onset, drop weak edge beats, then find each attack in the
// waveform (the rise to the local energy peak) for millisecond-accurate times.
function refineBeats(frames, flux, samples, period) {
  const r = Math.max(1, Math.round(period * 0.2));
  const snapped = frames.map(f => {
    let g = f;
    for (let k = Math.max(0, f - r); k <= Math.min(flux.length - 1, f + r); k++) if (flux[k] > flux[g]) g = k;
    return g;
  });
  while (snapped.length > 2 && flux[snapped[0]] < 0.5) snapped.shift();
  while (snapped.length > 2 && flux[snapped.at(-1)] < 0.5) snapped.pop();
  return snapped.map(f => ({ f, t: attackTime(f, samples) }));
}

// Seconds at which the attack heard in analysis frame `f` starts. `hit` ({low}) is for hits that may be
// quieter than the music around them: it measures the rise from the background level, and follows treble
// hits in the differentiated signal, where held notes are weak.
function attackTime(f, samples, hit = null) {
  const BLOCK = 64;
  const center = f * HOP + WIN / 2;
  const a = Math.max(0, Math.floor((center - 0.06 * SR) / BLOCK));
  const b = Math.min(Math.floor(samples.length / BLOCK) - 1, Math.ceil((center + 0.04 * SR) / BLOCK));
  const e = [];
  for (let k = a; k <= b; k++) {
    let s = 0;
    for (let i = k * BLOCK; i < (k + 1) * BLOCK; i++) {
      const v = hit && !hit.low ? samples[i] - (samples[i - 1] ?? 0) : samples[i];
      s += v * v;
    }
    e.push(s);
  }
  if (e.length < 2) return center / SR;
  // Largest rise, then walk back to where the attack starts.
  let m = 1;
  for (let k = 1; k < e.length; k++) if (e[k] - e[k - 1] > e[m] - e[m - 1]) m = k;
  let peak = m;
  while (peak + 1 < e.length && e[peak + 1] > e[peak]) peak++;
  let level = 0.05 * e[peak];
  if (hit) {
    const quiet = e.slice(0, Math.max(1, Math.ceil(m * 0.6))).sort((x, y) => x - y);
    const floor = quiet[quiet.length >> 1];
    level = floor + 0.1 * (e[peak] - floor);
  }
  let start = m;
  while (start > 0 && e[start - 1] > level) start--;
  return ((a + start) * BLOCK) / SR;
}

// Every drum hit or other sharp attack, on the beat or not: {t, strength 0-1 (loudest = 1), low}.
// `low` means most of the added energy is below 160 Hz (kick, tom, bass drop).
function findHits({ flux, low, rise, lowRise, power, lowPower }, samples) {
  const R = 4; // about 46 ms: one window, so one attack gives one peak
  const n = flux.length;
  // Steady noise and held notes also have small local peaks: ask for a clear rise over the band.
  const isPeak = (x, f) => {
    for (let k = Math.max(0, f - R); k <= Math.min(n - 1, f + R); k++) if (x[k] > x[f] || (k < f && x[k] === x[f])) return false;
    return true;
  };
  const around = (x, f) => {
    const part = x.subarray(Math.max(0, f - Math.round(FPS / 2)), f + Math.round(FPS / 2));
    return part.reduce((s, v) => s + v, 0) / part.length;
  };
  const found = [];
  for (let f = 0; f < n; f++) {
    // A kick under hiss or cymbals barely moves the full spectrum, so the low band is searched as well.
    const wide = flux[f] >= 0.8 && rise[f] >= 0.08 && isPeak(flux, f);
    const deep = low[f] >= 1 && lowRise[f] >= 0.3 && isPeak(low, f);
    if (!wide && !deep) continue;
    // Energy just before the attack against the peak just after it.
    const gainOf = x => {
      let before = x[f];
      let after = x[f];
      for (let k = Math.max(0, f - R); k < f; k++) before = Math.min(before, x[k]);
      for (let k = f; k <= Math.min(n - 1, f + R); k++) after = Math.max(after, x[k]);
      return { gain: after - before, before, after };
    };
    const all = gainOf(power);
    const bass = gainOf(lowPower);
    const isLow = bass.gain > 0.5 * all.gain;
    const { gain, before } = wide ? all : bass;
    if (gain <= 0.05 * before || gain <= 1e-4) continue;
    // Rumble and noise wander in so narrow a band: only a hit that towers over the second around it counts.
    if (!wide && (bass.gain <= 0.25 * all.gain || bass.after <= 4 * around(lowPower, f))) continue;
    found.push({ t: attackTime(f, samples, { low: isLow }), gain: Math.sqrt(gain), low: isLow });
  }
  const max = found.reduce((m, h) => Math.max(m, h.gain), 0);
  const hits = [];
  for (const h of found.sort((x, y) => x.t - y.t)) {
    const strength = round(h.gain / max, 2);
    if (strength < 0.02) continue;
    const hit = { t: round(h.t), strength, low: h.low };
    const last = hits.at(-1);
    if (last && hit.t - last.t < 0.05) { if (strength > last.strength) hits[hits.length - 1] = hit; }
    else hits.push(hit);
  }
  return hits;
}

// Tempo from a least-squares line through the beat times (robust to a few misplaced beats).
function fitBpm(times, fallback) {
  if (times.length < 4) return fallback;
  const n = times.length;
  const xs = times.map((_, i) => i);
  const mx = (n - 1) / 2;
  const my = times.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let den = 0;
  xs.forEach((x, i) => { num += (x - mx) * (times[i] - my); den += (x - mx) ** 2; });
  const slope = num / den;
  return slope > 0 ? 60 / slope : fallback;
}

function sections(downbeats, rms) {
  if (downbeats.length < 3) return [];
  const barEnergy = [];
  for (let k = 0; k + 1 < downbeats.length; k++) {
    let s = 0;
    const a = downbeats[k];
    const b = downbeats[k + 1];
    for (let f = a; f < b; f++) s += rms[f] ** 2;
    barEnergy.push(Math.sqrt(s / Math.max(1, b - a)));
  }
  const max = Math.max(...barEnergy) || 1;
  const e = barEnergy.map(v => v / max);
  // Boundaries where the 4 bars after differ clearly in loudness from the 4 bars before.
  const W = 4;
  const novelty = e.map((_, k) => {
    if (k < 2 || k > e.length - 2) return 0;
    const before = e.slice(Math.max(0, k - W), k);
    const after = e.slice(k, k + W);
    const m = a => a.reduce((s, v) => s + v, 0) / a.length;
    return Math.abs(Math.log((m(after) + 1e-3) / (m(before) + 1e-3)));
  });
  const cuts = [0];
  novelty.forEach((v, k) => {
    if (v < Math.log(1.35)) return;
    if (novelty[k - 1] > v || novelty[k + 1] > v) return;
    if (k - cuts.at(-1) < 4) return;
    cuts.push(k);
  });
  cuts.push(e.length);
  return cuts.slice(0, -1).map((a, i) => {
    const b = cuts[i + 1];
    const seg = e.slice(a, b);
    return { startBar: a, endBar: b, energy: round(seg.reduce((s, v) => s + v, 0) / seg.length, 2) };
  });
}

export async function analyzeBeats(absPath) {
  return cachedJson(path.dirname(absPath), 'analysis', { kind: 'beats', v: 4, file: fileFingerprint(absPath) }, async () => {
    const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', '-i', absPath, '-vn', '-t', String(MAX_SEC),
      '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { step: 'ob_frame_beats_audio', timeoutMs: 10 * 60_000 });
    const buf = Buffer.from(stdout);
    const samples = new Float32Array(Math.floor(buf.length / 4));
    for (let i = 0; i < samples.length; i++) samples[i] = buf.readFloatLE(i * 4);
    const duration = samples.length / SR;
    need(duration >= 4, '音乐太短（至少 4 秒）才能分析节拍');
    const env = onsetEnvelopes(samples);
    const { flux, low, rms } = env;
    // Tempo from the full spectrum plus the kick/bass band, which carries the beat in most music.
    const tempoEnv = flux.map((v, i) => v + 1.5 * low[i]);
    let period = estimatePeriod(tempoEnv);
    // Kicks on every half period mean the music really is twice as fast.
    if ((120 * FPS) / period <= 200 && lagStrength(low, period / 2) >= 0.6 * lagStrength(low, period)) period /= 2;
    const tracked = trackBeats(flux, period);
    const refined = refineBeats(tracked, flux, samples, period);
    const frames = refined.map(x => x.f);
    const times = refined.map(x => round(x.t));
    // Bar starts: the beat phase (of 4) with the strongest low-frequency hits.
    let phase = 0;
    let phaseScore = -Infinity;
    for (let p = 0; p < 4; p++) {
      let s = 0;
      let cnt = 0;
      for (let i = p; i < frames.length; i += 4) { s += low[frames[i]] + 0.25 * flux[frames[i]]; cnt++; }
      if (cnt && s / cnt > phaseScore) { phaseScore = s / cnt; phase = p; }
    }
    const downFrames = frames.filter((_, i) => i % 4 === phase);
    const timeOf = new Map(frames.map((f, i) => [f, times[i]]));
    const t = f => timeOf.get(f) ?? round((f * HOP + WIN / 2) / SR);
    // Confidence: regular beat spacing after snapping to real onsets, and beats that hit an onset.
    const ibi = times.slice(1).map((v, i) => v - times[i]);
    const mIbi = ibi.reduce((x, y) => x + y, 0) / (ibi.length || 1);
    const cv = Math.sqrt(ibi.reduce((x, y) => x + (y - mIbi) ** 2, 0) / (ibi.length || 1)) / (mIbi || 1);
    const hits = frames.filter(f => flux[f] >= 1).length / (frames.length || 1);
    const confidence = round(Math.max(0, Math.min(1, (1 - 4 * cv) * 0.75 + hits * 0.25)), 2);
    const secs = sections(downFrames, rms).map(s => ({
      start: t(downFrames[s.startBar]),
      end: s.endBar < downFrames.length ? t(downFrames[s.endBar]) : round(duration),
      bars: s.endBar - s.startBar,
      energy: s.energy
    }));
    const bpm = round(fitBpm(times, (60 * FPS) / period), 1);
    return {
      duration: round(duration),
      bpm,
      // Half/double tempo is the usual ambiguity: offered so cuts can follow the other octave.
      altBpm: round(bpm >= 120 ? bpm / 2 : bpm * 2, 1),
      confidence,
      beats: times,
      downbeats: downFrames.map(t),
      sections: secs,
      hits: findHits(env, samples)
    };
  });
}

// ob_frame mode "beats": compact summary; the full grid stays in the cache for the beats edit op.
// With `out` (.json) every beat, bar and drum hit goes to the file and the reply is a receipt.
export async function beatsReport(input) {
  const src = resolveSafePath(input.src, { mustExist: true });
  const out = input.out ? resolveSafePath(input.out) : null;
  if (out) {
    need(path.extname(out).toLowerCase() === '.json', 'beats 的 out 须为 .json 文件');
    assertDistinctOutput(out, [src]);
  }
  const info = await probeMedia(src);
  need(info.audio, 'beats 模式需要带音轨的音乐或视频');
  const a = await analyzeBeats(src);
  if (out) {
    const { duration, bpm, altBpm, confidence, beats, downbeats, sections: parts, hits } = a;
    atomicWriteFile(out, JSON.stringify({
      src: path.relative(path.dirname(out), src), duration, bpm, altBpm, confidence, beats, downbeats, sections: parts, hits
    }, null, 1) + '\n');
    const warnings = [];
    if (!hits.length) warnings.push('没有找到清晰的鼓点，请试听音乐，或改用 downbeats');
    else if (confidence < 0.5) warnings.push('节拍置信度低，beats 和 downbeats 仅供参考；hits 是实际听到的起音，请试听核对');
    if (info.duration > duration + 0.25) warnings.push(`只分析了前 ${MAX_SEC} 秒`);
    return {
      ok: true, mode: 'beats', src, out, duration, bpm, altBpm, confidence,
      beatCount: beats.length, barCount: downbeats.length, hitCount: hits.length, lowHitCount: hits.filter(h => h.low).length, warnings
    };
  }
  return {
    ok: true,
    mode: 'beats',
    src,
    duration: a.duration,
    bpm: a.bpm,
    altBpm: a.altBpm,
    confidence: a.confidence,
    beatCount: a.beats.length,
    barCount: a.downbeats.length,
    firstBeat: a.beats[0] ?? null,
    beats: a.beats.slice(0, 32),
    ...(a.beats.length > 32 ? { beatsTruncated: a.beats.length - 32 } : {}),
    downbeats: a.downbeats.slice(0, 160),
    sections: a.sections.slice(0, 40)
  };
}

// Write a compile-ready storyboard, not a truncated beat report. Only the small
// receipt goes through the model. Paths in the edit template are board-relative.
export async function musicVideoReport(input) {
  const src = resolveSafePath(input.src, { mustExist: true });
  const out = resolveSafePath(input.out);
  assertDistinctOutput(out, [src]);
  need(path.extname(out).toLowerCase() === '.json', 'music_video 需要 .json 分镜输出');
  const opts = input.mv ?? {};
  need(typeof opts === 'object' && !Array.isArray(opts), 'mv 须为对象');
  const { beatsPerShot = 8, performer = '主唱', style = '', performance = 'dance', aspect = '9:16' } = opts;
  need(['dance', 'singing'].includes(performance), 'mv.performance 须为 dance 或 singing');
  need(['9:16', '16:9', '21:9', '1:1', '4:5'].includes(aspect), 'mv.aspect 须为 9:16、16:9、21:9、1:1 或 4:5');
  need([4, 8, 16].includes(beatsPerShot), 'beatsPerShot 须为 4、8 或 16');
  need(typeof performer === 'string' && performer.trim() && performer.length <= 80 && typeof style === 'string' && style.length <= 500, '请提供简短的 performer 和 style');
  const info = await probeMedia(src);
  need(info.audio, 'music_video 需要音轨');
  const grid = await analyzeBeats(src);
  const range = input.range ?? [0, grid.duration];
  need(Array.isArray(range) && range.length === 2 && range.every(Number.isFinite) &&
    range[0] >= 0 && range[1] <= grid.duration && range[1] - range[0] >= 1, 'range 须在已分析音频内，至少 1 秒，最长分析前 600 秒');
  need(input.range || info.duration <= grid.duration + 0.25, '音频超过 600 秒，请指定前 600 秒内的 range 或先截取选段');
  const { vocalRange = range } = opts;
  if (opts.vocalRange !== undefined) {
    need(performance === 'singing' && Array.isArray(vocalRange) && vocalRange.length === 2 &&
      vocalRange.every(Number.isFinite) && vocalRange[0] >= range[0] && vocalRange[1] <= range[1] &&
      vocalRange[1] - vocalRange[0] >= 0.5 &&
      vocalRange.every((t, i) => t === range[i] || Math.abs(t - range[i]) >= 0.5),
      'mv.vocalRange 仅用于 singing，须为选段内歌曲绝对秒数 [起, 止]，演唱及非空前后奏各至少 0.5 秒');
  }
  const board = planMusicVideo(grid, { range, beatsPerShot, performer: performer.trim(), style, performance, aspect, vocalRange });
  need(board.shots.length <= 200, '超过 200 镜，请缩短 range 或增加 beatsPerShot');
  const warnings = [];
  if (grid.confidence < 0.5 || board.shots.some(s => s.danceBeats?.length < 2)) warnings.push('节拍不足或置信度低，请试听并校正动作点');
  board.timeline = {
    output: { path: 'mv.mp4', aspect: board.aspect, resolution: '1080p', fps: 30 },
    clips: board.shots.map(s => ({ src: path.join('takes', s.id + '.mp4'), trim: [0, s.duration], audio: { mode: 'mute' } })),
    audio: { bgm: { src: path.relative(path.dirname(out), src), from: range[0], volume: 1, ducking: false, fadeOut: 0 } }
  };
  atomicWriteFile(out, JSON.stringify(board, null, 2) + '\n');
  return { ok: true, mode: 'music_video', out, shotCount: board.shots.length, bpm: grid.bpm, confidence: grid.confidence, warnings };
}
