import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assertLook, gradeFilters, motionFilters, normalizeMotion, overlapDuration, xfadeName } from '../src/effects.js';
import { runFfmpeg, runFfprobe } from '../src/ffmpeg.js';
import { callTool } from '../src/mcp-server.js';

test('effects：转场名映射、重叠时长、推拉关键帧与调色滤镜', () => {
  assert.equal(xfadeName({ type: 'dissolve' }), 'fade');
  assert.equal(xfadeName({ type: 'wipeleft' }), 'wipeleft');
  assert.equal(xfadeName({ type: 'dipblack' }), 'fadeblack');
  assert.equal(xfadeName({ type: 'fadeblack' }), null, 'fadeblack keeps meaning "fade in from black", no overlap');
  assert.equal(overlapDuration({ type: 'slideup', duration: 0.8 }, 3, 1), 0.8);
  assert.equal(overlapDuration({ type: 'slideup', duration: 0.8 }, 1, 1), 0.4, 'at most 40% of the clip');
  assert.equal(overlapDuration({ type: 'slideup' }, 3, 0), 0, 'first clip has nothing to overlap');

  assert.equal(normalizeMotion({ from: { zoom: 1 }, to: { zoom: 1 } }), null);
  assert.deepEqual(normalizeMotion({ to: { zoom: 9, x: -1 } }), { from: { zoom: 1, x: 0.5, y: 0.5 }, to: { zoom: 3, x: 0, y: 0.5 }, ease: 'inout' });
  const mf = motionFilters({ to: { zoom: 1.5 } }, { W: 720, H: 1280, localFrom: 2, clipDuration: 4 });
  assert.match(mf[0], /eval=frame/);
  assert.match(mf[0], /\(t\+2\.0000\)\/4\.0000/, 'progress continues across render windows');
  assert.match(mf[1], /^crop=720:1280:/);

  assert.deepEqual(gradeFilters({ grade: 'noir', adjust: { exposure: 0.4, saturation: 1.2, temperature: 3200 } }, 'lut0.cube').slice(1), [
    'lut3d=file=lut0.cube:interp=tetrahedral', 'eq=brightness=0.1:saturation=1.2', 'colortemperature=temperature=3200'
  ]);
  assert.throws(() => assertLook({ grade: 'sepia_dream' }, 'x'), /look\.grade/);
  assert.throws(() => assertLook({ lut: 'grade.png' }, 'x'), /look\.lut/);
});

async function solid(file, color, { size = '640x360', duration = 3 } = {}) {
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:size=${size}:rate=24:duration=${duration}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
}

