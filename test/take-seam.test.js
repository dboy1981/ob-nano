// Joining overlapping takes: find the cut by the figure's outline, line the second take up, ease back to its own framing.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { alignFilters, continueAlign, normalizeAlign } from '../src/effects.js';
import { runFfmpeg } from '../src/ffmpeg.js';
import { findSeams } from '../src/take-seam.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');
const near = (a, b, tolerance, label) => assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} vs ${b}`);

// A dancer made of boxes (fractions of the picture), posed by the dance second t, on a backdrop with a lighter floor.
const dancer = t => {
  const reach = 0.10 + 0.08 * Math.sin(3 * t);
  const lift = 0.08 * Math.cos(2.3 * t);
  return [
    [0.44, 0.22, 0.12, 0.10], [0.40, 0.32, 0.20, 0.24],
    [0.40 - reach, 0.34 + lift, reach, 0.05], [0.60, 0.34 - lift, reach, 0.05],
    [0.41, 0.56, 0.07, 0.26], [0.52, 0.56, 0.07, 0.26 - 0.05 * Math.abs(Math.sin(2 * t))]
  ];
};

// Planar YUV 4:4:4 frame. The take's own zoom and shift move the dancer; tint changes the whole picture.
function draw(W, H, boxes, { zoom = 1, x = 0, y = 0, tint = [1, 0, 0], paint } = {}) {
  const n = W * H;
  const f = Buffer.alloc(n * 3);
  const put = (p, [Y, U, V]) => {
    f[p] = Math.round(16 + (Y - 16) * tint[0]);
    f[n + p] = Math.round(U + tint[1]);
    f[2 * n + p] = Math.round(V + tint[2]);
  };
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) put(j * W + i, paint?.(i / W, j / H) ?? [j > H * 0.8 ? 190 : 170, 126, 130]);
  for (const [bx, by, bw, bh] of boxes) {
    const left = ((bx - 0.5) * zoom + 0.5 + x) * W;
    const top = ((by - 0.5) * zoom + 0.5 + y) * H;
    for (let j = Math.max(0, Math.round(top)); j < Math.min(H, Math.round(top + bh * zoom * H)); j++) {
      for (let i = Math.max(0, Math.round(left)); i < Math.min(W, Math.round(left + bw * zoom * W)); i++) put(j * W + i, [60, 150, 110]);
    }
  }
  return f;
}
// Shrunk from a larger drawing, like real footage, so that edges fall between pixels.
function shrink(big, W, H, by) {
  const f = Buffer.alloc(W * H * 3);
  for (let c = 0; c < 3; c++) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let sum = 0;
    for (let j = 0; j < by; j++) for (let i = 0; i < by; i++) sum += big[by * W * (c * by * H + y * by + j) + x * by + i];
    f[W * (c * H + y) + x] = Math.round(sum / by / by);
  }
  return f;
}
const clip = (from, options, pose = dancer) => Array.from({ length: 20 }, (_, i) => shrink(draw(432, 768, pose(from + i / 24), options), 108, 192, 4));
const search = (a, b) => findSeams({ a, b, width: 108, height: 192 });

test('take-seam：只看人物轮廓找接缝，给出大小、位置和颜色差', () => {
  const a = clip(9.1);
  const smaller = { zoom: 0.94, x: 0.04, y: 0.03, tint: [0.96, 2, -2] };
  const { reliable, reasons, seams } = search(a, clip(9.1, smaller));
  assert.deepEqual(reasons, []);
  assert.equal(reliable, true);
  assert.ok(seams.length >= 1 && seams.length <= 3);
  for (const { score, align } of seams) {
    assert.ok(score > 0.85, `score ${score}`);
    // Undo: p = (q - shift) / zoom about the centre.
    near(align.zoom, 1 / 0.94, 0.015, 'zoom');
    near(align.x, -0.04 / 0.94, 0.012, 'x');
    near(align.y, -0.03 / 0.94, 0.01, 'y');
    near(align.brightness, 1 / 0.96, 0.01, 'brightness');
    near(align.cb, -2, 0.6, 'cb');
    near(align.cr, 2, 0.6, 'cr');
  }
  assert.ok(seams.every((s, i) => seams.every((r, k) => i === k || Math.abs(s.index - r.index) >= 3)), 'candidates are apart');

  // Only one moment matches: it wins although the backdrop is the same everywhere.
  const other = clip(3, smaller);
  other[12] = clip(9.1, smaller)[12];
  assert.equal(search(a, other).seams[0].index, 12);
});

test('take-seam：看不准就说明原因，不给对齐数值', () => {
  const a = clip(9.1);
  const code = (x, y = x) => {
    const { reliable, reasons, seams } = search(x, y);
    assert.equal(reliable, false);
    assert.ok(reasons.every(r => r.message));
    assert.ok(seams.every(s => !s.align));
    return reasons.map(r => r.code);
  };
  const busy = { paint: (x, y) => [(Math.floor(x * 54) + Math.floor(y * 40)) % 2 ? 210 : 90, 128, 128] };
  assert.deepEqual(code(clip(9.1, busy)), ['BUSY']);
  const duo = t => dancer(t).flatMap(([x, y, w, h]) => [[x * 0.6 - 0.02, y, w * 0.6, h], [x * 0.6 + 0.42, y, w * 0.6, h]]);
  assert.deepEqual(code(clip(9.1, {}, duo)), ['MANY']);
  assert.deepEqual(code(clip(9.1, {}, () => [])), ['EMPTY']);
  assert.deepEqual(code(a, clip(9.1, { zoom: 1.1, y: 0.25 })), ['EDGE']);
  assert.deepEqual(code(a, clip(9.1, {}, () => [[0.2, 0.6, 0.6, 0.12]])), ['POSE']);
  assert.deepEqual(code(a, [a[0].subarray(1)]), ['SIZE']);
  assert.deepEqual(code([], []), ['SIZE']);
});

test('effects.align：校验、分段渲染连续、到时恢复、拆分后接着恢复', () => {
  assert.equal(normalizeAlign(null), null);
  assert.equal(normalizeAlign({ ease: 3 }), null, 'nothing to line up');
  assert.deepEqual(normalizeAlign({ x: -0.04 }), { zoom: 1, x: -0.04, y: 0, brightness: 1, cb: 0, cr: 0, ease: 2.5, at: 0 });
  assert.throws(() => normalizeAlign({ zoom: 2 }, 'clips[1]'), /clips\[1\]\.align\.zoom/);
  assert.throws(() => normalizeAlign({ x: '0.1' }), /align\.x/);
  assert.throws(() => normalizeAlign({ scale: 1.1 }), /scale/);
  assert.throws(() => normalizeAlign([1]), /align 须为对象/);

  const frame = { W: 720, H: 1280, fps: 24 };
  assert.equal(alignFilters({ x: -0.04 }, frame).length, 1);
  assert.equal(alignFilters({ cb: 1 }, frame).length, 1);
  assert.match(alignFilters({ zoom: 1.05 }, { ...frame, localFrom: 1.5 })[0], /\+1\.500000\)\/2\.500000/, 'progress continues across render windows');
  assert.deepEqual(alignFilters({ zoom: 1.05 }, { ...frame, localFrom: 2.5 }), [], 'back to its own framing');

  const split = continueAlign({ src: 'b.mp4', align: { zoom: 1.05 } }, 1);
  assert.deepEqual(split, { src: 'b.mp4', align: { zoom: 1.05, at: 1 } });
  assert.deepEqual(continueAlign(split, 1.5), { src: 'b.mp4' });
  assert.deepEqual(continueAlign({ src: 'b.mp4' }, 1), { src: 'b.mp4' });
});

function connect(t) {
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], { cwd: ROOT, stdio: ['pipe', 'pipe', 'ignore'] });
  t.after(() => { child.stdin.end(); child.kill(); });
  const pending = new Map();
  let buf = '';
  let seq = 1;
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
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = seq++;
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 180_000);
    pending.set(id, msg => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  return { request, call: async (name, args) => (await request('tools/call', { name, arguments: args })).result };
}

const W = 180;
const H = 320;

async function writeTake(file, from, seconds, options) {
  const raw = `${file}.yuv`;
  fs.writeFileSync(raw, Buffer.concat(Array.from({ length: Math.round(seconds * 24) }, (_, i) => draw(W, H, dancer(from + i / 24), options))));
  await runFfmpeg(['-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'yuv444p', '-s', `${W}x${H}`, '-r', '24', '-i', raw,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '8', '-pix_fmt', 'yuv420p', file]);
  fs.rmSync(raw);
}

// Top and bottom of the torso column, its horizontal middle, and the backdrop colour, at film second t.
async function look(file, t) {
  const { stdout } = await runFfmpeg(['-v', 'error', '-ss', t.toFixed(4), '-i', file, '-frames:v', '1',
    '-vf', `scale=${W}:${H}:flags=area,format=yuv444p`, '-f', 'rawvideo', '-']);
  const f = Buffer.from(stdout);
  const rows = [];
  for (let y = 0; y < H; y++) {
    const xs = [];
    for (let x = 0; x < W; x++) if (f[y * W + x] < 115) xs.push(x);
    if (xs.length > 8) rows.push({ y, mid: (xs[0] + xs.at(-1)) / 2 });
  }
  const mean = plane => { let s = 0; for (let y = 0; y < 60; y++) for (let x = 0; x < 20; x++) s += f[plane * W * H + y * W + x]; return s / 1200; };
  return { top: rows[0].y / H, head: rows[3].mid / W, backdrop: [0, 1, 2].map(mean), frame: f };
}

test('标准 MCP stdio：join 找到接缝，align 消除跳动并平滑恢复，拆分不改变画面', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 接缝 #% o'k "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = name => path.join(dir, name);
  await writeTake(at('a.mp4'), 0, 3);
  await writeTake(at('b.mp4'), 2, 4, { zoom: 0.94, x: 0.04, y: 0.03, tint: [0.96, 2, -2] });
  const sources = ['a.mp4', 'b.mp4'].map(name => fs.readFileSync(at(name)));
  const rpc = connect(t);
  await rpc.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  const ok = async (name, args) => {
    const result = await rpc.call(name, args);
    assert.ok(!result.isError, JSON.stringify(result));
    return result.structuredContent;
  };
  const join = args => ({ mode: 'join', src: at('a.mp4'), compareSrc: at('b.mp4'), times: [2], out: at('seam.jpg'), ...args });

  const found = await ok('ob_frame', join());
  assert.equal(found.reliable, true, JSON.stringify(found));
  assert.ok(fs.statSync(at('seam.jpg')).size > 0);
  const [{ cut, align }] = found.joins;
  near(cut[0] - cut[1], 2, 2e-3, 'same moment in both takes');
  near(align.zoom, 1 / 0.94, 0.02, 'zoom');

  const timeline = (name, extra) => ({
    output: { path: at(name), aspect: '9:16', resolution: '540p', fps: 24, fit: 'cover', hwAccel: 'cpu', crf: 10 },
    clips: [
      { id: 'a', src: at('a.mp4'), trim: [0, cut[0]], dialogue: '', audio: { mode: 'mute' } },
      { id: 'b', src: at('b.mp4'), trim: [cut[1], 4], dialogue: '', audio: { mode: 'mute' }, ...extra }
    ],
    audio: { loudnorm: false }, subtitles: { mode: 'none' }
  });
  const eased = { ...align, ease: 1.5 };
  await ok('ob_render', { timeline: timeline('film.mp4', { align: eased }), projectDir: dir, finish: true });
  await ok('ob_render', { timeline: timeline('plain.mp4'), projectDir: dir, finish: true });

  const first = Math.round(cut[0] * 24) / 24; // first frame of b
  const [before, after, jump] = [await look(at('film.mp4'), first - 1 / 24 - 0.005), await look(at('film.mp4'), first + 0.005), await look(at('plain.mp4'), first + 0.005)];
  assert.ok(Math.abs(jump.top - before.top) > 0.03, 'without align the figure jumps');
  near(after.top, before.top, 0.012, 'head height across the cut');
  near(after.head, before.head, 0.015, 'head position across the cut');
  for (let c = 0; c < 3; c++) near(after.backdrop[c], before.backdrop[c], 1.6, `backdrop plane ${c}`);

  const late = first + 2;
  const [settled, own] = [await look(at('film.mp4'), late), await look(at('plain.mp4'), late)];
  const diff = settled.frame.reduce((sum, v, i) => sum + Math.abs(v - own.frame[i]), 0) / own.frame.length;
  assert.ok(diff < 0.6, `back to its own framing, mean difference ${diff}`);

  // A split in the middle of the ease must not show.
  const timelinePath = at('split.json');
  fs.writeFileSync(timelinePath, JSON.stringify(timeline('split.mp4', { align: eased })));
  const { rev } = await ok('ob_render', { timelinePath, ops: [] });
  await ok('ob_render', { timelinePath, ops: [{ op: 'split', at: first + 0.75 }], expect: rev });
  const clips = JSON.parse(fs.readFileSync(timelinePath, 'utf8')).clips;
  assert.equal(clips.length, 3);
  near(clips[2].align.at, 0.75, 0.05, 'the second half continues the move');
  await ok('ob_render', { timelinePath, finish: true });
  const [whole, halves] = [await look(at('film.mp4'), first + 1), await look(at('split.mp4'), first + 1)];
  near(halves.top, whole.top, 0.006, 'split keeps the framing');

  // Mistakes are refused, and unclear footage is left to the eye.
  const refused = async (name, args, pattern) => {
    const result = await rpc.call(name, args);
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result), pattern);
  };
  await refused('ob_frame', join({ times: undefined }), /times/);
  await refused('ob_frame', join({ times: [2.95] }), /重叠不足/);
  await refused('ob_frame', join({ out: at('a.mp4') }), /PNG|JPEG/);
  await refused('ob_render', { timeline: timeline('x.mp4', { align: { zoom: 3 } }), projectDir: dir, dryRun: true }, /align\.zoom/);
  await refused('ob_render', { timeline: timeline('x.mp4', { align, focus: { x: 0.5, y: 0.5 } }), projectDir: dir, dryRun: true }, /focus/);
  await writeTake(at('busy.mp4'), 2, 2, { paint: (x, y) => [(Math.floor(x * 20) + Math.floor(y * 30)) % 2 ? 210 : 90, 128, 128] });
  const unclear = await ok('ob_frame', join({ compareSrc: at('busy.mp4'), out: at('busy.jpg') }));
  assert.equal(unclear.reliable, false);
  assert.match(unclear.warnings[0], /背景/);
  assert.ok(unclear.joins.every(j => !j.align));

  assert.deepEqual(['a.mp4', 'b.mp4'].map(name => fs.readFileSync(at(name))), sources, 'takes are never modified');
});
