// Tape-style varispeed audio for speed ramps: each output sample is read from the exact source time
// the clip's time map gives, so sound stays frame-locked to the picture (pitch follows speed).
import fs from 'node:fs';
import { runFfmpeg } from './ffmpeg.js';

const RATE = 48000;

function wavHeader(frames, channels = 2) {
  const h = Buffer.alloc(44);
  const bytes = frames * channels * 2;
  h.write('RIFF', 0); h.writeUInt32LE(36 + bytes, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * channels * 2, 28); h.writeUInt16LE(channels * 2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(bytes, 40);
  return h;
}

export async function writeVarispeedWav({ absSrc, trimStart, trimEnd, map, duration }, outFile) {
  const { stdout } = await runFfmpeg([
    '-nostdin', '-v', 'error', '-i', absSrc, '-vn',
    '-af', `atrim=start=${trimStart.toFixed(5)}:end=${trimEnd.toFixed(5)},asetpts=PTS-STARTPTS`,
    '-ac', '2', '-ar', String(RATE), '-f', 'f32le', '-'
  ], { step: 'ob_render_ramp_audio', timeoutMs: 5 * 60_000 });
  const raw = Buffer.from(stdout);
  const samples = new Float32Array(Math.floor(raw.length / 4));
  for (let i = 0; i < samples.length; i++) samples[i] = raw.readFloatLE(i * 4);
  const frames = Math.floor(samples.length / 2);
  // Prefix sums per channel: averaging over the source span of each output sample filters speed-ups.
  const sum = [new Float64Array(frames + 1), new Float64Array(frames + 1)];
  for (let i = 0; i < frames; i++) {
    sum[0][i + 1] = sum[0][i] + samples[2 * i];
    sum[1][i + 1] = sum[1][i] + samples[2 * i + 1];
  }
  const at = (ch, pos) => {
    if (pos <= 0) return frames ? samples[ch] : 0;
    if (pos >= frames - 1) return frames ? samples[2 * (frames - 1) + ch] : 0;
    const i = Math.floor(pos);
    const f = pos - i;
    return samples[2 * i + ch] * (1 - f) + samples[2 * (i + 1) + ch] * f;
  };
  const N = Math.max(1, Math.round(duration * RATE));
  const out = Buffer.alloc(N * 4);
  let prev = (map.src(0) - trimStart) * RATE;
  for (let k = 0; k < N; k++) {
    const next = (map.src((k + 1) / RATE) - trimStart) * RATE;
    for (let ch = 0; ch < 2; ch++) {
      const a = Math.max(0, Math.min(frames, Math.floor(prev)));
      const b = Math.max(0, Math.min(frames, Math.floor(next)));
      const v = b - a >= 2 ? (sum[ch][b] - sum[ch][a]) / (b - a) : at(ch, prev);
      out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), (k * 2 + ch) * 2);
    }
    prev = next;
  }
  fs.writeFileSync(outFile, Buffer.concat([wavHeader(N), out]));
  return outFile;
}
