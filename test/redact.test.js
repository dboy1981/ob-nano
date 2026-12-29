// Offline unit and standard MCP stdio tests for local video/image redactions (solid, mosaic, blur).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runFfmpeg } from '../src/ffmpeg.js';
import {
  REDACT_MODES,
  filterRedactionsInRange,
  normalizeRedactions,
  rectToPixels,
  redactionGraph,
  summarizeRedactions
} from '../src/redact.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');

function callMcp(cwd, name, args) {
  const input = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args }
  }) + '\n';
  const raw = execFileSync(process.execPath, ['--no-warnings', BIN, 'mcp'], {
    cwd,
    env: { ...process.env, OB_ROOTS: cwd },
    input,
    encoding: 'utf8',
    timeout: 90_000
  });
  return JSON.parse(raw).result;
}

async function sampleRgb(file, { time = null, x, y, w = 8, h = 8 }) {
  const args = ['-nostdin', '-v', 'error'];
  if (time != null) args.push('-ss', String(time));
  args.push('-i', file, '-vf', `crop=${w}:${h}:${x}:${y},scale=1:1`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-');
  const { stdout } = await runFfmpeg(args, { step: 'sample_rgb', timeoutMs: 20_000 });
  assert.ok(stdout.length >= 3, `expected rgb24 pixel from ${file}`);
  return [stdout[0], stdout[1], stdout[2]];
}

test('redact 纯模块：参数规范化、越界校验、区间过滤与滤镜图生成', () => {
  assert.deepEqual(REDACT_MODES, ['solid', 'mosaic', 'blur']);
  assert.deepEqual(normalizeRedactions(null), []);
  const norm = normalizeRedactions([
    { rect: [0.1, 0.2, 0.5, 0.1] },
    { rect: [0.5, 0.5, 0.5, 0.5], mode: 'mosaic', strength: 20, start: 1.5, end: 4 },
    { rect: [0, 0, 0.2, 0.2], mode: 'blur', color: '#abc', strength: 12, start: 5 }
  ]);
  assert.equal(norm[0].mode, 'solid');
  assert.equal(norm[0].color, '#000000');
  assert.equal(norm[1].mode, 'mosaic');
  assert.equal(norm[2].color, '#aabbcc');
  assert.equal(summarizeRedactions(norm), 'redact(3:solid,mosaic,blur)');

  assert.equal(filterRedactionsInRange(norm, 0, 1).length, 1);
  assert.equal(filterRedactionsInRange(norm, 2, 3).length, 2);
  assert.equal(filterRedactionsInRange(norm, 5, 6).length, 2);

  assert.deepEqual(rectToPixels([0.25, 0.5, 0.5, 0.25], 200, 100), { px: 50, py: 50, pw: 100, ph: 25 });
  const graph = redactionGraph(norm, { inLabel: 'in0', outLabel: 'out0', width: 200, height: 100, tag: 't' });
  assert.match(graph, /drawbox=x=20:y=20:w=100:h=10:color=0x000000@1:t=fill/);
  assert.match(graph, /flags=neighbor/);
  assert.match(graph, /gblur=sigma=7\.2:steps=2/);
  assert.match(graph, /between\(t,1\.500,4\.000\)/);
  assert.match(graph, /gte\(t,5\.000\)/);

  assert.throws(() => normalizeRedactions('bad'), /数组/);
  assert.throws(() => normalizeRedactions([{ rect: [-0.1, 0, 0.5, 0.5] }]), /坐标/);
  assert.throws(() => normalizeRedactions([{ rect: [0.6, 0, 0.5, 0.5] }]), /超出画面/);
  assert.throws(() => normalizeRedactions([{ rect: [0, 0, 0.2, 0.2], mode: 'pixel' }]), /mode/);
  assert.throws(() => normalizeRedactions([{ rect: [0, 0, 0.2, 0.2], color: 'red' }]), /十六进制/);
  assert.throws(() => normalizeRedactions([{ rect: [0, 0, 0.2, 0.2], start: 3, end: 2 }]), /end 须大于 start/);
});

test('标准 MCP stdio：ob_fix 支持视频定时遮挡（solid/mosaic/blur）与静态截图打码', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 遮挡 #% o'k "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const clip = path.join(dir, 'demo 录屏.mp4');
  // Bright green frame with audio so both video redaction and timing can be verified deterministically.
  await runFfmpeg([
    '-nostdin', '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x00ff00:s=160x120:r=24:d=3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
    clip
  ]);

  const outVid = path.join(dir, 'safe.mp4');
  const vidRes = callMcp(dir, 'ob_fix', {
    src: clip,
    out: outVid,
    trim: [0.5, 3],
    hwAccel: 'cpu',
    redactions: [
      // Source seconds 1.0..2.2 -> output seconds 0.5..1.7 (top-left quadrant masked solid red).
      { rect: [0, 0, 0.5, 0.5], start: 1.0, end: 2.2, mode: 'solid', color: '#ff0000' },
      // Bottom-right masked mosaic + blur for whole duration.
      { rect: [0.5, 0.5, 0.25, 0.25], mode: 'mosaic', strength: 12 },
      { rect: [0.75, 0.5, 0.25, 0.25], mode: 'blur', strength: 10 }
    ]
  });
  assert.ok(!vidRes.isError, vidRes.content[0].text);
  assert.equal(vidRes.structuredContent.verified, true);
  assert.ok(vidRes.structuredContent.appliedOps.some(op => op.includes('redact(3:solid,mosaic,blur)')));

  // At output t=0.1s (source t=0.6s, before start=1.0s): top-left is still green.
  const before = await sampleRgb(outVid, { time: 0.1, x: 20, y: 20 });
  assert.ok(before[1] > 180 && before[0] < 60, `expected green before start, got ${before}`);
  // At output t=1.0s (source t=1.5s, inside 1.0..2.2s): top-left is solid red, bottom-left stays green.
  const inside = await sampleRgb(outVid, { time: 1.0, x: 20, y: 20 });
  assert.ok(inside[0] > 180 && inside[1] < 60, `expected red inside mask, got ${inside}`);
  const outside = await sampleRgb(outVid, { time: 1.0, x: 20, y: 80 });
  assert.ok(outside[1] > 180 && outside[0] < 60, `expected green outside mask, got ${outside}`);
  // At output t=2.1s (source t=2.6s, after end=2.2s): top-left returns to green.
  const after = await sampleRgb(outVid, { time: 2.1, x: 20, y: 20 });
  assert.ok(after[1] > 180 && after[0] < 60, `expected green after end, got ${after}`);

  // Screenshot (.png) redaction via ob_fix.
  const shot = path.join(dir, 'screen 截图.png');
  await runFfmpeg(['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x00ff00:s=160x120:d=0.1', '-frames:v', '1', shot]);
  const outPng = path.join(dir, 'screen_safe.png');
  const pngRes = callMcp(dir, 'ob_fix', {
    src: shot,
    out: outPng,
    redactions: [{ rect: [0.1, 0.1, 0.8, 0.25], mode: 'solid', color: '#000000' }]
  });
  assert.ok(!pngRes.isError, pngRes.content[0].text);
  assert.equal(pngRes.structuredContent.verified, true);
  assert.equal(pngRes.structuredContent.duration, 0);
  const maskedPx = await sampleRgb(outPng, { x: 40, y: 20 });
  const unmaskedPx = await sampleRgb(outPng, { x: 40, y: 80 });
  assert.ok(maskedPx[0] < 20 && maskedPx[1] < 20 && maskedPx[2] < 20, `expected black on screenshot mask, got ${maskedPx}`);
  assert.ok(unmaskedPx[1] > 200 && unmaskedPx[0] < 20, `expected green outside screenshot mask, got ${unmaskedPx}`);

  // Video-only flags rejected for PNG output.
  const badPng = callMcp(dir, 'ob_fix', { src: shot, out: path.join(dir, 'bad.png'), trim: [0, 1], redactions: [{ rect: [0, 0, 0.2, 0.2] }] });
  assert.equal(badPng.isError, true);
});

