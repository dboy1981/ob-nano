// Regression: hard cuts mixed with overlapping transitions in one render window, and still-image overlays.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runFfmpeg, runFfprobe } from '../src/ffmpeg.js';
import { callTool } from '../src/mcp-server.js';
import { planRenderWindows } from '../src/render.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');

async function solid(file, color, duration = 2) {
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:size=320x180:rate=30:duration=${duration}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
}

async function image(file, color) {
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:size=100x100`, '-frames:v', '1', file]);
}

async function rgbAt(file, t, x, y) {
  const { stdout } = await runFfmpeg(['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1',
    '-vf', `crop=8:8:${x}:${y},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  return [...Buffer.from(stdout)].slice(0, 3);
}

async function frameCount(file) {
  const { stdout } = await runFfprobe(['-v', 'error', '-select_streams', 'v:0', '-count_packets',
    '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file]);
  return Number(String(stdout).trim());
}

const isRed = ([r, g, b]) => r > 150 && g < 90 && b < 90;
const isGreen = ([r, g, b]) => g > 100 && r < 90 && b < 90;
const isBlue = ([r, g, b]) => b > 150 && r < 90 && g < 90;

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 拼接 #1 it's "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// One request over the standard stdio MCP entry, as any client would send it.
function callOverStdio(name, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('MCP timeout')); }, 90_000);
    child.on('error', reject);
    child.stdout.on('data', chunk => {
      buf += chunk;
      for (const line of buf.split(/\r?\n/).slice(0, -1)) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.id !== 2) continue;
        clearTimeout(timer);
        child.stdin.end();
        child.kill();
        resolve(msg.result);
        return;
      }
    });
    const send = m => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    send({ method: 'notifications/initialized', params: {} });
    send({ id: 2, method: 'tools/call', params: { name, arguments: args } });
  });
}

test('ob_render：同一渲染段内硬切与叠化任意交错，画面顺序与帧数准确', async t => {
  const dir = workspace(t);
  for (const c of ['red', 'lime', 'blue']) await solid(path.join(dir, `${c}.mp4`), c);
  const render = async (name, fps, clips) => {
    const timelinePath = path.join(dir, `${name}.json`);
    fs.writeFileSync(timelinePath, JSON.stringify({
      output: { path: `${name}.mp4`, aspect: '16:9', resolution: '540p', fps, hwAccel: 'none' },
      clips: clips.map(([c, transitionIn]) => ({ src: `${c}.mp4`, trim: [0, 1.5], ...(transitionIn ? { transitionIn } : {}) })),
      subtitles: { mode: 'none' }
    }));
    const out = await callTool('ob_render', { timelinePath });
    assert.equal(out.done, true, name);
    return out;
  };
  const fade = { type: 'dissolve', duration: 0.5 };

  // cut → dissolve
  const a = await render('cut-dissolve', 30, [['red'], ['lime'], ['blue', fade]]);
  assert.equal(await frameCount(a.outputPath), 120);
  assert.ok(isRed(await rgbAt(a.outputPath, 1.4, 400, 200)));
  assert.ok(isGreen(await rgbAt(a.outputPath, 1.6, 400, 200)), 'the cut lands on its own frame');
  assert.ok(isGreen(await rgbAt(a.outputPath, 2.4, 400, 200)), 'the dissolve has not started yet');
  const [, g, b] = await rgbAt(a.outputPath, 2.75, 400, 200);
  assert.ok(g > 60 && b > 60, `mid-dissolve blends both clips: g=${g} b=${b}`);
  assert.ok(isBlue(await rgbAt(a.outputPath, 3.1, 400, 200)));

  // cut → dissolve → cut → wipe, at a fractional frame rate
  const b2 = await render('mixed', 29.97, [['red'], ['lime'], ['blue', fade], ['red'], ['lime', { type: 'wipeleft', duration: 0.5 }]]);
  assert.equal(await frameCount(b2.outputPath), Math.round(6.5 * 29.97));
  assert.ok(isBlue(await rgbAt(b2.outputPath, 3.8, 400, 200)));
  assert.ok(isRed(await rgbAt(b2.outputPath, 4.2, 400, 200)));
  assert.ok(isGreen(await rgbAt(b2.outputPath, 5.4, 400, 200)));
});

test('ob_render（stdio MCP）：只有静音音轨的短片正常出片，有声短片仍做响度标准化', async t => {
  const dir = workspace(t);
  const clip = (name, audio) => runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:size=320x180:rate=30:duration=2',
    '-f', 'lavfi', '-i', audio, '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(dir, name)]);
  await clip('静音 #1.mp4', 'anullsrc=r=48000:cl=stereo');
  await clip('tone.mp4', 'sine=frequency=440:sample_rate=48000,volume=0.1');
  const render = async (name, clips) => {
    const timelinePath = path.join(dir, `${name}.json`);
    fs.writeFileSync(timelinePath, JSON.stringify({
      output: { path: `${name}.mp4`, aspect: '16:9', resolution: '540p', fps: 24, hwAccel: 'none' }, clips, subtitles: { mode: 'none' }
    }));
    const res = await callOverStdio('ob_render', { timelinePath });
    assert.ok(!res.isError, `${name}: ${JSON.stringify(res)}`);
    const { stderr } = await runFfmpeg(['-nostdin', '-hide_banner', '-i', path.join(dir, `${name}.mp4`), '-map', '0:a:0', '-af', 'volumedetect', '-f', 'null', '-']);
    return Number(stderr.match(/max_volume:\s*(-?[\d.]+)/)[1]);
  };
  const silent = { src: '静音 #1.mp4', trim: [0, 1] };
  assert.ok(await render('silent-one', [silent]) <= -90);
  assert.ok(await render('silent-two', [silent, { ...silent, trim: [1, 2] }]) <= -90);
  // The 0.1 tone peaks near -38 dBFS; the loudness pass lifts it well above that.
  assert.ok(await render('loud', [{ src: 'tone.mp4', trim: [0, 2] }]) > -25);
});

