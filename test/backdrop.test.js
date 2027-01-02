// ob_fix backdrop: cut one subject off a plain backdrop, keep the floor shadow, and place it in another scene.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyseBackdrop, createKeyer } from '../src/backdrop-core.js';
import { probeMedia, runFfmpeg } from '../src/ffmpeg.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');

function connect(t) {
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], { cwd: ROOT, stdio: ['pipe', 'pipe', 'ignore'] });
  t.after(() => { child.stdin.end(); child.kill(); });
  const pending = new Map();
  let buf = '', seq = 1;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buf += chunk;
    for (let nl; (nl = buf.indexOf('\n')) >= 0;) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    }
  });
  return (method, params) => new Promise((resolve, reject) => {
    const id = seq++;
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 120_000);
    pending.set(id, msg => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

// A figure with a closed gap on a grey-pink backdrop: cream ring, dark legs, and a soft shadow under the feet.
const BACK = [210, 197, 201];
function paint(w, h, dx = 0, { patch = false } = {}) {
  const f = new Uint8Array(w * h * 3);
  const cx = w / 2 + dx;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3, d = Math.hypot(x - cx, y - h * 0.35);
      let c = BACK;
      if (y > h * 0.88 && y < h * 0.94 && Math.abs(x - cx) < w * 0.2) c = BACK.map(v => v * 0.75);
      if (patch && y > h * 0.96 && Math.abs(x - cx) < w * 0.15) c = BACK.map(v => v * 1.15);
      if (d < w * 0.22 && d > w * 0.1) c = [232, 214, 186];
      if (y > h * 0.45 && y < h * 0.9 && Math.abs(x - cx) < w * 0.1) c = [30, 26, 30];
      f.set(c.map(Math.round), i);
    }
  }
  return f;
}

test('backdrop-core：保留米白衣袖、抠掉封闭空隙、影子只压暗地面，脚边反光不算人物', () => {
  const w = 240, h = 400;
  const small = Array.from({ length: 12 }, (_, i) => paint(60, 100, (i - 6) * 2));
  const backdrop = analyseBackdrop(small, 60, 100);
  assert.equal(backdrop.ok, true, JSON.stringify({ ...backdrop, plate: undefined }));
  const key = createKeyer({ width: w, height: h, backdrop, match: 0 });
  const frame = paint(w, h, 0, { patch: true });
  const rgba = key(frame);
  const at = (x, y) => [...rgba.subarray((Math.round(y) * w + Math.round(x)) * 4, (Math.round(y) * w + Math.round(x)) * 4 + 4)];
  assert.equal(at(5, 5)[3], 0, 'open backdrop');
  assert.equal(at(w / 2, h * 0.35)[3], 0, 'gap closed in by the figure');
  assert.deepEqual(at(w / 2 + w * 0.16, h * 0.35), [232, 214, 186, 255], 'cream sleeve');
  assert.equal(at(w / 2, h * 0.7)[3], 255, 'dark legs');
  const shadow = at(w / 2 + w * 0.15, h * 0.91);
  assert.ok(shadow[3] > 60 && shadow[3] < 220 && Math.max(...shadow.slice(0, 3)) < 30, `shadow ${shadow}`);
  assert.ok(at(w / 2, h * 0.985)[3] < 40, `bright floor patch ${at(w / 2, h * 0.985)}`);

  const plain = createKeyer({ width: w, height: h, backdrop, match: 0, shadow: 0 })(frame);
  assert.equal(plain[(Math.round(h * 0.91) * w + Math.round(w * 0.65)) * 4 + 3], 0, 'shadow 0 leaves the floor alone');
});

// A limb in motion: its edge fades into the backdrop over many pixels, and a dark print sits close to that edge.
test('backdrop-core：移动的手脚边缘不留原背景的浅色毛边，纹样不被抠穿', () => {
  const SKIN = [214, 160, 142], PRINT = [70, 50, 48], FADE = 10;
  const limb = (w, h, scale) => {
    const f = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const d = (w * 0.14 - Math.abs(x + 0.5 - w / 2)) / scale; // distance inside the limb
        const a = y > h * 0.1 && y < h * 0.8 ? Math.min(1, Math.max(0, d / FADE)) : 0;
        const c = d > 14 && d < 22 && y > h * 0.4 && y < h * 0.5 ? PRINT : SKIN;
        for (let k = 0; k < 3; k++) f[(y * w + x) * 3 + k] = Math.round(c[k] * a + BACK[k] * (1 - a));
      }
    }
    return f;
  };
  const w = 720, h = 720;
  const backdrop = analyseBackdrop(Array.from({ length: 6 }, () => limb(180, 180, 0.25)), 180, 180);
  assert.equal(backdrop.ok, true);
  const rgba = createKeyer({ width: w, height: h, backdrop, match: 0 })(limb(w, h, 1));
  const at = (d, y) => [...rgba.subarray((y * w + Math.floor(w / 2 - w * 0.14 + d)) * 4).subarray(0, 4)];
  for (const y of [150, 250, 325, 420]) {
    const half = at(FADE / 2, y);
    assert.ok(half[3] > 60 && half[3] < 190, `half-way through the fade: ${half}`);
    for (const d of [4, 5, 6, 7, 8, 9]) {
      const px = at(d, y);
      // On a black scene the old backdrop would show as light added to the skin.
      assert.ok(px.slice(0, 3).every((v, k) => v * px[3] / 255 <= SKIN[k] * Math.min(1, (d + 1.5) / FADE) + 10), `fringe at ${d}, row ${y}: ${px}`);
      assert.ok(px[2] < SKIN[2] + 14, `old backdrop colour at ${d}, row ${y}: ${px}`);
    }
    assert.ok(at(13, y)[3] > 245, `solid skin in row ${y}: ${at(13, y)}`);
  }
  assert.deepEqual(at(18, 325), [...PRINT, 255]);
});

