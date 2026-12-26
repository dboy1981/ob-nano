import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { findLipSyncBridge, probeMedia, runBinary, runFfmpeg } from '../src/ffmpeg.js';
import { fixClip } from '../src/fix.js';
import { inspectBatch } from '../src/inspect.js';
import { hasSmallFace } from '../src/takes.js';
import { findMouthMotion, mouthGrid } from '../src/lipsync-core.js';
import {
  computeDubFit,
  computeFaceMotionEnvelopeFromGray,
  evaluateLipSyncEnvelopes,
  extractAudioEnvelope,
  findActiveSpan,
  runLipSyncBridge
} from '../src/lipsync.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin/ob-nano.js');

const FAKE_KOKORO_BRIDGE = `import fs from 'node:fs';
const req = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const sr = 24000;
const n = Math.round(sr * 0.6);
const a = new Int16Array(n);
for (let k = 0; k < n; k++) a[k] = Math.round(7000 * Math.sin(2 * Math.PI * 330 * k / sr));
const data = Buffer.from(a.buffer);
const h = Buffer.alloc(44);
h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8);
h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
h.writeUInt32LE(sr, 24); h.writeUInt32LE(sr * 2, 28);
h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
fs.writeFileSync(req.out, Buffer.concat([h, data]));
console.log(JSON.stringify({ segments: [[0, 0.6]], sampleRate: sr, voice: req.voice }));
`;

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

test('lipsync: 纯信号包络检出 LIP_STATIC / AV_OFFSET / GHOST_LIP 与 dubFit 计算及 Windows 桥接探测', t => {
  // 1) LIP_STATIC: active speech with zero face motion
  const audio1 = Array.from({ length: 30 }, (_, i) => (i >= 5 && i < 20 ? 0.35 : 0.001));
  const stillMotion = Array.from({ length: 30 }, () => 0.4);
  const rStatic = evaluateLipSyncEnvelopes(audio1, stillMotion);
  assert.ok(rStatic.issues.some(i => i.code === 'LIP_STATIC'));

  // 2) AV_OFFSET: audio lags visual mouth motion by +0.5s (5 steps at 10Hz)
  const motionBurst = Array.from({ length: 40 }, (_, i) => (i >= 6 && i < 18 ? 14 : 0.5));
  const laggedAudio = Array.from({ length: 40 }, (_, i) => (i >= 11 && i < 23 ? 0.4 : 0.001));
  const rOffset = evaluateLipSyncEnvelopes(laggedAudio, motionBurst);
  assert.ok(rOffset.issues.some(i => i.code === 'AV_OFFSET'), JSON.stringify(rOffset));
  assert.ok(Math.abs(rOffset.lipSync.avOffsetSec - 0.5) <= 0.11);
  assert.ok(Math.abs(rOffset.lipSync.suggestedAudioShift + 0.5) <= 0.11);

  // 3) GHOST_LIP: speech ends at 1.2s, audio silent, face keeps flapping until 3.0s
  const shortAudio = Array.from({ length: 32 }, (_, i) => (i >= 2 && i < 12 ? 0.4 : 0.001));
  const longMotion = Array.from({ length: 32 }, (_, i) => (i >= 2 && i < 30 ? 12 : 0.5));
  const rGhost = evaluateLipSyncEnvelopes(shortAudio, longMotion);
  assert.ok(rGhost.issues.some(i => i.code === 'GHOST_LIP'), JSON.stringify(rGhost));

  // 4) Synced clip: zero lip-sync issues
  const syncedAudio = Array.from({ length: 30 }, (_, i) => (i >= 5 && i < 20 ? 0.4 : 0.001));
  const syncedMotion = Array.from({ length: 30 }, (_, i) => (i >= 5 && i < 20 ? 12 : 0.5));
  const rOk = evaluateLipSyncEnvelopes(syncedAudio, syncedMotion);
  assert.equal(rOk.issues.length, 0);

  // 5) computeDubFit clamps tempo safely to [0.88, 1.15]
  const plan = computeDubFit({
    videoDuration: 3.0,
    videoMotionSpan: [0.4, 2.4],
    dubDuration: 2.8,
    dubSpeechSpan: [0.2, 2.5]
  });
  assert.equal(plan.offsetSec, 0.4);
  assert.ok(plan.tempo >= 1.0 && plan.tempo <= 1.15);
  assert.ok(plan.dubTrimStart > 0.1);

  // 6) Windows bridge lookup
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-ls-home-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const winPy = path.join(dir, '.ob-nano', 'lipsync', 'Scripts', 'python.exe');
  const runPy = path.join(dir, '.ob-nano', 'lipsync', 'run.py');
  fs.mkdirSync(path.dirname(winPy), { recursive: true });
  fs.writeFileSync(winPy, '');
  fs.writeFileSync(runPy, '');
  assert.equal(findLipSyncBridge({ env: {}, platform: 'win32', homeDir: dir })?.bin, winPy);
  assert.equal(findLipSyncBridge({ env: {}, platform: 'linux', homeDir: dir }), null);
});

