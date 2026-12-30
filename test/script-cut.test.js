import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fileFingerprint } from '../src/cache.js';
import { runFfmpeg } from '../src/ffmpeg.js';
import { soundOf } from '../src/han-sounds.js';
import { callTool } from '../src/mcp-server.js';
import { denoiseDelay, measureVoiceSync, musicBelowVoice, noiseProfile, STEM_RATE, voiceChain, voiceShift } from '../src/mix-check.js';
import { checkScript, planScriptCut, scriptPieces } from '../src/script-match.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');

// One word per character, 0.2 s each.
const say = (text, at, each = 0.2) => [...text].map((w, i) => ({ s: Number((at + i * each).toFixed(3)), e: Number((at + (i + 1) * each).toFixed(3)), w, p: 0.9 }));
const spans = lines => lines.map(ws => [ws[0].s, ws.at(-1).e]);

const SCRIPT = '今天我们来讲一枚银币。\r\n它的图案是谁画的？\r\n答案就在这本日记里。\r\n这一句根本没有念。\r\n';
const FIRST = [say('大家好欢迎回来', 0.3), say('今天我们来讲', 2.4), say('今天我們來講一枚銀幣', 4.2), say('它的圖案是誰畫的', 7), say('它的途按是谁话的', 9.4)];
const SECOND = [say('答案就在这本日记里', 0.6)];

async function record(file, lines, duration, { late = 0, noise = 0 } = {}) {
  const on = spans(lines).map(([a, b]) => `between(t,${a + late},${b + late})`).join('+');
  // A swell per syllable, so there are onsets to compare.
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=160x284:rate=24:duration=${duration}`,
    '-f', 'lavfi', '-i', `aevalsrc='(${on})*0.5*sin(2*PI*440*t)*abs(sin(PI*(t-${late})*(2.5+sin(t*1.7))))+${noise}*(random(0)-0.5)':s=48000:d=${duration}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '1', '-shortest', file]);
}

function cacheTranscript(file, lines) {
  const dir = path.join(path.dirname(file), '.ob-cache', 'transcripts');
  fs.mkdirSync(dir, { recursive: true });
  const segments = lines.map(words => ({ start: words[0].s, end: words.at(-1).e, text: words.map(w => w.w).join(''), words }));
  fs.writeFileSync(path.join(dir, `${path.basename(file)}-fixture.json`), JSON.stringify({
    v: 3, file: fileFingerprint(file), language: 'zh', text: segments.map(s => s.text).join(''), segments
  }));
}

async function project(t, timeline = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 提词稿 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await record(path.join(dir, '第一段.mp4'), FIRST, 12);
  await record(path.join(dir, '第二段.mp4'), SECOND, 4);
  cacheTranscript(path.join(dir, '第一段.mp4'), FIRST);
  cacheTranscript(path.join(dir, '第二段.mp4'), SECOND);
  fs.writeFileSync(path.join(dir, '提词 稿.txt'), SCRIPT);
  const timelinePath = path.join(dir, 'timeline.json');
  fs.writeFileSync(timelinePath, JSON.stringify({
    output: { path: '成片.mp4', aspect: '9:16', resolution: '720p' }, clips: [{ src: '第一段.mp4' }, { src: '第二段.mp4' }], ...timeline
  }));
  return { dir, timelinePath, read: () => JSON.parse(fs.readFileSync(timelinePath, 'utf8')) };
}

