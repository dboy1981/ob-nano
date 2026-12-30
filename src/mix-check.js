// Two numbers about the finished sound that a listener notices first: how far the music stays below the voice, and
// whether the voice is still where the picture has it. Plus the noise floor each recording is cleaned with.
import { cachedJson, fileFingerprint } from './cache.js';
import { runFfmpeg } from './ffmpeg.js';
import { detectSpeechRanges } from './subtitles.js';

export const STEM_RATE = 8000;
const FRAME = 0.05;            // seconds
const SILENT_DB = -70;
const ENV_RATE = 200;          // 5 ms steps
const MAX_SHIFT = 0.5;         // seconds searched each way
const MIN_CLIP = 1.5;
const MAX_CLIP = 20;
const MAX_CLIPS = 12;
const SURE = 0.5;              // correlation below this says nothing
const DEFAULT_FLOOR = -35;
const CLEAN_FLOOR = -62;       // quieter than this needs no denoising
const ABOVE_FLOOR = 3;         // dB, as noise comes and goes around its level
const round1 = n => Math.round(n * 10) / 10;

const db = power => 10 * Math.log10(Math.max(power, 1e-12));
const floats = buf => new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength - (buf.byteLength % 4)));

// voice, music: mono samples of the two stems as mixed. ranges: programme seconds in which somebody speaks.
// { voiceOverMusicDb, lowest: { db, at } } or null when they never sound together.
export function musicBelowVoice(voice, music, ranges, rate = STEM_RATE) {
  const size = Math.round(FRAME * rate);
  const rows = [];
  for (const [from, to] of ranges) {
    let v = 0;
    let m = 0;
    let spoken = 0;
    for (let i = Math.round(from * rate); i + size <= Math.min(to * rate, voice.length, music.length); i += size) {
      let pv = 0;
      let pm = 0;
      for (let k = i; k < i + size; k++) { pv += voice[k] ** 2; pm += music[k] ** 2; }
      if (db(pv / size) < SILENT_DB + 20) continue; // a breath inside the sentence
      v += pv / size;
      m += pm / size;
      spoken++;
    }
    if (spoken * FRAME >= 0.3 && db(m / spoken) > SILENT_DB) rows.push({ v, m, spoken, at: from, db: db(v / spoken) - db(m / spoken) });
  }
  if (!rows.length) return null;
  const sum = key => rows.reduce((total, r) => total + r[key], 0);
  const lowest = rows.reduce((a, b) => (b.db < a.db ? b : a));
  return { voiceOverMusicDb: round1(db(sum('v')) - db(sum('m'))), lowest: { db: round1(lowest.db), at: round1(lowest.at) } };
}

// How the loudness changes, which survives denoising, compression and music underneath better than the level itself.
function onsets(samples, rate) {
  const size = rate / ENV_RATE;
  const level = [];
  for (let i = 0; i + size <= samples.length; i += size) {
    let p = 0;
    for (let k = i; k < i + size; k++) p += samples[k] ** 2;
    level.push(Math.max(-60, db(p / size)));
  }
  const smooth = level.map((_, i) => (level[Math.max(0, i - 1)] + level[i] + level[Math.min(level.length - 1, i + 1)]) / 3);
  return smooth.map((x, i) => (i > 1 ? x - smooth[i - 2] : 0));
}

// Seconds by which the second recording is late against the first, with the correlation at that shift.
export function voiceShift(source, film, rate = STEM_RATE) {
  const a = onsets(source, rate);
  const b = onsets(film, rate);
  const reach = Math.round(MAX_SHIFT * ENV_RATE);
  let best = { shift: 0, sure: -1 };
  for (let lag = -reach; lag <= reach; lag++) {
    let ab = 0;
    let aa = 0;
    let bb = 0;
    for (let i = Math.max(0, -lag); i < Math.min(a.length, b.length - lag); i++) {
      ab += a[i] * b[i + lag];
      aa += a[i] ** 2;
      bb += b[i + lag] ** 2;
    }
    const sure = aa && bb ? ab / Math.sqrt(aa * bb) : 0;
    if (sure > best.sure) best = { shift: lag / ENV_RATE, sure };
  }
  return best;
}

