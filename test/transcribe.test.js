import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runFfmpeg } from '../src/ffmpeg.js';
import { callTool } from '../src/mcp-server.js';
import { dropSoundTags, dtwPreset, dtwWords, isSoundTag, parseWhisperJson, plainModelPath, transcribeMedia, wordsToSegments } from '../src/transcribe.js';

// whisper.cpp writes token text as raw bytes; build fixtures the same way (latin1 = byte-for-byte).
const bytes = s => Buffer.from(s, 'utf8').toString('latin1');
const tok = (text, from, to, p = 0.9) => ({ text, offsets: { from, to }, p });

function whisperFixture() {
  const ni = bytes('你');
  return {
    result: { language: 'zh' },
    transcription: [
      {
        offsets: { from: 0, to: 2600 },
        tokens: [
          tok('[_BEG_]', 0, 0),
          tok(ni.slice(0, 2), 100, 300),        // "你" split across two tokens
          tok(ni.slice(2), 300, 400),
          tok(bytes('好'), 400, 700),
          tok(bytes('。'), 700, 750),
          tok(bytes('今天'), 900, 1300, 0.4),
          tok(bytes('拍'), 1300, 1500),
          tok(bytes('日落'), 1500, 1900),
          tok(bytes('，'), 1900, 1950),
          tok('[_TT_100]', 2600, 2600)
        ]
      },
      {
        offsets: { from: 3000, to: 5000 },
        tokens: [
          tok(' Sunset', 3000, 3400),
          tok(' timest', 3500, 3800),
          tok('amps', 3800, 4100),
          tok('.', 4100, 4200),
          tok(' Done', 4900, 5000)
        ]
      }
    ]
  };
}

test('parseWhisperJson：重组被拆开的 UTF-8 字、标点归前词、英文子词合并、跳过特殊 token', () => {
  const raw = Buffer.from(JSON.stringify(whisperFixture()), 'latin1');
  const { language, words } = parseWhisperJson(raw);
  assert.equal(language, 'zh');
  assert.deepEqual(words.map(w => w.w), ['你', '好。', '今天', '拍', '日落，', 'Sunset', 'timestamps.', 'Done']);
  assert.deepEqual(words[0], { s: 0.1, e: 0.4, w: '你', p: 0.9, g: 0 });
  assert.equal(words[2].p, 0.4);

  const segs = wordsToSegments(words);
  assert.deepEqual(segs.map(s => [s.start, s.end, s.text]), [
    [0.1, 0.75, '你好。'],
    [0.9, 1.95, '今天拍日落，'],          // long pause before "Sunset" splits the segment
    [3, 4.2, 'Sunset timestamps.'],
    [4.9, 5, 'Done']
  ]);
});

test('声音标注不算人声：整段都是标注才去掉，被停顿拆开的也认得，正常台词原样保留', () => {
  for (const tag of ['(Bell)', ' [Music] ', '（铃声）', '【掌声】', '*sighs*', '♪', '♪♪', '(soft music) (rain)', '[BLANK_AUDIO]', '。']) assert.equal(isSoundTag(tag), true, tag);
  for (const said of ['你好', '(Bell) 你好', '♪ 一闪一闪 ♪', '3', 'Hello (laughs)', '（没有说完']) assert.equal(isSoundTag(said), false, said);

  const seg = text => ({ text });
  const left = (...texts) => dropSoundTags(texts.map(seg)).map(s => s.text);
  assert.deepEqual(left('(soft', 'music)', '你好。', '(Bell)'), ['你好。']);
  assert.deepEqual(left('（没有说完', '后面还有话'), ['（没有说完', '后面还有话']);
  assert.deepEqual(left('你好', '再见'), ['你好', '再见']);
});