test('backdrop-core：杂乱、过暗或没有人物的背景给出原因', () => {
  const noise = Array.from({ length: 6 }, (_, s) => Uint8Array.from({ length: 60 * 100 * 3 }, (_, i) => (i * 7919 + s * 31) % 256));
  assert.equal(analyseBackdrop(noise, 60, 100).reason, 'not_plain');
  assert.equal(analyseBackdrop([new Uint8Array(60 * 100 * 3).fill(12)], 60, 100).reason, 'dark');
  assert.equal(analyseBackdrop([new Uint8Array(60 * 100 * 3).fill(200)], 60, 100).reason, 'empty');
});

test('ob_fix backdrop（标准 MCP stdio）：效果图、图片背景、循环视频背景，原声与原片不变', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 换背景 #% o'k "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = name => path.join(dir, name);
  const w = 180, h = 320, fps = 12, count = 24;
  const raw = Buffer.concat(Array.from({ length: count }, (_, i) => Buffer.from(paint(w, h, (i - 12) * 2))));
  await runFfmpeg(['-y', '-v', 'error', '-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', `${w}x${h}`, '-framerate', String(fps),
    '-i', 'pipe:0', '-f', 'lavfi', '-i', 'sine=f=440:d=2', '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', '2', at('舞 1.mp4')], { input: raw });
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x2060c0:s=200x200', '-frames:v', '1', at('景#1.png')]);
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x20a040:s=320x180:r=24:d=0.5', '-pix_fmt', 'yuv420p', at('loop.mp4')]);
  const before = fs.readFileSync(at('舞 1.mp4'));

  const request = connect(t);
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  const call = async args => (await request('tools/call', { name: 'ob_fix', arguments: { projectDir: dir, src: '舞 1.mp4', ...args } })).result;
  const pixels = async (name, time) => {
    const { stdout } = await runFfmpeg(['-v', 'error', ...(time == null ? [] : ['-ss', String(time)]), '-i', at(name), '-frames:v', '1',
      '-vf', 'format=rgb24', '-f', 'rawvideo', '-']);
    return (x, y) => [...stdout.subarray((Math.round(y) * w + Math.round(x)) * 3, (Math.round(y) * w + Math.round(x)) * 3 + 3)];
  };
  const close = (a, b, tolerance, label) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) <= tolerance), `${label}: ${a} vs ${b}`);

  const still = await call({ out: 'look.png', trim: [1, 1.5], backdrop: { src: '景#1.png', match: 0 } });
  assert.ok(!still.isError, JSON.stringify(still));
  const p = await pixels('look.png');
  close(p(5, 5), [32, 96, 192], 3, 'scene in the still');
  close(p(w / 2 + w * 0.16, h * 0.35), [232, 214, 186], 10, 'sleeve in the still');

  for (const [scene, colour] of [['景#1.png', [32, 96, 192]], ['loop.mp4', [32, 160, 64]]]) {
    const { structuredContent: made, isError } = await call({ out: 'film.mp4', hwAccel: 'cpu', backdrop: { src: scene, match: 0 } });
    assert.ok(!isError && made.verified, JSON.stringify(made));
    const info = await probeMedia(at('film.mp4'));
    assert.ok(Math.abs(info.video.duration - 2) < 0.1 && Math.abs(info.audio.duration - 2) < 0.1, JSON.stringify(info));
    assert.deepEqual([info.video.width, info.video.height], [w, h]);
    const late = await pixels('film.mp4', 1.5); // after the loop has started again
    close(late(5, 5), colour, 8, `${scene} behind`);
    const cx = w / 2 + (18 - 12) * 2;
    close(late(cx, h * 0.7), [30, 26, 30], 14, 'figure still in its own place and time');
    close(late(cx, h * 0.35), colour, 14, 'gap shows the scene');
    assert.ok(late(cx + w * 0.15, h * 0.91)[2] < colour[2] * 0.85, 'shadow on the new floor');
  }

  const busy = await call({ src: 'busy.mp4', out: 'no.mp4', backdrop: { src: '景#1.png' } }).catch(() => null);
  assert.ok(busy.isError, 'missing file');
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=180x320:r=12:d=1', '-pix_fmt', 'yuv420p', at('busy.mp4')]);
  const refused = await call({ src: 'busy.mp4', out: 'no.mp4', backdrop: { src: '景#1.png' } });
  assert.ok(refused.isError && /纯色/.test(JSON.stringify(refused)), JSON.stringify(refused));
  for (const extra of [{ speed: 2 }, { autoTrim: true }]) {
    assert.ok((await call({ out: 'no.mp4', backdrop: { src: '景#1.png' }, ...extra })).isError, JSON.stringify(extra));
  }
  assert.ok((await call({ out: 'no.mp4', backdrop: { src: '景#1.png', shadow: 3 } })).isError);
  assert.equal(fs.existsSync(at('no.mp4')), false);
  assert.deepEqual(fs.readdirSync(dir).filter(n => /tmp/i.test(n)), [], 'no leftovers');
  assert.deepEqual(fs.readFileSync(at('舞 1.mp4')), before, 'the clip is never modified');
});
