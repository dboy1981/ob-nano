// ob-nano-dance skill: its JSON examples run as written over standard stdio MCP and keep dance, seam and music in step.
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
const URI = 'ob-nano://skills/ob-nano-dance';
const near = (a, b, tolerance, label) => assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} vs ${b}`);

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
  return {
    request,
    async call(name, args) {
      const { result } = await request('tools/call', { name, arguments: args });
      assert.ok(result && !result.isError, `${name}: ${JSON.stringify(result)}`);
      return result.structuredContent;
    }
  };
}

test('舞蹈复刻 Skill（标准 MCP stdio）：示例可直接运行，重叠处同刻对齐，成片与原舞、原音乐同步', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 舞蹈 #% o'k "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rpc = connect(t);
  await rpc.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });

  const { result: { resources } } = await rpc.request('resources/list', {});
  assert.ok(resources.some(r => r.uri === URI));
  const text = (await rpc.request('resources/read', { uri: URI })).result.contents[0].text;
  for (const rule of [/Submit only after they agree/, /Do not resubmit/, /adult or clearly not human/, /without that person's consent/,
    /make it yourself with the host's image tool; do not ask the user for it/, /Show both pictures together for approval before paying/]) {
    assert.match(text, rule);
  }
  const core = (await rpc.request('resources/read', { uri: 'ob-nano://skills/ob-nano' })).result.contents[0].text;
  assert.ok(core.includes(URI), 'the core skill points to the dance skill');

  const [motion, join, film] = [...text.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)].map(m => JSON.parse(m[1]));
  const at = name => path.join(dir, ...name.split('/'));
  const startB = motion.clips[0].trim[0];
  const total = motion.clips[0].trim[1];

  // Examples agree with each other: same dance moment in both takes, and trims that add up to the dance.
  assert.deepEqual(join.times, [startB]);
  near(film.clips[0].trim[1] - film.clips[1].trim[0], startB, 1e-6, 'cut');
  near(film.clips.reduce((sum, c) => sum + c.trim[1] - c.trim[0], 0), total, 1e-6, 'film length');

  // A box whose position is a function of time stands in for the dancer. Brown noise never repeats, so sync is unambiguous.
  const ref = at('ref.mp4');
  await runFfmpeg(['-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=gray:s=180x320:r=30:d=22',
    '-f', 'lavfi', '-i', 'color=c=red:s=40x40:r=30:d=22',
    '-f', 'lavfi', '-i', 'anoisesrc=color=brown:seed=7:amplitude=0.5:d=22:r=48000',
    '-filter_complex', "[0:v][1:v]overlay=x='70+60*sin(1.7*t)':y='20+11*t'[v]",
    '-map', '[v]', '-map', '2:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', ref]);
  const before = fs.readFileSync(ref);

  // The motion clips double as the takes of a model that copies the movement exactly.
  const clipB = at('motion.json');
  fs.writeFileSync(clipB, JSON.stringify(motion));
  const clipA = at('motion-a.json');
  fs.writeFileSync(clipA, JSON.stringify({ ...motion, output: { ...motion.output, path: 'motion/a.mp4' },
    clips: [{ ...motion.clips[0], trim: [0, 10] }] }));
  fs.mkdirSync(at('takes'));
  for (const [timelinePath, name] of [[clipA, 'a'], [clipB, 'b']]) {
    const made = await rpc.call('ob_render', { timelinePath, finish: true });
    near(made.duration, 10, 0.05, `motion clip ${name}`);
    fs.copyFileSync(at(`motion/${name}.mp4`), at(`takes/${name}.mp4`));
  }

  const seam = await rpc.call('ob_frame', { ...join, src: at(join.src), compareSrc: at(join.compareSrc), out: at(join.out) });
  assert.equal(seam.reliable, true, JSON.stringify(seam));
  const [{ cut, align }] = seam.joins;
  near(cut[0] - cut[1], startB, 2e-3, 'same dance moment on both sides of the cut');
  near(align.zoom, 1, 0.02, 'identical takes need no zoom');
  assert.deepEqual(Object.keys(film.clips[1].align), Object.keys(align), 'the example shows the reply as it comes');

  const timelinePath = at('film.json');
  fs.writeFileSync(timelinePath, JSON.stringify(film));
  await rpc.call('ob_render', { timelinePath, dryRun: true });
  const done = await rpc.call('ob_render', { timelinePath, preview: true, finish: true });
  near(done.duration, total, 0.1, 'film duration');
  const preview = at('out/dance.preview.mp4');

  // After the seam and the eased alignment the picture is still at the original moment.
  const late = await rpc.call('ob_frame', { mode: 'pair', src: at('takes/b.mp4'), compareSrc: preview,
    times: [15 - startB, 15], out: at('qc/late.jpg') });
  assert.ok(late.diff.similarity > 0.9, `late ${late.diff.similarity}`);
  const { results } = await rpc.call('ob_frame', { mode: 'sync', src: ref, compareSrc: preview });
  assert.equal(results[0].ok, true, JSON.stringify(results));
  near(results[0].offset, 0, 0.05, 'music offset');
  assert.deepEqual(fs.readFileSync(ref), before, 'the dance video is never modified');
});