// Stand-in for whisper-cli that always hears `lines`. Returns the environment that selects it.
function fakeWhisper(dir, lines) {
  const ms = s => Math.round(s * 1000);
  const fixture = path.join(dir, 'heard.json');
  fs.writeFileSync(fixture, Buffer.from(JSON.stringify({
    result: { language: 'zh' },
    transcription: lines.map(ws => ({
      text: ws.map(w => w.w).join(''), offsets: { from: ms(ws[0].s), to: ms(ws.at(-1).e) },
      tokens: ws.map(w => ({ text: w.w, offsets: { from: ms(w.s), to: ms(w.e) }, p: 0.9 }))
    }))
  }), 'utf8'));
  const model = path.join(dir, 'ggml-fake.bin');
  fs.writeFileSync(model, 'model');
  const bin = path.join(dir, 'fake-whisper');
  fs.writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs');
let args = process.argv.slice(2);
if (args[0]?.startsWith('@')) args = fs.readFileSync(args[0].slice(1), 'utf8').trimEnd().split('\\n');
fs.copyFileSync(${JSON.stringify(fixture)}, args[args.indexOf('-of') + 1] + '.json');
`);
  fs.chmodSync(bin, 0o755);
  return { OB_NANO_WHISPER: bin, OB_NANO_WHISPER_MODEL: model };
}

function stdio(t, env = {}) {
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  t.after(() => child.kill());
  const pending = new Map();
  createInterface({ input: child.stdout }).on('line', line => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  });
  let seq = 0;
  const req = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => reject(new Error(`${method} 超时`)), 120_000);
    pending.set(id, msg => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  return { req, call: async (name, args) => (await req('tools/call', { name, arguments: args })).result.structuredContent };
}

test('读音：繁简、同音字、平翘舌与前后鼻音算同一个音，拉丁词只看大小写', () => {
  for (const [a, b] of [['银', '銀'], ['图', '途'], ['是', '四'], ['京', '金'], ['OBS', 'obs']]) assert.equal(soundOf(a), soundOf(b), a + b);
  assert.notEqual(soundOf('银'), soundOf('币'));
});

test('按稿选段：每句取最后一遍完整的，指定 takes / keep 可改，没念的句子要报出来', () => {
  const clips = [{ words: FIRST.flat(), speech: spans(FIRST) }, { words: SECOND.flat(), speech: spans(SECOND) }];
  const plan = planScriptCut(SCRIPT, clips, { soundOf });
  assert.equal(plan.lines[0].start > 3.9 && plan.lines[0].start < 4.3, true, JSON.stringify(plan.lines[0]));
  assert.equal(plan.lines[1].takes, 2);
  assert.ok(plan.lines[1].start > 9, JSON.stringify(plan.lines[1]));
  assert.equal(plan.lines[2].clip, 1);
  assert.match(plan.lines[3].missing.join(''), /这一句根本没有念/);
  assert.equal(plan.adlibs.length, 1);
  const pieces = scriptPieces(plan);
  assert.ok(pieces.every((p, i) => p.end > p.start && (!i || p.clip > pieces[i - 1].clip || p.start >= pieces[i - 1].end)));
  assert.ok(!pieces.some(p => p.clip === 0 && p.start < 3.9), '开场白和念错的开头不留');

  const other = planScriptCut(SCRIPT, clips, { soundOf, takes: { 2: 1 }, keep: [1] });
  assert.ok(other.lines[1].start < 8, JSON.stringify(other.lines[1]));
  assert.ok(scriptPieces(other)[0].start < 0.6);
});

test('对稿检查：漏词和重复都给出文字和秒数，同音字、繁体不误报', () => {
  const good = [...say('今天我們來講一枚銀幣', 0), ...say('它的途按是谁话的', 2.4), ...say('答案就在这本日记里', 4.4)];
  const read = SCRIPT.split('\r\n').slice(0, 3).join('\n');
  const ok = checkScript(read, good, soundOf);
  assert.deepEqual([ok.missing, ok.repeated], [[], []]);
  const bad = checkScript(read, [...say('今天我們來講一枚銀幣', 0), ...say('它的图案', 2.4), ...say('它的图案是谁画的', 3.6), ...say('答案就在里', 5.6)], soundOf);
  assert.equal(bad.missing.length, 1);
  assert.match(bad.missing[0].missing, /这本日记/);
  assert.ok(Math.abs(bad.missing[0].at - 6.4) < 0.5, JSON.stringify(bad.missing));
  assert.equal(bad.repeated.length, 1);
  assert.ok(bad.repeated[0].at >= 1.9 && bad.repeated[0].end <= 3.7, JSON.stringify(bad.repeated));
});

test('标准 MCP stdio：给提词稿 → 选段 → 剪辑 → 渲染，字幕用稿子原文，声音画面对齐；换输出名不重编画面', async t => {
  const { dir, timelinePath, read } = await project(t, { audio: { voiceEnhance: true }, sfx: [], subtitles: { cues: [{ start: 1, end: 2, text: '旧字幕' }] } });
  const { req, call } = stdio(t);
  await req('initialize', { protocolVersion: '2025-06-18' });
  const { tools } = (await req('tools/list')).result;
  assert.ok(tools.find(x => x.name === 'ob_compile').inputSchema.properties.script);

  const review = await call('ob_compile', { timelinePath, script: '提词 稿.txt' });
  assert.equal(review.mode, 'script_cut', JSON.stringify(review));
  assert.deepEqual(review.script.map(l => l.takes ?? 0).slice(1, 3), [2, 1]);
  assert.deepEqual(review.missing.map(m => m.line), [4]);
  assert.equal(review.extras.length, 1);
  const brief = await call('ob_compile', { timelinePath, script: '提词 稿.txt', detail: 'summary' });
  assert.ok(brief.reportPath);

  const stale = await req('tools/call', { name: 'ob_render', arguments: { timelinePath, ops: [{ ...review.suggestedOps[0], scriptRev: 'x' }] } });
  assert.equal(stale.result.isError, true);
  const cut = await call('ob_render', { timelinePath, expect: review.rev, ops: review.suggestedOps });
  assert.equal(cut.clips.length, review.pieces);
  const tl = read();
  assert.equal(tl.clips.map(c => c.dialogue).join('').replace(/\s/g, ''), '今天我们来讲一枚银币。它的图案是谁画的？答案就在这本日记里。');
  assert.equal(tl.subtitles.cues, undefined);

  const out = await call('ob_render', { timelinePath });
  assert.equal(out.done, true, JSON.stringify(out));
  assert.match(fs.readFileSync(out.srtPath, 'utf8'), /今天我们来讲一枚银币/);
  assert.ok(out.voiceSync?.clips >= 1, JSON.stringify(out));
  assert.ok(Math.abs(out.voiceSync.maxOffsetMs) <= 20, JSON.stringify(out.voiceSync));
  assert.equal(out.balance, undefined);

  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', "aevalsrc='0.3*sin(2*PI*220*t)':s=48000:d=20", path.join(dir, '配乐.wav')]);
  await call('ob_render', { timelinePath, ops: [{ op: 'settings', output: { path: '配乐版.mp4' }, audio: { bgm: { src: '配乐.wav', volume: 0.05 } } }] });
  const scored = await call('ob_render', { timelinePath });
  assert.equal(scored.done, true, JSON.stringify(scored));
  assert.equal(scored.segments.renderedThisCall, 0, JSON.stringify(scored.segments));
  assert.ok(Number.isFinite(scored.balance?.voiceOverMusicDb), JSON.stringify(scored));
  assert.ok(fs.existsSync(path.join(dir, '成片.mp4')));

  await call('ob_render', { timelinePath, ops: [{ op: 'undo' }] });
});

test('CLI 与 MCP 等价：ob_compile script 结果一致；稿子和素材对不上会明说', async t => {
  const { dir, timelinePath } = await project(t);
  const args = path.join(dir, 'args.json');
  fs.writeFileSync(args, JSON.stringify({ timelinePath, script: SCRIPT }));
  const cli = JSON.parse(execFileSync(process.execPath, ['--no-warnings', BIN, 'call', 'ob_compile', args, '--json'], { cwd: ROOT, encoding: 'utf8' }));
  const mcp = await callTool('ob_compile', { timelinePath, script: SCRIPT });
  assert.deepEqual(cli.script, mcp.script);
  assert.deepEqual(cli.suggestedOps, mcp.suggestedOps);
  await assert.rejects(callTool('ob_compile', { timelinePath, script: '毫不相干的另外一篇文章，谈论天气与足球。' }), /对不上/);
  await assert.rejects(callTool('ob_render', { timelinePath, ops: [...mcp.suggestedOps, { op: 'split', at: 1 }] }), err => err.code === 'INVALID' || /单独/.test(err.message));
});

test('ob_inspect 对稿（标准 MCP stdio）：长台词漏字、重说都给出文字和秒数', { skip: process.platform === 'win32' && '假 whisper-cli 是 shebang 脚本，Windows 不能直接执行' }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 对稿 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const film = path.join(dir, '样片.mp4');
  const heard = [say('今天我们来讲一枚银币', 0.4), say('它的图案', 3), say('它的图案是谁画的', 4.4), say('答案就在里', 6.6)];
  await record(film, heard, 9);
  const { req, call } = stdio(t, fakeWhisper(dir, heard));
  await req('initialize', { protocolVersion: '2025-06-18' });
  const r = await call('ob_inspect', { inputs: [{ path: film, expectedLine: SCRIPT.split('\r\n').slice(0, 3).join('\r\n') }], transcribe: 'true' });
  const item = r.items[0];
  assert.ok(item.issues.some(i => i.code === 'LINE_MISSING'), JSON.stringify(item));
  assert.match(item.issues.find(i => i.code === 'LINE_MISSING').msg, /说了两遍/);
  assert.match(item.scriptCheck.missing[0].missing, /这本日记/);
  assert.ok(item.scriptCheck.repeated[0].at > 2 && item.scriptCheck.repeated[0].end < 4.7, JSON.stringify(item.scriptCheck));
});

test('剪辑时字幕 cues 跟着画面走；贴着片段边缘剪不留一两帧的残片', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano cues '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await record(path.join(dir, 'a.mp4'), [say('一二三四五', 0)], 6);
  const timelinePath = path.join(dir, 'timeline.json');
  const write = () => fs.writeFileSync(timelinePath, JSON.stringify({
    output: { path: 'o.mp4', aspect: '9:16', resolution: '720p' }, clips: [{ src: 'a.mp4', trim: [0, 3] }, { src: 'a.mp4', trim: [3, 6] }],
    subtitles: { cues: [{ start: 0.2, end: 0.8, text: '前' }, { start: 1.2, end: 1.8, text: '中' }, { start: 4, end: 5, text: '后' }] }
  }));
  const cues = () => JSON.parse(fs.readFileSync(timelinePath, 'utf8')).subtitles.cues.map(c => [c.text, Number(c.start.toFixed(2)), Number(c.end.toFixed(2))]);
  write();
  await callTool('ob_render', { timelinePath, ops: [{ op: 'cut', start: 1, end: 2 }] });
  assert.deepEqual(cues(), [['前', 0.2, 0.8], ['后', 3, 4]]);
  write();
  await callTool('ob_render', { timelinePath, ops: [{ op: 'move', clip: 2, to: 1 }] });
  assert.deepEqual(cues(), [['后', 1, 2], ['前', 3.2, 3.8], ['中', 4.2, 4.8]]);
  write();
  const r = await callTool('ob_render', { timelinePath, ops: [{ op: 'cut', start: 2, end: 2.95 }] });
  assert.equal(r.clips.length, 2, JSON.stringify(r.clips));
});

test('声音检查：能量出错位、音量差；分段降噪按各自噪声底，降噪不再拖慢声音', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano sync '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [good, bad] = ['good.mp4', 'bad.mp4'].map(f => path.join(dir, f));
  const lines = [say('一二三四五六七八', 0.4), say('九十一二三四五', 3.1)];
  await record(good, lines, 6);
  await record(bad, lines, 6, { late: 0.2 });
  const clips = [{ n: 1, file: good, from: 0, to: 5.5, at: 0 }];
  assert.ok(Math.abs((await measureVoiceSync(good, clips)).maxOffsetMs) <= 5);
  assert.ok(Math.abs((await measureVoiceSync(bad, clips)).maxOffsetMs - 200) <= 25);
  assert.equal(voiceShift(new Float32Array(STEM_RATE), new Float32Array(STEM_RATE)).sure, 0);

  const tone = level => Float32Array.from({ length: STEM_RATE * 4 }, (_, i) => level * Math.sin(i / 3));
  assert.ok(Math.abs(musicBelowVoice(tone(0.4), tone(0.1), [[0, 4]]).voiceOverMusicDb - 12) < 0.5);

  const late = await denoiseDelay();
  assert.ok(late >= 0 && late < 0.2);
  // A hum below 200 Hz and next to nothing above: the profile must say so, and the chain must follow the recording.
  const room = level => noiseProfile(Float32Array.from({ length: 48000 }, (_, i) => level * Math.sin(2 * Math.PI * 125 * i / 48000) + 1e-4 * Math.sin(i * i)));
  const hum = room(0.02);
  assert.ok(Math.abs(hum.floor + 37) < 1.5, JSON.stringify(hum));
  assert.equal(hum.bands.length, 15);
  assert.ok(hum.bands[1] - hum.bands[9] > 30, JSON.stringify(hum));
  assert.match(voiceChain({ noise: hum, late: 0.025 }), /apad=pad_dur=0\.025,afftdn=nr=12:nf=-[\d.]+:nt=custom:bn=[-\d.|]+,atrim=start=0\.025/);
  assert.notEqual(voiceChain({ noise: hum }), voiceChain({ noise: room(0.05) }));
  assert.match(voiceChain({ noise: { floor: null } }), /afftdn=nr=12:nf=-35,/);
  assert.doesNotMatch(voiceChain({ noise: { floor: -75, bands: hum.bands } }), /afftdn/);
  assert.deepEqual(noiseProfile(new Float32Array(10)), { floor: null });
  assert.doesNotMatch(voiceChain({ denoise: false }), /afftdn/);
  const cleaned = path.join(dir, 'cleaned.wav');
  await runFfmpeg(['-y', '-v', 'error', '-i', good, '-af', voiceChain({ noise: hum, late }), cleaned]);
  assert.ok(Math.abs((await measureVoiceSync(cleaned, clips)).maxOffsetMs) <= 5);
});
