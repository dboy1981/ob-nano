// Tests for pure 3-way timeline fragment merge, ob_render merge op, content-addressed digests, and relocatable handoffs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { contentDigest } from '../src/cache.js';
import { runFfmpeg } from '../src/ffmpeg.js';
import { mergeTimelineFragments } from '../src/timeline-merge.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');

function rpcCall(dir, name, args, { failed = false } = {}) {
  const env = { ...process.env, OB_ROOTS: dir, OB_USER_WIKI_DIR: path.join(dir, '.wiki-test'), OB_AUTO_LOG: '0', OB_AUTO_BUDGET: '0' };
  const req = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } };
  const res = spawnSync(process.execPath, ['--no-warnings', BIN, 'mcp'], {
    cwd: dir,
    env,
    input: JSON.stringify(req) + '\n',
    encoding: 'utf8',
    timeout: 120_000
  });
  const line = res.stdout.trim().split(/\r?\n/).at(-1);
  const { result } = JSON.parse(line);
  assert.equal(Boolean(result.isError), failed, result.content[0].text.slice(0, 600));
  return JSON.parse(result.content[0].text);
}

test('timeline-merge: 并行修改不同镜头或同镜头不同字段无冲突合并，同字段冲突默认拒绝', () => {
  const base = {
    output: { path: 'final.mp4', aspect: '9:16' },
    clips: [
      { id: 's1', src: 'takes/s1_v1.mp4', trim: [0, 3], dialogue: '开场' },
      { id: 's2', src: 'takes/s2_v1.mp4', trim: [0, 2], dialogue: '转折' }
    ],
    sfx: [{ src: 'sfx/hit.wav', at: 1.0 }]
  };

  // Disjoint clips + disjoint fields on s1 + identical edit + new clip with afterId + sfx dedup
  const clean = mergeTimelineFragments(base, [
    {
      label: 'worker-a',
      clips: [
        { id: 's1', src: 'takes/s1_v2.mp4', trim: [0.2, 2.8] },
        { id: 's1b', afterId: 's1', src: 'takes/s1b.mp4', trim: [0, 1.5] }
      ],
      sfx: [{ src: 'sfx/hit.wav', at: 1.0 }, { src: 'sfx/whoosh.wav', at: 2.5 }]
    },
    {
      label: 'worker-b',
      clips: [
        { id: 's1', trim: [0.2, 2.8], note: '已复检' },
        { id: 's2', src: 'takes/s2_v2.mp4' }
      ],
      output: { resolution: '1080p' }
    }
  ]);
  assert.equal(clean.ok, true, JSON.stringify(clean.conflicts));
  assert.deepEqual(clean.timeline.clips.map(c => c.id), ['s1', 's1b', 's2']);
  assert.equal(clean.timeline.clips[0].src, 'takes/s1_v2.mp4');
  assert.deepEqual(clean.timeline.clips[0].trim, [0.2, 2.8]);
  assert.equal(clean.timeline.clips[0].note, '已复检');
  assert.equal(clean.timeline.clips[2].src, 'takes/s2_v2.mp4');
  assert.equal(clean.timeline.output.resolution, '1080p');
  assert.equal(clean.timeline.sfx.length, 2);
  assert.deepEqual(clean.summary.addedClips, ['s1b']);

  // Conflicting edits on the same clip field
  const conflicting = mergeTimelineFragments(base, [
    { label: 'w1', clips: [{ id: 's1', src: 'takes/a.mp4' }] },
    { label: 'w2', clips: [{ id: 's1', src: 'takes/b.mp4' }] }
  ]);
  assert.equal(conflicting.ok, false);
  assert.equal(conflicting.timeline, null);
  assert.equal(conflicting.conflicts.length, 1);
  assert.equal(conflicting.conflicts[0].reason, 'FIELD_CONFLICT');
  assert.equal(conflicting.conflicts[0].field, 'src');

  // strategy: "last" resolves conflict deterministically with warning
  const lastWins = mergeTimelineFragments(base, [
    { label: 'w1', clips: [{ id: 's1', src: 'takes/a.mp4' }] },
    { label: 'w2', clips: [{ id: 's1', src: 'takes/b.mp4' }] }
  ], { strategy: 'last' });
  assert.equal(lastWins.ok, true);
  assert.equal(lastWins.timeline.clips[0].src, 'takes/b.mp4');
  assert.equal(lastWins.warnings.length, 1);

  // Delete vs modify conflict
  const delMod = mergeTimelineFragments(base, [
    { label: 'w1', removedIds: ['s2'] },
    { label: 'w2', clips: [{ id: 's2', note: '保留' }] }
  ]);
  assert.equal(delMod.ok, false);
  assert.equal(delMod.conflicts[0].reason, 'DELETE_MODIFY_CONFLICT');
});