test('精确计时：按模型名启用；整句落在真正开口处，句尾最后一个字不拖到下一句', () => {
  const presets = { 'ggml-base.bin': 'base', 'ggml-small.en.bin': 'small.en', 'ggml-large-v3-turbo-q5_0.bin': 'large.v3.turbo', 'ggml-large-v2.bin': 'large.v2', 'ggml-large.bin': null, 'ggml-fake.bin': null, 'custom.bin': null };
  for (const [name, preset] of Object.entries(presets)) assert.equal(dtwPreset(path.join('models', name)), preset, name);

  // Measured by whisper base on speech at 1.2-2.24 and 5.05-6.44 s, with music under it. Its usual times came out as 0 and 3.6.
  const said = [['你', 1.32], ['怎么', 1.64], ['又', 1.86], ['来了?', 2.48], ['我', 5.14], ['说', 5.3], ['过', 5.5], ['这里', 5.84], ['不', 6.04], ['欢', 6.22], ['迎', 6.38], ['你。', 8.4]]
    .map(([w, d], i) => ({ w, d, s: i / 2, e: i / 2 + 0.5, p: 1, g: 0 }));
  const music = wordsToSegments(dtwWords(said, [[0, 20]]));
  assert.deepEqual(music.map(s => s.text), ['你怎么又来了?', '我说过这里不欢迎你。']);
  [[1.2, 2.24], [5.05, 6.44]].forEach(([a, b], i) => {
    assert.ok(Math.abs(music[i].start - a) < 0.15 && Math.abs(music[i].end - b) < 0.35, JSON.stringify(music[i]));
  });
  const clean = wordsToSegments(dtwWords(said, [[1.2, 2.24], [5.05, 6.44], [8.3, 10]]));
  assert.deepEqual(clean.map(s => s.end), [2.24, 6.44]);
  // "Americans, ask not": both words after the pause were measured on the second one.
  const speech = [['fellow', 1.58], ['Americans,', 2.3], ['ask', 4.2], ['not', 4.2], ['what', 5.56]].map(([w, d], i) => ({ w, d, s: i, e: i + 1, p: 1, g: 0 }));
  assert.equal(dtwWords(speech, [[0.33, 2.29], [3.29, 4.43], [5.19, 7.5]])[2].s, 3.29);
  assert.ok(dtwWords(speech, [[0, 8]])[2].s > 3.2);
  assert.equal(dtwWords(said.map(({ d, ...w }) => w)), null, '没有精确时间就用原来的办法');
});

test('旧版 whisper-cli 不认识精确计时参数时自动退回，照常转写', { skip: process.platform === 'win32' && '假 whisper-cli 是 shebang 脚本，Windows 不能直接执行' }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 旧版 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = writeFakeWhisper(dir);
  fs.writeFileSync(bin, fs.readFileSync(bin, 'utf8').replace('const wav =', "if (args.includes('-nfa')) process.exit(0);\nif (args.includes('-dtw')) process.exit(1);\nconst wav ="));
  fs.writeFileSync(path.join(dir, 'ggml-base.bin'), 'model');
  withEnv(t, { OB_NANO_WHISPER: bin, OB_NANO_WHISPER_MODEL: path.join(dir, 'ggml-base.bin'), OB_NANO_WHISPER_LANG: undefined, OB_NANO_WHISPER_PROMPT: undefined });
  const voice = path.join(dir, 'voice.wav');
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=500:duration=5.5', voice]);
  const { items } = await callTool('ob_inspect', { path: voice, transcribe: 'true' });
  assert.equal(items[0].segments.length, 4);
  const calls = fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(calls.map(a => [a.includes('-dtw'), a.includes('-nfa')]), [[true, true], [true, false], [false, false]]);
});