async function samplesOf(file, from, to) {
  const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', '-i', file, '-vn',
    '-af', `aresample=${STEM_RATE}:async=1:first_pts=0,atrim=start=${from.toFixed(3)}:end=${to.toFixed(3)}`, '-ac', '1', '-f', 'f32le', 'pipe:1'],
  { step: 'voice_sync', timeoutMs: 120_000 });
  return floats(stdout);
}

// Is the voice of each take heard where the picture of it is? clips: [{ n, file, from, to, at }], from/to seconds of
// the take shown from programme second `at`. The renderer places the picture by frame, so its half frame is the limit.
export async function measureVoiceSync(film, clips, { pictureStart = 0 } = {}) {
  const picked = clips.filter(c => c.to - c.from >= MIN_CLIP).sort((a, b) => (b.to - b.from) - (a.to - a.from)).slice(0, MAX_CLIPS);
  const rows = [];
  for (const c of picked) {
    const length = Math.min(MAX_CLIP, c.to - c.from);
    const [source, heard] = [await samplesOf(c.file, c.from, c.from + length), await samplesOf(film, c.at, c.at + length)];
    const { shift, sure } = voiceShift(source, heard);
    if (sure >= SURE) rows.push({ clip: c.n, ms: Math.round((shift - pictureStart) * 1000) });
  }
  if (!rows.length) return null;
  const worst = rows.reduce((a, b) => (Math.abs(b.ms) > Math.abs(a.ms) ? b : a));
  return { clips: rows.length, maxOffsetMs: worst.ms, clip: worst.clip };
}

// Centres of the 15 bands in which afftdn takes a noise profile (bn), in Hz.
const NOISE_BANDS = [80];
while (NOISE_BANDS.length < 15) {
  const next = Math.round(1.5 * NOISE_BANDS.at(-1) + 5);
  NOISE_BANDS.push(next > 1000 ? 10 * Math.round(next / 10) : next);
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    for (let k = 0; k < size / 2; k++) {
      const cos = Math.cos(2 * Math.PI * k / size);
      const sin = -Math.sin(2 * Math.PI * k / size);
      for (let p = k; p < n; p += size) {
        const q = p + size / 2;
        const r = re[q] * cos - im[q] * sin;
        const m = re[q] * sin + im[q] * cos;
        re[q] = re[p] - r;
        im[q] = im[p] - m;
        re[p] += r;
        im[p] += m;
      }
    }
  }
}

const NOISE_RATE = 48000;
const NOISE_FRAME = 4096;
const median = list => [...list].sort((x, y) => x - y)[Math.floor(list.length / 2)];

// samples of the room alone, 48 kHz mono. floor: its level (dBFS); bands: the level white noise would need to be as
// loud in that band. Medians, so digital silence and a cough both stay out of it.
export function noiseProfile(samples) {
  const frames = [];
  const reach = 1.22; // half a band to each side
  for (let at = 0; at + NOISE_FRAME <= samples.length; at += NOISE_FRAME / 2) {
    const re = Float64Array.from({ length: NOISE_FRAME }, (_, i) => samples[at + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / NOISE_FRAME)));
    const im = new Float64Array(NOISE_FRAME);
    fft(re, im);
    // 0.375: what the window leaves of the power
    const level = (from, to) => {
      let sum = 0;
      for (let i = from; i <= to; i++) sum += re[i] ** 2 + im[i] ** 2;
      return sum / (NOISE_FRAME * 0.375);
    };
    const bin = hz => Math.round(hz * NOISE_FRAME / NOISE_RATE);
    frames.push([db(level(1, NOISE_FRAME / 2 - 1) * 2 / NOISE_FRAME), ...NOISE_BANDS.filter(hz => hz < NOISE_RATE / 2).map(hz => {
      const from = Math.max(1, bin(hz / reach));
      const to = Math.min(NOISE_FRAME / 2 - 1, bin(hz * reach));
      return db(level(from, to) / (to - from + 1));
    })]);
  }
  if (!frames.length) return { floor: null };
  const [floor, ...bands] = frames[0].map((_, k) => round1(median(frames.map(f => f[k]))));
  while (bands.length < NOISE_BANDS.length) bands.push(bands.at(-1));
  return { floor, bands };
}

