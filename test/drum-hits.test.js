import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { locateTools, probeMedia, runFfmpeg } from '../src/ffmpeg.js';
import { callTool } from '../src/mcp-server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');
const { chrome } = locateTools();

// Hits off any tempo grid: [seconds, level, Hz].
const HITS = [[0.5, 1, 55], [0.9, 0.5, 55], [1.13, 0.3, 3000], [1.7, 0.8, 55], [2.45, 0.25, 3000], [2.6, 0.6, 55],
  [3.3, 1, 55], [3.42, 0.3, 3000], [4.1, 0.4, 55]];
const drums = HITS.map(([t, g, hz]) => `${g * 0.8}*sin(2*PI*${hz}*(t-${t}))*exp(-25*(t-${t}))*gte(t\\,${t})`).join('+');
const PAD = '+0.08*sin(2*PI*220*t)+0.08*sin(2*PI*277*t)+0.08*sin(2*PI*330*t)';
const HISS = '+0.03*(random(0)-0.5)';

function tmpDir(t, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), label));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const lavfi = (graph, file, extra = []) => runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', graph, ...extra, file]);

function mcpCall(name, args) {
  const input = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }
  ].map(m => JSON.stringify(m)).join('\n') + '\n';
  const stdout = execFileSync(process.execPath, ['--no-warnings', BIN, 'mcp'], { cwd: ROOT, input, encoding: 'utf8', timeout: 120_000 });
  return stdout.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)).find(m => m.id === 2).result;
}

function assertHits(hits, label) {
  assert.equal(hits.length, HITS.length, `${label}: ${JSON.stringify(hits)}`);
  HITS.forEach(([t, level, hz], i) => {
    assert.ok(Math.abs(hits[i].t - t) < 0.012, `${label}: ${hits[i].t} 应为 ${t}`);
    assert.ok(Math.abs(hits[i].strength - level) < 0.1, `${label}: ${t} 秒的强度 ${hits[i].strength} 应接近 ${level}`);
    assert.equal(hits[i].low, hz < 160, `${label}: ${t} 秒的低音标记`);
  });
}

test('ob_frame beats 的 out（标准 MCP 与 CLI 一致）：完整节拍、每个鼓点的时间、强弱与低音', async t => {
  const dir = tmpDir(t, 'ob nano 鼓点 #% ');
  const src = path.join(dir, "曲 o'k.wav");
  await lavfi(`aevalsrc='${drums}':s=44100:d=6`, src);
  const out = path.join(dir, 'data 表', 'hits.json');
  const res = mcpCall('ob_frame', { mode: 'beats', src, out });
  assert.ok(!res.isError, JSON.stringify(res));
  const r = res.structuredContent;
  const saved = JSON.parse(fs.readFileSync(out, 'utf8'));
  assertHits(saved.hits, 'MCP');
  assert.equal(path.resolve(path.dirname(out), saved.src), path.resolve(path.dirname(out), '..', path.basename(src)));
  assert.equal(r.hitCount, HITS.length);
  assert.equal(r.lowHitCount, HITS.filter(h => h[2] < 160).length);
  assert.equal(r.beatCount, saved.beats.length);
  assert.ok(!('hits' in r) && !('beats' in r), '回执只给数量');

  const argsFile = path.join(dir, 'args.json');
  const cliOut = path.join(dir, 'cli.json');
  fs.writeFileSync(argsFile, JSON.stringify({ mode: 'beats', src, out: cliOut }));
  execFileSync(process.execPath, ['--no-warnings', BIN, 'call', 'ob_frame', argsFile], { cwd: ROOT, encoding: 'utf8', timeout: 120_000 });
  assert.deepEqual(JSON.parse(fs.readFileSync(cliOut, 'utf8')).hits, saved.hits);

  const plain = await callTool('ob_frame', { mode: 'beats', src });
  assert.ok(Array.isArray(plain.beats) && !('hits' in plain) && !('hitCount' in plain), '不传 out 时回执不变');
  await assert.rejects(async () => {
    const bad = await callTool('ob_frame', { mode: 'beats', src, out: path.join(dir, 'x.txt') });
    if (bad.error || bad.ok === false) throw Error(JSON.stringify(bad));
  }, /\.json/);
});

