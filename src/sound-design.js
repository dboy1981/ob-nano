// Local modal synthesis. Each cue has its own decay, partials and stereo position.
const materials = {
  metal: [690, 1.4, [1, 2.71, 4.13, 6.22]],
  jade: [1160, 0.85, [1, 1.51, 2.08, 3.24]],
  wood: [340, 0.18, [1, 1.52, 2.67]],
  stone: [440, 0.26, [1, 1.87, 3.34, 5.12]],
  drum: [76, 0.72, [1, 1.57, 2.4]],
  pluck: [220, 1.6, [1, 2, 3, 4, 5]],
  guqin: [196, 2.8, [1, 2, 3, 4, 5, 7, 9]],
  bow: [110, 4.0, [1, 2, 3, 4, 5, 7]],
  whoosh: [350, 0.65, []]
};
const rate = 48000;
const valid = (v, a, b) => Number.isFinite(v) && v >= a && v <= b;
const object = (o, fields) =>
  o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every((k) => fields.includes(k));
export const isMaterial = (kind) => typeof kind === 'string' && Object.hasOwn(materials, kind);

export function cueTrack(sound, duration) {
  if (!valid(duration, 0.2, 180) || !object(sound, ['events', 'room', 'delay', 'bed'])) throw Error('sound 或时长无效');
  const { events, room = 0.15, delay = 0.11, bed = 0.42 } = sound;
  if (
    !valid(room, 0, 1) ||
    !valid(delay, 0.01, 1) ||
    !valid(bed, 0, 1) ||
    !Array.isArray(events) ||
    !events.length ||
    events.length > 128
  )
    throw Error('sound 需要 1–128 个 events，room/bed 0–1，delay 0.01–1 秒');
  const count = Math.round(rate * duration),
    mix = new Float32Array(count * 2);
  let seed = 1729;
  for (const e of events) {
    if (!object(e, ['kind', 'at', 'pan', 'gain', 'frequency', 'decay']) || !isMaterial(e.kind))
      throw Error('音效事件或材质无效');
    const [freq, tail, partials] = materials[e.kind];
    const { at, pan = 0, gain = 0.7, frequency = freq, decay = tail } = e;
    const maxDecay = e.kind === 'bow' || e.kind === 'guqin' ? 12 : 4;
    if (
      !valid(at, 0, duration - 1 / rate) ||
      !valid(pan, -1, 1) ||
      !valid(gain, 0, 2) ||
      !valid(frequency, 35, 3200) ||
      !valid(decay, 0.04, maxDecay)
    )
      throw Error('事件时间、pan、gain、frequency 或 decay 无效');
    const start = Math.round(at * rate),
      n = Math.min(count - start, Math.round(rate * decay));
    const left = gain * Math.sqrt((1 - pan) / 2),
      right = gain * Math.sqrt((1 + pan) / 2);
    let noise = 0;
    for (let i = 0; i < n; i++) {
      const t = i / rate,
        u = t / decay;
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      noise += (seed / 2147483648 - 1 - noise) * Math.min(0.95, 0.09 + frequency / 4000);
      let v = 0;
      if (e.kind === 'whoosh') v = 2.2 * noise * Math.sin(Math.PI * u) ** 2;
      else if (e.kind === 'bow') {
        const vib = 0.08 * Math.sin(2 * Math.PI * 4.8 * t) + 0.14 * Math.sin(1.8 * t);
        const phi = 2 * Math.PI * frequency * t + vib;
        for (let k = 0; k < partials.length; k++)
          v += Math.sin(phi * partials[k]) / (1 + k * 1.45);
        v = v * 0.42 * Math.sin(Math.PI * u) ** 1.6;
      } else if (e.kind === 'guqin') {
        const glide = t + 0.0007 * (1 - Math.exp(-30 * t));
        for (let k = 0; k < partials.length; k++) {
          const h = partials[k];
          const phi = 2 * Math.PI * frequency * h * (1 + 0.00014 * h * h) * glide;
          v += (Math.sin(phi) / (1 + k * 0.85)) * Math.exp(-(1.4 + 0.52 * h) * t);
        }
        v = (v * 0.48 + noise * 0.2 * Math.exp(-120 * t)) * (1 - Math.exp(-220 * t));
      } else {
        const phi = 2 * Math.PI * frequency * (e.kind === 'drum' ? t + 0.01 * (1 - Math.exp(-40 * t)) : t);
        for (let k = 0; k < partials.length; k++)
          v += (Math.sin(phi * partials[k]) / (1 + k * 1.3)) * Math.exp(-(6 + 3 * k) * u);
        v = (v * 0.55 + noise * Math.exp(-110 * t)) * Math.min(1, t * 900);
      }
      const p = 2 * (i + start);
      mix[p] += v * left;
      mix[p + 1] += v * right;
    }
  }
  // Asymmetric early reflections plus a decaying cross-channel echo.
  const a = Math.round(0.023 * rate) * 2,
    b = Math.round(0.037 * rate) * 2,
    d = Math.round(delay * rate) * 2;
  const pcm = Buffer.alloc(count * 4);
  for (let j = 0; j < mix.length; j++) {
    const early = j % 2 ? a : b;
    if (room) mix[j] += room * ((j >= early ? 0.22 * mix[j - early] : 0) + (j >= d ? 0.38 * mix[(j - d) ^ 1] : 0));
    const fade = Math.min(1, (mix.length - 1 - j) / 960);
    pcm.writeInt16LE(Math.round(31000 * Math.tanh(mix[j]) * fade), 2 * j);
  }
  return pcm;
}
