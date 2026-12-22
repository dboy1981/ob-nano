import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runFfmpeg, runFfprobe } from '../src/ffmpeg.js';
import { callTool } from '../src/mcp-server.js';
import { clipTimeMap, normalizeRamp } from '../src/timemap.js';

test('timemap：变速曲线的时长、往返映射与参数校验', () => {
  const constant = clipTimeMap({ trimStart: 1, trimEnd: 5, speed: 2 });
  assert.equal(constant.duration, 2);
  assert.equal(constant.src(1), 3);

  // 1x until source 1 s, slows linearly to 0.25x at 2 s, back to 1x at 3 s.
  const m = clipTimeMap({ trimStart: 0, trimEnd: 4, ramp: normalizeRamp([[1, 1], [2, 0.25], [3, 1]]) });
  const expected = 1 + 2 * Math.log(4) / 0.75 + 1; // ∫ ds / v over both linear legs
  assert.ok(Math.abs(m.duration - expected) < 1e-3, `${m.duration} vs ${expected}`);
  for (let s = 0; s <= 4; s += 0.1) assert.ok(Math.abs(m.src(m.out(s)) - s) < 1e-9);
  assert.equal(m.speedAt(2), 0.25);
  assert.equal(m.speedAt(10), 1, 'constant after the last point');

  assert.throws(() => normalizeRamp([[1, 1], [0.5, 2]]), /递增/);
  assert.throws(() => normalizeRamp([[1, 20]]), /速度须在/);
});

test('ob_render 变速曲线：逐帧取到正确源帧，音频时长一致，编辑与审片沿用同一映射', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-ramp-'));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); delete process.env.OB_RENDER_SEGMENT_SEC; });
  // Luma = 16 + 2N encodes the source frame number; 1 kHz beeps at known source times give the audio.
  const beeps = [0.8, 1.25, 2.0, 3.4];
  const beepExpr = `'0.5*sin(2*PI*1000*t)*(${beeps.map(b => `between(t,${b},${(b + 0.03).toFixed(3)})`).join('+')})'`;
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:size=320x180:rate=24:duration=4',
    '-f', 'lavfi', '-i', `aevalsrc=${beepExpr}:s=48000:d=4`, '-vf', "geq=lum='16+2*N':cb=128:cr=128",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(dir, 'count.mp4')]);
  const ramp = [[1, 1], [1.5, 0.25], [2.5, 0.25], [3, 2]];
  const tl = {
    output: { path: 'ramp.mp4', aspect: '16:9', resolution: '540p', fps: 24 },
    clips: [{ src: 'count.mp4', trim: [0.5, 3.8], ramp }],
    audio: { loudnorm: false }
  };
  const tlPath = path.join(dir, 'tl.json');
  fs.writeFileSync(tlPath, JSON.stringify(tl));
  const map = clipTimeMap({ trimStart: 0.5, trimEnd: 3.8, ramp: normalizeRamp(ramp) });

  const dry = await callTool('ob_render', { timelinePath: tlPath, dryRun: true });
  assert.equal(dry.estimatedDuration, map.duration);
  const edit = await callTool('ob_render', { timelinePath: tlPath, ops: [] });
  assert.equal(edit.duration, map.duration);
  assert.equal(edit.clips[0].ramp, true);

  const lumas = async () => {
    const out = await callTool('ob_render', { timelinePath: tlPath });
    assert.equal(out.done, true);
    const { stdout } = await runFfmpeg(['-v', 'error', '-i', out.outputPath, '-vf', 'crop=2:2:400:200', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-']);
    const buf = Buffer.from(stdout);
    return { out, y: Array.from({ length: buf.length / 6 }, (_, j) => buf[j * 6]) };
  };
  const one = await lumas();
  assert.equal(one.y.length, Math.round(map.duration * 24));
  // Each output frame shows a source frame within one frame of its exact source time, in order
  // (plus half a frame for the ±1 luma rounding of x86 scaler/encoder SIMD).
  const frameOf = y => (y - 16) / 2;
  for (let j = 0; j < one.y.length; j++) {
    const exact = map.src(j / 24) * 24;
    assert.ok(Math.abs(frameOf(one.y[j]) - exact) <= 1.51, `frame ${j}: source frame ${frameOf(one.y[j])}, exact ${exact.toFixed(2)}`);
    if (j) assert.ok(one.y[j] >= one.y[j - 1] - 1, `frame ${j} goes backwards`);
  }
  // Slow section really holds frames: several output frames per source frame around 2 s.
  const slow = one.y.slice(Math.round(map.out(1.6) * 24), Math.round(map.out(2.4) * 24));
  assert.ok(new Set(slow).size < slow.length / 3);

  // Ramped audio is frame-locked: every beep starts where the time map puts its source time.
  const { stdout: pcm } = await runFfmpeg(['-v', 'error', '-i', one.out.outputPath, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-']);
  const pbuf = Buffer.from(pcm);
  const onsets = [];
  let quietSince = 0;
  for (let k = 0; k < pbuf.length / 4; k++) {
    const v = Math.abs(pbuf.readFloatLE(k * 4));
    if (v > 0.05) { if (k - quietSince > 4800) onsets.push(k / 48000); quietSince = k; }
  }
  const want = beeps.map(b => map.out(b));
  assert.equal(onsets.length, beeps.length, `onsets ${onsets}`);
  onsets.forEach((o, k) => assert.ok(Math.abs(o - want[k]) < 0.012, `beep ${k}: ${o.toFixed(3)} vs ${want[k].toFixed(3)}`));

  const { stdout: aDur } = await runFfprobe(['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration', '-of', 'csv=p=0', one.out.outputPath]);
  assert.ok(Math.abs(Number(String(aDur).trim()) - map.duration) < 0.06, `audio ${aDur} vs ${map.duration}`);

  // Segmented render gives the same frames.
  fs.rmSync(path.join(dir, '.ob-cache'), { recursive: true, force: true });
  process.env.OB_RENDER_SEGMENT_SEC = '1';
  const many = await lumas();
  assert.ok(many.out.segments.total > 2);
  assert.deepEqual(many.y, one.y);

  // Splitting a ramped clip keeps the curve: the two halves add up to the same cut.
  const at = Number((map.out(2) ).toFixed(3));
  const split = await callTool('ob_render', { timelinePath: tlPath, ops: [{ op: 'split', at }] });
  assert.equal(split.clipCount, 2);
  assert.ok(Math.abs(split.duration - map.duration) < 2e-3);
  assert.ok(Math.abs(split.clips[1].trim[0] - 2) < 1e-3, 'split lands at the mapped source time');
});
