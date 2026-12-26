import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fileFingerprint } from '../src/cache.js';
import { findRetakes } from '../src/cut-review.js';
import { runFfmpeg } from '../src/ffmpeg.js';
import { callTool } from '../src/mcp-server.js';
import { remapDriftedSegments, snapWordsToSpeech, transcriptCues } from '../src/transcribe.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');

const w = (s, e, word, g = 0) => ({ s, e, w: word, p: 0.9, g });

test('transcriptCues：按句、按分句、按停顿和字数切字幕，映射到成片时间', () => {
  const words = [
    w(1.0, 1.4, '今天'), w(1.4, 1.8, '我们'), w(1.8, 2.0, '来讲,'), w(2.0, 2.4, '剪辑。'),
    w(3.5, 3.7, '好'),                                     // after a 1.1 s pause
    w(5.0, 5.5, '这是一个非常非常长的句子'), w(5.5, 6.0, '需要换行显示。')
  ];
  const cues = transcriptCues(words, { from: 0.5, to: 6.2, speed: 1, offset: 10, maxChars: 12 });
  assert.deepEqual(cues.map(c => c.text), ['今天我们来讲', '剪辑', '好', '这是一个非常非常长的句子', '需要换行显示']);
  assert.deepEqual([cues[0].start, cues[0].end], [10.5, 11.5]);   // (1.0..2.0) - 0.5 + 10
  assert.ok(cues[2].end - cues[2].start > 0.599, 'short cues get time to be read');
  // Speed and source range are honoured; words outside the clip are dropped.
  const fast = transcriptCues(words, { from: 1.8, to: 2.4, speed: 2, offset: 0 });
  // Short clauses (under 4 characters) stay with the next one instead of flashing by.
  assert.deepEqual(fast.map(c => [c.text, c.start, c.end]), [['来讲，剪辑', 0, 0.3]]);   // never past the clip end
  assert.equal(transcriptCues([w(0, 0.4, '首先,'), w(0.4, 0.8, '导入。')]).at(0).text, '首先，导入');
});

test('转写词时间：漂进停顿的整句按语音重排，被挤到上一句末尾的词挪到下一段语音', () => {
  // whisper put the 2nd sentence inside a 2.4 s pause (3.5–5.9); real speech is 5.9–6.5 and 6.9–11.
  const drifted = [w(0, 3.4, '大家好。'), w(3.46, 4.4, '首先,'), w(4.4, 5.7, '把素材'), w(5.9, 8, '导入'), w(8, 11, '时间线。')];
  const speech = [[0, 3.46], [5.9, 6.5], [6.9, 11]];
  const fixed = snapWordsToSpeech(remapDriftedSegments(drifted, speech), speech);
  assert.deepEqual(fixed[0], drifted[0], 'well-timed words are untouched');
  assert.ok(fixed[1].s >= 5.9 && fixed[1].s < 6.0, `首先 starts with the real speech: ${fixed[1].s}`);
  assert.ok(fixed.every(x => speech.some(([a, b]) => x.s >= a - 1e-6 && x.s < b)), 'every word starts inside speech');
  assert.ok(fixed.every((x, i) => i === 0 || x.s >= fixed[i - 1].s), 'order is kept');

  // "今天" squeezed to 12 ms at the end of a take, though it opens the retake after the pause.
  const squeezed = [w(1.3, 1.99, '讲。'), w(1.99, 2.002, '今天'), w(3.0, 3.3, '我们')];
  const moved = snapWordsToSpeech(squeezed, [[0.6, 2.01], [2.63, 4]]);
  assert.equal(moved[1].s, 2.63);
});

async function makeTake(file, duration, speech, { noise = 0 } = {}) {
  const on = speech.map(([a, b]) => `between(t,${a},${b})`).join('+');
  const audio = noise
    ? `aevalsrc='(${on})*0.5*sin(2*PI*440*t)+${noise}*(random(0)-0.5)':s=48000:d=${duration}`
    : `aevalsrc='(${on})*0.5*sin(2*PI*440*t)':s=48000:d=${duration}`;
  await runFfmpeg([
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `testsrc2=size=160x284:rate=24:duration=${duration}`,
    '-f', 'lavfi', '-i', audio,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '1', '-shortest', file
  ]);
}

function cacheTranscript(file, sentences) {
  const dir = path.join(path.dirname(file), '.ob-cache', 'transcripts');
  fs.mkdirSync(dir, { recursive: true });
  const segments = sentences.map(ws => ({
    start: ws[0][0], end: ws.at(-1)[1], text: ws.map(x => x[2]).join(''),
    words: ws.map(([s, e, word]) => ({ s, e, w: word, p: 0.9 }))
  }));
  fs.writeFileSync(path.join(dir, `${path.basename(file)}-fixture.json`), JSON.stringify({
    v: 3, file: fileFingerprint(file), language: 'zh', text: segments.map(s => s.text).join(''), segments
  }));
}

