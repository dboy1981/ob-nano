// The real whisper-cli on real speech, everything below folders with Chinese names. Runs where these are set (CI on
// Windows does when it is started by hand): OB_NANO_TEST_WHISPER (whisper-cli), OB_NANO_TEST_WHISPER_MODEL (ggml-base.bin), OB_NANO_TEST_SPEECH
// (samples/jfk.wav of whisper.cpp).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runFfmpeg } from '../src/ffmpeg.js';
import { parseSrt } from '../src/subtitles.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');
const { OB_NANO_TEST_WHISPER: whisper, OB_NANO_TEST_WHISPER_MODEL: model, OB_NANO_TEST_SPEECH: speech } = process.env;

test('真实 whisper-cli：用户目录、模型、临时目录和素材都含中文，照常找到、转写，译文字幕按说话时间出现', { skip: !(whisper && model && speech) && '没有指定真实的 whisper-cli、模型和语音' }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 真实转写 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const home = path.join(dir, '用户 小明');
  const temp = path.join(home, '临时');
  const models = path.join(home, '.ob-nano', 'models');
  for (const d of [temp, models]) fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(model, path.join(models, path.basename(model)));
  const voice = path.join(dir, '演讲 原声.wav');
  fs.copyFileSync(speech, voice);
  const video = path.join(dir, '演讲 画面.mp4');
  await runFfmpeg(['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x284:rate=24:duration=11', '-i', speech,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video]);
  const env = { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: temp, TEMP: temp, TMP: temp, OB_ROOTS: dir };
  for (const key of ['OB_NANO_WHISPER', 'OB_NANO_WHISPER_MODEL', 'OB_NANO_WHISPER_LANG', 'OB_NANO_WHISPER_PROMPT']) delete env[key];
  // On Windows as the setup guide says: whisper-cli.exe and its DLLs in ~/.ob-nano/bin, found without any setting.
  // Not fs.cpSync: it fails for such folders on Windows (Node.js #63970).
  if (process.platform === 'win32') {
    const bin = path.join(home, '.ob-nano', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    for (const name of fs.readdirSync(path.dirname(whisper))) fs.copyFileSync(path.join(path.dirname(whisper), name), path.join(bin, name));
  } else env.OB_NANO_WHISPER = whisper;
  const call = (name, args) => {
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n';
    const { result } = JSON.parse(execFileSync(process.execPath, ['--no-warnings', BIN, 'mcp'], { cwd: dir, env, input, encoding: 'utf8', timeout: 300_000 }));
    assert.ok(!result.isError, result.content[0].text.slice(0, 800));
    return result.structuredContent;
  };

  const { optional } = call('ob_env', {});
  assert.equal(optional.whisper, true);
  assert.equal(optional.whisperModel, path.basename(model));

  const item = call('ob_inspect', { path: voice, transcribe: 'true' }).items[0];
  assert.match(item.transcript, /ask not what your country can do for you/i, JSON.stringify(item));
  const words = JSON.parse(fs.readFileSync(item.transcriptPath, 'utf8')).segments.flatMap(s => s.words);
  const at = (word, n = 0) => words.filter(w => w.w.toLowerCase().startsWith(word))[n].s;
  t.diagnostic(words.map(w => `${w.w}@${w.s}`).join(' '));
  // Heard in the recording; whisper's usual times are further off.
  for (const [got, want] of [[at('and'), 0.3], [at('ask'), 3.3], [at('what'), 5.4], [at('ask', 1), 8.2]]) {
    assert.ok(Math.abs(got - want) < 0.4, `${got} vs ${want}`);
  }

  call('ob_inspect', { path: video, transcribe: 'true' });
  const { srtPath } = call('ob_render', { draftOnly: true, timeline: { output: { path: path.join(dir, '成片.mp4'), aspect: '9:16' },
    clips: [{ src: video, dialogue: '所以，我的美国同胞们，不要问国家能为你做什么，要问你能为国家做什么。' }] } });
  const cues = parseSrt(fs.readFileSync(srtPath, 'utf8'));
  t.diagnostic(cues.map(c => `${c.start}-${c.end} ${c.text}`).join(' | '));
  assert.ok(Math.abs(cues[0].start - 0.33) < 0.4 && cues.at(-1).end > 9.5 && cues.at(-1).end <= 11.05, JSON.stringify(cues));
});
