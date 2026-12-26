// Written dialogue follows the pauses in the recorded speech instead of being spread evenly.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runFfmpeg } from '../src/ffmpeg.js';
import { alignDialogueToRanges, detectSpeechRanges, splitDialogueClauses } from '../src/subtitles.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');
const SPEECH = [[0.4, 1.5], [3.5, 4.9]];
const cues = (text, ranges, duration = 5, offset = 0, opts) => alignDialogueToRanges(text, ranges, duration, offset, opts).map(c => [c.start, c.end, c.text]);

test('字幕对齐：停顿明显时按逗号分条，长短台词的后半句都在开口时出现', () => {
  assert.deepEqual(cues('今天先到这里，明天我们再继续吧。', SPEECH), [[0.4, 1.5, '今天先到这里，'], [3.5, 4.9, '明天我们再继续吧。']]);
  assert.deepEqual(cues('今天的工作就先到这里吧，明天上午我们再继续。', SPEECH, 5, 10),
    [[10.4, 11.5, '今天的工作就先到这里吧，'], [13.5, 14.9, '明天上午我们再继续。']]);
  // Dashes and full stops are pauses too, and numbers are never split.
  assert.deepEqual(cues('留着呢——就等你来看。', SPEECH).map(c => c[0]), [0.4, 3.5]);
  assert.deepEqual(cues('一共1,000元，明天10:30交。', SPEECH).map(c => c[2]), ['一共1,000元，', '明天10:30交。']);
});

test('字幕对齐：没有明显停顿保持原样，句中停顿不硬拆，短促杂音不算开口', () => {
  // A breath of 0.3 s is not a pause.
  assert.deepEqual(cues('今天先到这里，明天我们再继续吧。', [[0.4, 1.5], [1.8, 3.2]]), [[0.4, 3.2, '今天先到这里，明天我们再继续吧。']]);
  assert.deepEqual(cues('这支针剂不是退烧药。快把它交出来！', [[0, 1.5]], 1.6).map(c => c[2]), ['这支针剂不是退烧药。', '快把它交出来！']);
  // No punctuation where the speaker stops: one cue over both parts.
  assert.deepEqual(cues('我不知道。', [[0, 0.4], [1.1, 1.7]], 2), [[0, 1.7, '我不知道。']]);
  // A prop put down before the line starts.
  assert.deepEqual(cues('今天先到这里，明天我们再继续吧。', [[0, 0.3], [1.2, 2.5], [3.3, 4.8]]).map(c => c[0]), [1.2, 3.3]);
  // A real one-word opening is kept, and stays long enough to read.
  assert.deepEqual(cues('不，你听我说完再走。', [[0, 0.3], [1, 2.8]], 3), [[0, 0.6, '不，'], [1, 2.8, '你听我说完再走。']]);
  // Nothing detected: the line covers the clip.
  assert.deepEqual(cues('测试。', [], 2), [[0.08, 1.92, '测试。']]);
  assert.deepEqual(cues('', SPEECH), []);
});

test('标准 MCP stdio：ob_render 写出的 SRT 按真实停顿分条，裁切与变速后仍对齐', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 字幕 #% o'k "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, '人声 1.mp4');
  await runFfmpeg(['-nostdin', '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=160x284:rate=24:duration=5',
    '-f', 'lavfi', '-i', "aevalsrc='(between(t,0.4,1.5)+between(t,3.5,4.9))*0.5*sin(2*PI*440*t)':s=48000:d=5",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);
  const render = (name, clip) => {
    const args = { finish: true, timeline: {
      output: { path: path.join(dir, name), aspect: '9:16', resolution: '540p' },
      audio: { loudnorm: false }, subtitles: { mode: 'soft_srt' },
      clips: [{ src, dialogue: '今天先到这里，明天我们再继续吧。', ...clip }]
    } };
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ob_render', arguments: args } }) + '\n';
    const raw = execFileSync(process.execPath, ['--no-warnings', BIN, 'mcp'], { cwd: dir, env: { ...process.env, OB_ROOTS: dir }, input, encoding: 'utf8', timeout: 90_000 });
    const { result } = JSON.parse(raw);
    assert.ok(!result.isError, result.content[0].text.slice(0, 400));
    const srt = fs.readFileSync(result.structuredContent.srtPath, 'utf8');
    return [...srt.matchAll(/(\d+):(\d+):(\d+),(\d+) -->/g)].map(m => Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000);
  };
  const near = (got, want) => {
    assert.equal(got.length, want.length, JSON.stringify(got));
    want.forEach((w, i) => assert.ok(Math.abs(got[i] - w) < 0.12, `${JSON.stringify(got)} vs ${JSON.stringify(want)}`));
  };
  near(render('a.mp4', {}), [0.4, 3.5]);
  near(render('b.mp4', { trim: [0.2, 5], speed: 1.25 }), [0.16, 2.64]);
});

test('字幕切句：中文双省略号、连用标点与闭引号不被拆成孤立标点', () => {
  assert.deepEqual(splitDialogueClauses('不愧是……老沈的徒弟。'), ['不愧是……', '老沈的徒弟。']);
  assert.deepEqual(splitDialogueClauses('真的吗？！快跑！'), ['真的吗？！', '快跑！']);
  assert.deepEqual(splitDialogueClauses('他说：“停手。”然后走了。'), ['他说：“停手。”', '然后走了。']);
  assert.deepEqual(splitDialogueClauses('……——！？'), []);
  assert.deepEqual(cues('不愧是……老沈的徒弟。', [[4.2, 5.9]], 6).map(c => c[2]), ['不愧是……', '老沈的徒弟。']);
});

test('人声 VAD 与静态图报错：过滤前导低频环境底噪，并明确提示静态图需先转 2.5D', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-vad-still-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // 0-3.8s: heavy low-frequency rumble (110Hz @ -18dB) + high hiss; 3.8-5.2s: strong 440Hz vocal tone.
  const rainClip = path.join(dir, 'rain_late_line.mp4');
  await runFfmpeg(['-nostdin', '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=160x284:rate=24:duration=5.5',
    '-f', 'lavfi', '-i', "aevalsrc='0.12*sin(2*PI*110*t)+0.02*sin(2*PI*5000*t)+between(t,3.8,5.2)*0.45*sin(2*PI*440*t)':s=48000:d=5.5",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', rainClip]);
  const ranges = await detectSpeechRanges(rainClip, 5.5);
  assert.equal(ranges.length, 1, JSON.stringify(ranges));
  assert.ok(ranges[0][0] >= 3.6 && ranges[0][0] <= 4.0, `unexpected speech start: ${JSON.stringify(ranges)}`);

  // Still image directly in clips[] should fail with actionable guidance instead of "时长无效".
  const still = path.join(dir, 'still.png');
  await runFfmpeg(['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=160x284:d=0.1', '-frames:v', '1', still]);
  const input = JSON.stringify({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'ob_render', arguments: { dryRun: true, timeline: { output: { path: path.join(dir, 'out.mp4') }, clips: [{ src: still }] } } }
  }) + '\n';
  const raw = execFileSync(process.execPath, ['--no-warnings', BIN, 'mcp'], { cwd: dir, env: { ...process.env, OB_ROOTS: dir }, input, encoding: 'utf8', timeout: 60_000 });
  const { result } = JSON.parse(raw);
  assert.ok(result.isError, 'still image clip should return tool error');
  const errMsg = JSON.parse(result.content[0].text).error.message;
  assert.match(errMsg, /静态图片.*ob_synth\(mode="25d"\)/);
});
