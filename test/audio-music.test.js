import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runFfmpeg } from '../src/ffmpeg.js';
import { defaultKokoroVoice, findKokoroPython, inspectKokoroCache, kokoroSpeak, resolveHfHubCache } from '../src/kokoro.js';
import { callTool } from '../src/mcp-server.js';
import { pickTtsEngine } from '../src/synth.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');
const enc = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];

// Kick on every beat (accented on bar starts) plus an off-beat hi-hat, starting at `t0`.
function drumExpr(bpm, t0, d) {
  const P = 60 / bpm;
  return `aevalsrc='(0.9*lt(mod(t-${t0}\\,4*${P})\\,${P})+0.35)*sin(2*PI*55*t)*exp(-25*mod(t-${t0}\\,${P}))*gte(t\\,${t0})` +
    `+0.15*sin(2*PI*3000*t)*exp(-60*mod(t-${t0}-${P / 2}\\,${P}))*gte(t\\,${t0 + P / 2})':s=44100:d=${d}`;
}

function tmpDir(t, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), label));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Minimal newline-framed MCP client over the real stdio entry point.
function mcp(envExtra) {
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], { cwd: ROOT, env: { ...process.env, ...envExtra }, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  let seq = 1;
  const pending = new Map();
  child.stdout.on('data', chunk => {
    buf += chunk.toString('utf8');
    for (let nl; (nl = buf.indexOf('\n')) >= 0;) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    }
  });
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = seq++;
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 120_000);
    pending.set(id, msg => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  return {
    async call(name, args) {
      const r = await request('tools/call', { name, arguments: args });
      return r.result;
    },
    async init() {
      await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    },
    close() { child.stdin.end(); child.kill(); }
  };
}

test('ob_frame beats（标准 MCP stdio）：BPM、节拍时刻、小节起点与缓存', async t => {
  const dir = tmpDir(t, 'ob nano 音乐 #% ');
  const music = path.join(dir, "鼓点 o'k.wav");
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', drumExpr(128, 0.3, 30), music]);
  const client = mcp({});
  t.after(() => client.close());
  await client.init();
  const res = await client.call('ob_frame', { mode: 'beats', src: music });
  assert.ok(!res.isError, JSON.stringify(res));
  const r = res.structuredContent;
  assert.equal(r.bpm, 128);
  assert.equal(r.altBpm, 64);
  assert.ok(r.confidence > 0.8, `confidence ${r.confidence}`);
  const P = 60 / 128;
  for (const b of r.beats) {
    const k = Math.round((b - 0.3) / P);
    assert.ok(Math.abs(b - (0.3 + k * P)) < 0.012, `beat ${b} off grid`);
  }
  assert.ok(Math.abs(r.downbeats[0] - 0.3) < 0.012 && Math.abs(r.downbeats[1] - (0.3 + 4 * P)) < 0.012, JSON.stringify(r.downbeats.slice(0, 3)));
  assert.ok(r.beatCount >= 60 && r.barCount >= 15);
  assert.ok(r.beats.length <= 32 && r.beatsTruncated > 0, 'compact reply');
  assert.ok(fs.existsSync(path.join(dir, '.ob-cache')), 'analysis cached next to the music');
  const again = await client.call('ob_frame', { mode: 'beats', src: music });
  assert.deepEqual(again.structuredContent.downbeats, r.downbeats);
});

test('beats 节拍检测：不同速度都锁在正确的拍点上', async t => {
  const dir = tmpDir(t, 'ob-beats-');
  for (const bpm of [95, 140, 174]) {
    const f = path.join(dir, `${bpm}.wav`);
    await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', drumExpr(bpm, 0.5, 30), f]);
    const r = await callTool('ob_frame', { mode: 'beats', src: f });
    assert.ok(Math.abs(r.bpm - bpm) < 0.6, `${bpm}: got ${r.bpm}`);
    assert.ok(Math.abs(r.downbeats[0] - 0.5) < 0.015, `${bpm}: first bar ${r.downbeats[0]}`);
  }
});