test('标准 MCP stdio：ob_render 支持片段级 redactions（ops.set、按原片秒数贴合与 NLE 提醒）', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-render-redact-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const clip = path.join(dir, 'screen.mp4');
  await runFfmpeg([
    '-nostdin', '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x00ff00:s=320x180:r=24:d=2.5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    clip
  ]);

  const tlPath = path.join(dir, 'timeline.json');
  fs.writeFileSync(tlPath, JSON.stringify({
    output: { path: 'out.mp4', aspect: '16:9', resolution: '540p' },
    clips: [{ src: 'screen.mp4', trim: [0.5, 2.5] }]
  }, null, 2));

  const setRes = callMcp(dir, 'ob_render', {
    timelinePath: tlPath,
    ops: [{ op: 'set', clip: 1, redactions: [{ rect: [0, 0, 0.5, 0.5], start: 1.2, end: 2.2, mode: 'solid', color: '#0000ff' }] }]
  });
  assert.ok(!setRes.isError, setRes.content[0].text);

  const draftRes = callMcp(dir, 'ob_render', { timelinePath: tlPath, draftOnly: true });
  assert.ok(!draftRes.isError, draftRes.content[0].text);
  assert.match((draftRes.structuredContent.qcWarnings || []).join('\n'), /局部打码/);

  const renderRes = callMcp(dir, 'ob_render', { timelinePath: tlPath, finish: true });
  assert.ok(!renderRes.isError, renderRes.content[0].text);
  const outMp4 = renderRes.structuredContent.outputPath;
  // Output t=0.2s -> source t=0.7s (before 1.2s): green; output t=1.0s -> source t=1.5s (in 1.2..2.2s): blue.
  const pre = await sampleRgb(outMp4, { time: 0.2, x: 40, y: 40 });
  const mid = await sampleRgb(outMp4, { time: 1.0, x: 40, y: 40 });
  assert.ok(pre[1] > 180 && pre[2] < 60, `expected green before mask, got ${pre}`);
  assert.ok(mid[2] > 180 && mid[1] < 60, `expected blue during mask, got ${mid}`);
});
