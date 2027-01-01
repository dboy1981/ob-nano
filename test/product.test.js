import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runFfmpeg, probeMedia } from '../src/ffmpeg.js';
import { readPlate } from '../src/photo.js';
import { cameraAt, cameraPath } from '../src/product-camera.js';
import { cueTrack } from '../src/sound-design.js';
import { detailReport } from '../src/sharpness.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nano 实物 # % o'k "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const file = (name) => path.join(dir, name);
  const invoke = (args, input) =>
    JSON.parse(
      execFileSync(process.execPath, ['--no-warnings', BIN, ...args], {
        env: {
          ...process.env,
          OB_ROOTS: dir,
          OB_USER_WIKI_DIR: file('wiki'),
          OB_RENDER_BUDGET_SEC: '0',
          OB_INSPECT_BUDGET_SEC: '0'
        },
        input,
        encoding: 'utf8',
        timeout: 120000
      })
    );
  function rpc(name, args, fails = false) {
    const params = { name, arguments: { projectDir: dir, ...args } };
    const { result } = invoke(['mcp'], JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }) + '\n');
    assert.equal(Boolean(result.isError), fails, result.content[0].text.slice(0, 400));
    return result.structuredContent;
  }
  function cli(name, args) {
    fs.writeFileSync(file('args.json'), JSON.stringify({ projectDir: dir, ...args }));
    return invoke(['call', name, file('args.json')]);
  }
  return { rpc, file, cli };
}

async function ring(out, channel = 0, shift = 0) {
  const data = Buffer.alloc(160 * 160 * 4, 255);
  for (let y = 0; y < 160; y++)
    for (let x = 0; x < 160; x++) {
      const r = Math.hypot(x - 80 - shift, y - 80);
      if (r <= 60 && r >= 15) {
        const p = (y * 160 + x) * 4;
        data.fill(20, p, p + 3);
        data[p + channel] = 190 + Math.round(r);
      }
    }
  await runFfmpeg(
    [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-pixel_format',
      'rgba',
      '-video_size',
      '160x160',
      '-i',
      'pipe:0',
      '-frames:v',
      '1',
      '-threads',
      '1',
      '-update',
      '1',
      out
    ],
    { input: data }
  );
}

test('MCP + CLI 实物照片配准、内孔、翻面侧壁、光照与原片保护', async (t) => {
  const { file, rpc, cli } = project(t);
  await ring(file('正.png'));
  await ring(file('移.png'), 0, 3);
  await ring(file('背.png'), 2);
  const src = fs.readFileSync(file('正.png'));
  const req = { mode: 'photo', src: '正.png', out: 'front.png', photo: { key: 'auto', trim: true, merge: ['移.png'] } };
  const photo = rpc('ob_frame', req);
  assert.equal(photo.offsets[0].dx, 3);
  assert.deepEqual(photo.box, [20, 20, 121, 121]);
  assert.ok(photo.scale > 2);
  const mat = await readPlate(file('front.png'));
  assert.equal(mat.data[4 * (60 * 121 + 60) + 3], 0);
  assert.equal(mat.data[4 * (60 * 121 + 30) + 3], 255);
  const back = cli('ob_frame', {
    mode: 'photo',
    src: '背.png',
    out: 'back.png',
    photo: { key: '#ffffff', trim: true }
  });
  assert.deepEqual(back.box, photo.box);
  rpc('ob_frame', { ...req, out: '正.png' }, true);
  assert.deepEqual(fs.readFileSync(file('正.png')), src);
  const board = rpc('ob_compile', {
    shots: [{ id: 'coin', image: 'front.png', product: { preset: 'macro' }, duration: 3, lastVisual: '铭文入焦' }]
  });
  assert.equal(board.compiled[0].tier, 'static_25d');
  assert.equal(board.compiled[0].synth.mode, 'product');
  const shot = {
    mode: 'product',
    image: 'front.png',
    aspect: '1:1',
    resolution: '540p',
    hwAccel: 'cpu',
    duration: 0.75,
    fps: 12,
    out: 'flip.mp4',
    product: { preset: 'turntable', light: 'sweep', thickness: 0.08 }
  };
  rpc('ob_synth', shot, true);
  shot.product.back = 'back.png';
  const clip = rpc('ob_synth', shot);
  assert.equal(clip.frames, 9);
  const { stdout } = await runFfmpeg([
    '-nostdin',
    '-v',
    'error',
    '-i',
    file('flip.mp4'),
    '-an',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    '-'
  ]);
  const px = (frame, x, y = 270) => [
    ...stdout.subarray(3 * ((frame * 540 + y) * 540 + x), 3 * ((frame * 540 + y) * 540 + x + 1))
  ];
  assert.ok(px(0, 145)[0] > 160 && px(8, 145)[2] > 160);
  assert.ok(Math.max(...px(0, 270)) < 45 && Math.max(...px(8, 270)) < 45);
  assert.ok(px(4, 270)[0] > 60 && px(4, 145)[0] < 45);
  const lit = [];
  for (let x = 0; x < 540; x++) if (px(4, x)[0] > 60) lit.push(x);
  assert.ok(Math.abs((lit[0] + lit.at(-1)) / 2 - 270) < 2, '翻转到侧面时轴心不跳动');
  assert.ok((await probeMedia(file('flip.mp4'))).audio);
  rpc('ob_synth', { ...shot, product: { keys: [{ at: 0 }, { at: 0.75, yaw: 360 }] } }, true);
  rpc('ob_synth', {
    ...shot,
    product: {
      keys: [{ at: 0 }, { at: 0.75, pitch: 11 }],
      depth: 'front.png',
      background: '背.png',
      edge: '移.png',
      beam: 0.1,
      particles: 7,
      reflection: 0.1,
      light: 'rim'
    }
  });
});

