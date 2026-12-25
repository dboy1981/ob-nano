// A cancelled call must really stop: nothing keeps running, later calls are not held up, and a half-done check or
// render leaves no wrong conclusion behind.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { readTakeQc, saveTakeQc } from '../src/cache.js';
import { endChild, killOnCancel, runCancellable } from '../src/cancel.js';
import { detectHardwareEncoder, hasFfmpegFilter, locateTools, runBinary, runFfmpeg } from '../src/ffmpeg.js';
import { renderHtmlMotion } from '../src/html-motion.js';
import { inspectBatch } from '../src/inspect.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');

async function until(check, what, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    const value = check();
    if (value) return value;
  }
  assert.fail(`等不到：${what}`);
}

const alive = pid => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

// Windows cannot delete a folder that a program still uses. A clean-up step that throws skips the ones after it, so
// programs are ended in the same step, before the folder goes: one left running would keep the whole test run waiting.
function tempDir(t, programs = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 取消 #1 '"));
  t.after(async () => {
    for (const child of programs) {
      if (child.exitCode != null || child.signalCode != null) continue;
      child.kill('SIGKILL');
      await once(child, 'exit');
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  return dir;
}

// A project whose render is one segment that takes far longer than the test, and a server that keeps its temporary
// files in a folder of its own, so leftovers show.
async function slowProject(t, { framed = false } = {}) {
  const programs = [];
  const dir = tempDir(t, programs);
  const temp = path.join(dir, 'temp');
  fs.mkdirSync(temp);
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=24:duration=20',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(dir, 'a.mp4')]);
  const write = (name, timeline) => {
    fs.writeFileSync(path.join(dir, name), JSON.stringify(timeline));
    return path.join(dir, name);
  };
  const slow = write('slow.json', { output: { path: 'slow.mp4', resolution: '1080p', fps: 60, hwAccel: 'cpu' }, look: { grain: 12 },
    clips: [{ src: 'a.mp4', speed: 0.25 }] });
  const quick = write('quick.json', { output: { path: 'quick.mp4', resolution: '540p', hwAccel: 'cpu' }, clips: [{ src: 'a.mp4', trim: [0, 0.5] }] });
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], {
    cwd: dir,
    env: { ...process.env, OB_ROOTS: dir, OB_AUTO_LOG: '0', OB_RENDER_SEGMENT_SEC: '600', TMPDIR: temp, TEMP: temp, TMP: temp },
    stdio: ['pipe', 'pipe', 'inherit']
  });
  programs.push(child);
  let text = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { text += chunk; });
  const send = message => {
    const json = JSON.stringify({ jsonrpc: '2.0', ...message });
    child.stdin.write(framed ? `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}` : json + '\n');
  };
  const replied = id => text.includes(`"id":${id},`);
  const encoding = () => fs.readdirSync(temp).some(n => n.startsWith('ob-nano-render-seg-'));
  const segments = () => fs.readdirSync(path.join(dir, '.ob-cache', 'render'), { recursive: true })
    .filter(name => name.startsWith('slow') && /^(\.tmp-|v-)/.test(path.basename(name)));
  return { child, send, replied, encoding, segments, temp, slow, quick, reply: () => text };
}

const render = (id, timelinePath) => ({ id, method: 'tools/call', params: { name: 'ob_render', arguments: { timelinePath, finish: true } } });
const cancel = requestId => ({ method: 'notifications/cancelled', params: { requestId, reason: 'timeout' } });

for (const framed of [false, true]) {
  test(`标准 MCP（${framed ? 'Content-Length' : '逐行'}）：渲染时能应答 ping，取消后立即停下，不回执、不留临时文件，后面的调用照常`, async t => {
    const { child, send, replied, encoding, segments, temp, slow, quick, reply } = await slowProject(t, { framed });
    send(render(1, slow));
    await until(encoding, '渲染开始');
    send({ id: 2, method: 'ping' });
    await until(() => replied(2), '渲染期间的 ping 应答', 5000);

    send(render(3, slow)); // still waiting for its turn when it is cancelled
    send(cancel(3));
    send(cancel(1));
    send(cancel(99)); // unknown or finished requests are ignored
    send(render(4, quick));
    await until(() => replied(4), '取消后的下一次渲染');
    assert.match(reply(), /"done":true/);
    assert.ok(!replied(1) && !replied(3), '已取消的请求不应再有回执');
    assert.deepEqual(segments(), []);
    assert.deepEqual(fs.readdirSync(temp), []);

    child.stdin.end();
    const [code] = await once(child, 'exit');
    assert.equal(code, 0);
  });
}

