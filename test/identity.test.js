import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { findFaceBridgePath, probeMedia, runFfmpeg } from '../src/ffmpeg.js';
import {
  buildCastSheet,
  computeVisualPatch,
  findFaceBridge,
  measureIdentity,
  resolveShotPrimaryRef,
  visualDrift
} from '../src/identity.js';
import { inspectBatch } from '../src/inspect.js';
import { expandShotInputs } from '../src/takes.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin/ob-nano.js');

function solidRgb(r, g, b, side = 64) {
  const buf = Buffer.alloc(side * side * 3);
  for (let i = 0; i < side * side; i++) {
    buf[i * 3] = r;
    buf[i * 3 + 1] = g;
    buf[i * 3 + 2] = b;
  }
  return buf;
}

function stripeRgb(c1, c2, side = 64) {
  const buf = Buffer.alloc(side * side * 3);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const [r, g, b] = x < side / 2 ? c1 : c2;
      const o = (y * side + x) * 3;
      buf[o] = r;
      buf[o + 1] = g;
      buf[o + 2] = b;
    }
  }
  return buf;
}

function spawnMcp(envExtra = {}) {
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], {
    cwd: ROOT,
    env: { ...process.env, ...envExtra },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let buf = '';
  const pending = new Map();
  child.stdout.on('data', chunk => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const resolve = pending.get(msg.id);
      if (resolve) {
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });
  let seq = 1;
  return {
    child,
    request(method, params = {}) {
      const id = seq++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${method}`)), 25_000);
        pending.set(id, msg => { clearTimeout(timer); resolve(msg); });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    },
    notify(method, params = {}) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    }
  };
}

test('identity: 纯像素指纹对比、服装参考图解析与 Windows 可选比脸桥接路径', t => {
  const pRed = computeVisualPatch(stripeRgb([220, 40, 40], [30, 30, 40]));
  const pRedDim = computeVisualPatch(stripeRgb([180, 32, 32], [20, 20, 30]));
  const pBlue = computeVisualPatch(stripeRgb([20, 60, 230], [230, 220, 40]));
  assert.equal(visualDrift(pRed, pRed), 0);
  assert.ok(visualDrift(pRed, pRedDim) < 0.25, '同色系明暗变化不应误判为大漂移');
  assert.ok(visualDrift(pRed, pBlue) > 0.45, '截然不同造型/色域应检出明显漂移');
  assert.ok(visualDrift(computeVisualPatch(solidRgb(200, 100, 50)), computeVisualPatch(solidRgb(30, 200, 220))) > 0.3);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-id-ref-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseRef = path.join(dir, 'hero.png');
  const coatRef = path.join(dir, 'hero_coat.png');
  fs.writeFileSync(baseRef, 'x');
  fs.writeFileSync(coatRef, 'y');

  const castDict = {
    主角: { look: '短发', ref: 'hero.png', outfits: { 雨衣: { ref: 'hero_coat.png' } } }
  };
  const rDefault = resolveShotPrimaryRef({ characters: ['主角'] }, { castDict, castDir: dir });
  assert.equal(rDefault.refPath, baseRef);
  const rWear = resolveShotPrimaryRef({ characters: ['主角'], wear: { 主角: '雨衣' } }, { castDict, castDir: dir });
  assert.equal(rWear.refPath, coatRef);

  // Cross-OS optional face bridge discovery (Windows Scripts/python.exe + check.py)
  const fakeHome = path.join(dir, 'home');
  const winPy = path.join(fakeHome, '.ob-nano', 'face', 'Scripts', 'python.exe');
  const checkPy = path.join(fakeHome, '.ob-nano', 'face', 'check.py');
  fs.mkdirSync(path.dirname(winPy), { recursive: true });
  fs.writeFileSync(winPy, '');
  fs.writeFileSync(checkPy, '');
  assert.equal(findFaceBridgePath({ env: {}, platform: 'win32', homeDir: fakeHome }), winPy);
  assert.equal(findFaceBridge({ env: {}, platform: 'win32', homeDir: fakeHome })?.kind, 'python');
  assert.equal(findFaceBridgePath({ env: {}, platform: 'linux', homeDir: fakeHome }), null);
});

test('identity: 检出镜内突变（IDENTITY_DRIFT）、尾帧衔接突变（SEAM_MISMATCH）与可选比脸桥接（FACE_MISMATCH）', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-id-vid-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const refImg = path.join(dir, 'ref.png');
  const steadyClip = path.join(dir, 's01.mp4');
  const morphClip = path.join(dir, 's02.mp4');

  // Create a warm striped portrait reference image + steady matching clip
  await runFfmpeg([
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xd9534f:s=180x320:d=0.1',
    '-vf', 'drawbox=x=0:y=0:w=90:h=320:color=0x2c3e50:t=fill', '-frames:v', '1', refImg
  ]);
  await runFfmpeg([
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xd9534f:s=180x320:r=24:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-vf', 'drawbox=x=0:y=0:w=90:h=320:color=0x2c3e50:t=fill',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', steadyClip
  ]);

  // Create a clip that starts blue-yellow (mismatching steadyClip tail) and morphs to bright green half-way
  const p1 = path.join(dir, 'm1.mp4');
  const p2 = path.join(dir, 'm2.mp4');
  await runFfmpeg([
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x1e64ff:s=180x320:r=24:d=1',
    '-vf', 'drawbox=x=90:y=0:w=90:h=320:color=0xffea00:t=fill',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', p1
  ]);
  await runFfmpeg([
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x00ff44:s=180x320:r=24:d=1',
    '-vf', 'drawbox=x=0:y=160:w=180:h=160:color=0xff00dd:t=fill',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', p2
  ]);
  const listFile = path.join(dir, 'concat.txt');
  fs.writeFileSync(listFile, `file '${p1}'\nfile '${p2}'\n`);
  await runFfmpeg(['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', morphClip]);

  const good = await measureIdentity({ file: steadyClip, duration: 2, refPath: refImg, bridge: null });
  assert.ok(good.identity.intraDrift < 0.15);
  assert.ok(good.identity.refDrift < 0.15);
  assert.equal(good.issues.length, 0);

  const bad = await measureIdentity({ file: morphClip, duration: 2, refPath: refImg, prevTakePath: steadyClip, prevDuration: 2, bridge: null });
  assert.ok(bad.issues.some(i => i.code === 'IDENTITY_DRIFT'), `expected IDENTITY_DRIFT, got ${JSON.stringify(bad)}`);
  assert.ok(bad.issues.some(i => i.code === 'SEAM_MISMATCH'), `expected SEAM_MISMATCH, got ${JSON.stringify(bad)}`);

  // Inject fake local face-check bridge script (cross-platform Node script via process.execPath)
  const fakeScript = path.join(dir, 'fake-face.mjs');
  fs.writeFileSync(fakeScript, 'process.stdout.write(JSON.stringify({ similarity: 0.31, faces: 1 }));\n');
  const bridged = await measureIdentity({
    file: steadyClip,
    duration: 2,
    refPath: refImg,
    bridge: { kind: 'python', bin: process.execPath, args: [fakeScript] }
  });
  assert.equal(bridged.identity.faceSim, 0.31);
  assert.ok(bridged.issues.some(i => i.code === 'FACE_MISMATCH'));
});

test('标准 MCP stdio：ob_inspect 自动带入定妆照联系表 + ob_frame(cast_sheet) 整集角色比脸总检图', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-cast-sheet-'));
  const epDir = path.join(dir, 'ep01');
  const takesDir = path.join(epDir, 'takes');
  fs.mkdirSync(takesDir, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const refHero = path.join(dir, 'hero.png');
  await runFfmpeg([
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x336699:s=180x320:d=0.1',
    '-frames:v', '1', refHero
  ]);
  const s01 = path.join(takesDir, 's01.mp4');
  const s02 = path.join(takesDir, 's02.mp4');
  for (const out of [s01, s02]) {
    await runFfmpeg([
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x336699:s=180x320:r=24:d=1.5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out
    ]);
  }

  const castPath = path.join(dir, 'cast.json');
  fs.writeFileSync(castPath, JSON.stringify({ 主角: { look: '蓝风衣', ref: 'hero.png' } }));
  const shotsPath = path.join(epDir, 'shots.json');
  fs.writeFileSync(shotsPath, JSON.stringify([
    { id: 's01', duration: 1.5, characters: ['主角'], visual: '街角' },
    { id: 's02', duration: 1.5, characters: ['主角'], firstFrameSource: 'previous_tail', visual: '转身' }
  ]));

  // Verify expandShotInputs auto-discovers parent cast.json and prevTake
  const expanded = expandShotInputs({ inputs: [{ shotsPath }], transcribe: 'false' });
  assert.equal(expanded.inputs.length, 2);
  assert.equal(expanded.inputs[0].ref, refHero);
  assert.equal(expanded.inputs[1].prevTake, s01);

  const sheetOut = path.join(epDir, 'wave_sheet.jpg');
  const qc = await inspectBatch({ ...expanded, contactSheetOut: sheetOut, framesPerClip: 2, tileWidth: 160, transcribe: 'false' });
  assert.ok(fs.existsSync(sheetOut));
  // With ref portrait prepended, width should be 3 columns (1 ref + 2 sampled frames) > 2 * 160
  const sheetInfo = await probeMedia(sheetOut);
  assert.ok(sheetInfo.video.width >= 480, `contact sheet should include ref column, got width=${sheetInfo.video.width}`);
  assert.equal(qc.items[0].identity.ref, 'hero.png');
  assert.ok(qc.items[1].identity.seamDrift != null);

  // Full MCP stdio call for ob_frame(mode="cast_sheet")
  const mcp = spawnMcp({ OB_USER_WIKI_DIR: path.join(dir, 'wiki') });
  t.after(() => mcp.child.kill());
  await mcp.request('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'id-test', version: '1.0' } });
  mcp.notify('notifications/initialized', {});

  const castSheetOut = path.join(epDir, 'cast_sheet.jpg');
  const res = await mcp.request('tools/call', {
    name: 'ob_frame',
    arguments: { mode: 'cast_sheet', src: shotsPath, out: castSheetOut, width: 160 }
  });
  assert.ok(!res.result.isError, JSON.stringify(res.result));
  assert.ok(fs.existsSync(castSheetOut));
  const sc = res.result.structuredContent;
  assert.equal(sc.mode, 'cast_sheet');
  assert.equal(sc.rows, 1);
  assert.equal(sc.cols, 3);
  assert.equal(sc.characters[0].name, '主角');
  assert.equal(sc.characters[0].shots.length, 2);

  // Direct module export parity
  const direct = await buildCastSheet({ src: epDir, out: path.join(epDir, 'cast_sheet2.jpg'), width: 160 });
  assert.equal(direct.characters[0].shots.length, 2);
});

test('联系表混合 RGB PNG 定妆照与 YUV420P MP4 抽帧时不因像素格式切换丢失行', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-sheet-pixfmt-'));
  const epDir = path.join(dir, 'ep01');
  const takesDir = path.join(epDir, 'takes');
  fs.mkdirSync(takesDir, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Generate RGB24 PNG ref portraits (encodes to yuvj444p in JPEG unless normalized)
  const refA = path.join(dir, 'ref_a.png');
  const refB = path.join(dir, 'ref_b.png');
  await runFfmpeg([
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xee3333:s=180x320:d=0.1',
    '-vf', 'format=rgb24', '-frames:v', '1', refA
  ]);
  await runFfmpeg([
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xeeaa22:s=180x320:d=0.1',
    '-vf', 'format=rgb24', '-frames:v', '1', refB
  ]);

  // Generate YUV420P MP4 takes in distinct colors so every cell is verifiable
  const s01 = path.join(takesDir, 's01.mp4');
  const s02 = path.join(takesDir, 's02.mp4');
  await runFfmpeg([
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x22cc44:s=180x320:r=24:d=1.2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', s01
  ]);
  await runFfmpeg([
    '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x3366ee:s=180x320:r=24:d=1.2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', s02
  ]);

  const castPath = path.join(dir, 'cast.json');
  fs.writeFileSync(castPath, JSON.stringify({
    甲: { look: '红衣', ref: 'ref_a.png' },
    乙: { look: '黄衣', ref: 'ref_b.png' }
  }));
  const shotsPath = path.join(epDir, 'shots.json');
  fs.writeFileSync(shotsPath, JSON.stringify([
    { id: 's01', duration: 1.2, characters: ['甲'], visual: '镜一' },
    { id: 's02', duration: 1.2, characters: ['乙'], visual: '镜二' }
  ]));

  // Helper to sample RGB pixel at normalized (fx, fy) in a contact sheet
  const sampleCellRgb = async (imgPath, cols, rows, col, row) => {
    const info = await probeMedia(imgPath);
    const w = info.video.width;
    const h = info.video.height;
    const cx = Math.floor(((col + 0.5) / cols) * w);
    const cy = Math.floor(((row + 0.5) / rows) * h);
    const { stdout: raw } = await runFfmpeg([
      '-nostdin', '-v', 'error', '-i', imgPath,
      '-vf', `format=rgb24,crop=1:1:${cx}:${cy}`,
      '-f', 'rawvideo', '-frames:v', '1', 'pipe:1'
    ]);
    return [raw[0], raw[1], raw[2]];
  };

  // 1) ob_inspect multi-row contactSheet with mixed PNG ref + MP4 frames
  const expanded = expandShotInputs({ inputs: [{ shotsPath }], transcribe: 'false' });
  const waveSheet = path.join(epDir, 'wave_mixed.jpg');
  await inspectBatch({ ...expanded, contactSheetOut: waveSheet, framesPerClip: 2, tileWidth: 120, transcribe: 'false' });
  const r0c0 = await sampleCellRgb(waveSheet, 3, 2, 0, 0); // refA (red)
  const r0c1 = await sampleCellRgb(waveSheet, 3, 2, 1, 0); // s01 (green)
  const r1c0 = await sampleCellRgb(waveSheet, 3, 2, 0, 1); // refB (amber)
  const r1c1 = await sampleCellRgb(waveSheet, 3, 2, 1, 1); // s02 (blue)
  assert.ok(r0c0[0] > 160 && r0c0[1] < 90, `row 0 ref cell should be red, got rgb=${r0c0}`);
  assert.ok(r0c1[1] > 150 && r0c1[0] < 90, `row 0 frame cell should be green, got rgb=${r0c1}`);
  assert.ok(r1c0[0] > 160 && r1c0[1] > 110 && r1c0[2] < 90, `row 1 ref cell should be amber, got rgb=${r1c0}`);
  assert.ok(r1c1[2] > 160 && r1c1[0] < 90, `row 1 frame cell should be blue, got rgb=${r1c1}`);

  // 2) ob_frame(mode="cast_sheet") multi-character sheet with mixed PNG ref + MP4 frames
  const castSheet = path.join(epDir, 'cast_mixed.jpg');
  await buildCastSheet({ src: shotsPath, out: castSheet, width: 120 });
  const c00 = await sampleCellRgb(castSheet, 2, 2, 0, 0); // refA (red)
  const c01 = await sampleCellRgb(castSheet, 2, 2, 1, 0); // s01 (green)
  const c10 = await sampleCellRgb(castSheet, 2, 2, 0, 1); // refB (amber)
  const c11 = await sampleCellRgb(castSheet, 2, 2, 1, 1); // s02 (blue)
  assert.ok(c00[0] > 160 && c00[1] < 90, `cast_sheet row 0 ref should be red, got rgb=${c00}`);
  assert.ok(c01[1] > 150 && c01[0] < 90, `cast_sheet row 0 shot should be green, got rgb=${c01}`);
  assert.ok(c10[0] > 160 && c10[1] > 110 && c10[2] < 90, `cast_sheet row 1 ref should be amber, got rgb=${c10}`);
  assert.ok(c11[2] > 160 && c11[0] < 90, `cast_sheet row 1 shot should be blue, got rgb=${c11}`);
});
