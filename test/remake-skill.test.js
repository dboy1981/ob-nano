// ob-nano-remake skill: the documented workflow and JSON examples run as written over standard stdio MCP.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runFfmpeg } from '../src/ffmpeg.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');
const URI = 'ob-nano://skills/ob-nano-remake';
const enc = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];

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
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 120_000);
    pending.set(id, msg => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  return {
    request,
    async call(name, args) {
      const { result } = await request('tools/call', { name, arguments: args });
      assert.ok(result && !result.isError, `${name}: ${JSON.stringify(result)}`);
      return result.structuredContent;
    }
  };
}

test('复刻 Skill（标准 MCP stdio）：按手册示例拆镜、编译、合成，成片切点与参考片一致', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 复刻 #% o'k "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rpc = connect(t);
  await rpc.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });

  const { result: { resources } } = await rpc.request('resources/list', {});
  assert.ok(resources.some(r => r.uri === URI));
  const { result: { contents } } = await rpc.request('resources/read', { uri: URI });
  const text = contents[0].text;
  for (const needle of ['保结构', '换内容', 'VIDEO.md', 'video/timeline.md']) assert.ok(text.includes(needle), needle);
  const [storyboard, timeline] = [...text.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)].map(m => JSON.parse(m[1]));

  // Cut lengths in the example timeline follow the reference ranges in the example shot list.
  assert.equal(timeline.clips.length, storyboard.shots.length);
  timeline.clips.forEach((c, i) => {
    const [a, b] = storyboard.shots[i].refRange;
    assert.ok(Math.abs((c.trim[1] - c.trim[0]) - (b - a)) < 1e-6, c.id);
  });

  // Reference with the same shot lengths, including a flash shot below ob_compile's 0.5 s minimum.
  const makeVideo = (colors, out) => runFfmpeg(['-y', '-v', 'error',
    ...colors.flatMap(([color, d]) => ['-f', 'lavfi', '-i', `color=c=${color}:s=180x320:r=24:d=${d}`]),
    '-filter_complex', `${colors.map((_, i) => `[${i}:v]`).join('')}concat=n=${colors.length}:v=1[v]`, '-map', '[v]', ...enc, out]);
  const ref = path.join(dir, 'ref.mp4');
  const palette = ['white', 'black', 'orange'];
  await makeVideo(storyboard.shots.map((s, i) => [palette[i], s.refRange[1] - s.refRange[0]]), ref);
  const before = fs.readFileSync(ref);

  const sheet = path.join(dir, 'ref', 'sheet.png');
  const scenes = await rpc.call('ob_frame', { mode: 'scenes', src: ref, out: sheet, detail: 'compact' });
  assert.equal(scenes.cutCount, storyboard.shots.length - 1);
  assert.ok(fs.existsSync(sheet));

  const shotsPath = path.join(dir, 'shots.json');
  fs.writeFileSync(shotsPath, JSON.stringify(storyboard));
  const compiled = await rpc.call('ob_compile', { shotsPath });
  assert.equal(compiled.ok, true, JSON.stringify(compiled.errors));
  assert.deepEqual(compiled.warnings, []);
  assert.equal(compiled.targetModel, 'seedance');

  fs.mkdirSync(path.join(dir, 'takes'));
  const newLook = ['navy', 'yellow', 'green'];
  for (const [i, clip] of timeline.clips.entries()) {
    await makeVideo([[newLook[i], storyboard.shots[i].duration]], path.join(dir, clip.src));
  }
  const timelinePath = path.join(dir, 'timeline.json');
  fs.writeFileSync(timelinePath, JSON.stringify(timeline));
  await rpc.call('ob_render', { timelinePath, dryRun: true });
  await rpc.call('ob_render', { timelinePath, preview: true, finish: true });
  const preview = path.join(dir, 'out', 'remake.preview.mp4');

  const refCuts = (await rpc.call('ob_frame', { mode: 'scenes', src: ref })).cuts;
  const newCuts = (await rpc.call('ob_frame', { mode: 'scenes', src: preview })).cuts;
  assert.equal(newCuts.length, refCuts.length);
  newCuts.forEach((c, i) => assert.ok(Math.abs(c - refCuts[i]) <= 0.1, `cut ${i + 1}: ${c} vs ${refCuts[i]}`));
  const pair = path.join(dir, 'pair.jpg');
  await rpc.call('ob_frame', { mode: 'pair', src: ref, compareSrc: preview, times: [1, 1], out: pair });
  assert.ok(fs.existsSync(pair));
  assert.deepEqual(fs.readFileSync(ref), before, 'the reference file is never modified');
});