// The room between the words of one recording, as the denoiser gets it. floor null: there is no silence to learn it from.
export function noiseFloor(file, duration, cacheBase) {
  return cachedJson(cacheBase, 'analysis', { kind: 'noise', v: 2, file: fileFingerprint(file) }, async () => {
    const speech = await detectSpeechRanges(file, duration, { minSilence: 0.25 });
    const quiet = [];
    let at = 0;
    for (const [a, b] of [...speech, [duration, duration]]) {
      if (a - at > 0.27) quiet.push([at + 0.08, Math.min(a - 0.08, at + 5)]);
      at = Math.max(at, b);
    }
    if (!quiet.length) return { floor: null };
    const picked = quiet.sort((x, y) => (y[1] - y[0]) - (x[1] - x[0])).slice(0, 12);
    const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', '-i', file, '-vn', '-af',
      `highpass=f=80,aresample=${NOISE_RATE},aselect='${picked.map(([a, b]) => `between(t,${a.toFixed(3)},${b.toFixed(3)})`).join('+')}'`,
      '-ac', '1', '-f', 'f32le', 'pipe:1'], { step: 'noise_floor', timeoutMs: 120_000 });
    return noiseProfile(floats(stdout));
  });
}

const centre = samples => {
  let total = 0;
  let sum = 0;
  samples.forEach((x, i) => { total += x * x; sum += x * x * i; });
  return total ? sum / total : 0;
};

// Seconds by which afftdn hands the sound on late (about 25 ms, enough to see on the lips). Measured with a short tone,
// as it depends on the FFmpeg at hand.
let delay = null;
export function denoiseDelay() {
  delay ??= (async () => {
    const tone = async filter => floats((await runFfmpeg(['-nostdin', '-v', 'error', '-f', 'lavfi',
      '-i', "aevalsrc='between(t,0.4,0.6)*0.5*sin(2*PI*440*t)*pow(sin(PI*(t-0.4)/0.2),2)':s=48000:d=1", '-af', filter, '-f', 'f32le', 'pipe:1'],
    { step: 'denoise_delay', timeoutMs: 20_000 })).stdout);
    const late = (centre(await tone('afftdn=nr=12:nf=-35')) - centre(await tone('anull'))) / 48000;
    return late > 0.002 && late < 0.2 ? Number(late.toFixed(4)) : 0;
  })().catch(err => { delay = null; throw err; });
  return delay;
}

// afftdn for one room. Taken as equally loud in all bands, a low hum stays and the consonants go: so by band.
function denoiser({ floor, bands } = {}, gain) {
  if (floor == null) return `afftdn=nr=12:nf=${DEFAULT_FLOOR}`;
  const middle = (Math.max(...bands) + Math.min(...bands)) / 2;
  const nf = Math.max(-80, Math.min(-20, middle + gain + ABOVE_FLOOR));
  return `afftdn=nr=12:nf=${nf.toFixed(1)}:nt=custom:bn=${bands.map(b => Math.max(-24, Math.min(24, b - middle)).toFixed(1)).join('|')}`;
}

// Clean-up for one recording. noise: noiseFloor(). gain: dB added before it. denoise: this FFmpeg has afftdn, late: denoiseDelay().
export function voiceChain({ noise, gain = 0, denoise = true, late = 0 } = {}) {
  const clean = noise?.floor != null && noise.floor + gain < CLEAN_FLOOR;
  return [
    'highpass=f=80',
    ...(denoise && !clean ? [late && `apad=pad_dur=${late}`, denoiser(noise, gain), late && `atrim=start=${late}`, late && 'asetpts=PTS-STARTPTS'] : []),
    'acompressor=threshold=0.1:ratio=3:attack=10:release=150:makeup=1.5'
  ].filter(Boolean).join(',');
}
