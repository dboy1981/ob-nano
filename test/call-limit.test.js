// Long work comes back as pending before the host gives up on the call, and never looks finished.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { callBudgetMs, runFfmpeg } from '../src/ffmpeg.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-limit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

const clip = (file, source = 'testsrc2=size=320x568:rate=24:duration=2') => runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', source,
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);

// One standard MCP server on stdio; call() resolves with the structured reply.
function server(t, env) {
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], {
    stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, OB_AUTO_LOG: '0', OB_AUTO_BUDGET: '0', ...env }
  });
  t.after(() => child.kill());
  const waiting = new Map();
  let text = '';
  child.stdout.on('data', d => {
    text += d;
    for (let i; (i = text.indexOf('\n')) >= 0; text = text.slice(i + 1)) {
      const msg = JSON.parse(text.slice(0, i));
      waiting.get(msg.id)?.(msg.result);
    }
  });
  let id = 0;
  return (name, args) => new Promise(resolve => {
    waiting.set(++id, result => resolve(result.structuredContent));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  });
}

test('质检到时限先返回进度、不给结论，重复调用能查完并抓到坏素材', async t => {
  const dir = tempDir(t);
  const files = Array.from({ length: 6 }, (_, i) => path.join(dir, `镜头 ${i + 1}.mp4`));
  for (const f of files.slice(0, 5)) await clip(f);
  await clip(files[5], 'color=black:size=320x568:rate=24:duration=2');
  const call = server(t, { OB_INSPECT_BUDGET_SEC: '0' });
  const args = { inputs: files.map((f, i) => ({ path: f, id: `s${i + 1}` })), transcribe: 'false' };

  for (const detail of ['full', 'summary', 'compact', 'handoff']) {
    fs.rmSync(path.join(dir, '.ob-cache'), { recursive: true, force: true });
    let reply = await call('ob_inspect', { ...args, detail });
    assert.equal(reply.pending, true, detail);
    assert.ok(reply.progress.filesDone > 0 && reply.progress.filesDone < 6);
    assert.equal(reply.items, undefined);
    assert.equal(reply.summary, undefined);
    assert.ok(JSON.stringify(reply.unfinished).includes('s6'));
    for (let i = 0; reply.pending && i < 6; i++) reply = await call('ob_inspect', { ...args, detail });
    assert.equal(reply.pending, undefined, detail);
    assert.equal(reply.summary.hard_fail, 1, detail);
  }
});

test('宿主有调用时限时，finish:true 和检查流水线也按时返回，之后能接着渲完', async t => {
  const dir = tempDir(t);
  const clips = [];
  for (let i = 0; i < 6; i++) { await clip(path.join(dir, `c${i}.mp4`)); clips.push({ src: `c${i}.mp4` }); }
  const timelinePath = path.join(dir, 'timeline.json');
  fs.writeFileSync(timelinePath, JSON.stringify({ output: { path: 'film.mp4', resolution: '540p', hwAccel: 'none' }, clips }));
  const call = server(t, { OB_CALL_LIMIT_SEC: '0.01', OB_RENDER_SEGMENT_SEC: '4' });
  const args = { timelinePath, finish: true, pipeline: ['inspect', 'safe_fix', 'reinspect', 'render', 'verify'] };
  const phases = [];
  let reply;
  do {
    reply = await call('ob_render', args);
    phases.push(reply.phase);
  } while (reply.pending && phases.length < 12);
  assert.equal(phases[0], 'inspect');
  assert.ok(phases.includes('video'));
  assert.equal(reply.done, true);
  assert.ok(fs.existsSync(path.join(dir, 'film.mp4')));
});

test('调用时限：没有时限时 finish 不让出，有时限时留出三分之一余量', t => {
  const names = ['OB_CALL_LIMIT_SEC', 'OB_RENDER_BUDGET_SEC'];
  const before = names.map(n => process.env[n]);
  t.after(() => names.forEach((n, i) => { if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i]; }));
  names.forEach(n => delete process.env[n]);
  assert.equal(callBudgetMs(), 80_000);
  assert.equal(callBudgetMs({ finish: true }), Infinity);
  process.env.OB_CALL_LIMIT_SEC = '120';
  assert.equal(callBudgetMs({ finish: true }), 80_000);
  process.env.OB_CALL_LIMIT_SEC = '60';
  assert.equal(callBudgetMs(), 40_000);
});
