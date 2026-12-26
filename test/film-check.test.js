// The finished film is watched once more, cuts are not mistaken for strobing, and a fix that changed nothing is caught.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { probeMedia, runFfmpeg } from '../src/ffmpeg.js';
import { filmFindings } from '../src/film-check.js';
import { lumaChanges, midFaults, splitSilences } from '../src/inspect.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 复查 #% o'k "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  // One fresh standard MCP server per call.
  const rpc = (name, args, failed = false) => {
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n';
    const raw = execFileSync(process.execPath, ['--no-warnings', BIN, 'mcp'], {
      cwd: dir, env: { ...process.env, OB_ROOTS: dir }, input, encoding: 'utf8', timeout: 90_000 });
    const { result } = JSON.parse(raw);
    assert.equal(Boolean(result.isError), failed, result.content[0].text.slice(0, 400));
    return failed ? result.content[0].text : result.structuredContent;
  };
  return { dir, file, rpc };
}

// A moving test picture with a tone; vf/af add the fault.
const clip = (out, { d = 3, vf = 'null', af = 'anull', silent = false } = {}) => runFfmpeg(['-nostdin', '-y', '-v', 'error',
  '-f', 'lavfi', '-i', `testsrc2=s=160x284:r=24:d=${d}`, ...(silent ? [] : ['-f', 'lavfi', '-i', `sine=f=440:d=${d}`, '-af', af, '-c:a', 'aac']),
  '-vf', vf, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-t', String(d), out]);
const blackAt = (a, b) => `drawbox=c=black:t=fill:enable='between(t,${a},${b})'`;
const DARK = 'eq=brightness=-0.45';
const BRIGHT = 'eq=brightness=0.35';
const freeze = (a, d) => `trim=0:${a},tpad=stop_mode=clone:stop_duration=${d}`;

test('亮度变化：一次硬切、一次渐变、一次闪光不算频闪，双闪电和快切只提醒，连续三次闪光才算', () => {
  const at = (n, y) => Array.from({ length: n }, (_, i) => ({ t: i / 24, y: y(i) }));
  assert.equal(lumaChanges(at(72, i => (i < 36 ? 30 : 200))).strobe, null);
  assert.deepEqual(lumaChanges(at(72, i => (i < 36 ? 30 : 200))).jumps, [1.5]);
  const fade = lumaChanges(at(72, i => i * 3));
  assert.deepEqual([fade.strobe, fade.jumps], [null, []]);
  assert.equal(lumaChanges(at(72, i => (i === 30 ? 220 : 60))).strobe, null);
  assert.equal(lumaChanges(at(240, i => (Math.floor(i / 48) % 2 ? 200 : 30))).strobe, null, '每 2 秒一次明暗切换是剪辑');
  assert.ok(lumaChanges(at(72, i => (i % 2 ? 200 : 30))).strobe, '逐帧闪烁');
  assert.ok(lumaChanges(at(72, i => (Math.floor(i / 6) % 2 ? 200 : 30))).strobe);
  assert.equal(lumaChanges([]).strobe, null);
  // Double lightning and fast cuts are worth a look, not a retake.
  const flash = (...starts) => i => (starts.some(f => i >= f && i < f + 3) ? 230 : 60);
  for (const [name, y] of Object.entries({ lightning: flash(48, 57), cuts: i => (Math.floor(i / 12) % 2 ? 200 : 60) })) {
    const r = lumaChanges(at(120, y));
    assert.equal(r.strobe, null, name);
    assert.ok(r.flicker, name);
  }
  assert.equal(lumaChanges(at(72, i => (i === 30 ? 220 : 60))).flicker, null, '一次闪光');
});

test('断声与普通停顿：新旧 FFmpeg 的日志写法都能分开，与先后顺序无关', () => {
  const log = (pause, gap) => [
    `[${pause}] silence_start: 0.5`, `[${pause}] silence_end: 0.9 | silence_duration: 0.4`,
    `[${pause}] silence_start: 1.02168`, `[${gap}] silence_start: 1.02179`,
    `[${gap}] silence_end: 4.01542 | silence_duration: 2.99363`, `frame=  96 fps=0.0\r[${pause}] silence_end: 4.0171 | silence_duration: 2.99542`
  ];
  const expected = { pauses: [[0.5, 0.9], [1.022, 4.017]], gaps: [[1.022, 4.015]] };
  for (const [pause, gap] of [
    ['silencedetect @ 0x142804bc0', 'silencedetect @ 0x142804750'],                 // 6.1
    ['Parsed_silencedetect_0 @ 0x156f19ef0', 'Parsed_silencedetect_1 @ 0x156f19fa0'], // 9.1
    ['silencedetect @ 000001f2a4b0c140', 'silencedetect @ 000001f2a4b0c980']          // Windows
  ]) {
    assert.deepEqual(splitSilences(log(pause, gap).join('\n'), 5), expected);
    assert.deepEqual(splitSilences(log(pause, gap).join('\r\n'), 5), expected);
  }
  // The strict filter may speak first.
  assert.deepEqual(splitSilences(['[a @ 1] silence_start: 1.1', '[b @ 2] silence_start: 1', '[a @ 1] silence_end: 3 | silence_duration: 1.9', '[b @ 2] silence_end: 3 | silence_duration: 2'].join('\n'), 5),
    { pauses: [[1, 3]], gaps: [[1.1, 3]] });
  assert.deepEqual(splitSilences('[a @ 1] silence_start: 1\n[a @ 1] silence_end: 1.5 | silence_duration: 0.5', 5), { pauses: [[1, 1.5]], gaps: [] }, '只有普通停顿');
  assert.deepEqual(splitSilences('[a @ 1] silence_start: 2\n[b @ 2] silence_start: 2.1', 5), { pauses: [[2, 5]], gaps: [[2.1, 5]] }, '一直静音到结尾');
  assert.deepEqual(splitSilences('', 5), { pauses: [], gaps: [] });
});

test('成片复查只报时间线没要求的问题', () => {
  const signals = { duration: 12, blackIntervals: [], freezeIntervals: [], soundGaps: [], strobe: null, lufs: -16 };
  const clips = [{ start: 0, end: 4, hasAudio: true }, { start: 4, end: 8, hasAudio: true }, { start: 8, end: 12, hasAudio: false }];
  const say = (s, more = {}) => filmFindings({ ...signals, ...s }, { clips, expectsAudio: true, ...more });

  assert.deepEqual(say({}), []);
  assert.match(say({ blackIntervals: [[3.5, 4.5]] })[0], /黑场：3\.5–4\.5 秒（第 1、2 段）/);
  assert.deepEqual(say({ blackIntervals: [[3.5, 4.5]] }, { texts: [{ start: 3, end: 5 }] }), [], '黑底字卡');
  assert.deepEqual(say({ blackIntervals: [[3.7, 4.3]] }, { clips: clips.map((c, i) => ({ ...c, dipIn: i === 1 })) }), [], '黑场转场');
  assert.deepEqual(say({ blackIntervals: [[0, 0.8], [11, 12]] }), [], '淡入淡出');
  assert.equal(say({ blackIntervals: [[9, 12]] }).length, 1);
  // Black is frozen too, but is one problem.
  assert.equal(say({ blackIntervals: [[5, 7]], freezeIntervals: [[5, 7]] }).length, 1);

  assert.match(say({ freezeIntervals: [[2.5, 4]] })[0], /定格.*第 1 段/);
  assert.deepEqual(say({ freezeIntervals: [[4, 8]] }), [], '整段静止的图片镜头');
  assert.deepEqual(say({ freezeIntervals: [[9, 11.8]] }, { clips: [...clips.slice(0, 2), { start: 8, end: 11.8, hasAudio: false }] }), [], '无声动效停在最后一帧');
  assert.equal(say({ freezeIntervals: [[9, 10.5]] }).length, 1);

  assert.match(say({ soundGaps: [[5, 7]] })[0], /没有声音：5\.0–7\.0 秒（第 2 段）/);
  assert.deepEqual(say({ soundGaps: [[5, 7]] }, { clips: clips.map(c => ({ ...c, mute: true })) }), []);
  assert.deepEqual(say({ soundGaps: [[0, 12]] }), ['成片从头到尾没有声音']);
  assert.deepEqual(say({ soundGaps: [[0, 12]] }, { expectsAudio: false }), []);
  assert.match(say({ lufs: -2 })[0], /音量过大/);
  assert.match(say({ blackIntervals: Array.from({ length: 7 }, (_, i) => [i + 1, i + 1.5]) })[0], /另有 2 处/);
  assert.deepEqual(midFaults({ ...signals, soundGaps: [[0, 2], [10, 12]] }).sound, []);
});

test('标准 MCP：正常明暗硬切不再判重拍；中间黑场、定格、断声、爆音都有提示', async t => {
  const { file, rpc } = project(t);
  await Promise.all([
    clip(file('cut.mp4'), { vf: `${DARK}:enable='lt(t,1.5)',${BRIGHT}:enable='gte(t,1.5)'` }),
    clip(file('black.mp4'), { vf: blackAt(1, 2) }),
    clip(file('freeze.mp4'), { d: 4, vf: `split[a][b];[a]${freeze(1, 1.5)}[x];[b]trim=1:2.5,setpts=PTS-STARTPTS[y];[x][y]concat=n=2` }),
    clip(file('gap.mp4'), { d: 5, af: "volume=0:enable='between(t,1,4)'" }),
    clip(file('loud.mp4'), { af: 'volume=40dB' }),
    clip(file('good.mp4'))
  ]);
  const names = ['cut', 'black', 'freeze', 'gap', 'loud', 'good'];
  const { items } = rpc('ob_inspect', { inputs: names.map(id => ({ id, path: `${id}.mp4` })), transcribe: 'false' });
  const got = Object.fromEntries(items.map(i => [i.id, [i.verdict, i.issues.map(x => x.code)]]));
  assert.deepEqual(got, {
    cut: ['ok', ['LUMA_JUMP']], black: ['review', ['BLACK_GAP']], freeze: ['ok', ['FREEZE_MID']],
    gap: ['ok', ['SOUND_GAP']], loud: ['review', ['LOUD_AUDIO']], good: ['ok', []]
  });
});

test('标准 MCP：渲染后复查成片，指出秒数和段号；没问题不出声，没改动直接用上次结果', async t => {
  const { dir, file, rpc } = project(t);
  await Promise.all([
    clip(file('a.mp4'), { vf: DARK }), clip(file('b.mp4'), { vf: BRIGHT }),
    clip(file('black.mp4'), { vf: blackAt(1, 2) }), clip(file('gap.mp4'), { d: 5, af: "volume=0:enable='between(t,1,4)'" })
  ]);
  const render = (name, clips, extraOut = {}) => {
    const timelinePath = file(`${name}.json`);
    fs.writeFileSync(timelinePath, JSON.stringify({ output: { path: `${name}.mp4`, resolution: '540p', aspect: '9:16', hwAccel: 'cpu', ...extraOut }, subtitles: { mode: 'none' }, clips }));
    return rpc('ob_render', { timelinePath, finish: true });
  };
  const good = render('good', [{ src: 'a.mp4' }, { src: 'b.mp4' }], { verifySheet: true });
  assert.deepEqual([good.verified, good.qcWarnings, good.verifySheet], [true, [], undefined]);

  const clips = [{ src: 'a.mp4' }, { src: 'black.mp4' }, { src: 'gap.mp4' }];
  const bad = render('bad', clips);
  assert.equal(bad.ok, true, '只提醒，不挡交付');
  assert.equal(bad.verifySheet, undefined, '未开启 verifySheet 不额外出图');
  assert.equal(bad.qcWarnings.length, 2, JSON.stringify(bad.qcWarnings));
  assert.match(bad.qcWarnings[0], /黑场：4\.\d–5\.\d 秒（第 2 段）/);
  assert.match(bad.qcWarnings[1], /没有声音：7\.\d–10\.\d 秒（第 3 段）/);
  const reports = () => fs.readdirSync(path.join(dir, '.ob-cache', 'analysis')).length;
  const before = reports();
  assert.deepEqual(render('bad', clips).qcWarnings, bad.qcWarnings);
  assert.equal(reports(), before);

  // With verifySheet: true (or custom path), post-flight alerts produce one labelled JPEG contact sheet.
  const withSheet = render('bad-sheet', clips, { verifySheet: true });
  assert.equal(withSheet.verifySheet, file('bad-sheet.alerts.jpg'));
  assert.ok(fs.existsSync(withSheet.verifySheet));
  const sheetInfo = await probeMedia(withSheet.verifySheet);
  assert.ok(sheetInfo.video.width > 100 && sheetInfo.video.height > 100);
  const customSheet = render('bad-custom', clips, { verifySheet: 'alerts/check.jpg' });
  assert.equal(customSheet.verifySheet, file(path.join('alerts', 'check.jpg')));
  assert.ok(fs.existsSync(customSheet.verifySheet));
});

test('标准 MCP：前后对比能放大同一区域，并指出没有生效的修改', async t => {
  const { file, rpc } = project(t);
  const mark = 'drawbox=x=20:y=40:w=12:h=12:c=red:t=fill';
  await clip(file('v1.mp4'), { d: 1 });
  await clip(file('v2.mp4'), { d: 1, vf: mark });
  await clip(file('v2 small.mp4'), { d: 1, vf: `${mark},scale=80:142` });
  await clip(file('v1 again.mp4'), { d: 1, vf: 'null', af: 'volume=0.5' });
  fs.copyFileSync(file('v1.mp4'), file('v1 copy.mp4'));
  const pair = (compareSrc, more, failed) => rpc('ob_frame', { mode: 'pair', src: 'v1.mp4', compareSrc, times: [0.5, 0.5], out: 'pair.png', ...more }, failed);

  assert.match(pair('v1 copy.mp4').warnings[0], /完全相同.*重新渲染/);
  assert.match(pair('v1 again.mp4').warnings[0], /看不出差别/);
  assert.equal(pair('v2.mp4').warnings, undefined);
  assert.equal(pair('v1.mp4', { times: [0.2, 0.2] }).warnings, undefined, '同一文件自己比不提醒');

  for (const other of ['v2.mp4', 'v2 small.mp4']) {
    assert.equal(pair(other, { crop: [16, 36, 20, 20], width: 200 }).warnings, undefined);
    const { video } = await probeMedia(file('pair.png'));
    assert.deepEqual([video.width, video.height], [400, 200]);
  }
  // Same place in both files, whatever their size: the red mark fills the middle of the right half.
  const { stdout } = await runFfmpeg(['-v', 'error', '-i', file('pair.png'), '-vf', 'crop=2:2:300:100,format=rgb24', '-f', 'rawvideo', '-']);
  assert.ok(stdout[0] > 180 && stdout[1] < 90 && stdout[2] < 90, `${[...stdout.subarray(0, 3)]}`);
  assert.match(pair('v2.mp4', { crop: [150, 0, 40, 40] }, true), /超出 src 画面/);
});