test('MCP alignBack 对位后翻面，背面左右与实拍一致', async (t) => {
  const { file, rpc } = project(t);
  const W = 120;
  // 不对称轮廓：正面缺右上角，从背后看缺左上角；背面左红右蓝。
  const plate = async (name, notchLeft, color) => {
    const data = Buffer.alloc(W * W * 4);
    for (let y = 10; y < 110; y++)
      for (let x = 10; x < 110; x++) {
        if (y < 45 && (notchLeft ? x < 45 : x >= 75)) continue;
        data.set([...color(x), 255], 4 * (y * W + x));
      }
    await runFfmpeg(
      ['-y', '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${W}x${W}`, '-i', 'pipe:0', '-frames:v', '1', file(name)],
      { input: data }
    );
  };
  await plate('正 面.png', false, () => [60, 200, 60]);
  await plate('背 面.png', true, (x) => (x < 60 ? [220, 30, 30] : [30, 30, 220]));
  const res = rpc('ob_frame', { mode: 'photo', src: '背 面.png', out: 'back.png', photo: { alignBack: '正 面.png' } });
  assert.ok(res.backAlign.iou > 0.95, `轮廓应重合，实际 ${res.backAlign.iou}`);
  const back = await readPlate(file('back.png'));
  const at = (x, y) => back.data.subarray(4 * (y * W + x), 4 * (y * W + x) + 4);
  assert.ok(at(25, 80)[0] > 150 && at(95, 80)[2] > 150, '背面图保持左红右蓝');
  assert.ok(at(25, 25)[3] < 20 && at(95, 25)[3] > 235, '背面图保持自己的缺角方向');

  rpc('ob_synth', {
    mode: 'product',
    image: '正 面.png',
    out: 'rear.png',
    times: [0],
    duration: 0.5,
    aspect: '1:1',
    resolution: '540p',
    product: { back: 'back.png', thickness: 0.04, light: 'soft', keys: [{ at: 0, yaw: 180 }, { at: 0.5, yaw: 180 }] }
  });
  const rear = await readPlate(file('rear.png'));
  const px = (x, y) => rear.data.subarray(4 * (Math.round(y * rear.height) * rear.width + Math.round(x * rear.width)));
  const [l, r] = [px(0.35, 0.6), px(0.65, 0.6)];
  assert.ok(l[0] > l[2] + 60 && r[2] > r[0] + 60, '翻到背面后仍是左红右蓝');
});

test('MCP 定点声效、左右声像、配乐叠层与错误检查', async (t) => {
  const { rpc, file } = project(t);
  const sound = {
    events: [
      { at: 0.1, kind: 'jade', pan: -1 },
      { at: 0.6, kind: 'wood', pan: 1 }
    ],
    room: 0
  };
  const data = cueTrack(sound, 1);
  assert.ok(!data.subarray(0, 4800 * 4).some(Boolean));
  assert.ok(data.readInt16LE(5000 * 4) !== 0);
  assert.equal(data.readInt16LE(5000 * 4 + 2), 0);
  const args = { mode: 'sfx', duration: 1, sound, out: '声.wav' };
  assert.equal(rpc('ob_synth', args).events, 2);
  const score = rpc('ob_synth', { ...args, mode: 'score', out: 'mix.m4a', sound: { ...sound, room: 0.4, bed: 0.35 } });
  assert.equal(score.events, 2);
  assert.ok(Math.abs((await probeMedia(file('mix.m4a'))).duration - 1) < 0.08);
  rpc('ob_synth', { ...args, sound: { events: [{ at: 1, kind: 'jade' }] } }, true);
});

test('MCP 失焦区间、参考图、无人镜头、轻修复、参数预检和编码缓存', async (t) => {
  const { file, rpc } = project(t);
  for (const k of ['clean', 'soft']) {
    await runFfmpeg([
      '-nostdin',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=540x960:rate=24:duration=2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=500:duration=2',
      '-vf',
      k === 'soft' ? 'gblur=sigma=14' : 'null',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      file(k + '.mp4')
    ]);
  }
  const args = { path: 'soft.mp4', hasPerson: false, transcribe: 'false' };
  const check = (sharpness) => rpc('ob_inspect', { ...args, sharpness }).items[0];
  const soft = check();
  assert.equal(soft.verdict, 'review');
  assert.ok(soft.issues.some((i) => i.code === 'LOW_SHARPNESS'));
  const detail = check({ roi: [0.05, 0.05, 0.9, 0.9], reference: 'clean.mp4' });
  assert.ok(detail.sharpness.reference > detail.sharpness.median);
  assert.ok(detail.issues.some((i) => i.code === 'DETAIL_LOSS'));
  assert.equal(check({ ignore: [[0, 2]] }).sharpness.measured, 0);
  assert.ok(!JSON.stringify(detail).includes('no_person'));
  rpc('ob_inspect', { ...args, sharpness: { roi: [0, 0, 1, 2] } }, true);
  const fix = { src: 'soft.mp4', out: 'fixed.mp4', detailFilter: { sharpen: 0.3, denoise: 0.15 }, hwAccel: 'cpu' };
  assert.match(JSON.stringify(rpc('ob_fix', fix)), /sharpen/);
  rpc('ob_fix', { ...fix, detailFilter: { sharpen: 50 } }, true);
  const output = { path: 'out.mp4', hwAccel: 'cpu', aspect: '9:16', resolution: '540p', fps: 24, sharpness: true };
  const timeline = { output, clips: [{ src: 'clean.mp4', start: 0.25, end: 1, typo: true }] };
  const dry = rpc('ob_render', { timeline, dryRun: true });
  assert.match(JSON.stringify(dry.warnings), /trim/);
  assert.match(JSON.stringify(dry.warnings), /typo/);
  rpc('ob_render', { timeline }, true);
  timeline.clips = [{ src: 'clean.mp4', trim: [0, 1.5] }];
  const enlarged = rpc('ob_render', {
    dryRun: true,
    timeline: {
      output: { ...output, aspect: '16:9', quality: 'detail' },
      clips: [{ src: 'clean.mp4', fit: 'cover', motion: { to: { zoom: 1.5 } } }]
    }
  });
  assert.match(JSON.stringify(enlarged.warnings), /放大 2.7/);
  for (const crf of [15, 32]) {
    output.crf = crf;
    const r = rpc('ob_render', { timeline, finish: true });
    assert.equal(r.encoding.crf, crf);
    assert.ok(r.sharpness.measured > 0);
    assert.ok(
      fs
        .readFileSync(file('out.mp4'))
        .toString('latin1')
        .includes('crf=' + crf + '.')
    );
  }
  output.quality = 'detail';
  rpc('ob_render', { timeline, dryRun: true }, true);
});

test('关键帧插值与移焦豁免区间', () => {
  const keys = cameraPath(
    {
      keys: [
        { at: 0, x: 0.2 },
        { at: 1, x: 0.8, ease: 'in' },
        { at: 2, roll: 22 }
      ]
    },
    2
  );
  assert.ok(Math.abs(cameraAt(keys, 0.5, 2).x - 0.35) < 0.001);
  assert.equal(cameraAt(keys, 2, 2).x, 0.8);
  assert.throws(() => cameraPath({ keys: [{ at: 0 }, { at: 0 }] }, 2));
  const scores = [50, 55, 52, 3, 3].map((score) => ({ score }));
  assert.ok(detailReport(scores, { period: 0.5, duration: 2.5 }).issues.some((i) => i.code === 'FOCUS_DRIFT'));
  assert.equal(detailReport(scores, { period: 0.5, duration: 2.5, ignore: [[1.5, 2.5]] }).issues.length, 0);
});

test('ob_synth product 支持 times 单帧与多帧静帧试拍，并与 ob_frame pair 联调打光对比', async (t) => {
  const { file, rpc, cli } = project(t);
  await ring(file('front.png'), 0);

  // Single still at t=0.5s (.png) via standard MCP
  const single = rpc('ob_synth', {
    mode: 'product',
    image: 'front.png',
    duration: 2,
    aspect: '9:16',
    resolution: '540p',
    times: [0.5],
    product: { preset: 'reveal', light: 'soft' },
    out: 'still-soft.png'
  });
  assert.deepEqual(single.times, [0.5]);
  assert.equal(single.frames, 1);
  assert.equal(single.res, '540x960');
  const singleInfo = await probeMedia(file('still-soft.png'));
  assert.equal(singleInfo.video.width, 540);
  assert.equal(singleInfo.video.height, 960);

  // Second lighting variant still (.png) and compare with ob_frame pair
  const raking = cli('ob_synth', {
    mode: 'product',
    image: 'front.png',
    duration: 2,
    aspect: '9:16',
    resolution: '540p',
    times: [0.5],
    product: { preset: 'reveal', light: 'raking', color: '#2b1b14' },
    out: 'still-raking.png'
  });
  assert.equal(raking.frames, 1);
  const cmp = rpc('ob_frame', {
    mode: 'pair',
    src: 'still-soft.png',
    compareSrc: 'still-raking.png',
    out: 'lookdev-pair.jpg'
  });
  assert.ok(cmp.diff.meanAbsDiff > 1, `lighting/bg change should be measurable, got ${JSON.stringify(cmp.diff)}`);

  // Multi-still contact sheet (.jpg) without Chrome
  const sheet = rpc('ob_synth', {
    mode: 'product',
    image: 'front.png',
    duration: 2,
    aspect: '9:16',
    resolution: '540p',
    times: [0, 1, 2],
    product: { preset: 'reveal', light: 'sweep' },
    out: 'stills-sheet.jpg'
  });
  assert.deepEqual(sheet.times, [0, 1, 2]);
  assert.equal(sheet.frames, 3);
  const sheetInfo = await probeMedia(file('stills-sheet.jpg'));
  assert.ok(sheetInfo.video.width > 900, `expected 3-col sheet width, got ${sheetInfo.video.width}`);
  assert.ok(sheetInfo.video.height > 400);

  // Validation failures: wrong extension & out-of-range times
  rpc('ob_synth', { mode: 'product', image: 'front.png', duration: 2, times: [0.5], out: 'wrong.mp4' }, true);
  rpc('ob_synth', { mode: 'product', image: 'front.png', duration: 2, times: [2.5], out: 'late.png' }, true);
  rpc('ob_synth', { mode: 'product', image: 'front.png', duration: 2, times: [], out: 'empty.png' }, true);
});
