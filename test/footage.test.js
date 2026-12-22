import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runFfmpeg } from '../src/ffmpeg.js';
import { bestLag } from '../src/footage.js';
import { callTool } from '../src/mcp-server.js';

const enc = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];

test('bestLag：互相关找到包络的平移量', () => {
  const A = Array.from({ length: 600 }, (_, i) => ((i * 7919) % 97 === 0 || i % 53 === 0 ? 1 : 0));
  const B = A.slice(37); // B starts 37 frames after A
  const { lag, z } = bestLag(A, B);
  assert.ok(Math.abs(lag - 37) < 0.5, `lag ${lag}`);
  assert.ok(z > 8);
});

test('ob_frame scenes / similar：找镜头切换点，按画面在文件夹里找相似镜头', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 素材 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lib = path.join(dir, 'library');
  fs.mkdirSync(lib);
  // shots.mp4: red 0–1.5, colour bars 1.5–3.5, blue 3.5–5
  await runFfmpeg(['-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=red:size=320x180:rate=24:duration=1.5',
    '-f', 'lavfi', '-i', 'smptebars=size=320x180:rate=24:duration=2',
    '-f', 'lavfi', '-i', 'color=c=blue:size=320x180:rate=24:duration=1.5',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]', '-map', '[v]', ...enc, path.join(lib, 'shots.mp4')]);
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=4', ...enc, path.join(lib, 'other.mp4')]);
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'smptebars=size=640x360', '-frames:v', '1', path.join(dir, 'ref.png')]);

  const scenes = await callTool('ob_frame', { mode: 'scenes', src: path.join(lib, 'shots.mp4'), out: path.join(dir, 'shots.png') });
  assert.equal(scenes.cutCount, 2, JSON.stringify(scenes.cuts));
  assert.ok(Math.abs(scenes.cuts[0] - 1.5) < 0.05 && Math.abs(scenes.cuts[1] - 3.5) < 0.05, JSON.stringify(scenes.cuts));
  assert.deepEqual(scenes.scenes.map(s => s.n), [1, 2, 3]);
  assert.ok(fs.existsSync(scenes.sheetPath));
  const again = await callTool('ob_frame', { mode: 'scenes', src: path.join(lib, 'shots.mp4') });
  assert.deepEqual(again.cuts, scenes.cuts, 'cached result');

  const sim = await callTool('ob_frame', { mode: 'similar', src: path.join(dir, 'ref.png'), compareSrc: lib });
  assert.equal(sim.searched, 2);
  const best = sim.matches[0];
  assert.equal(path.basename(best.src), 'shots.mp4');
  assert.ok(best.at >= 1.5 && best.at <= 3.5, `best match at ${best.at}`);
  assert.ok(best.score > 0.9);
  assert.ok(!sim.matches.some(m => path.basename(m.src) === 'other.mp4' && m.score > best.score));
});

test('ob_frame sync：按声音算出另两路录音相对参考的起始偏移', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-sync-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clicks = [0.7, 1.93, 2.4, 3.85, 4.1, 5.6, 6.02, 7.3, 8.75, 9.1, 10.4, 11.66];
  const expr = `'(${clicks.map(c => `between(t,${c},${(c + 0.06).toFixed(2)})`).join('+')})*sin(2*PI*900*t)*0.6'`;
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', `aevalsrc=${expr}:s=48000:d=13`, path.join(dir, 'ref.wav')]);
  // camB.mp4 started 1.37 s before the reference (audio delayed), duller mic plus room noise, with picture.
  await runFfmpeg(['-y', '-v', 'error', '-i', path.join(dir, 'ref.wav'), '-f', 'lavfi', '-i', 'anoisesrc=a=0.02:d=15',
    '-f', 'lavfi', '-i', 'color=c=gray:size=160x90:rate=24:duration=14',
    '-filter_complex', '[0:a]adelay=1370|1370,lowpass=f=2500,volume=0.5[d];[d][1:a]amix=inputs=2:duration=first:normalize=0[a]',
    '-map', '2:v', '-map', '[a]', ...enc, '-c:a', 'aac', '-shortest', path.join(dir, 'camB.mp4')]);
  // late.wav started 2.5 s after the reference.
  await runFfmpeg(['-y', '-v', 'error', '-ss', '2.5', '-i', path.join(dir, 'ref.wav'), path.join(dir, 'late.wav')]);

  const res = await callTool('ob_frame', { mode: 'sync', src: path.join(dir, 'ref.wav'), compareSrc: dir });
  const by = Object.fromEntries(res.results.map(r => [path.basename(r.src), r]));
  assert.ok(by['camB.mp4'].ok, JSON.stringify(by['camB.mp4']));
  assert.ok(Math.abs(by['camB.mp4'].offset + 1.37) < 0.02, `camB offset ${by['camB.mp4'].offset}`);
  assert.ok(by['late.wav'].ok);
  assert.ok(Math.abs(by['late.wav'].offset - 2.5) < 0.02, `late offset ${by['late.wav'].offset}`);
  assert.ok(!('ref.wav' in by), 'the reference itself is skipped');
});
