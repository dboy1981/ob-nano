// Subtitles appear and disappear with the voice: the original line, its translation, a new voice, and written times.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { cacheDir, fileFingerprint, writeJsonCache } from '../src/cache.js';
import { runFfmpeg } from '../src/ffmpeg.js';
import { alignLine, lineLimit, settleWords, speechUnits, splitDialogueClauses, strayCues, syncCues } from '../src/subtitle-align.js';
import { parseSrt, wrapAvoidEdgePunctuation } from '../src/subtitles.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');
// One timed word per character, punctuation on the character before it, as the transcript has them.
const say = (text, s, e) => [...text.matchAll(/[\p{L}\p{N}][^\p{L}\p{N}]*/gu)]
  .map(([w], i, all) => ({ w, s: s + (e - s) * i / all.length, e: s + (e - s) * (i + 1) / all.length }));
const SPOKEN = [...say('你怎么又来了？', 1, 2), ...say('我说过，这里不欢迎你。', 2.3, 5), ...say('走。', 7, 7.4), ...say('再也别回来了。', 7.6, 9)];
const starts = cues => cues.map(c => c.start);
const near = (got, want, tolerance = 0.12) => {
  assert.equal(got.length, want.length, JSON.stringify(got));
  want.forEach((w, i) => assert.ok(Math.abs(got[i] - w) <= tolerance, `${JSON.stringify(got)} vs ${JSON.stringify(want)}`));
};
const ordered = cues => cues.forEach((c, i) => assert.ok(c.end > c.start && (!i || c.start >= cues[i - 1].end - 1e-6), JSON.stringify(cues)));

test('原文字幕：按每个字的说话时间出现和消失，个别字听错不影响', () => {
  const cues = alignLine('你怎么又来啦？我说过，这里不欢迎你。走！再也别回来了。', { words: SPOKEN, start: 0, end: 10 });
  near(starts(cues), [1, 2.3, 7, 7.6]);
  near(cues.map(c => c.end), [2, 5, 7.6, 9]);
  // Extra speech before a repeated word does not pull the line away from where it is said.
  const again = [...say('好', 0.5, 0.8), ...say('那个我想想', 1, 3), ...say('好，我们走。', 6, 8)];
  near(starts(alignLine('好，我们走。', { words: again, start: 0, end: 10 })), [6]);
});

test('译文字幕：逐句跟着原句出现和消失，合并句子也不串位，句号和单词间空格正确', () => {
  const cues = alignLine("You again? I told you: leave. Go. And don't you ever come back.", { words: SPOKEN, start: 0, end: 10 });
  assert.deepEqual(cues.map(c => c.text), ['You again?', 'I told you: leave.', 'Go.', "And don't you ever come back."]);
  near(starts(cues), [1, 2.3, 7, 7.6]);
  near([cues[1].end, cues[3].end], [5, 9]);
  const merged = alignLine("You again? I told you: leave. Go, and don't ever come back.", { words: SPOKEN, start: 0, end: 10 });
  near(starts(merged), [1, 2.3, 7]);
  assert.deepEqual(splitDialogueClauses('Mr. Lee paid $3.50, right? I know him. He left.'), ['Mr. Lee paid $3.50, right?', 'I know him.', 'He left.']);
  assert.equal(lineLimit('Hello there', 16), 32);
  assert.equal(lineLimit('你好 OK', 16), 16);
  ordered(cues);
});

test('转写把下一句的首字贴在上一句末尾时，字幕等到真正开口才出现', () => {
  const words = [...say('你怎么又来了？', 1.2, 2), { w: '我', s: 2, e: 2.09 }, ...say('说过，这里不欢迎你。', 5.1, 6.4)];
  const cues = alignLine('你怎么又来了？我说过，这里不欢迎你。', { words: settleWords(words), start: 0, end: 8 });
  near(starts(cues), [1.2, 5.05]);
  near(cues.map(c => c.end), [2, 6.4]);
});