test('标准 MCP stdio: ob_render merge 自动重算子目录相对路径、拦截冲突并支持撤销', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 合并 #1 '"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  fs.mkdirSync(path.join(dir, 'takes'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'waves'), { recursive: true });

  const makeClip = (name, color) => runFfmpeg([
    '-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=160x90:r=24:d=2`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(dir, 'takes', name)
  ]);
  await Promise.all([
    makeClip('s1.mp4', 'red'),
    makeClip('s2.mp4', 'blue'),
    makeClip('s1_new.mp4', 'green'),
    makeClip('s2_new.mp4', 'yellow')
  ]);

  const tlPath = path.join(dir, 'timeline.json');
  fs.writeFileSync(tlPath, JSON.stringify({
    output: { path: 'final.mp4', aspect: '16:9', resolution: '540p' },
    clips: [
      { id: 's1', src: 'takes/s1.mp4' },
      { id: 's2', src: 'takes/s2.mp4' }
    ]
  }, null, 2));

  // Fragments live inside waves/ and reference ../takes/...
  fs.writeFileSync(path.join(dir, 'waves', 'w1.json'), JSON.stringify({
    clips: [{ id: 's1', src: '../takes/s1_new.mp4', trim: [0.1, 1.5] }]
  }));
  fs.writeFileSync(path.join(dir, 'waves', 'w2.json'), JSON.stringify({
    clips: [{ id: 's2', src: '../takes/s2_new.mp4', note: 'wave2' }]
  }));
  fs.writeFileSync(path.join(dir, 'waves', 'w3-conflict.json'), JSON.stringify({
    clips: [{ id: 's1', src: '../takes/s2_new.mp4' }]
  }));

  const initial = rpcCall(dir, 'ob_render', { timelinePath: 'timeline.json', ops: [] });
  // Conflicting merge fails atomically without modifying timeline.json
  const conflictRes = rpcCall(dir, 'ob_render', {
    timelinePath: 'timeline.json',
    expect: initial.rev,
    ops: [{ op: 'merge', fragments: ['waves/w1.json', 'waves/w3-conflict.json'] }]
  }, { failed: true });
  assert.equal(conflictRes.error.code, 'CONFLICT');
  assert.equal(rpcCall(dir, 'ob_render', { timelinePath: 'timeline.json', ops: [] }).rev, initial.rev);

  // Clean parallel merge rebases ../takes/... -> takes/... and commits atomically
  const merged = rpcCall(dir, 'ob_render', {
    timelinePath: 'timeline.json',
    expect: initial.rev,
    ops: [{ op: 'merge', fragments: ['waves/w1.json', 'waves/w2.json'] }]
  });
  assert.equal(merged.changed, true);
  assert.deepEqual(merged.merged.updatedClips.sort(), ['s1', 's2']);
  const saved = JSON.parse(fs.readFileSync(tlPath, 'utf8'));
  assert.equal(saved.clips[0].src, 'takes/s1_new.mp4');
  assert.equal(saved.clips[1].src, 'takes/s2_new.mp4');

  // Undo restores pre-merge state cleanly
  const undone = rpcCall(dir, 'ob_render', { timelinePath: 'timeline.json', ops: [{ op: 'undo' }] });
  assert.equal(undone.rev, initial.rev);
});

test('内容指纹与跨机可迁移交接：修改 mtime 或拷贝到另一工作目录仍可恢复，改动内容立即可见', async t => {
  const rootA = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-worker-a-'));
  const rootB = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-worker-b-'));
  t.after(() => {
    fs.rmSync(rootA, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    fs.rmSync(rootB, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // 1) Large (>4 MiB) file contentDigest ignores mtime drift and catches byte mutations in sampled windows
  const big = path.join(rootA, 'big.bin');
  const buf = Buffer.alloc(5 * 1024 * 1024, 0x2a);
  fs.writeFileSync(big, buf);
  const d1 = contentDigest(big);
  fs.utimesSync(big, 1700000000, 1700000000);
  assert.equal(contentDigest(big), d1, '仅改 mtime 不应改变内容指纹');
  buf[Math.floor(buf.length / 2)] = 0x7f;
  fs.writeFileSync(big, buf);
  fs.utimesSync(big, 1700000000, 1700000000);
  assert.notEqual(contentDigest(big), d1, '相同大小与 mtime 下改动内容必须被识别');

  // 2) Portable handoff copied to another worker directory with fresh mtime and isolated OB_ROOTS
  const clipA = path.join(rootA, 'clip.mp4');
  await runFfmpeg([
    '-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24:duration=1.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clipA
  ]);
  const tlA = path.join(rootA, 'timeline.json');
  fs.writeFileSync(tlA, JSON.stringify({ output: { path: 'out.mp4' }, clips: [{ id: 's1', src: 'clip.mp4' }] }));

  const saved = rpcCall(rootA, 'ob_compile', { timelinePath: tlA, detail: 'handoff', brief: '移交到 Worker B' });
  assert.ok(saved.handoffPath && !saved.handoffError, JSON.stringify(saved));

  // Copy project (including .ob-cache) to rootB and skew all mtimes
  fs.cpSync(rootA, rootB, { recursive: true });
  fs.rmSync(path.join(rootB, 'big.bin'), { force: true });
  fs.utimesSync(path.join(rootB, 'clip.mp4'), 1600000000, 1600000000);
  fs.utimesSync(path.join(rootB, 'timeline.json'), 1600000000, 1600000000);

  const relHandoff = path.relative(rootA, saved.handoffPath);
  const handoffB = path.join(rootB, relHandoff);
  const resumed = rpcCall(rootB, 'ob_compile', { handoffPath: handoffB });
  assert.equal(resumed.stale, false, JSON.stringify(resumed));
  assert.equal(fs.realpathSync(resumed.timelinePath), fs.realpathSync(path.join(rootB, 'timeline.json')));
  assert.ok(resumed.summary.reportPath.startsWith(rootB) || fs.realpathSync(resumed.summary.reportPath).startsWith(fs.realpathSync(rootB)));

  // Mutating 1 byte of the media in rootB invalidates the handoff cleanly
  fs.appendFileSync(path.join(rootB, 'clip.mp4'), Buffer.from([0x00]));
  const stale = rpcCall(rootB, 'ob_compile', { handoffPath: handoffB });
  assert.equal(stale.stale, true);
  assert.deepEqual(stale.changes, ['media']);
});
