// Short-clip speed-pad & restore: unit tests + real FFmpeg stdio MCP and ob-nano call CLI verification.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { probeMedia, runFfmpeg } from '../src/ffmpeg.js';
import { buildAtempoChain, buildPadFilterSpec, buildRestoreFilterSpec, planSpeedPad } from '../src/speed-pad.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');

function connectMcp(t, env = {}) {
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'ignore']
  });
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
  return (method, params = {}) => new Promise((resolve, reject) => {
    const id = seq++;
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 60_000);
    pending.set(id, msg => { clearTimeout(timer); resolve(msg.result); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

test('speed-pad pure planner & filter specs handle short, long, clamped, and audio cases', () => {
  const p = planSpeedPad({ sourceDuration: 0.8, minTargetDuration: 4 });
  assert.equal(p.needed, true);
  assert.equal(p.factor, 5);
  assert.equal(p.paddedDuration, 4);
  assert.equal(p.restoreSpeed, 5);
  assert.equal(p.clamped, false);

  const noop = planSpeedPad({ sourceDuration: 4.5, minTargetDuration: 4 });
  assert.equal(noop.needed, false);
  assert.equal(noop.factor, 1);

  const clamped = planSpeedPad({ sourceDuration: 0.3, minTargetDuration: 4, maxSlowFactor: 6 });
  assert.equal(clamped.clamped, true);
  assert.equal(clamped.factor, 6);

  assert.equal(buildAtempoChain(5), 'atempo=2.0,atempo=2.0,atempo=1.2500');
  assert.equal(buildAtempoChain(0.2), 'atempo=0.5,atempo=0.5,atempo=0.8000');

  const padSpec = buildPadFilterSpec({ sourceDuration: 0.8, minTargetDuration: 4, muteAudio: false, hasAudio: true });
  assert.equal(padSpec.keepAudio, true);
  assert.match(padSpec.audioFilter, /atempo=0\.5/);

  const restSpec = buildRestoreFilterSpec({
    generatedDuration: 4.0,
    originalDuration: 0.8,
    originalHasAudio: true,
    restoreOriginalAudio: true
  });
  assert.equal(restSpec.audioSource, 'original');
  assert.equal(restSpec.effectiveSpeed, 5);
  assert.equal(restSpec.filters.length, 2);
});

test('ob_fix speedPad pad -> restore round-trip works via stdio MCP and ob-nano call CLI', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-speedpad-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const orig = path.join(dir, '短镜 0.8s.mp4');
  const padded = path.join(dir, '慢放参考 4s.mp4');
  const restored = path.join(dir, '还原成片 0.8s.mp4');

  await runFfmpeg([
    '-nostdin', '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x1e88e5:s=320x180:r=24:d=0.8',
    '-f', 'lavfi', '-i', 'sine=frequency=520:sample_rate=44100:duration=0.8',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k',
    '-shortest', orig
  ], { step: 'fixture', timeoutMs: 30_000 });

  // 1) Stdio MCP call: pad short clip to >= 4s
  const rpc = connectMcp(t, { OB_ROOTS: dir });
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  const padReply = await rpc('tools/call', {
    name: 'ob_fix',
    arguments: {
      src: orig,
      out: padded,
      speedPad: { mode: 'pad', minTargetDuration: 4, fps: 24, muteAudio: true },
      hwAccel: 'cpu'
    }
  });
  assert.equal(padReply.isError, undefined, JSON.stringify(padReply));
  const padData = JSON.parse(padReply.content[0].text);
  assert.equal(padData.verified, true);
  assert.equal(padData.speedPad.needed, true);
  assert.equal(padData.speedPad.audioMuted, true);
  assert.ok(padData.duration >= 3.8 && padData.duration <= 4.3, `expected ~4s, got ${padData.duration}`);

  // 2) Generic CLI call: restore padded clip back to 0.8s with original audio
  const argsFile = path.join(dir, 'restore.json');
  fs.writeFileSync(argsFile, JSON.stringify({
    src: padded,
    out: restored,
    speedPad: { mode: 'restore', originalSrc: orig, restoreOriginalAudio: true, fps: 24 },
    hwAccel: 'cpu'
  }));
  const cliOut = execFileSync(process.execPath, ['--no-warnings', BIN, 'call', 'ob_fix', argsFile], {
    cwd: ROOT,
    env: { ...process.env, OB_ROOTS: dir },
    encoding: 'utf8'
  });
  const restData = JSON.parse(cliOut);
  assert.equal(restData.verified, true);
  assert.equal(restData.speedPad.audioSource, 'original');
  assert.ok(Math.abs(restData.duration - 0.8) <= 0.12, `expected ~0.8s, got ${restData.duration}`);

  const outInfo = await probeMedia(restored);
  assert.ok(outInfo.video && outInfo.audio, 'restored clip must have both video and original audio');
});