test('lipsync: ob_inspect 检出静态闭嘴出声，ob_fix 支持 audioShift、dubFit 与可选桥接报错/成功', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-ls-vid-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const staticTalk = path.join(dir, 'static_talk.mp4');
  // Static image video with audible 440Hz tone -> triggers LIP_STATIC when expectedLine is set
  await runFfmpeg([
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x446688:s=180x320:r=24:d=2.2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.2',
    '-af', 'volume=0.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', staticTalk
  ]);

  const qc = await inspectBatch({
    inputs: [{ id: 's01', path: staticTalk, expectedLine: '你好世界' }],
    transcribe: 'false'
  });
  assert.ok(qc.items[0].lipSync);
  assert.ok(qc.items[0].issues.some(i => i.code === 'LIP_STATIC'), JSON.stringify(qc.items[0]));

  // audioShift: delay audio by +0.4s -> leading 0.3s becomes silent
  const shiftedOut = path.join(dir, 'shifted.mp4');
  const shiftRes = await fixClip({ src: staticTalk, out: shiftedOut, audioShift: 0.4 });
  assert.equal(shiftRes.verified, true);
  assert.ok(shiftRes.appliedOps.some(op => op.startsWith('audio_shift(+0.400s)')));
  const envAfterShift = await extractAudioEnvelope(shiftedOut);
  const spanAfterShift = findActiveSpan(envAfterShift);
  assert.ok(spanAfterShift && spanAfterShift.start >= 0.3, `expected delayed audio start >= 0.3s, got ${JSON.stringify(spanAfterShift)}`);

  // dub + dubFit: create a dub WAV with 0.3s leading silence + 1.2s tone and fit onto staticTalk
  const dubWav = path.join(dir, 'dub.wav');
  await runFfmpeg([
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=0.3',
    '-f', 'lavfi', '-i', 'sine=frequency=520:sample_rate=24000:duration=1.2',
    '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1[a]',
    '-map', '[a]', '-c:a', 'pcm_s16le', dubWav
  ]);
  const dubbedOut = path.join(dir, 'dubbed.mp4');
  const dubRes = await fixClip({ src: staticTalk, dub: dubWav, dubFit: true, out: dubbedOut });
  assert.equal(dubRes.verified, true);
  assert.ok(dubRes.dubFit && dubRes.dubFit.tempo >= 0.88 && dubRes.dubFit.tempo <= 1.15);
  assert.ok((await probeMedia(dubbedOut)).audio);

  // Exercise the missing-bridge path even on a workstation with a real model.
  const keys = ['OB_NANO_LIPSYNC_CMD', 'OB_NANO_LIPSYNC_PYTHON'];
  const previous = keys.map(key => process.env[key]);
  try {
    for (const key of keys) process.env[key] = path.join(dir, 'not-installed');
    await assert.rejects(
      fixClip({ src: staticTalk, dub: dubWav, lipSync: true, out: path.join(dir, 'no_bridge.mp4') }),
      err => err.code === 'TOOL_MISSING' && /OB_NANO_LIPSYNC_CMD/.test(err.message)
    );
  } finally {
    keys.forEach((key, i) => {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    });
  }

  // Mock external lipSync bridge works cross-platform via process.execPath
  const mockBridge = path.join(dir, 'mock-ls.mjs');
  fs.writeFileSync(mockBridge, `import fs from 'node:fs';
const args = process.argv.slice(2);
const src = args[args.indexOf('--video') + 1];
const out = args[args.indexOf('--out') + 1];
fs.copyFileSync(src, out);
`);
  const bridgedOut = path.join(dir, 'bridged.mp4');
  await runLipSyncBridge({ kind: 'python', bin: process.execPath, args: [mockBridge] }, { src: staticTalk, dub: dubWav, out: bridgedOut });
  assert.ok(fs.existsSync(bridgedOut));
});