test('ob_render ops beats：切点卡到每 2 拍，文字层与音效跟着片段走，锁定段不动', async t => {
  const dir = tmpDir(t, 'ob nano 卡点 ');
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', drumExpr(128, 0.3, 20), path.join(dir, 'music 曲.wav')]);
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=25:d=16', ...enc, path.join(dir, 'a.mp4')]);
  const tlp = path.join(dir, 'tl.json');
  fs.writeFileSync(tlp, JSON.stringify({
    audio: { bgm: { src: 'music 曲.wav' } },
    clips: [[0, 1.3], [2, 3.1], [5, 6.7], [8, 8.9], [10, 11.6]].map((trim, i) => ({ id: `c${i + 1}`, src: 'a.mp4', trim })),
    texts: [{ text: '标题', start: 1.3, end: 2.4 }],
    sfx: [{ src: 'music 曲.wav', at: 3.1 }]
  }));
  const r = await callTool('ob_render', { timelinePath: tlp, ops: [{ op: 'beats', every: 2 }] });
  assert.equal(r.changed, true);
  assert.deepEqual({ bpm: r.beats.bpm, every: r.beats.every, snapped: r.beats.snapped, skipped: r.beats.skipped }, { bpm: 128, every: 2, snapped: 5, skipped: 0 });
  const tl = JSON.parse(fs.readFileSync(tlp, 'utf8'));
  const P = (60 / 128) * 2;
  let end = 0;
  for (const c of tl.clips) {
    end += c.trim[1] - c.trim[0];
    const k = Math.round((end - 0.3) / P);
    assert.ok(Math.abs(end - (0.3 + k * P)) < 0.015, `cut at ${end} is off the 2-beat grid`);
  }
  // Title spanned clip 2; the effect sat 0.7 s into clip 3.
  const starts = [0];
  tl.clips.forEach(c => starts.push(starts.at(-1) + c.trim[1] - c.trim[0]));
  assert.ok(Math.abs(tl.texts[0].start - starts[1]) < 0.002 && Math.abs(tl.texts[0].end - starts[2]) < 0.002, JSON.stringify(tl.texts));
  assert.ok(Math.abs(tl.sfx[0].at - (starts[2] + 0.7)) < 0.002, JSON.stringify(tl.sfx));

  // Locked clips keep their length; every:4 = one bar.
  const u = await callTool('ob_render', { timelinePath: tlp, ops: [{ op: 'set', clip: 1, locked: true }, { op: 'beats', every: 4 }] });
  assert.equal(u.beats.skipped, 1);
  assert.ok(u.warnings.some(w => /第 1 段未卡点/.test(w)));
  const tl2 = JSON.parse(fs.readFileSync(tlp, 'utf8'));
  assert.deepEqual(tl2.clips[0].trim, tl.clips[0].trim);

  await assert.rejects(callTool('ob_render', { timeline: { clips: tl.clips.map(c => ({ ...c, src: path.join(dir, 'a.mp4') })) }, ops: [{ op: 'beats' }] }), /audio\.bgm\.src/);
  await assert.rejects(callTool('ob_render', { timelinePath: tlp, ops: [{ op: 'beats', every: 0 }] }), /every/);
});

