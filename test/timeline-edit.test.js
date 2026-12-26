import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runFfmpeg } from '../src/ffmpeg.js';
import { callTool } from '../src/mcp-server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');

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

test('ob_render ops：remove / insert / move / copy / set / set_all / retime 同步音效与文字层并提醒受影响项（含标准 MCP stdio 与 Skill 资源）', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 层同步 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await makeClip(path.join(dir, 'a.mp4'), 6);
  await makeClip(path.join(dir, 'b.mp4'), 6);

  const tlPath = path.join(dir, 'timeline.json');
  const writeTl = obj => fs.writeFileSync(tlPath, JSON.stringify(obj, null, 2) + '\n');
  const readTl = () => JSON.parse(fs.readFileSync(tlPath, 'utf8'));

  // Base layout: clip 1 [0, 3], clip 2 [3, 7] (trim [1, 5]), clip 3 [7, 9]
  const base = () => ({
    output: { path: 'out.mp4' },
    clips: [
      { id: 'c1', src: 'a.mp4', trim: [0, 3] },
      { id: 'c2', src: 'b.mp4', trim: [1, 5] },
      { id: 'c3', src: 'a.mp4', trim: [1, 3] }
    ],
    sfx: [
      { src: 'sfx/open.wav', at: 1 },
      { src: 'sfx/hit.wav', at: 4.5 },
      { src: 'sfx/cut3.wav', at: 7 },
      { src: 'sfx/end.wav', at: 8 }
    ],
    texts: [
      { text: '开场', start: 0.5, end: 2.5 },
      { text: '全中段', start: 3, end: 7 },
      { text: '跨前', start: 2, end: 5 },
      { text: '跨后', start: 5, end: 8.5 },
      { text: '尾段', start: 7.2, end: 8.8 },
      { text: '全程角标', start: 0, end: 60, style: 'tag' }
    ]
  });

  // 1) remove clip 2: drops clip-2 sfx/text, trims spanning texts, shifts clip 3, emits clear warnings.
  writeTl(base());
  const removed = await edit({ timelinePath: tlPath, ops: [{ op: 'remove', clip: 2 }] });
  const tlRemoved = readTl();
  assert.deepEqual(tlRemoved.sfx.map(s => [s.src, s.at]), [
    ['sfx/open.wav', 1],
    ['sfx/cut3.wav', 3],
    ['sfx/end.wav', 4]
  ]);
  assert.deepEqual(tlRemoved.texts.map(x => [x.text, x.start, x.end]), [
    ['开场', 0.5, 2.5],
    ['跨前', 2, 3],
    ['跨后', 3, 4.5],
    ['尾段', 3.2, 4.8],
    ['全程角标', 0, 60]
  ]);
  assert.ok(removed.warnings.some(w => /第 2 段（c2）已删除.*hit\.wav @ 4\.5s/.test(w)), removed.warnings.join('\n'));
  assert.ok(removed.warnings.some(w => /第 2 段（c2）已删除.*全中段/.test(w)), removed.warnings.join('\n'));
  assert.ok(removed.warnings.some(w => /跨段文字已截短.*跨前.*跨后/.test(w)), removed.warnings.join('\n'));

  // Undo brings everything back verbatim.
  await edit({ timelinePath: tlPath, ops: [{ op: 'undo' }] });
  assert.deepEqual(readTl().sfx, base().sfx);
  assert.deepEqual(readTl().texts, base().texts);

  // 2) insert at start & copy clip 1: later clips shift, implicit-end text stays clean, full-video tag stays 60.
  writeTl({
    ...base(),
    texts: [
      { text: '无end标题', start: 3.5 },
      { text: '全中段', start: 3, end: 7 },
      { text: '全程角标', start: 0, end: 60, style: 'tag' }
    ]
  });
  await edit({ timelinePath: tlPath, ops: [{ op: 'insert', clip: { id: 'pre', src: 'a.mp4', trim: [0, 2] }, to: 1 }] });
  let tl = readTl();
  assert.deepEqual(tl.sfx.map(s => s.at), [3, 6.5, 9, 10]);
  assert.equal(tl.texts[0].start, 5.5);
  assert.equal(tl.texts[0].end, undefined, 'implicit end stays omitted when duration does not change');
  assert.deepEqual([tl.texts[1].start, tl.texts[1].end], [5, 9]);
  assert.deepEqual([tl.texts[2].start, tl.texts[2].end], [2, 60]);

  await edit({ timelinePath: tlPath, ops: [{ op: 'copy', clip: 2 }] }); // copies c1 (3s) after index 1 -> c2/c3 shift +3s
  tl = readTl();
  assert.deepEqual(tl.sfx.map(s => s.at), [3, 9.5, 12, 13]);
  assert.deepEqual([tl.texts[1].start, tl.texts[1].end], [8, 12]);

  // 3) move clip 2 to position 1: clip-2 sfx and boundary-ending full-clip text travel intact; reordered cross-clip text warns.
  writeTl({
    ...base(),
    texts: [
      { text: '全中段', start: 3, end: 7 },
      { text: '跨1到2', start: 2, end: 5 }
    ]
  });
  const moved = await edit({ timelinePath: tlPath, ops: [{ op: 'move', clip: 2, to: 1 }] });
  tl = readTl();
  // New order: c2 [0, 4], c1 [4, 7], c3 [7, 9]
  assert.deepEqual(tl.sfx.map(s => [s.src, s.at]), [
    ['sfx/open.wav', 5],
    ['sfx/hit.wav', 1.5],
    ['sfx/cut3.wav', 7],
    ['sfx/end.wav', 8]
  ]);
  assert.deepEqual([tl.texts[0].start, tl.texts[0].end], [0, 4], 'boundary-ending clip text moves cleanly with c2');
  assert.deepEqual([tl.texts[1].start, tl.texts[1].end], [6, 9], 'reordered spanning text keeps duration clamped to timeline');
  assert.ok(moved.warnings.some(w => /跨片段文字.*跨1到2/.test(w)), moved.warnings.join('\n'));

  // 4) set speed, transitionIn dissolve, head/tail trim, and src swap.
  writeTl({
    output: { path: 'out.mp4' },
    clips: [
      { id: 'c1', src: 'a.mp4', trim: [0, 3] },
      { id: 'c2', src: 'b.mp4', trim: [1, 5] },
      { id: 'c3', src: 'a.mp4', trim: [1, 3] }
    ],
    sfx: [
      { src: 'sfx/entry.wav', at: 3 },
      { src: 'sfx/early.wav', at: 3.5 },
      { src: 'sfx/mid.wav', at: 5 },
      { src: 'sfx/late.wav', at: 6.5 },
      { src: 'sfx/c3.wav', at: 8 }
    ],
    texts: [
      { text: '尾字', start: 5.5, end: 6.5 },
      { text: '跨裁', start: 4, end: 6 }
    ]
  });
  // Speed up c2 to 2x: c2 becomes [3, 5], c3 becomes [5, 7].
  await edit({ timelinePath: tlPath, ops: [{ op: 'set', clip: 2, speed: 2 }] });
  tl = readTl();
  assert.deepEqual(tl.sfx.map(s => s.at), [3, 3.25, 4, 4.75, 6]);
  assert.deepEqual(tl.texts.map(x => [x.start, x.end]), [[4.25, 4.75], [3.5, 4.5]]);

  // Add dissolve 0.5s onto c2: c2 shifts to [2.5, 4.5], c3 shifts to [4.5, 6.5].
  await edit({ timelinePath: tlPath, ops: [{ op: 'set', clip: 2, transitionIn: { type: 'dissolve', duration: 0.5 } }] });
  tl = readTl();
  assert.deepEqual(tl.sfx.map(s => s.at), [2.5, 2.75, 3.5, 4.25, 5.5]);

  // Trim c2 from [1, 5] to [2, 3.5]: dur is 0.75s so dissolve caps at 0.3s (c2 starts at 2.7s, c3 at 3.45s).
  // entry stays on cut (2.7), early (src 1.5) & late (src 4.5) drop with warning, mid (src 3 -> +0.5s) -> 3.2.
  const trimmed = await edit({ timelinePath: tlPath, ops: [{ op: 'set', clip: 2, start: 2, end: 3.5 }] });
  tl = readTl();
  assert.equal(trimmed.clips[1].start, 2.7);
  assert.deepEqual(tl.sfx.map(s => [s.src, s.at]), [
    ['sfx/entry.wav', 2.7],
    ['sfx/mid.wav', 3.2],
    ['sfx/c3.wav', 4.45]
  ]);
  assert.deepEqual(tl.texts.map(x => [x.text, x.start, x.end]), [['跨裁', 2.7, 3.45]]);
  assert.ok(trimmed.warnings.some(w => /裁剪后.*音效.*early\.wav.*late\.wav/.test(w)), trimmed.warnings.join('\n'));
  assert.ok(trimmed.warnings.some(w => /裁剪后.*文字.*尾字/.test(w)), trimmed.warnings.join('\n'));
  assert.ok(trimmed.warnings.some(w => /裁剪后.*文字已截短.*跨裁/.test(w)), trimmed.warnings.join('\n'));

  // Swapping src on c2 warns to verify positions.
  const swapped = await edit({ timelinePath: tlPath, ops: [{ op: 'set', clip: 2, src: 'a.mp4' }] });
  assert.ok(swapped.warnings.some(w => /更换素材/.test(w)), swapped.warnings.join('\n'));

  // Speed ramp on clip 2 maps sfx and texts to the exact same source frame.
  writeTl({
    output: { path: 'out.mp4' },
    clips: [
      { id: 'c1', src: 'a.mp4', trim: [0, 2] },
      { id: 'c2', src: 'b.mp4', trim: [0, 4] },
      { id: 'c3', src: 'a.mp4', trim: [0, 2] }
    ],
    sfx: [{ src: 'sfx/mid.wav', at: 4 }, { src: 'sfx/c3.wav', at: 7 }],
    texts: [{ text: '变速字', start: 3, end: 5 }]
  });
  const ramped = await edit({ timelinePath: tlPath, ops: [{ op: 'set', clip: 2, ramp: [[0, 1], [4, 3]] }] });
  tl = readTl();
  // Source s=2 under linear ramp v(s)=1+0.5s: out(2) = ln(2)/0.5 ≈ 1.386s -> 2 + 1.386 = 3.386s; total c2 dur = ln(3)/0.5 ≈ 2.197s.
  assert.ok(Math.abs(tl.sfx[0].at - (2 + Math.log(2) / 0.5)) < 0.002, JSON.stringify(tl.sfx));
  assert.ok(Math.abs(tl.sfx[1].at - (ramped.clips[2].start + 1)) < 0.002, JSON.stringify(tl.sfx));
  assert.ok(Math.abs(tl.texts[0].start - (2 + Math.log(1.5) / 0.5)) < 0.002, JSON.stringify(tl.texts));
  assert.ok(Math.abs(tl.texts[0].end - (2 + Math.log(2.5) / 0.5)) < 0.002, JSON.stringify(tl.texts));

  // 5) retime & set_all respect locked clips and scale unlocked clips.
  writeTl({
    output: { path: 'out.mp4' },
    clips: [
      { id: 'c1', src: 'a.mp4', trim: [0, 3], locked: true },
      { id: 'c2', src: 'b.mp4', trim: [1, 5] },
      { id: 'c3', src: 'a.mp4', trim: [1, 3] }
    ],
    sfx: [{ src: 'sfx/a.wav', at: 1 }, { src: 'sfx/b.wav', at: 5 }, { src: 'sfx/c.wav', at: 8 }],
    texts: [{ text: '中段', start: 4, end: 6 }]
  });
  await edit({ timelinePath: tlPath, ops: [{ op: 'retime', factor: 2 }] });
  tl = readTl();
  assert.deepEqual(tl.sfx.map(s => s.at), [1, 4, 5.5]);
  assert.deepEqual(tl.texts.map(x => [x.start, x.end]), [[3.5, 4.5]]);

  await edit({ timelinePath: tlPath, ops: [{ op: 'set_all', speed: 1 }] });
  tl = readTl();
  assert.deepEqual(tl.sfx.map(s => s.at), [1, 5, 8]);
  assert.deepEqual(tl.texts.map(x => [x.start, x.end]), [[4, 6]]);

  // 6) Standard MCP stdio path: ob_render edit sync + ob-nano-playbooks resource includes Recipe 12.
  writeTl(base());
  const req = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ob_render', arguments: { timelinePath: tlPath, ops: [{ op: 'remove', clip: 2 }] } } },
    { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'ob-nano://skills/ob-nano-playbooks' } }
  ].map(m => JSON.stringify(m)).join('\n') + '\n';
  const replies = execFileSync(process.execPath, ['--no-warnings', BIN, 'mcp'], {
    cwd: ROOT, input: req, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024
  }).trim().split(/\r?\n/).map(l => JSON.parse(l));
  const editRes = replies.find(r => r.id === 2).result.structuredContent;
  assert.ok(editRes.warnings.some(w => /hit\.wav @ 4\.5s/.test(w)));
  assert.deepEqual(readTl().sfx.map(s => s.at), [1, 3, 4]);
  const playbook = replies.find(r => r.id === 3).result.contents[0].text;
  assert.match(playbook, /## 12\. Picture-synced sound effects \(按画面配音效\)/);
  assert.match(playbook, /40%–50%/);
});
