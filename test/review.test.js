// Checking takes: what stands still, what may be cut, and results that survive a broken file, a repeat or a new version.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { planSheet, sampleTimes } from '../src/contact-sheet.js';
import { probeMedia, runFfmpeg } from '../src/ffmpeg.js';
import { computeSafeAutoTrim } from '../src/inspect.js';
import { createStillReader, STILL_GRID } from '../src/stillness.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 审片 #% o'k "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  // One fresh standard MCP server per call.
  const rpc = (name, args, env = {}) => {
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n';
    const raw = execFileSync(process.execPath, ['--no-warnings', BIN, 'mcp'], {
      cwd: dir, env: { ...process.env, OB_ROOTS: dir, ...env }, input, encoding: 'utf8', timeout: 90_000 });
    const { result } = JSON.parse(raw);
    assert.equal(Boolean(result.isError), false, result.content[0].text.slice(0, 400));
    return result.structuredContent;
  };
  const inspect = (inputs, extra) => rpc('ob_inspect', { inputs, transcribe: 'false', ...extra });
  const codes = item => item.issues.map(i => i.code);
  return { dir, file, rpc, inspect, codes };
}

// d seconds of a moving test picture; vf adds the fault, sound: true a steady tone.
const clip = (out, { d = 2, vf = 'null', sound = false, extra = [], size = '160x284' } = {}) => {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  return runFfmpeg(['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=${size}:r=24:d=${d}`,
    ...(sound ? ['-f', 'lavfi', '-i', 'sine=f=300:r=48000', '-c:a', 'aac'] : []),
    '-vf', vf, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', ...extra, '-shortest', out]);
};
const hold = sec => `tpad=stop_mode=clone:stop_duration=${sec}`;
const STILL = `trim=end_frame=1,${hold(3)}`;

test('静止判断：压缩噪点和编码器补清晰不算动，一小块变化和慢慢挪都算动，与数据分块无关', () => {
  const size = STILL_GRID * STILL_GRID;
  const read = (frames, y, chunk = size) => {
    const bytes = new Uint8Array(frames * size);
    for (let f = 0; f < frames; f++) for (let k = 0; k < size; k++) bytes[f * size + k] = y(f, k);
    const reader = createStillReader({ fps: 10 });
    for (let at = 0; at < bytes.length; at += chunk) reader.push(bytes.subarray(at, at + chunk));
    return reader.finish(frames / 10);
  };
  assert.deepEqual(read(30, (f, k) => 100 + ((f + k) % 2)).still, [[0, 3]], '相差 1 级是噪点');
  const mouth = (f, k) => (f >= 10 && f < 20 && k > 2000 && k < 2004 ? 100 + (f % 2 ? 9 : 0) : 100);
  assert.deepEqual(read(30, mouth).still, [[0, 1.1], [2, 3]], '只有三个小格在动也算动');
  for (const chunk of [1000, size + 7, size * 40]) assert.deepEqual(read(30, mouth, chunk), read(30, mouth));
  assert.deepEqual(read(30, (f, k) => (k === 5 ? 100 + f : 100)).still, [], '每帧只变 1 级，累计起来是动');
  const push = read(30, (f, k) => (k % 7 ? 100 : 100 + Math.floor(f / 2))).still;
  assert.ok(push.every(([a, b]) => b - a < 0.75), `整个画面缓慢推近也算动：${JSON.stringify(push)}`);
  assert.deepEqual(read(30, (f, k) => (k % 7 ? 100 : 103 - Math.max(0, 3 - f))).still, [[0, 3]], '片头几帧逐渐变清晰');
  assert.deepEqual(read(30, (f, k) => (k % 7 ? 100 : f < 15 ? 100 : 103)).still, [[0, 3]], '关键帧处轻微变样');
  const sharpened = (f, k) => (f > 9 ? 100 + (f - 9) * 7 : k % 7 ? 100 : 100 + (f > 3) + (f > 6));
  assert.deepEqual(read(30, sharpened).still, [[0, 1]], '一秒的定格片头分两次变清晰（x86 上的 x264）');
  assert.deepEqual(read(30, f => (f < 15 ? 100 : 160)).still, [[0, 1.5], [1.5, 3]], '两张静图中间有切换');
  assert.deepEqual(createStillReader({ fps: 10 }).finish(3), { samples: [], still: [] });
});

test('安全剪边：连着的黑场和定格一起剪，不剪人声，知道没人说话时才剪有声音的坏段', () => {
  const signals = { duration: 6, soundEnd: 0, blackIntervals: [], freezeIntervals: [], silenceIntervals: [] };
  const trim = (more, options) => computeSafeAutoTrim({ ...signals, ...more }, options);
  assert.equal(trim({}), null);
  assert.deepEqual(trim({ freezeIntervals: [[4, 6]] }).keep, [0, 4.15]);
  assert.match(trim({ freezeIntervals: [[4, 6]] }).reasons[0], /片尾定格 4\.0–6\.0 秒/);
  assert.deepEqual(trim({ blackIntervals: [[0, 0.5]], freezeIntervals: [[0.5, 1.5]] }).keep, [1.35, 6], '黑场后面接着定格');
  assert.deepEqual(trim({ freezeIntervals: [[3, 4.5], [4.55, 6]] }).keep, [0, 3.15], '被关键帧切成两段的定格');
  assert.equal(trim({ freezeIntervals: [[2, 4]] }), null, '中间的定格不归这里管');
  assert.equal(trim({ freezeIntervals: [[0, 6]] }), null, '整条都没动，剪了就没了');

  const tail = { freezeIntervals: [[3, 6]] };
  assert.equal(trim({ ...tail, soundEnd: 6 }), null, '一直有声音，可能是人声');
  assert.deepEqual(trim({ ...tail, soundEnd: 6 }, { speech: [] }).keep, [0, 3.15], '剧本说没人说话');
  assert.deepEqual(trim({ ...tail, soundEnd: 6 }, { speech: [[0.4, 4.2]] }).keep, [0, 4.42], '转写说 4.2 秒说完');
  assert.deepEqual(trim({ ...tail, soundEnd: 2 }).keep, [0, 3.15], '音轨比画面短');
  assert.deepEqual(trim({ ...tail, soundEnd: 6, silenceIntervals: [[3.5, 6]] }).keep, [0, 3.72]);
  assert.equal(trim({ blackIntervals: [[0, 0.09]] }), null, '不到 0.1 秒不值得动');
});

test('联络表：24 条竖屏也不超过看图上限，亮度突变处给出前后两帧', () => {
  for (const [clips, aspect] of [[24, 9 / 16], [24, 16 / 9], [1, 9 / 16], [7, 1]]) {
    const { width, height, w } = planSheet({ clips, tiles: 5, aspect, tileWidth: 320 });
    assert.ok(Math.max(width, height) <= 2560 && width * height <= 4_000_000, `${clips}: ${width}x${height}`);
    assert.ok(w >= 64, `${clips}: 单格 ${w}`);
  }
  assert.deepEqual(sampleTimes({ to: 4, count: 4 }), [0.5, 1.5, 2.5, 3.5]);
  assert.deepEqual(sampleTimes({ from: 1, to: 3, count: 2 }), [1.5, 2.5], '只取保留的部分');
  assert.deepEqual(sampleTimes({ to: 4, count: 4, look: 2 }), [0.5, 1.65, 2.35, 3.5]);
});

test('审片（标准 MCP stdio）：整条没动、坏头尾、小动作各得其所，写明有意停住或没人说话后不再误报', async t => {
  const { file, inspect, codes, rpc } = project(t);
  await Promise.all([
    clip(file('still.mp4'), { vf: STILL }),
    clip(file('tail.mp4'), { vf: hold(2), sound: true }),
    // A locked shot in which only a mouth-sized patch moves.
    clip(file('mouth.mp4'), { vf: `${STILL},drawbox=x=68:y=140:w=20:h=10:c=black:t=fill:enable='lt(mod(t,0.4),0.2)'` }),
    clip(file('card.mp4'), { vf: STILL, extra: ['-metadata', 'comment=ob-nano:html'] })
  ]);
  const { items, summary } = inspect([{ path: 'still.mp4' }, { path: 'tail.mp4' }, { path: 'mouth.mp4' }, { path: 'card.mp4' }]);
  assert.deepEqual(items.map(i => [i.verdict, codes(i)]), [
    ['review', ['FROZEN_TAKE']], ['review', ['DEAD_EDGE']], ['ok', []], ['ok', []]
  ]);
  assert.deepEqual(summary, { ok: 2, review: 2, auto_trim: 0, hard_fail: 0 });
  assert.equal(items[1].suggestedFix, undefined, '坏段上有声音，不能自动剪');

  const meant = inspect([{ path: 'still.mp4', still: true }, { path: 'tail.mp4', silent: true }]).items;
  assert.equal(meant[0].verdict, 'ok');
  assert.equal(meant[1].verdict, 'auto_trim');
  assert.ok(Math.abs(meant[1].suggestedFix.keep[1] - 2.1) < 0.15, JSON.stringify(meant[1].suggestedFix));

  const card = rpc('ob_fix', { src: 'card.mp4', out: 'card-fixed.mp4', autoTrim: true });
  assert.ok(Math.abs(card.duration - 3) < 0.1, '本地合成的片头卡不会被剪短');
});

test('审片（标准 MCP stdio）：一个坏文件不影响其余，原样重查不再解码，换过的文件会重查', async t => {
  const { file, inspect, codes } = project(t);
  await clip(file('a.mp4'), { sound: true });
  fs.writeFileSync(file('broken.mp4'), 'not a video');
  const run = () => inspect([{ id: 'a', path: 'a.mp4' }, { id: 'broken', path: 'broken.mp4' }], { contactSheetOut: 'sheet.jpg' });
  const first = run();
  assert.deepEqual(first.items.map(i => [i.id, i.verdict]), [['a', 'ok'], ['broken', 'hard_fail']]);
  assert.deepEqual(codes(first.items[1]), ['DECODE_ERROR']);
  assert.ok(fs.existsSync(file('sheet.jpg')), '好素材照样有联络表');
  assert.equal(inspect(['a.mp4']).items[0].verdict, 'ok', '直接写路径也可以');

  const saved = () => fs.readdirSync(file('.ob-cache/analysis')).sort();
  const before = saved();
  assert.deepEqual(run().items[0], first.items[0]);
  assert.deepEqual(saved(), before);
  await clip(file('a.mp4'), { d: 3, vf: 'drawbox=c=black:t=fill' });
  assert.deepEqual(codes(run().items[0]), ['BLACK_FRAME']);
});

test('审片（标准 MCP stdio）：手机竖拍按转正后的画幅算，24 条的联络表仍看得清', async t => {
  const { file, inspect } = project(t);
  await clip(file('flat.mp4'), { size: '284x160' });
  await runFfmpeg(['-nostdin', '-y', '-v', 'error', '-display_rotation', '90', '-i', file('flat.mp4'), '-c', 'copy', file('phone.mp4')]);
  const inputs = Array.from({ length: 24 }, (_, i) => ({ id: `S${i + 1}`, path: 'phone.mp4' }));
  const { items } = inspect(inputs, { contactSheetOut: 'sheet.jpg' });
  assert.equal(items[0].res, '160x284');
  const { video } = await probeMedia(file('sheet.jpg'));
  assert.ok(video.width <= 2560 && video.height <= 2560 && video.width >= 1000, `${video.width}x${video.height}`);
});

test('审片（标准 MCP stdio）：新版本更差就用旧版，同样的问题再犯会提醒换做法', async t => {
  const { file, inspect, codes } = project(t);
  const BLACK = 'drawbox=c=black:t=fill';
  await clip(file('takes/s1.mp4'), { vf: BLACK });
  await clip(file('takes/s2.mp4'));
  fs.writeFileSync(file('shots.json'), JSON.stringify([{ id: 's1', duration: 2, action: 'walk' }, { id: 's2', duration: 2, action: 'run' }]));
  const run = () => inspect([{ shotsPath: 'shots.json' }]);
  assert.deepEqual(run().items.map(codes), [['BLACK_FRAME'], []]);

  await clip(file('takes/s1_2.mp4'), { vf: BLACK });
  await clip(file('takes/s2_2.mp4'), { vf: BLACK });
  const second = run();
  assert.deepEqual(second.items.map(codes), [['BLACK_FRAME', 'SAME_AGAIN'], ['BLACK_FRAME']]);
  assert.match(second.items[0].issues[1].msg, /上一版也是 BLACK_FRAME.*换/);

  const third = run();
  assert.deepEqual(third.items.map(i => i.verdict), ['hard_fail', 'ok']);
  assert.deepEqual(third.picked, ['s1: s1_2.mp4 (2)', 's2: s2.mp4 (2)，跳过需重拍的 s2_2.mp4（BLACK_FRAME）']);
});

test('审片（标准 MCP stdio）：首帧先和定妆照比一遍；转写失败只提醒，不当成素材坏了', async t => {
  const { file, inspect, codes, rpc } = project(t);
  const image = (name, vf) => runFfmpeg(['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x284', '-vf', vf, '-frames:v', '1', file(name)]);
  await Promise.all([image('ref.png', 'null'), image('same.png', 'null'), image('other.png', 'negate,vflip'), clip(file('a.mp4'), { sound: true })]);
  const { items, contactSheet } = inspect([{ path: 'same.png', ref: 'ref.png' }, { path: 'other.png', ref: 'ref.png' }], { contactSheetOut: 'sheet.jpg' });
  assert.deepEqual(items.map(i => [i.verdict, codes(i)]), [['ok', []], ['review', ['REF_DRIFT']]]);
  assert.ok(fs.existsSync(contactSheet));

  // Any program that fails stands in for a broken whisper setup.
  fs.writeFileSync(file('model.bin'), 'x');
  const { items: [take], lineCheck } = rpc('ob_inspect', { inputs: [{ path: 'a.mp4', expectedLine: '你好' }] },
    { OB_NANO_WHISPER: process.execPath, OB_NANO_WHISPER_MODEL: file('model.bin') });
  assert.ok(codes(take).includes('ASR_FAILED'), JSON.stringify(take.issues));
  assert.notEqual(take.verdict, 'hard_fail');
  assert.deepEqual(lineCheck, { checked: 0, flagged: 0, unchecked: 1 });
});
