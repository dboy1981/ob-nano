import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runFfmpeg } from '../src/ffmpeg.js';
import { callTool } from '../src/mcp-server.js';

async function makeClip(file, duration) {
  await runFfmpeg([
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `testsrc2=size=160x284:rate=24:duration=${duration}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${duration}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2',
    file
  ]);
}

const edit = args => callTool('ob_render', args);

async function rejects(promise, code, pattern) {
  await assert.rejects(promise, err => {
    assert.equal(err.code, code);
    if (pattern) assert.match(err.message, pattern);
    return true;
  });
}

test('ob_render ops：时间线编辑、并发保护、锁定、整组回滚、撤销/重做与渲染时长一致', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 编辑 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await makeClip(path.join(dir, 'a.mp4'), 4);
  await makeClip(path.join(dir, 'b 镜头.mp4'), 6);

  const tlPath = path.join(dir, 'timeline.json');
  const original = JSON.stringify({
    output: { path: 'cut.mp4', aspect: '9:16', resolution: '720p', fps: 24 },
    clips: [
      { id: 'open', src: 'a.mp4', trim: [0, 3], dialogue: '开场' },
      { id: 'mid', src: 'b 镜头.mp4', trim: [1, 5], overlays: [{ src: 'a.mp4', start: 0.5, end: 3.5 }] },
      { id: 'end', src: 'a.mp4', trim: [1, 3], transitionIn: { type: 'dissolve', duration: 0.5 } }
    ],
    sfx: [{ src: 'a.mp4', at: 4 }, { src: 'a.mp4', at: 7 }]
  }, null, 2) + '\n';
  fs.writeFileSync(tlPath, original);

  // Read: 3 + 4 + 2 - 0.5 dissolve = 8.5s
  const r0 = await edit({ timelinePath: tlPath, ops: [] });
  assert.equal(r0.duration, 8.5);
  assert.deepEqual(r0.clips.map(c => [c.n, c.start, c.end]), [[1, 0, 3], [2, 3, 7], [3, 6.5, 8.5]]);
  assert.equal(r0.canUndo, false);
  assert.equal(fs.readFileSync(tlPath, 'utf8'), original, 'reading must not touch the file');

  // Cut 4–5s out of the middle of clip 2: it becomes two clips, overlay and sfx follow.
  const r1 = await edit({ timelinePath: tlPath, expect: r0.rev, ops: [{ op: 'cut', start: 4, end: 5 }] });
  assert.equal(r1.changed, true);
  assert.equal(r1.duration, 7.5);
  assert.equal(r1.clipCount, 4);
  const tl1 = JSON.parse(fs.readFileSync(tlPath, 'utf8'));
  assert.deepEqual(tl1.clips[1].trim, [1, 2]);
  assert.deepEqual(tl1.clips[2].trim, [3, 5]);
  assert.deepEqual(tl1.clips[1].overlays, [{ src: 'a.mp4', start: 0.5, end: 1 }]);
  assert.deepEqual(tl1.clips[2].overlays, [{ src: 'a.mp4', start: 0, end: 1.5 }]);
  assert.deepEqual(tl1.sfx.map(s => s.at), [6], 'sfx inside the cut is dropped, later ones shift');
  assert.equal(r1.canUndo, true);

  // The renderer agrees with the editor about the new length.
  const dry = await callTool('ob_render', { timelinePath: tlPath, dryRun: true });
  assert.equal(dry.estimatedDuration, r1.duration);

  // Stale revision is refused and nothing is written.
  await rejects(edit({ timelinePath: tlPath, expect: r0.rev, ops: [{ op: 'remove', clip: 1 }] }), 'CONFLICT');

  // A failing op rolls back the whole batch.
  const before = fs.readFileSync(tlPath, 'utf8');
  await rejects(edit({ timelinePath: tlPath, ops: [{ op: 'set', clip: 1, locked: true }, { op: 'cut', start: 0, end: 1 }] }), 'CONFLICT', /第 2 条操作.*整组未保存/);
  assert.equal(fs.readFileSync(tlPath, 'utf8'), before);

  // Locking works across calls; unlocking is the only allowed set on a locked clip.
  await edit({ timelinePath: tlPath, ops: [{ op: 'set', clip: 1, locked: true }] });
  await rejects(edit({ timelinePath: tlPath, ops: [{ op: 'remove', clip: 1 }] }), 'CONFLICT', /锁定/);
  await rejects(edit({ timelinePath: tlPath, ops: [{ op: 'set', clip: 1, speed: 2 }] }), 'CONFLICT', /锁定/);
  const retimed = await edit({ timelinePath: tlPath, ops: [{ op: 'retime', factor: 2 }] });
  assert.equal(retimed.clips[0].speed, undefined, 'locked clip keeps its speed');
  assert.equal(retimed.clips[1].speed, 2);

  // Splitting inside a dissolve overlap is refused; slip is clamped to the source.
  const dissolveAt = retimed.clips.at(-1).start + 0.1;
  await rejects(edit({ timelinePath: tlPath, ops: [{ op: 'split', at: dissolveAt }] }), 'CONFLICT', /叠化/);
  const slipped = await edit({ timelinePath: tlPath, ops: [{ op: 'set', clip: 1, locked: false }, { op: 'slip', clip: 1, delta: 10 }] });
  assert.match(slipped.warnings.join(), /边界/);
  assert.deepEqual(slipped.clips[0].trim, [1, 4]);

  // Undo walks back through every saved version to the exact original bytes.
  let cur = slipped;
  while (cur.canUndo) cur = await edit({ timelinePath: tlPath, ops: [{ op: 'undo' }] });
  assert.equal(fs.readFileSync(tlPath, 'utf8'), original);
  assert.equal(cur.rev, r0.rev);
  await rejects(edit({ timelinePath: tlPath, ops: [{ op: 'undo' }] }), 'CONFLICT');

  // Redo moves forward; a new edit after undo discards the redo branch.
  const redo = await edit({ timelinePath: tlPath, ops: [{ op: 'redo' }] });
  assert.equal(redo.rev, r1.rev);
  const branch = await edit({ timelinePath: tlPath, ops: [{ op: 'move', clip: 3, to: 1 }, { op: 'copy', clip: 1 }] });
  assert.equal(branch.canRedo, false);
  assert.deepEqual(branch.clips.slice(0, 2).map(c => c.id), ['midb', 'midb-copy']);
  await rejects(edit({ timelinePath: tlPath, ops: [{ op: 'redo' }] }), 'CONFLICT');

  // Bulk and project-level changes.
  const bulk = await edit({ timelinePath: tlPath, ops: [
    { op: 'set_all', src: 'a.mp4', transitionIn: { type: 'fadeblack', duration: 0.3 } },
    { op: 'insert', clip: { src: 'b 镜头.mp4', trim: [0, 1] }, to: 1 },
    { op: 'settings', look: { preset: 'warm' }, output: { fps: 30 } }
  ] });
  const tl2 = JSON.parse(fs.readFileSync(tlPath, 'utf8'));
  assert.equal(bulk.clips[0].src, 'b 镜头.mp4');
  assert.ok(tl2.clips.filter(c => c.src === 'a.mp4').every(c => c.transitionIn?.type === 'fadeblack'));
  assert.deepEqual(tl2.output, { path: 'cut.mp4', aspect: '9:16', resolution: '720p', fps: 30 });
  assert.deepEqual(tl2.look, { preset: 'warm' });

  // Bad input is a clean INVALID with nothing written.
  const keep = fs.readFileSync(tlPath, 'utf8');
  await rejects(edit({ timelinePath: tlPath, ops: [{ op: 'explode' }] }), 'INVALID', /未知操作/);
  await rejects(edit({ timelinePath: tlPath, ops: [{ op: 'set', clip: 99, speed: 1 }] }), 'INVALID', /超出范围/);
  await rejects(edit({ timelinePath: tlPath, ops: [{ op: 'set', clip: 1, src: 'missing.mp4' }] }), 'NOT_FOUND');
  assert.equal(fs.readFileSync(tlPath, 'utf8'), keep);

  // History lives only in the disposable cache.
  const hist = fs.readdirSync(path.join(dir, '.ob-cache', 'history'));
  assert.equal(hist.length, 1);
});

test('ob_render ops：内联时间线只返回结果，不写盘、不留缓存', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano inline '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await makeClip(path.join(dir, 'a.mp4'), 3);
  const src = path.join(dir, 'a.mp4');
  const res = await edit({
    timeline: { output: { path: path.join(dir, 'o.mp4') }, clips: [{ src }, { src }] },
    ops: [{ op: 'split', at: 1.5 }]
  });
  assert.equal(res.clipCount, 3);
  assert.deepEqual(res.timeline.clips.map(c => c.trim), [[0, 1.5], [1.5, 3], undefined]);
  await rejects(edit({ timeline: res.timeline, ops: [{ op: 'undo' }] }), 'INVALID', /timelinePath/);
  assert.deepEqual(fs.readdirSync(dir), ['a.mp4']);
});