test('ob_render（stdio MCP）：图片叠加在 start–end 内一直显示，视频叠加播完即止', async t => {
  const dir = workspace(t);
  await solid(path.join(dir, 'bg.mp4'), 'blue', 4);
  await solid(path.join(dir, 'short.mp4'), 'red', 0.5);
  await image(path.join(dir, 'logo 角标.png'), 'red');
  await image(path.join(dir, 'photo.jpg'), 'lime');
  const timelinePath = path.join(dir, 'overlay.json');
  fs.writeFileSync(timelinePath, JSON.stringify({
    output: { path: 'overlay.mp4', aspect: '16:9', resolution: '540p', fps: 30, hwAccel: 'none' },
    clips: [{
      src: 'bg.mp4', trim: [0, 4],
      overlays: [
        { src: 'logo 角标.png', start: 1, end: 3, x: '20', y: '20' },
        { src: 'photo.jpg', x: '20', y: '300' },
        { src: 'short.mp4', x: '600', y: '20' }
      ]
    }],
    subtitles: { mode: 'none' }
  }));
  const res = await callOverStdio('ob_render', { timelinePath });
  assert.ok(!res.isError, JSON.stringify(res));
  const out = path.join(dir, 'overlay.mp4');
  assert.equal(await frameCount(out), 120);
  const logo = at => rgbAt(out, at, 60, 60);
  assert.ok(isBlue(await logo(0.5)), 'hidden before start');
  for (const at of [1.1, 2, 2.9]) assert.ok(isRed(await logo(at)), `logo visible at ${at}s`);
  assert.ok(isBlue(await logo(3.2)), 'hidden after end');
  for (const at of [0.1, 2, 3.9]) assert.ok(isGreen(await rgbAt(out, at, 60, 340)), `default range covers the clip at ${at}s`);
  assert.ok(isRed(await rgbAt(out, 0.2, 700, 60)));
  assert.ok(isBlue(await rgbAt(out, 1.5, 700, 60)), 'a finished video overlay does not freeze on screen');
});

test('ob_render（stdio MCP）：视频叠加从 start 播放第一帧，在后面的片段里、跨渲染段时都接得上', async t => {
  const dir = workspace(t);
  await solid(path.join(dir, 'bg.mp4'), 'blue', 20);
  // Overlay: first half red, second half green.
  const twoTone = (name, half) => runFfmpeg(['-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=red:size=100x100:rate=30:duration=${half}`,
    '-f', 'lavfi', '-i', `color=c=lime:size=100x100:rate=30:duration=${half}`,
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(dir, name)]);
  await twoTone('短 #1.mp4', 1);
  await twoTone('long.mp4', 3);
  const render = async (name, clips) => {
    const timelinePath = path.join(dir, `${name}.json`);
    fs.writeFileSync(timelinePath, JSON.stringify({
      output: { path: `${name}.mp4`, aspect: '16:9', resolution: '540p', fps: 24, hwAccel: 'none' }, clips, subtitles: { mode: 'none' }
    }));
    const res = await callOverStdio('ob_render', { timelinePath });
    assert.ok(!res.isError, JSON.stringify(res));
    return path.join(dir, `${name}.mp4`);
  };
  const expect = async (file, x, seen) => {
    for (const [at, is, label] of seen) {
      const rgb = await rgbAt(file, at, x, 60);
      assert.ok(is(rgb), `${path.basename(file)} ${at}s ${label}: ${rgb}`);
    }
  };

  // Two overlays in the first clip, one of them late, and one in the second clip.
  const a = await render('starts', [
    { src: 'bg.mp4', trim: [0, 5], overlays: [
      { src: '短 #1.mp4', start: 1, end: 4, x: '20', y: '20' },
      { src: '短 #1.mp4', start: 2.5, end: 5, x: '600', y: '20' }
    ] },
    { src: 'bg.mp4', trim: [0, 4], overlays: [{ src: '短 #1.mp4', start: 0.5, end: 2, x: '20', y: '20' }] }
  ]);
  await expect(a, 60, [
    [0.5, isBlue, 'before start'], [1.2, isRed, 'first half'], [1.8, isRed, 'first half'], [2.5, isGreen, 'second half'], [3.5, isBlue, 'ran out'],
    [5.2, isBlue, 'before start'], [5.7, isRed, 'first half'], [6.7, isGreen, 'second half'], [7.3, isBlue, 'after end']
  ]);
  await expect(a, 640, [[2.2, isBlue, 'before start'], [3, isRed, 'first half'], [4, isGreen, 'second half'], [4.8, isBlue, 'ran out']]);

  // The film is rendered in two windows, cut at 10 s: no restart and no gap, also when start is off the frame grid.
  assert.deepEqual(planRenderWindows([{ timelineStart: 0, dissolveDur: 0 }], 20, 24).map(w => w.end), [10, 20]);
  const b = await render('windows', [{ src: 'bg.mp4', trim: [0, 20], overlays: [{ src: 'long.mp4', start: 8.01, end: 16, x: '20', y: '20' }] }]);
  await expect(b, 60, [
    [7.5, isBlue, 'before start'], [8.5, isRed, 'first half'], [9.96, isRed, 'last frame of window 1'], [10.001, isRed, 'first frame of window 2'],
    [10.05, isRed, 'window 2'], [10.8, isRed, 'first half'], [11.3, isGreen, 'second half'], [13.8, isGreen, 'second half'], [14.4, isBlue, 'ran out']
  ]);
});