test('BGM from / fadeIn / fadeOut：从音乐中段起播并淡入淡出', async t => {
  const dir = tmpDir(t, 'ob-bgm-');
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=f=220:d=20', '-af', 'volume=0.5', path.join(dir, 'bed.wav')]);
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=160x90:r=25:d=4', ...enc, path.join(dir, 'v.mp4')]);
  const tlp = path.join(dir, 'tl.json');
  fs.writeFileSync(tlp, JSON.stringify({
    output: { path: 'out.mp4' },
    audio: { bgm: { src: 'bed.wav', volume: 0.5, ducking: false, from: 3, fadeIn: 1, fadeOut: 1 } },
    clips: [{ src: 'v.mp4' }]
  }));
  const r = await callTool('ob_render', { timelinePath: tlp, preview: true });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400));
  const { stdout } = await runFfmpeg(['-v', 'error', '-i', r.outputPath, '-ac', '1', '-ar', '8000', '-f', 'f32le', '-']);
  const b = Buffer.from(stdout);
  const s = new Float32Array(b.length / 4).map((_, i) => b.readFloatLE(i * 4));
  const peak = (a, z) => { let m = 0; for (let i = Math.floor(a * 8000); i < Math.min(s.length, z * 8000); i++) m = Math.max(m, Math.abs(s[i])); return m; };
  const mid = peak(1.5, 2.5);
  assert.ok(mid > 0.05, `music audible ${mid}`);
  assert.ok(peak(0, 0.1) < mid * 0.3, 'fades in');
  assert.ok(peak(3.9, 4) < mid * 0.3, 'fades out');
});

test('TTS 引擎选择：voice 命名决定引擎，Kokoro 未配置时给出指引', () => {
  const all = { kokoro: '/k/python', edgeTts: '/e/edge-tts', say: '/usr/bin/say' };
  assert.equal(pickTtsEngine({}, all), 'kokoro');
  assert.equal(pickTtsEngine({ voice: 'zh-CN-XiaoxiaoNeural' }, all), 'edge-tts');
  assert.equal(pickTtsEngine({ voice: 'Tingting' }, { say: '/usr/bin/say' }), 'macos-say');
  assert.equal(pickTtsEngine({ voice: 'Tingting' }, all), 'macos-say');
  assert.equal(pickTtsEngine({}, { edgeTts: '/e' }), 'edge-tts');
  assert.equal(pickTtsEngine({ engine: 'macos-say' }, all), 'macos-say');
  assert.throws(() => pickTtsEngine({ voice: 'zm_yunxi' }, { edgeTts: '/e' }), err => err.code === 'TOOL_MISSING' && /OB_NANO_KOKORO_PYTHON/.test(err.message));
  assert.throws(() => pickTtsEngine({}, {}), err => err.code === 'TOOL_MISSING');
  assert.throws(() => pickTtsEngine({ engine: 'piper' }, all), /未知 TTS 引擎/);
});

test('findKokoroPython：环境变量优先，其次 ~/.ob-nano/kokoro 虚拟环境（Windows 用 Scripts\\python.exe）', t => {
  const home = tmpDir(t, 'ob-home-');
  assert.equal(findKokoroPython({ env: {}, platform: 'linux', home }), null);
  const unix = path.join(home, '.ob-nano', 'kokoro', 'bin', 'python3');
  fs.mkdirSync(path.dirname(unix), { recursive: true });
  fs.writeFileSync(unix, '');
  assert.equal(findKokoroPython({ env: {}, platform: 'darwin', home }), unix);
  assert.equal(findKokoroPython({ env: {}, platform: 'win32', home }), null);
  const win = path.join(home, '.ob-nano', 'kokoro', 'Scripts', 'python.exe');
  fs.mkdirSync(path.dirname(win), { recursive: true });
  fs.writeFileSync(win, '');
  assert.equal(findKokoroPython({ env: {}, platform: 'win32', home }), win);
  assert.equal(findKokoroPython({ env: { OB_NANO_KOKORO_PYTHON: win }, platform: 'linux', home }), win);
  assert.equal(findKokoroPython({ env: { OB_NANO_KOKORO_PYTHON: path.join(home, 'missing') }, platform: 'linux', home }), null,
    'an explicit but wrong path is not silently replaced');
});