test('口播粗剪：语气词、重说、口吃、长停顿一次修干净，字幕跟着真实台词走', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 口播 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const take = path.join(dir, 'take.mp4');
  await makeTake(take, 10, [[0.2, 0.5], [1.0, 2.2], [2.8, 4.4], [4.55, 4.75], [4.85, 6.4], [8.6, 9.4]]);
  cacheTranscript(take, [
    [[0.2, 0.5, '嗯,']],
    [[1.0, 1.4, '今天'], [1.4, 1.8, '我们'], [1.8, 2.2, '来讲。']],                     // false start
    [[2.8, 3.2, '今天'], [3.2, 3.6, '我们'], [3.6, 4.0, '来讲'], [4.0, 4.4, '剪辑，']],    // the retake
    [[4.55, 4.75, '我，'], [4.85, 5.4, '我觉得'], [5.4, 5.9, '节奏'], [5.9, 6.4, '重要。']],
    [[8.6, 9.4, '就这样。']]                                                          // after a 2.2 s pause
  ]);
  const tlPath = path.join(dir, 'timeline.json');
  fs.writeFileSync(tlPath, JSON.stringify({ output: { path: 'cut.mp4', aspect: '9:16', resolution: '720p' }, clips: [{ src: 'take.mp4' }] }));

  const r = await callTool('ob_compile', { timelinePath: tlPath });
  assert.deepEqual(r.issues.map(i => i.code).sort(), ['FILLER', 'LONG_PAUSE', 'RETAKE', 'STUTTER']);
  assert.match(r.issues.find(i => i.code === 'RETAKE').msg, /今天我们来讲/);
  assert.equal(r.script.length, 5);
  assert.deepEqual(r.script[2], { id: 3, duration: 1.6, at: 2.8, end: 4.4, clip: 1, text: '今天我们来讲剪辑，' });
  // Filler + false start + the silence between them collapse into a new in-point before the retake.
  assert.deepEqual(r.suggestedOps, [
    { op: 'cut', start: 6.65, end: 8.35 },
    { op: 'cut', start: 4.53, end: 4.83 },
    { op: 'set', clip: 1, start: 2.68 }
  ]);

  const applied = await callTool('ob_render', { timelinePath: tlPath, ops: r.suggestedOps });
  const ids = applied.clips.map(c => c.id).filter(Boolean);
  assert.equal(new Set(ids).size, ids.length, `clip ids stay unique: ${ids}`);
  const after = await callTool('ob_compile', { timelinePath: tlPath });
  assert.equal(after.score, 100, JSON.stringify(after.issues));
  assert.ok(!after.issues.some(i => i.severity !== 'info'));
  assert.deepEqual(after.script.map(x => x.text), ['今天我们来讲剪辑，', '我觉得节奏重要。', '就这样。']);

  // Subtitles come from the transcript (no dialogue written), placed on the edited timeline.
  const dry = await callTool('ob_render', { timelinePath: tlPath, dryRun: true });
  assert.equal(dry.transcriptClips, 3);
  assert.equal(dry.cueCount, 3);
  const out = await callTool('ob_render', { timelinePath: tlPath });
  assert.equal(out.done, true);
  const srt = fs.readFileSync(out.srtPath, 'utf8');
  assert.match(srt, /00:00:00,120 --> 00:00:01,720\n今天我们来讲剪辑/);
  assert.match(srt, /00:00:01,870 --> [\d:,]+\n我觉得节奏重要/);
  assert.match(srt, /00:00:03,920 --> [\d:,]+\n就这样/);

  // Written dialogue wins unless subtitles.source says otherwise.
  const tl = JSON.parse(fs.readFileSync(tlPath, 'utf8'));
  tl.clips[0].dialogue = '台本上的台词。';
  fs.writeFileSync(tlPath, JSON.stringify(tl));
  assert.equal((await callTool('ob_render', { timelinePath: tlPath, dryRun: true })).transcriptClips, 2);
  tl.subtitles = { source: 'transcript' };
  fs.writeFileSync(tlPath, JSON.stringify(tl));
  assert.equal((await callTool('ob_render', { timelinePath: tlPath, dryRun: true })).transcriptClips, 3);
  tl.subtitles = { source: 'dialogue' };
  fs.writeFileSync(tlPath, JSON.stringify(tl));
  const dialogueOnly = await callTool('ob_render', { timelinePath: tlPath, dryRun: true });
  assert.equal(dialogueOnly.transcriptClips, 0);
  assert.equal(dialogueOnly.cueCount, 1);
});