test('标准 MCP stdio：ob_synth(mode=tts, shotsPath+castPath) 按角色音色批量配音', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-batch-tts-'));
  const epDir = path.join(dir, 'ep01');
  fs.mkdirSync(epDir, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const fakeBridge = path.join(dir, 'fake_kokoro.mjs');
  fs.writeFileSync(fakeBridge, FAKE_KOKORO_BRIDGE);

  const castPath = path.join(dir, 'cast.json');
  fs.writeFileSync(castPath, JSON.stringify({
    女主: { look: '长发', voice: 'zf_xiaobei' },
    男主: { look: '短发', ttsVoice: 'zm_yunxi', voice: 'assets/male_sample.wav' }
  }));
  const shotsPath = path.join(epDir, 'shots.json');
  fs.writeFileSync(shotsPath, JSON.stringify([
    { id: 's01', duration: 2, visual: '空镜', characters: [] },
    { id: 's02', duration: 3, visual: '特写', characters: ['女主'], speaker: '女主', line: '你终于来了。' },
    { id: 's03', duration: 3, visual: '反打', characters: ['男主'], speaker: '男主', line: '一直都在。' }
  ]));

  const mcp = spawnMcp({
    OB_USER_WIKI_DIR: path.join(dir, 'wiki'),
    OB_NANO_KOKORO_PYTHON: process.execPath,
    OB_NANO_KOKORO_BRIDGE: fakeBridge
  });
  t.after(() => mcp.child.kill());
  await mcp.request('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'tts-batch', version: '1.0' } });
  mcp.notify('notifications/initialized', {});

  const dubsDir = path.join(epDir, 'dubs');
  const res = await mcp.request('tools/call', {
    name: 'ob_synth',
    arguments: { mode: 'tts', shotsPath, castPath, out: dubsDir }
  });
  assert.ok(!res.result.isError, JSON.stringify(res.result));
  const sc = res.result.structuredContent;
  assert.equal(sc.engine, 'kokoro');
  assert.equal(sc.clips.length, 2);
  assert.equal(sc.clips[0].id, 's02');
  assert.equal(sc.clips[0].voice, 'zf_xiaobei');
  assert.equal(sc.clips[1].id, 's03');
  assert.equal(sc.clips[1].voice, 'zm_yunxi');
  assert.ok(fs.existsSync(sc.clips[0].path));
  assert.ok(fs.existsSync(sc.clips[1].path));
});

test('lipsync: 双人或远景里脸小动作弱不报闭嘴；单凭响度对上的偏移不报错拍', () => {
  const audio = Array.from({ length: 40 }, (_, i) => (i >= 8 && i < 22 ? 0.3 : 0.001));
  const faint = Array.from({ length: 40 }, (_, i) => (i >= 8 && i < 22 ? 1.4 : 1));
  const codes = (a, m, o) => evaluateLipSyncEnvelopes(a, m, o).issues.map(i => i.code);
  assert.deepEqual(codes(audio, faint), ['LIP_STATIC'], 'a close-up should move more than this');
  assert.deepEqual(codes(audio, faint, { smallFace: true }), []);
  assert.deepEqual(codes(audio, audio.map(() => 0.1), { smallFace: true }), ['LIP_STATIC'], 'a frozen picture is still caught');

  assert.equal(hasSmallFace({ characters: ['甲', '乙'], framing: '近景' }), true);
  for (const framing of ['中景', '全景', '大远景', 'wide shot', 'Medium shot']) assert.equal(hasSmallFace({ characters: ['甲'], framing }), true, framing);
  for (const framing of ['特写', '近景', '中近景', 'medium close-up', undefined]) assert.equal(hasSmallFace({ characters: ['甲'], framing }), false, String(framing));

  // Measured on a synced close-up whose first words barely move the face: loudness alone says -0.5 s.
  const voice = [0, 0, 0, 0, 0, 0, 0, 0, .29, .18, .17, .2, .16, .27, .22, .18, .05, .19, .12, .14, .14, .28, .08, .23, .1, .21, .09, .16, .08, .15, .04, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const face = [0, .5, .4, .4, .2, .5, .5, .6, .8, 1.7, .7, .6, 1.2, 1.7, .7, 2.4, 3, 1.8, 4.4, 5.7, 3.3, .9, 3, 3.1, 3.1, 5.3, 4.2, 1.9, .9, 3.3, 2, .8, 1, 1.3, .8, 1.1, .7, .6, .7, .4];
  const synced = evaluateLipSyncEnvelopes(voice, face);
  assert.deepEqual(synced.issues, []);
  assert.equal(synced.lipSync.suggestedAudioShift, undefined);
});

test('ob_fix 配音：配音开头有静音且要延后开始时能正常完成（FFmpeg 9 曾卡死）', { timeout: 60_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 配音 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 's01.mp4');
  await runFfmpeg(['-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x446688:s=180x320:r=24:d=4',
    '-f', 'lavfi', '-i', "aevalsrc='between(t,0.8,2.4)*0.4*sin(2*PI*440*t)':s=48000:d=4",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src]);
  const dub = path.join(dir, 'dub.wav');
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', "aevalsrc='between(t,0.4,1.8)*0.4*sin(2*PI*520*t)':s=24000:d=2.2", dub]);
  const out = path.join(dir, 'dubbed.mp4');
  const r = await fixClip({ src, dub, out });
  assert.ok(r.dubFit.offsetSec >= 0.7, JSON.stringify(r.dubFit));
  assert.ok(Math.abs(r.duration - 4) < 0.1);
  const span = findActiveSpan(await extractAudioEnvelope(out));
  assert.ok(Math.abs(span.start - 0.8) <= 0.2, JSON.stringify(span));
});

test('外部程序超时会被强制结束，并说明是超时', async () => {
  const started = Date.now();
  await assert.rejects(
    runBinary(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { step: 'stuck', timeoutMs: 1500 }),
    /stuck 超过 2 秒未完成/
  );
  assert.ok(Date.now() - started < 15_000);
});

// A gray close-up on the mouthGrid layout: a mouth, plus an optional hand or head turn.
function talkingFrames(grid, { mouth = () => 0, hand = () => 0, steps = 50 }) {
  const w = grid.cols * 4;
  const h = grid.rows * 4;
  const frames = [];
  for (let t = 0; t < steps; t++) {
    const f = Buffer.alloc(w * h, 90);
    const paint = (x0, y0, x1, y1, v) => { for (let y = y0; y < y1; y++) f.fill(v, y * w + x0, y * w + x1); };
    paint(Math.round(w * 0.44), Math.round(h * 0.38), Math.round(w * 0.56), Math.round(h * 0.44), 90 + mouth(t));
    if (hand(t)) paint(Math.round(w * 0.2), Math.round(h * 0.15), Math.round(w * 0.6), Math.round(h * 0.48), 90 + hand(t));
    frames.push(f);
  }
  return Buffer.concat(frames);
}

test('lipsync: 找到持续在动的嘴，按它判断错拍；手和转头不会换来错误的修复值', () => {
  const grid = mouthGrid({ width: 768, height: 1344 });
  assert.deepEqual([grid.cols, grid.rows], [24, 42]);
  assert.deepEqual([mouthGrid({ width: 1920, height: 1080 }).cols, mouthGrid({ width: 1920, height: 1080 }).rows], [43, 24]);
  assert.equal(mouthGrid({ width: 0, height: 0 }), null);

  // Speech from 1.0 s to 3.4 s with a short pause; the mouth opens and closes along with it.
  const says = t => t >= 10 && t < 34 && !(t >= 20 && t < 23);
  const voice = lag => Array.from({ length: 50 }, (_, t) => (says(t - lag) ? 0.2 + 0.05 * (t % 3) : 0.001));
  const lips = t => (says(t) ? (t % 2 ? 60 : 10 + 10 * (t % 3)) : 0);
  const judge = (raw, audio, opts) => {
    const mouth = findMouthMotion(raw, grid, audio);
    return { mouth, ...evaluateLipSyncEnvelopes(audio, computeFaceMotionEnvelopeFromGray(Buffer.alloc(48 * 48 * 50, 90)), { mouth, ...opts }) };
  };
  const codes = r => r.issues.map(i => i.code);
  const talking = talkingFrames(grid, { mouth: lips });

  const synced = judge(talking, voice(0));
  assert.deepEqual(codes(synced), [], 'the face around the mouth may stay still');
  assert.ok(Math.abs(synced.mouth.at[0] - 0.5) < 0.1 && Math.abs(synced.mouth.at[1] - 0.41) < 0.08, JSON.stringify(synced.mouth.at));
  for (const lag of [-5, 5]) {
    const off = judge(talking, voice(lag));
    assert.deepEqual(codes(off), ['AV_OFFSET'], `lag ${lag}`);
    assert.ok(Math.abs(off.lipSync.suggestedAudioShift + lag / 10) <= 0.11, JSON.stringify(off.lipSync));
  }

  const closed = judge(talkingFrames(grid, {}), voice(0));
  assert.deepEqual(codes(closed), ['LIP_STATIC']);
  // Something big moves at another time than the voice: whatever is said about it, no shift is offered.
  const waving = judge(talkingFrames(grid, { hand: t => (t >= 3 && t < 12 ? 20 + 8 * (t % 5) : 0) }), voice(0));
  assert.equal(waving.lipSync.suggestedAudioShift, undefined);

  // One short word is too little to line up, but a frozen picture is still caught.
  const word = Array.from({ length: 50 }, (_, t) => (t >= 40 && t < 46 ? 0.3 : 0.001));
  assert.equal(findMouthMotion(talking, grid, word), null);
  const face = Array.from({ length: 50 }, (_, t) => (t >= 28 && t < 34 ? 9 : 1.2));
  assert.deepEqual(codes(evaluateLipSyncEnvelopes(word, face, { mouth: null })), []);
  assert.deepEqual(codes(evaluateLipSyncEnvelopes(word, face.map(() => 0.1), { mouth: null })), ['LIP_STATIC']);
});