// Same request/response contract as the real bridge; tones instead of speech.
const FAKE_BRIDGE = `import fs from 'node:fs';
const req = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
if (process.env.PYTHONUTF8 !== '1') throw new Error('PYTHONUTF8 not set');
const sr = 24000, gap = Math.round(sr * req.pause);
const parts = [], segments = []; let t = 0;
req.lines.forEach((line, i) => {
  if (i) { parts.push(new Int16Array(gap)); t += gap; }
  const n = Math.round(sr * 0.2 * [...line].length);
  const a = new Int16Array(n); for (let k = 0; k < n; k++) a[k] = Math.round(8000 * Math.sin(2 * Math.PI * 300 * k / sr));
  segments.push([t / sr, (t + n) / sr]); parts.push(a); t += n;
});
const data = Buffer.concat(parts.map(p => Buffer.from(p.buffer)));
const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8);
h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(sr, 24); h.writeUInt32LE(sr * 2, 28);
h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
fs.writeFileSync(req.out, Buffer.concat([h, data]));
console.log('Loading model...');
console.log(JSON.stringify({ segments, sampleRate: sr }));
`;

test('ob_synth tts 走 Kokoro 桥接（标准 MCP stdio，假桥接脚本）：逐句时间、默认中文音色、ob_env 上报', async t => {
  const dir = tmpDir(t, 'ob nano 配音 #% ');
  const bridge = path.join(dir, 'fake bridge.mjs');
  fs.writeFileSync(bridge, FAKE_BRIDGE);
  const client = mcp({ OB_NANO_KOKORO_PYTHON: process.execPath, OB_NANO_KOKORO_BRIDGE: bridge });
  t.after(() => client.close());
  await client.init();
  const env = await client.call('ob_env', {});
  assert.ok(env.structuredContent.optional.tts.includes('kokoro'));
  const out = path.join(dir, "旁白 o'k.wav");
  const res = await client.call('ob_synth', { mode: 'tts', text: '第一句话。\r\n\n第二句 测试\n三', out });
  assert.ok(!res.isError, JSON.stringify(res));
  const r = res.structuredContent;
  assert.equal(r.engine, 'kokoro');
  assert.equal(r.voice, 'zf_xiaobei');
  assert.deepEqual(r.segments, [[0, 1], [1.3, 2.5], [2.8, 3]]);
  assert.ok(Math.abs(r.duration - 3) < 0.05, `duration ${r.duration}`);
  assert.ok(fs.existsSync(out));
  const en = await client.call('ob_synth', { mode: 'tts', text: 'hello', out: path.join(dir, 'en.wav') });
  assert.equal(en.structuredContent.voice, 'af_heart');
  assert.equal(en.structuredContent.segments, undefined, 'single line: no segments');
  assert.deepEqual(fs.readdirSync(dir).filter(n => /tmp|\.partial/i.test(n)), [], 'no temp leftovers');
});