// Windows ends a process without telling it, so there is nothing to handle there.
test('结束服务时先停下正在跑的 FFmpeg 并清理临时文件', { skip: process.platform === 'win32' }, async t => {
  const { child, send, encoding, segments, temp, slow } = await slowProject(t);
  send(render(1, slow));
  await until(encoding, '渲染开始');
  const children = () => execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).split('\n')
    .map(line => line.trim().split(/\s+/).map(Number)).filter(([, parent]) => parent === child.pid).map(([pid]) => pid);
  const [ffmpeg] = await until(() => (children().length ? children() : null), 'FFmpeg 启动');
  child.kill('SIGTERM');
  const [code] = await once(child, 'exit');
  assert.equal(code, 143);
  await until(() => !alive(ffmpeg), 'FFmpeg 退出', 3000);
  assert.deepEqual(segments(), []);
  assert.deepEqual(fs.readdirSync(temp), []);
});

test('runBinary：取消会结束子进程；已取消时不再启动新的', async t => {
  const pidFile = path.join(tempDir(t), 'pid');
  const controller = new AbortController();
  const script = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`;
  const running = runCancellable(controller.signal, () => runBinary(process.execPath, ['-e', script]));
  const pid = Number(await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8'), '子进程启动'));
  controller.abort();
  await assert.rejects(running, { code: 'CANCELLED' });
  await until(() => !alive(pid), '子进程退出', 3000);

  fs.rmSync(pidFile);
  await assert.rejects(runCancellable(controller.signal, () => runBinary(process.execPath, ['-e', script])), { code: 'CANCELLED' });
  assert.ok(!fs.existsSync(pidFile));
});

// Chocolatey and Scoop put a launcher on PATH that starts the real ffmpeg.
test('Windows：取消和超时会连同启动器带起的程序一起结束', { skip: process.platform !== 'win32' }, async t => {
  const pidFile = path.join(tempDir(t), 'pid');
  const real = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`;
  const launcher = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(real)}], { stdio: 'inherit' }); setInterval(() => {}, 1000)`;
  const started = () => until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8'), '真正的程序启动').then(Number);

  const controller = new AbortController();
  const cancelled = runCancellable(controller.signal, () => runBinary(process.execPath, ['-e', launcher]));
  const first = await started();
  controller.abort();
  await assert.rejects(cancelled, { code: 'CANCELLED' });
  await until(() => !alive(first), '取消后退出', 3000);

  fs.rmSync(pidFile);
  const late = assert.rejects(runBinary(process.execPath, ['-e', launcher], { timeoutMs: 4000 }), /未完成，已终止/);
  const second = await started();
  await late;
  await until(() => !alive(second), '超时后退出', 3000);
});

test('结束子进程：Windows 结束整个进程树，失败时退回直接结束；其他系统直接结束', () => {
  const started = [];
  const run = (bin, args) => { const p = new EventEmitter(); started.push({ bin, args, p }); return p; };
  const child = () => { const signals = []; return Object.assign(new EventEmitter(), { pid: 42, signals, kill: s => signals.push(s) }); };
  const win = { platform: 'win32', env: { SystemRoot: 'D:\\Win' }, run, letGoMs: 1 };

  const done = child();
  endChild(done, 'SIGKILL', win);
  assert.equal(started[0].bin, 'D:\\Win\\System32\\taskkill.exe');
  assert.deepEqual(started[0].args, ['/PID', '42', '/T', '/F']);
  started[0].p.emit('close', 0);
  assert.deepEqual(done.signals, []);

  for (const [event, value] of [['error', new Error('ENOENT')], ['close', 128]]) {
    const left = child();
    endChild(left, 'SIGKILL', win);
    started.at(-1).p.emit(event, value);
    assert.deepEqual(left.signals, ['SIGKILL'], event);
  }
  const posix = child();
  endChild(posix, 'SIGTERM', { platform: 'linux', run });
  assert.deepEqual(posix.signals, ['SIGTERM']);
  assert.equal(started.length, 3);
});

test('结束子进程：Windows 上刚启动的先等启动器带起真正的程序，仍有漏网时放开管道，不让调用一直等', async () => {
  const started = [];
  const run = () => { started.push(Date.now()); return new EventEmitter(); }; // a taskkill that never returns
  const pipe = () => ({ closed: false, destroy() { this.closed = true; } });
  const child = () => Object.assign(new EventEmitter(), { pid: 42, stdio: [null, pipe(), pipe()], killed: 0, kill() { this.killed++; } });
  const win = { platform: 'win32', env: {}, run, launchMs: 120, letGoMs: 60 };

  const fresh = killOnCancel(child());
  const at = Date.now();
  endChild(fresh, 'SIGKILL', win);
  assert.equal(started.length, 0);
  await until(() => started.length, '结束启动器', 5000);
  assert.ok(started[0] - at >= 100, `只等了 ${started[0] - at} 毫秒`);
  await until(() => fresh.stdio[1].closed && fresh.stdio[2].closed, '放开管道', 5000);
  assert.equal(fresh.killed, 1);

  // It ended by itself before the wait was over, or closed in time: nothing is left to do.
  const gone = killOnCancel(child());
  endChild(gone, 'SIGKILL', win);
  gone.emit('close', 0);
  const quick = child();
  endChild(quick, 'SIGKILL', win);
  quick.emit('close', null);
  await sleep(250);
  assert.equal(started.length, 2);
  assert.ok(!gone.stdio[1].closed && !quick.stdio[1].closed);
});

test('取消不会留下错误结论：编码器、滤镜与质检结果都不受影响', async t => {
  const cancelled = fn => assert.rejects(runCancellable(AbortSignal.abort(), fn), { code: 'CANCELLED' });
  const encoder = await detectHardwareEncoder({ refresh: true });
  await cancelled(() => detectHardwareEncoder({ refresh: true }));
  assert.equal(await detectHardwareEncoder(), encoder);
  await cancelled(() => hasFfmpegFilter('scale', { refresh: true }));
  assert.equal(await hasFfmpegFilter('scale'), true);

  const file = path.join(tempDir(t), 'take.mp4');
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
  await inspectBatch({ path: file, transcribe: 'false' });
  const qcFile = path.join(path.dirname(file), '.ob-cache', 'qc');
  const known = readTakeQc(file);
  assert.equal(known.verdict, 'ok');
  // Some checks tolerate a frame they cannot read, so a stopped check could look like a clean one.
  fs.rmSync(qcFile, { recursive: true });
  await cancelled(() => inspectBatch({ path: file, transcribe: 'false' }));
  runCancellable(AbortSignal.abort(), () => saveTakeQc(file, known, { full: true }));
  assert.equal(readTakeQc(file), null);
  saveTakeQc(file, known, { full: true });
  assert.equal(readTakeQc(file).verdict, 'ok');
});

test('网页动效：取消会马上关掉 Chrome 与编码，不留临时文件', { skip: !locateTools().chrome && '本机没有 Chrome' }, async t => {
  const dir = tempDir(t);
  const out = path.join(dir, 'motion.mp4');
  // A temporary folder of its own: other test files run at the same time.
  const temp = path.join(dir, 'temp');
  fs.mkdirSync(temp);
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) {
    const before = process.env[name];
    process.env[name] = temp;
    t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
  }
  const controller = new AbortController();
  const running = runCancellable(controller.signal, () => renderHtmlMotion({
    htmlContent: '<body><script>window.__obSeek = t => { document.body.style.marginLeft = t * 9 + "px"; };</script>',
    outPath: out, width: 1280, height: 720, fps: 30, duration: 60
  }));
  running.catch(() => {});
  await until(() => fs.existsSync(out), '开始编码', 60_000);
  const at = Date.now();
  controller.abort();
  await assert.rejects(running);
  assert.ok(Date.now() - at < 5000, `取消用了 ${Date.now() - at} 毫秒`);
  assert.deepEqual(fs.readdirSync(temp).filter(n => n.startsWith('ob-nano-')), []);
});