test('Windows：参数经 UTF-8 文件传入，中文模型路径和提示词不乱码；太旧的版本退回直接传参', { skip: process.platform === 'win32' && '假 whisper-cli 是 shebang 脚本，Windows 不能直接执行' }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 用户 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = writeFakeWhisper(dir);
  const model = path.join(dir, '模型', 'ggml-fake.bin');
  fs.mkdirSync(path.dirname(model));
  fs.writeFileSync(model, 'model');
  withEnv(t, { OB_NANO_WHISPER: bin, OB_NANO_WHISPER_MODEL: model, OB_NANO_WHISPER_LANG: undefined, OB_NANO_WHISPER_PROMPT: '第一行\n第二行' });
  const voice = path.join(dir, '人声.wav');
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=500:duration=5.5', voice]);
  const calls = () => fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').trim().split('\n').map(l => JSON.parse(l));

  assert.equal((await transcribeMedia(voice, { duration: 5.5, platform: 'win32' })).segments.length, 4);
  assert.deepEqual(calls()[0], ['@args.txt']);
  const args = calls()[1];
  assert.equal(args[args.indexOf('-m') + 1], 'model.bin', '临时目录和模型没有共同的中文上级时，换成纯英文名');
  // The usual place: the Chinese user name is above both the model and the temporary folder.
  const home = path.join(dir, '小明');
  const temp = path.join(home, 'AppData', 'Local', 'Temp', 'ob-asr');
  const usual = path.join(home, '.ob-nano', 'models', 'ggml-base.bin');
  for (const d of [temp, path.dirname(usual)]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(usual, 'model');
  assert.equal(plainModelPath(temp, usual), path.join('..', '..', '..', '..', '.ob-nano', 'models', 'ggml-base.bin'));
  assert.deepEqual(fs.readdirSync(temp), []);
  assert.equal(args[args.indexOf('--prompt') + 1], '第一行 第二行');
  assert.deepEqual([args[args.indexOf('-f') + 1], args[args.indexOf('-of') + 1]], ['in.wav', 'out']);

  // Before v1.7 "@args.txt" is just a missing input file.
  fs.rmSync(path.join(dir, '.ob-cache'), { recursive: true });
  fs.rmSync(path.join(dir, 'calls.log'));
  fs.writeFileSync(bin, fs.readFileSync(bin, 'utf8').replace("if (args[0]?.startsWith('@'))", "if (args[0]?.startsWith('@')) process.exit(2);\nif (false)"));
  assert.equal((await transcribeMedia(voice, { duration: 5.5, platform: 'win32' })).segments.length, 4);
  assert.deepEqual(calls().map(a => a[0]), ['@args.txt', '-m']);
});