test('人声增强：停顿里的底噪明显降低，说话段保留', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-voice-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await makeTake(path.join(dir, 'noisy.mp4'), 4, [[0.2, 1.5], [2.8, 3.8]], { noise: 0.03 });
  const rms = async (file, ss, dur) => {
    const { stderr } = await runFfmpeg(['-nostdin', '-ss', String(ss), '-t', String(dur), '-i', file, '-vn', '-af', 'astats=metadata=0', '-f', 'null', '-']);
    return Number(/RMS level dB:\s*(-?[\d.]+)/.exec(stderr.split('Overall').at(-1))[1]);
  };
  const results = {};
  for (const voiceEnhance of [false, true]) {
    const tlPath = path.join(dir, `v-${voiceEnhance}.json`);
    fs.writeFileSync(tlPath, JSON.stringify({
      output: { path: `v-${voiceEnhance}.mp4`, aspect: '9:16', resolution: '720p' },
      audio: { voiceEnhance },
      clips: [{ src: 'noisy.mp4' }]
    }));
    const out = await callTool('ob_render', { timelinePath: tlPath });
    results[voiceEnhance] = { pause: await rms(out.outputPath, 1.8, 0.8), speech: await rms(out.outputPath, 0.4, 0.9) };
  }
  assert.ok(results.true.pause < results.false.pause - 4, JSON.stringify(results));
  assert.ok(Math.abs(results.true.speech - results.false.speech) < 3, JSON.stringify(results));
});

test('findRetakes：识别 Whisper 并成一句的重说（逗号、无停顿、三遍、句尾重起与英文），不误伤排比句', () => {
  const seg = words => ({ start: words[0].s, end: words.at(-1).e, words });

  // 1) Comma-separated false start + retake merged into one Whisper segment.
  const comma = findRetakes([seg([
    w(0.5, 0.9, '大家好，'),
    w(1.0, 1.3, '今天'), w(1.3, 1.6, '我们'), w(1.6, 1.9, '来讲，'),
    w(2.0, 2.3, '今天'), w(2.3, 2.6, '我们'), w(2.6, 2.9, '来讲'), w(2.9, 3.3, '剪辑。')
  ])], { speech: [[0.5, 3.3]] });
  assert.equal(comma.length, 1);
  assert.equal(comma[0].raw, '今天我们来讲，');
  assert.ok(comma[0].from >= 0.94 && comma[0].to <= 2.0, `keeps 大家好: ${JSON.stringify(comma[0])}`);

  // 2) Zero-pause, no-punctuation restart inside one segment.
  const seamless = findRetakes([seg([
    w(1.0, 1.3, '今天'), w(1.3, 1.6, '我们'), w(1.6, 1.9, '来讲'),
    w(1.95, 2.25, '今天'), w(2.25, 2.55, '我们'), w(2.55, 2.85, '来讲'), w(2.85, 3.3, '剪辑。')
  ])], { speech: [[1.0, 3.3]] });
  assert.equal(seamless.length, 1);
  assert.equal(seamless[0].raw, '今天我们来讲');

  // 3) Pause-separated restart merged into one segment without punctuation.
  const paused = findRetakes([seg([
    w(1.0, 1.4, '今天'), w(1.4, 1.8, '我们'), w(1.8, 2.2, '来讲'),
    w(2.8, 3.2, '今天'), w(3.2, 3.6, '我们'), w(3.6, 4.0, '来讲'), w(4.0, 4.4, '剪辑')
  ])], { speech: [[1.0, 2.2], [2.8, 4.4]] });
  assert.equal(paused.length, 1);
  assert.ok(Math.abs(paused[0].to - 2.68) < 0.02, JSON.stringify(paused[0]));

  // 4) Trailing false-start clause after a comma across two segments keeps opening clause intact.
  const trailing = findRetakes([
    seg([w(0.5, 0.9, '大家好，'), w(1.0, 1.4, '今天'), w(1.4, 1.8, '我们'), w(1.8, 2.2, '来讲')]),
    seg([w(2.8, 3.2, '今天'), w(3.2, 3.6, '我们'), w(3.6, 4.0, '来讲'), w(4.0, 4.4, '剪辑。')])
  ], { speech: [[0.5, 2.2], [2.8, 4.4]] });
  assert.equal(trailing.length, 1);
  assert.equal(trailing[0].raw, '今天我们来讲');
  assert.ok(trailing[0].from >= 0.94, `does not eat 大家好: ${JSON.stringify(trailing[0])}`);

  // 5) Triple-take merged into one segment peels both false starts.
  const triple = findRetakes([seg([
    w(0.2, 0.5, '今天'), w(0.5, 0.8, '我们，'),
    w(1.0, 1.3, '今天'), w(1.3, 1.6, '我们'), w(1.6, 1.9, '来讲，'),
    w(2.1, 2.4, '今天'), w(2.4, 2.7, '我们'), w(2.7, 3.0, '来讲'), w(3.0, 3.4, '剪辑。')
  ])], { speech: [[0.2, 3.4]] });
  assert.equal(triple.length, 2);
  assert.deepEqual(triple.map(r => r.raw), ['今天我们，', '今天我们来讲，']);

  // 6) English merged false start.
  const en = findRetakes([seg([
    w(0.2, 0.5, 'Today'), w(0.5, 0.7, 'we'), w(0.7, 0.9, 'are'), w(0.9, 1.2, 'going'),
    w(1.3, 1.6, 'Today'), w(1.6, 1.8, 'we'), w(1.8, 2.0, 'are'), w(2.0, 2.3, 'going'), w(2.3, 2.5, 'to'), w(2.5, 2.9, 'edit.')
  ])], { speech: [[0.2, 2.9]] });
  assert.equal(en.length, 1);

  // 7) Normal parallel/rhetorical sentences and short exclamations are never flagged.
  for (const words of [
    [w(0.2, 0.6, '不是'), w(0.6, 1.0, '你不行，'), w(1.1, 1.5, '不是'), w(1.5, 1.9, '我不行，'), w(2.0, 2.6, '是时间不行。')],
    [w(0.2, 0.6, '我要'), w(0.6, 1.0, '努力'), w(1.0, 1.4, '工作，'), w(1.5, 1.9, '我要'), w(1.9, 2.3, '努力'), w(2.3, 2.7, '学习。')],
    [w(0.2, 0.6, '今天'), w(0.6, 1.0, '我们'), w(1.0, 1.4, '来讲'), w(1.4, 1.9, '第一点，'), w(2.0, 2.4, '今天'), w(2.4, 2.8, '我们'), w(2.8, 3.2, '来讲'), w(3.2, 3.7, '第二点。')],
    [w(0.2, 0.5, '快跑'), w(0.55, 0.85, '快跑，'), w(0.9, 1.4, '来不及了。')]
  ]) {
    assert.deepEqual(findRetakes([seg(words)], { speech: [[0.2, 4.0]] }), [], words.map(x => x.w).join(''));
  }
});