test('现成字幕的时间：只指出真对不上的，按人声重排后顺序和文字不变', () => {
  const units = speechUnits(SPOKEN);
  const cue = (text, start, end) => ({ text, start, end });
  const good = [cue('You again?', 1, 2.2), cue('I told you,', 2.3, 3.4), cue('leave.', 3.4, 5.4), cue("Don't come back.", 7, 9.3)];
  assert.deepEqual(strayCues(good, units), []);
  const late = [cue('You again?', 2.4, 3.2), cue('I told you: leave.', 4, 6.5), cue('Go.', 9.4, 9.8), cue("Don't come back.", 9.9, 11.5)];
  assert.ok(strayCues(late, units).length >= 2);
  const synced = syncCues(late, { units, words: SPOKEN, end: 10 });
  assert.deepEqual(synced.map(c => c.text), late.map(c => c.text));
  near(starts(synced), [1, 2.3, 7, 7.6], 0.25);
  ordered(synced);
  assert.deepEqual(syncCues(late, { units: [], end: 10 }), late);
});

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 对齐 #% o'k "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  const sound = (...ranges) => `(${ranges.map(([a, b]) => `between(t,${a},${b})`).join('+') || '0'})*0.5*sin(2*PI*440*t)`;
  const video = (name, seconds, expr) => runFfmpeg(['-nostdin', '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `testsrc2=size=160x284:rate=24:duration=${seconds}`, '-f', 'lavfi', '-i', `aevalsrc='${expr}':s=48000:d=${seconds}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file(name)]);
  const audio = (name, seconds, expr) => runFfmpeg(['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', `aevalsrc='${expr}':s=48000:d=${seconds}`, file(name)]);
  // What ob_inspect leaves behind after a transcription.
  const transcript = (name, words) => writeJsonCache(path.join(cacheDir(dir, 'transcripts'), `${name.replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 40)}-test.json`), {
    v: 3, file: fileFingerprint(file(name)), language: 'zh', text: words.map(w => w.w).join(''),
    segments: [{ start: words[0].s, end: words.at(-1).e, text: words.map(w => w.w).join(''), words }]
  });
  const render = (timeline, args = {}) => {
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ob_render', arguments: { draftOnly: true, ...args,
      timeline: { output: { path: file('out.mp4'), aspect: '9:16' }, ...timeline } } } }) + '\n';
    const raw = execFileSync(process.execPath, ['--no-warnings', BIN, 'mcp'], { cwd: dir, env: { ...process.env, OB_ROOTS: dir }, input, encoding: 'utf8', timeout: 90_000 });
    const { result } = JSON.parse(raw);
    assert.ok(!result.isError, result.content[0].text.slice(0, 400));
    const reply = result.structuredContent;
    return { reply, cues: reply.srtPath ? parseSrt(fs.readFileSync(reply.srtPath, 'utf8')) : [] };
  };
  return { file, sound, video, audio, transcript, render };
}

test('标准 MCP stdio：背景音乐盖住停顿时，译文仍按转写对齐；没转写会提醒；镜头切开后不挤在前一段', async t => {
  const { file, video, transcript, render } = project(t);
  await video('人声 1.mp4', 10, '0.4*sin(2*PI*440*t)');
  const src = file('人声 1.mp4');
  const dialogue = "You again? I told you: leave. Go. And don't you ever come back.";
  assert.match(render({ clips: [{ src, dialogue: 'You again?' }] }).reply.qcWarnings.join('\n'), /背景声盖住.*ob_inspect/);
  transcript('人声 1.mp4', SPOKEN);
  near(starts(render({ clips: [{ src, dialogue }] }).cues), [1, 2.3, 7, 7.6]);
  near(starts(render({ clips: [{ src, dialogue, trim: [0.5, 10], speed: 1.25 }] }).cues), [0.4, 1.44, 5.2, 5.68]);
  // The silence between 5.2 and 6.8 is cut out; the line stays on the first piece.
  const split = render({ clips: [{ src, dialogue, trim: [0, 5.2] }, { src, trim: [6.8, 10] }] }).cues;
  assert.equal(split.length, 4, JSON.stringify(split));
  near(starts(split), [1, 2.3, 5.4, 6]);
  // The original line runs on as well, but a line that is over leaves the next piece to its transcript.
  const pieces = [{ src, trim: [0, 5.2] }, { src, trim: [6.8, 10] }];
  const original = line => render({ clips: [{ ...pieces[0], dialogue: line }, pieces[1]] }).cues.map(c => c.text);
  assert.deepEqual(original('你怎么又来了？我说过，这里不欢迎你。走。再也别回来了。'), ['你怎么又来了？', '我说过，这里不欢迎你。', '走。', '再也别回来了。']);
  assert.deepEqual(original('你怎么又来了？我说过，这里不欢迎你。'), ['你怎么又来了？', '我说过，这里不欢迎你。', '走', '再也别回来了']);
});