function writeFakeWhisper(dir) {
  // Stand-in for whisper-cli: records its arguments and writes the fixture to <-of>.json.
  const fixture = path.join(dir, 'fixture.json');
  fs.writeFileSync(fixture, Buffer.from(JSON.stringify(whisperFixture()), 'latin1'));
  const bin = path.join(dir, 'fake-whisper');
  fs.writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs');
let args = process.argv.slice(2);
const log = () => fs.appendFileSync(${JSON.stringify(path.join(dir, 'calls.log'))}, JSON.stringify(args) + '\\n');
log();
if (args[0]?.startsWith('@')) { args = fs.readFileSync(args[0].slice(1), 'utf8').trimEnd().split('\\n'); log(); }
const wav = args[args.indexOf('-f') + 1];
if (!fs.statSync(wav).size || !fs.statSync(args[args.indexOf('-m') + 1]).size) process.exit(3);
fs.copyFileSync(${JSON.stringify(fixture)}, args[args.indexOf('-of') + 1] + '.json');
`);
  fs.chmodSync(bin, 0o755);
  return bin;
}

function withEnv(t, vars) {
  const prev = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  t.after(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

test('ob_inspect 转写：时间戳分句、写入 .ob-cache 并复用、模型变更重算、音频文件可转写、未配置时提示', { skip: process.platform === 'win32' && '假 whisper-cli 是 shebang 脚本，Windows 不能直接执行' }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 转写 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const model = path.join(dir, 'ggml-fake.bin');
  fs.writeFileSync(model, 'model-v1');
  withEnv(t, {
    OB_NANO_WHISPER: writeFakeWhisper(dir),
    OB_NANO_WHISPER_MODEL: model,
    OB_NANO_WHISPER_LANG: undefined,
    OB_NANO_WHISPER_PROMPT: undefined
  });

  const clip = path.join(dir, '中文 镜头.mp4');
  await runFfmpeg([
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=24:duration=5.5',
    '-f', 'lavfi', '-i', 'sine=frequency=300:duration=5.5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip
  ]);
  const voice = path.join(dir, 'voice.m4a');
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=500:duration=2', '-c:a', 'aac', voice]);
  const calls = () => fs.readFileSync(path.join(dir, 'calls.log'), 'utf8').trim().split('\n').map(l => JSON.parse(l));

  const first = await callTool('ob_inspect', { inputs: [{ path: clip, expectedLine: '你好' }, { path: voice }], transcribe: 'true' });
  const [video, audio] = first.items;
  assert.equal(video.verdict, 'review', '听到的比剧本多出几句，要人听一下');
  assert.ok(video.issues.some(i => i.code === 'LINE_MISMATCH'));
  assert.equal(video.language, 'zh');
  assert.equal(video.transcript, '你好。今天拍日落，Sunset timestamps.Done');
  assert.deepEqual(video.segments[0], { start: 0.1, end: 0.75, text: '你好。' });
  assert.equal(video.segments.length, 4);
  assert.ok(video.lineMatch > 0);
  assert.match(video.transcriptPath, /\.ob-cache[\\/]transcripts[\\/]中文_镜头\.mp4-[0-9a-f]+\.json$/);
  const saved = JSON.parse(fs.readFileSync(video.transcriptPath, 'utf8'));
  assert.deepEqual(saved.segments[2].words.map(w => w.w), ['Sunset', 'timestamps.']);
  assert.equal(audio.kind, 'audio');
  assert.equal(audio.verdict, 'ok');
  assert.equal(audio.segments.length, 4);
  assert.deepEqual(audio.issues, []);

  const args = calls()[0];
  assert.deepEqual(args.slice(args.indexOf('-l'), args.indexOf('-l') + 2), ['-l', 'auto']);
  assert.ok(args.includes('-ojf'));
  assert.ok(args.includes('--prompt'), 'Simplified-Chinese prompt is sent by default');
  assert.equal(calls().length, 2);

  // Second run is served from the cache without calling whisper.
  const again = await callTool('ob_inspect', { path: clip });
  assert.equal(again.items[0].transcript, video.transcript);
  assert.equal(calls().length, 2);

  // Changing the model invalidates the cache; transcribe:false skips ASR entirely.
  fs.writeFileSync(model, 'model-v2-different-size');
  await callTool('ob_inspect', { path: clip });
  assert.equal(calls().length, 3);
  const off = await callTool('ob_inspect', { path: clip, transcribe: 'false' });
  assert.equal(off.items[0].transcript, undefined);
  assert.equal(calls().length, 3);

  // Without a model, explicit transcription reports why instead of failing silently.
  process.env.OB_NANO_WHISPER_MODEL = path.join(dir, 'missing.bin');
  const missing = await callTool('ob_inspect', { path: clip, transcribe: 'true' });
  assert.equal(missing.items[0].verdict, 'ok');
  assert.ok(missing.items[0].issues.some(i => i.code === 'ASR_UNAVAILABLE'));
  const auto = await callTool('ob_inspect', { path: clip });
  assert.ok(!auto.items[0].issues.some(i => i.code === 'ASR_UNAVAILABLE'));
});

test('findWhisperModel：环境变量优先，否则按偏好从 ~/.ob-nano/models 选模型', async t => {
  const { findWhisperModel } = await import('../src/ffmpeg.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.equal(findWhisperModel({ env: {}, home }), null);
  const models = path.join(home, '.ob-nano', 'models');
  fs.mkdirSync(models, { recursive: true });
  for (const n of ['ggml-tiny.bin', 'ggml-base.bin', 'notes.txt']) fs.writeFileSync(path.join(models, n), 'x');
  assert.equal(findWhisperModel({ env: {}, home }), path.join(models, 'ggml-base.bin'));
  fs.writeFileSync(path.join(models, 'ggml-large-v3-turbo-q5_0.bin'), 'x');
  assert.equal(findWhisperModel({ env: {}, home }), path.join(models, 'ggml-large-v3-turbo-q5_0.bin'));
  assert.equal(findWhisperModel({ env: { OB_NANO_WHISPER_MODEL: path.join(models, 'ggml-tiny.bin') }, home }), path.join(models, 'ggml-tiny.bin'));
  assert.equal(findWhisperModel({ env: { OB_NANO_WHISPER_MODEL: path.join(home, 'nope.bin') }, home }), null);
});