test('标准 MCP stdio：Whisper 并成一句的重说可被审片查出并通过 suggestedOps 一次删净', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-merged-retake-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const take = path.join(dir, 'merged.mp4');
  await makeTake(take, 5, [[0.4, 4.4]]);
  cacheTranscript(take, [[
    [0.4, 0.9, '大家好，'],
    [1.0, 1.4, '今天'], [1.4, 1.8, '我们'], [1.8, 2.2, '来讲，'],
    [2.3, 2.7, '今天'], [2.7, 3.1, '我们'], [3.1, 3.5, '来讲'], [3.5, 4.2, '剪辑。']
  ]]);
  const tlPath = path.join(dir, 'timeline.json');
  fs.writeFileSync(tlPath, JSON.stringify({ output: { path: 'out.mp4', aspect: '9:16', resolution: '720p' }, clips: [{ src: 'merged.mp4' }] }));

  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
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
    const timer = setTimeout(() => reject(new Error(`${method} 超时`)), 30_000);
    pending.set(id, msg => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const call = async (name, args) => (await req('tools/call', { name, arguments: args })).result.structuredContent;

  await req('initialize', { protocolVersion: '2025-06-18' });
  const before = await call('ob_compile', { timelinePath: tlPath });
  assert.ok(before.issues.some(i => i.code === 'RETAKE' && /今天我们来讲/.test(i.msg)), JSON.stringify(before.issues));
  assert.ok(before.suggestedOps.length > 0);

  await call('ob_render', { timelinePath: tlPath, ops: before.suggestedOps });
  const after = await call('ob_compile', { timelinePath: tlPath });
  assert.equal(after.score, 100, JSON.stringify(after.issues));
  assert.equal(after.issues.filter(i => i.severity !== 'info').length, 0);
  const finalText = after.script.map(s => s.text).join('');
  assert.match(finalText, /大家好/);
  assert.match(finalText, /今天我们来讲剪辑/);
  assert.equal(finalText.split('今天我们来讲').length - 1, 1, `重说应只剩一遍：${finalText}`);
});