test('标准 MCP stdio：原声静音换成译制旁白，字幕跟旁白走，多段旁白都算', async t => {
  const { file, sound, video, audio, render } = project(t);
  await video('take.mp4', 8, sound([0.2, 3]));
  await audio('vo1.wav', 1.5, sound([0.1, 1.4]));
  await audio('vo2.wav', 1.5, sound([0.1, 1.4]));
  const { cues } = render({
    clips: [{ src: file('take.mp4'), dialogue: 'You came back. I knew it.', audio: { mode: 'mute' } }],
    audio: { voiceover: [{ src: file('vo1.wav'), at: 1 }, { src: file('vo2.wav'), at: 5 }] }
  });
  near(starts(cues), [1.1, 5.1]);
  near(cues.map(c => c.end), [2.4, 6.4]);
});

test('标准 MCP stdio：译文 SRT 时间不准会提醒并给出一键修正，sync 后跟上人声，设 false 不再提醒', async t => {
  const { file, sound, video, render } = project(t);
  await video('take.mp4', 10, sound([1, 2], [3.5, 5], [7, 9]));
  fs.writeFileSync(file('en 译文.srt'), '1\r\n00:00:02,200 --> 00:00:03,200\r\nYou again?\r\n\r\n2\r\n00:00:05,300 --> 00:00:06,600\r\nI told you to leave.\r\n\r\n3\r\n00:00:09,100 --> 00:00:09,900\r\nDo not ever come back here.\r\n');
  const clips = [{ src: file('take.mp4') }];
  const subtitles = { srtPath: file('en 译文.srt') };
  const { reply } = render({ clips, subtitles }, { draftOnly: false, dryRun: true });
  assert.match(reply.warnings.join('\n'), /字幕和说话时间对不上/);
  assert.deepEqual(reply.suggestedOps.find(o => o.subtitles), { op: 'settings', subtitles: { sync: true } });
  near(starts(render({ clips, subtitles }).cues), [2.2, 5.3, 9.1], 0.001);
  const synced = render({ clips, subtitles: { ...subtitles, sync: true } });
  near(starts(synced.cues), [1, 3.5, 7]);
  near(synced.cues.map(c => c.end), [2, 5, 9]);
  assert.deepEqual(synced.reply.cueSync, { total: 3, moved: 3 });
  assert.doesNotMatch(render({ clips, subtitles: { ...subtitles, sync: false } }).reply.qcWarnings.join('\n'), /对不上/);
});

test('中文分词换行与中英混排原稿纠错对齐：不劈词且保留原声时间', () => {
  const devWrapped = wrapAvoidEdgePunctuation('你需要注册一个开发者账号才能继续操作', 16).split('\n');
  assert.equal(devWrapped.length, 2, JSON.stringify(devWrapped));
  assert.ok(devWrapped.some(line => line.includes('开发者')), `开发者不应被劈开: ${JSON.stringify(devWrapped)}`);

  const numUnitWrapped = wrapAvoidEdgePunctuation('支持4K分辨率和120帧每秒的高清输出', 16).split('\n');
  assert.equal(numUnitWrapped.length, 2, JSON.stringify(numUnitWrapped));
  assert.ok(numUnitWrapped.some(line => line.includes('120帧')), `数字与单位不应被劈开: ${JSON.stringify(numUnitWrapped)}`);
  assert.ok(numUnitWrapped.some(line => line.includes('分辨率')), `分辨率不应被劈开: ${JSON.stringify(numUnitWrapped)}`);

  // Explicit manual semantic break is preserved as-is.
  assert.equal(wrapAvoidEdgePunctuation('你需要注册一个\n开发者账号才能继续操作', 16), '你需要注册一个\n开发者账号才能继续操作');

  // Corrected mixed Chinese/English script aligns to Whisper words even when English terms were misheard as Chinese homophones.
  const heard = [
    ...say('我们用克劳德扣调用', 0.6, 2.2),
    { w: 'M', s: 2.2, e: 2.35 }, { w: 'C', s: 2.35, e: 2.5 }, { w: 'P', s: 2.5, e: 2.65 },
    ...say('协议，', 2.65, 3.1),
    ...say('然后打开终端测试。', 3.8, 5.2)
  ];
  const corrected = alignLine('我们用 Claude Code 调用 MCP 协议，然后打开终端测试。', { words: heard, start: 0, end: 6 });
  assert.deepEqual(corrected.map(c => c.text), ['我们用 Claude Code 调用 MCP 协议，', '然后打开终端测试。']);
  near(starts(corrected), [0.6, 3.8], 0.15);
  near(corrected.map(c => c.end), [3.1, 5.2], 0.15);
});