// Average colour of a small box (fractions of the frame) at time t.
async function rgbAt(file, t, fx, fy) {
  const { stdout } = await runFfmpeg(['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1',
    '-vf', `crop=8:8:(iw-8)*${fx}:(ih-8)*${fy},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  return [...Buffer.from(stdout)].slice(0, 3);
}
const isRed = ([r, g, b]) => r > 150 && g < 90 && b < 90;
const isBlue = ([r, g, b]) => b > 150 && r < 90 && g < 90;
const isGreen = ([r, g, b]) => g > 150 && r < 90 && b < 90;
const isBlack = ([r, g, b]) => r < 30 && g < 30 && b < 30;

test('ob_render 特效：模糊背景适配、擦除转场、推拉、LUT 与单片段调色', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 特效 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await solid(path.join(dir, 'red.mp4'), 'red');
  await solid(path.join(dir, 'blue.mp4'), 'blue');
  // Left half black, right half white: zooming towards x=0 fills the frame with black.
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:size=640x360:rate=24:duration=3',
    '-vf', 'drawbox=x=0:y=0:w=320:h=360:color=black:t=fill', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    path.join(dir, 'half.mp4')]);
  // A LUT that turns every colour pure green.
  const cube = ['LUT_3D_SIZE 2'];
  for (let i = 0; i < 8; i++) cube.push('0 1 0');
  fs.writeFileSync(path.join(dir, 'all green.cube'), cube.join('\n') + '\n');

  const tlPath = path.join(dir, 'fx.json');
  fs.writeFileSync(tlPath, JSON.stringify({
    output: { path: 'fx.mp4', aspect: '9:16', resolution: '540p', fps: 24, fit: 'blur' },
    clips: [
      { src: 'red.mp4', trim: [0, 2] },                                                           // 0 – 2
      { src: 'blue.mp4', trim: [0, 2], fit: 'contain', transitionIn: { type: 'wipeleft', duration: 0.8 } }, // 1.2 – 3.2
      { src: 'half.mp4', trim: [0, 2], fit: 'cover', motion: { from: { zoom: 1 }, to: { zoom: 3, x: 0, y: 0.5 }, ease: 'linear' } }, // 3.2 – 5.2
      { src: 'red.mp4', trim: [0, 1], look: { lut: 'all green.cube' } },                          // 5.2 – 6.2
      { src: 'blue.mp4', trim: [0, 1], transitionIn: { type: 'cut' }, look: { adjust: { saturation: 0 } } } // 6.2 – 7.2
    ]
  }));

  const dry = await callTool('ob_render', { timelinePath: tlPath, dryRun: true });
  assert.equal(dry.estimatedDuration, 7.2, 'the wipe overlaps 0.8 s, like a dissolve');
  const out = await callTool('ob_render', { timelinePath: tlPath });
  assert.equal(out.done, true);
  assert.equal(out.res, '540x960');
  const { stdout } = await runFfprobe(['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', out.outputPath]);
  assert.equal(Number(String(stdout).trim()), Math.round(7.2 * 24));

  const f = out.outputPath;
  assert.ok(isRed(await rgbAt(f, 0.5, 0.5, 0.5)));
  assert.ok(!isBlack(await rgbAt(f, 0.5, 0.5, 0.05)), 'blur fit fills the top with the blurred picture');
  assert.ok(isRed(await rgbAt(f, 1.6, 0.05, 0.5)) && isBlue(await rgbAt(f, 1.6, 0.95, 0.5)), 'mid-wipe: new clip enters from the right');
  assert.ok(isBlack(await rgbAt(f, 2.5, 0.5, 0.05)), 'contain fit letterboxes with black');
  assert.ok(isBlack(await rgbAt(f, 5.1, 0.9, 0.5)), 'pushed in 3x towards the black left half');
  assert.ok(!isBlack(await rgbAt(f, 3.25, 0.9, 0.5)), 'motion starts wide');
  assert.ok(isGreen(await rgbAt(f, 5.7, 0.5, 0.5)), 'clip LUT applied');
  const gray = await rgbAt(f, 6.7, 0.5, 0.5);
  assert.ok(Math.max(...gray) - Math.min(...gray) < 20, `saturation 0 gives gray: ${gray}`);

  // Effects are part of the segment cache key: changing only the grade re-renders.
  const tl = JSON.parse(fs.readFileSync(tlPath, 'utf8'));
  tl.clips[4].look = { adjust: { saturation: 1 } };
  fs.writeFileSync(tlPath, JSON.stringify(tl));
  const again = await callTool('ob_render', { timelinePath: tlPath });
  assert.ok(again.segments.renderedThisCall >= 1);
  assert.ok(isBlue(await rgbAt(again.outputPath, 6.7, 0.5, 0.5)));

  // Bad effect names fail clearly before rendering.
  tl.clips[1].transitionIn = { type: 'starwipe' };
  fs.writeFileSync(tlPath, JSON.stringify(tl));
  await assert.rejects(callTool('ob_render', { timelinePath: tlPath, dryRun: true }), /transitionIn\.type 不支持/);
});

test('ob_render ops：时间线编辑认识新转场的重叠与特效字段', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-fx-edit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await solid(path.join(dir, 'a.mp4'), 'red', { size: '160x90' });
  const tlPath = path.join(dir, 'tl.json');
  fs.writeFileSync(tlPath, JSON.stringify({ output: { path: 'o.mp4' }, clips: [{ src: 'a.mp4' }, { src: 'a.mp4' }] }));
  const r = await callTool('ob_render', { timelinePath: tlPath, ops: [
    { op: 'set', clip: 2, transitionIn: { type: 'slideup', duration: 0.5 }, fit: 'blur', motion: { to: { zoom: 1.2 } } },
    { op: 'set_all', look: { grade: 'vivid' } }
  ] });
  assert.equal(r.duration, 5.5);
  assert.equal(r.clips[1].transitionIn, 'slideup');
  const saved = JSON.parse(fs.readFileSync(tlPath, 'utf8'));
  assert.equal(saved.clips[1].fit, 'blur');
  assert.deepEqual(saved.clips[0].look, { grade: 'vivid' });
});

// Source whose luma encodes its frame number (Y = 16 + 2N), so every output frame shows which source frame it used.
test('ob_render 帧精度：片段起点不在帧网格上时，单段与多段渲染取到同一个源帧', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-frames-'));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); delete process.env.OB_RENDER_SEGMENT_SEC; });
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:size=320x180:rate=24:duration=3.5',
    '-vf', "geq=lum='16+2*N':cb=128:cr=128", '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', '-pix_fmt', 'yuv420p', path.join(dir, 'count.mp4')]);
  const clips = [
    { src: 'count.mp4', trim: [0, 2] },
    { src: 'count.mp4', trim: [1, 3], transitionIn: { type: 'wipeleft', duration: 0.3 } }, // starts at 1.7 s = frame 40.8
    { src: 'count.mp4', trim: [0.5, 2] }                                                      // starts at 3.7 s = frame 88.8
  ];
  const lumas = async name => {
    fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ output: { path: `${name}.mp4`, aspect: '16:9', resolution: '540p', fps: 24 }, clips }));
    const out = await callTool('ob_render', { timelinePath: path.join(dir, `${name}.json`) });
    assert.equal(out.done, true);
    const { stdout } = await runFfmpeg(['-v', 'error', '-i', out.outputPath, '-vf', 'crop=2:2:400:200', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-']);
    const buf = Buffer.from(stdout);
    return { out, y: Array.from({ length: buf.length / 6 }, (_, j) => buf[j * 6]) };
  };
  const one = await lumas('one');
  process.env.OB_RENDER_SEGMENT_SEC = '1';
  const many = await lumas('many');
  assert.ok(many.out.segments.total > 3);
  assert.equal(one.y.length, Math.round(5.2 * 24));
  assert.deepEqual(many.y, one.y);
  // Outside the wipe every output frame j shows the source frame nearest to its exact time.
  // Luma steps by 2 per source frame; x86 scaler/encoder SIMD may round a flat frame by ±1, so a wrong
  // frame (≥2 away) still fails while ±1 rounding passes.
  const expect = j => {
    const T = j / 24;
    const [ts, trim] = T >= 3.7 ? [3.7, 0.5] : T >= 2.0 ? [1.7, 1] : [0, 0];
    return Math.round((trim + T - ts) * 24);
  };
  for (let j = 0; j < one.y.length; j++) {
    if (j >= 40 && j < 49) continue;
    assert.ok(Math.abs(one.y[j] - (16 + 2 * expect(j))) <= 1, `frame ${j}: luma ${one.y[j]}, expected source frame ${expect(j)}; lumas ${one.y.slice(Math.max(0, j - 3), j + 4)}`);
  }
});