test('beats 鼓点：垫音和底噪下不漏不偏，静音、长音与噪声不误报', async t => {
  const dir = tmpDir(t, 'ob-hits-');
  const hitsOf = async (name, graph) => {
    const src = path.join(dir, `${name}.wav`);
    const out = path.join(dir, `${name}.json`);
    await lavfi(graph, src);
    const r = await callTool('ob_frame', { mode: 'beats', src, out });
    return { r, hits: JSON.parse(fs.readFileSync(out, 'utf8')).hits };
  };
  assertHits((await hitsOf('hiss', `aevalsrc='${drums}${HISS}':s=44100:d=6`)).hits, '底噪');
  // The held chord itself starts at 0 s, which may count as an attack.
  assertHits((await hitsOf('pad', `aevalsrc='${drums}${PAD}':s=44100:d=6`)).hits.filter(h => h.t > 0.1), '垫音');
  for (const [name, graph] of Object.entries({
    silence: 'anullsrc=r=44100:cl=mono:d=6',
    tone: 'sine=440:d=6',
    swell: "aevalsrc='0.4*sin(2*PI*330*t)*(0.5-0.5*cos(2*PI*t/3))':s=44100:d=6",
    white: 'anoisesrc=d=6:a=0.3:c=white:seed=3',
    brown: 'anoisesrc=d=6:a=0.3:c=brown:seed=3'
  })) {
    const { r, hits } = await hitsOf(name, graph);
    assert.deepEqual(hits.filter(h => h.t > 0.1), [], name);
    if (name === 'silence') assert.ok(r.warnings.length, '没有鼓点时给出提醒');
  }
});

test('按鼓点点亮配方：文档里的网页能渲染成透明灯光层，并在鼓点时刻亮起', { skip: chrome ? false : '本机没有 Chrome' }, async t => {
  const dir = tmpDir(t, 'ob nano 点亮 ');
  const skill = fs.readFileSync(path.join(ROOT, 'skills', 'ob-nano-playbooks', 'SKILL.md'), 'utf8');
  const html = /## 13\.[\s\S]*?```html\r?\n([\s\S]*?)```/.exec(skill)[1];
  const fx = path.join(dir, 'fx');
  fs.mkdirSync(fx);
  fs.writeFileSync(path.join(fx, 'lights.html'), html);
  await lavfi('color=c=0xffcc66:s=270x480', path.join(fx, 'full.png'), ['-frames:v', '1']);
  await lavfi('color=c=0x806030:s=270x480', path.join(fx, 'half.png'), ['-frames:v', '1']);
  const music = path.join(dir, '曲.wav');
  await lavfi(`aevalsrc='${drums}':s=44100:d=6`, music);
  await callTool('ob_frame', { mode: 'beats', src: music, out: path.join(dir, 'hits.json') });
  const { hits } = JSON.parse(fs.readFileSync(path.join(dir, 'hits.json'), 'utf8'));
  const [a, b] = [hits[0], hits[3]];
  const layer = path.join(fx, 'lights.mov');
  const made = await callTool('ob_synth', {
    mode: 'html', htmlPath: path.join(fx, 'lights.html'), transparent: true, animate: true, duration: 2.4, fps: 25, aspect: '9:16', resolution: '540p',
    params: {
      regions: { left: [[0.1, 0.2], [0.4, 0.2], [0.4, 0.8], [0.1, 0.8]], right: [[0.6, 0.2], [0.9, 0.2], [0.9, 0.8], [0.6, 0.8]] },
      cues: [{ at: a.t, region: 'left', plate: 'half', strength: a.strength }, { at: b.t, region: 'right', strength: b.strength }]
    },
    out: layer
  });
  assert.ok(!made.warnings?.length, JSON.stringify(made.warnings));
  const base = path.join(dir, 'base.mp4');
  await lavfi('color=c=0x101020:s=540x960:r=25:d=2.4', base, ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p']);
  const film = path.join(dir, 'film.mp4');
  const r = await callTool('ob_render', {
    finish: true,
    timeline: {
      output: { path: film, aspect: '9:16', resolution: '540p', fps: 25 },
      clips: [{ src: base, trim: [0, 2.4], audio: { mode: 'mute' } }],
      overlays: [{ src: layer, start: 0, widthRatio: 1, x: '0', y: '0' }],
      audio: { bgm: { src: music, from: 0, volume: 1, ducking: false } }
    }
  });
  assert.ok(r.done, JSON.stringify(r));
  const { width, height } = (await probeMedia(film)).video;
  const luma = async (x, at) => {
    const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', '-ss', String(at), '-i', film, '-frames:v', '1', '-vf',
      `crop=${Math.round(width * 0.1 / 2) * 2}:${Math.round(height * 0.1 / 2) * 2}:${Math.round(width * x)}:${Math.round(height * 0.45)},scale=1:1,format=gray`, '-f', 'rawvideo', '-']);
    return Buffer.from(stdout)[0];
  };
  const [left, right] = [0.2, 0.7];
  assert.ok(await luma(left, a.t - 0.08) < 50, '左侧在鼓点前是暗的');
  assert.ok(await luma(left, a.t + 0.16) > 80, '左侧在鼓点后亮起');
  assert.ok(await luma(right, b.t - 0.08) < 50, '右侧还没到鼓点，保持暗');
  assert.ok(await luma(right, b.t + 0.16) > 150, '右侧在鼓点后亮起');
  assert.ok(await luma(0.45, b.t + 0.16) < 50, '区域之外保持原画面');
});