test('Kokoro 本地缓存检测、优先选用已缓存音色与缺失模型快速报错', async t => {
  const home = tmpDir(t, 'ob-kokoro-cache-');
  const work = tmpDir(t, 'ob-kokoro-work-');
  assert.equal(resolveHfHubCache({ env: { HF_HUB_CACHE: '/a/hub' }, home }), '/a/hub');
  assert.equal(resolveHfHubCache({ env: { HF_HOME: '/b/hf' }, home }), path.join('/b/hf', 'hub'));
  assert.equal(resolveHfHubCache({ env: { XDG_CACHE_HOME: '/c/xdg' }, home }), path.join('/c/xdg', 'huggingface', 'hub'));
  assert.equal(resolveHfHubCache({ env: {}, home }), path.join(home, '.cache', 'huggingface', 'hub'));

  // Empty cache: not ready, falls back to standard defaults, and fails immediately offline / unreachable.
  assert.equal(inspectKokoroCache({ env: {}, home }).ready, false);
  assert.equal(defaultKokoroVoice('你好', { env: {}, home }), 'zf_xiaobei');
  assert.equal(defaultKokoroVoice('hello', { env: {}, home }), 'af_heart');

  await assert.rejects(
    () => kokoroSpeak({ python: process.execPath, lines: ['你好'], voice: 'zf_xiaobei', dir: work, env: { HF_HUB_OFFLINE: '1' }, home }),
    err => err.code === 'TOOL_FAILED' && /尚未下载到本机缓存/.test(err.message) && /HF_HUB_OFFLINE=1/.test(err.message)
  );

  // Populate cached model weights + voices (without zf_xiaobei).
  const modelDir = path.join(home, '.cache', 'huggingface', 'hub', 'models--hexgrad--Kokoro-82M');
  const snapDir = path.join(modelDir, 'snapshots', 'mirror-rev');
  fs.mkdirSync(path.join(modelDir, 'refs'), { recursive: true });
  fs.mkdirSync(path.join(snapDir, 'voices'), { recursive: true });
  fs.writeFileSync(path.join(modelDir, 'refs', 'main'), 'mirror-rev\r\n');
  fs.writeFileSync(path.join(snapDir, 'config.json'), '{}');
  fs.writeFileSync(path.join(snapDir, 'kokoro-v1_0.pth'), 'weights');
  fs.writeFileSync(path.join(snapDir, 'voices', 'zm_yunxi.pt'), 'v1');
  fs.writeFileSync(path.join(snapDir, 'voices', 'zf_xiaoxiao.pt'), 'v2');

  const cache = inspectKokoroCache({ env: {}, home });
  assert.equal(cache.ready, true);
  assert.deepEqual(cache.voices, ['zf_xiaoxiao', 'zm_yunxi']);
  assert.equal(defaultKokoroVoice('你好', { env: {}, home }), 'zf_xiaoxiao', '自动优先选用已缓存的中文音色');

  // Missing explicit voice with unreachable endpoint fails immediately and lists cached voices.
  await assert.rejects(
    () => kokoroSpeak({
      python: process.execPath,
      lines: ['你好'],
      voice: 'zf_xiaobei',
      dir: work,
      env: { OB_NANO_KOKORO_PROBE_SEC: '1' },
      home,
      probeEndpoint: async () => { throw new Error('connect ETIMEDOUT'); }
    }),
    err => err.code === 'TOOL_FAILED' && /zf_xiaobei/.test(err.message) && /zf_xiaoxiao、zm_yunxi/.test(err.message) && /HF_ENDPOINT/.test(err.message)
  );
});

test('标准 MCP stdio：Kokoro 模型未下载且无法连网时在数秒内快速报错，不干等数分钟', async t => {
  const dir = tmpDir(t, 'ob-kokoro-mcp-fastfail-');
  const emptyCache = path.join(dir, 'empty-hf-hub');
  fs.mkdirSync(emptyCache, { recursive: true });
  const client = mcp({
    OB_NANO_KOKORO_PYTHON: process.execPath,
    HF_HUB_CACHE: emptyCache,
    HF_ENDPOINT: 'http://127.0.0.1:1',
    OB_NANO_KOKORO_PROBE_SEC: '1',
    HTTP_PROXY: '',
    HTTPS_PROXY: '',
    ALL_PROXY: '',
    http_proxy: '',
    https_proxy: '',
    all_proxy: ''
  });
  t.after(() => client.close());
  await client.init();
  const t0 = Date.now();
  const res = await client.call('ob_synth', { mode: 'tts', text: '测试快速失败', out: path.join(dir, 'out.wav') });
  const elapsedMs = Date.now() - t0;
  assert.equal(res.isError, true);
  assert.equal(res.structuredContent.error.code, 'TOOL_FAILED');
  assert.match(res.structuredContent.error.message, /尚未下载到本机缓存/);
  assert.match(res.structuredContent.error.message, /HF_ENDPOINT/);
  assert.ok(elapsedMs < 8000, `应在数秒内失败，实际耗时 ${elapsedMs}ms`);
});
