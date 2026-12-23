import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileFingerprint } from '../src/cache.js';
import { runFfmpeg } from '../src/ffmpeg.js';
import { callTool } from '../src/mcp-server.js';

// Talking-head stand-in: tone where someone "speaks", digital silence elsewhere.
async function makeTalk(file, duration, speech) {
  const on = speech.map(([a, b]) => `between(t,${a},${b})`).join('+');
  await runFfmpeg([
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `testsrc2=size=160x284:rate=24:duration=${duration}`,
    '-f', 'lavfi', '-i', `aevalsrc='(${on})*0.5*sin(2*PI*440*t)':s=48000:d=${duration}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '1', '-shortest',
    file
  ]);
}

// Same layout ob_inspect writes: <media dir>/.ob-cache/transcripts/<name>-<hash>.json
function cacheTranscript(file, sentences) {
  const dir = path.join(path.dirname(file), '.ob-cache', 'transcripts');
  fs.mkdirSync(dir, { recursive: true });
  const segments = sentences.map(words => ({
    start: words[0][0],
    end: words.at(-1)[1],
    text: words.map(w => w[2]).join(''),
    words: words.map(([s, e, w]) => ({ s, e, w, p: 0.9 }))
  }));
  fs.writeFileSync(path.join(dir, `${path.basename(file).replace(/[^\p{L}\p{N}._-]+/gu, '_')}-test.json`), JSON.stringify({
    v: 3, file: fileFingerprint(file), language: 'zh', text: segments.map(s => s.text).join(''), segments
  }));
}

test('ob_compile 剪辑复查：切进发音、长停顿、闪帧、重复台词与跳切，建议操作可一次应用', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 复查 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // talk.mp4: speech 0.5–2.0, pause, 4.5–6.0, 6.3–8.0
  const talk = path.join(dir, '口播 A.mp4');
  await makeTalk(talk, 9, [[0.5, 2], [4.5, 6], [6.3, 8]]);
  cacheTranscript(talk, [
    [[0.5, 1.2, '大家好'], [1.2, 2.0, '我是小林。']],
    [[4.5, 5.2, '今天'], [5.2, 6.0, '聊剪辑，'], [6.3, 7.2, '先看'], [7.2, 8.0, '素材。']]
  ]);
  // retake.mp4 repeats the first line; broll.mp4 has no speech at all.
  const retake = path.join(dir, 'retake.mp4');
  await makeTalk(retake, 3, [[0.4, 2.2]]);
  cacheTranscript(retake, [[[0.4, 1.2, '大家好'], [1.2, 2.2, '我是小林。']]]);
  const broll = path.join(dir, 'broll.mp4');
  await makeTalk(broll, 3, [[0, 0.01]]);
  cacheTranscript(broll, []);

  const tlPath = path.join(dir, 'timeline.json');
  fs.writeFileSync(tlPath, JSON.stringify({
    output: { path: 'out.mp4', aspect: '9:16', resolution: '720p' },
    clips: [
      { src: 'retake.mp4', trim: [0, 2.6] },
      { src: '口播 A.mp4', trim: [0.8, 8.5] },          // in-point inside "大家好", 2.5 s pause inside
      { src: '口播 A.mp4', trim: [8.6, 9] },             // jump cut right after clip 2
      { src: 'broll.mp4', trim: [0, 0.25] },            // flash frame, no speech
      { src: 'retake.mp4', trim: [0.4, 2.2], audio: { mode: 'mute' } }
    ]
  }, null, 2));

  const r = await callTool('ob_compile', { timelinePath: tlPath });
  assert.equal(r.mode, 'cut_review');
  const codes = r.issues.map(i => `${i.code}@${i.clip}`);
  assert.ok(codes.includes('CUT_IN_WORD@2'), codes.join());
  assert.ok(codes.includes('LONG_PAUSE@2'), codes.join());
  assert.ok(codes.includes('FLASH_FRAME@4'), codes.join());
  assert.ok(codes.includes('REPEATED_LINE@2'), codes.join());
  assert.ok(codes.includes('JUMP_CUT@3'), codes.join());
  assert.ok(codes.includes('REPEATED_FOOTAGE@5'), codes.join());
  assert.ok(!codes.some(c => c.startsWith('CUT_IN_WORD@1')), 'clip 1 starts and ends in silence');
  assert.ok(!r.transcriptsMissing, 'all sources have cached transcripts');
  assert.ok(r.score < 70);

  const inFix = r.issues.find(i => i.code === 'CUT_IN_WORD' && i.clip === 2).fix;
  assert.deepEqual(inFix, { op: 'set', clip: 2, start: 0.45 }, 'snaps back to include the clipped word');
  const pause = r.issues.find(i => i.code === 'LONG_PAUSE');
  assert.match(pause.msg, /停顿 2\.5/);

  // The whole suggestion batch applies cleanly and fixes what it targets.
  const applied = await callTool('ob_render', { timelinePath: tlPath, ops: r.suggestedOps });
  assert.equal(applied.changed, true);
  const after = await callTool('ob_compile', { timelinePath: tlPath });
  const left = after.issues.map(i => i.code);
  assert.ok(!left.includes('CUT_IN_WORD') && !left.includes('LONG_PAUSE'), left.join());
  assert.ok(after.score > r.score);
  assert.equal(after.suggestedOps.length, 0);
  const dry = await callTool('ob_render', { timelinePath: tlPath, dryRun: true });
  assert.equal(dry.estimatedDuration, after.duration);

  // Missing transcripts: pauses are still found from the audio, line checks are skipped.
  fs.rmSync(path.join(dir, '.ob-cache', 'transcripts'), { recursive: true });
  const bare = await callTool('ob_compile', { timeline: {
    output: { path: path.join(dir, 'o.mp4') },
    clips: [{ src: talk, trim: [0, 9] }]
  } });
  assert.deepEqual(bare.transcriptsMissing, [talk]);
  assert.match(bare.hint, /ob_inspect/);
  assert.deepEqual(bare.issues.map(i => i.code), ['LONG_PAUSE']);
});

test('ob_compile 剪辑复查：skip 碎片时直接跳到下一句，不留静音闪帧', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-review-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const talk = path.join(dir, 'talk.mp4');
  await makeTalk(talk, 10, [[0.2, 3.5], [6.0, 9.0]]);
  cacheTranscript(talk, [[[0.2, 3.5, '第一句很长的话。']], [[6.0, 9.0, '第二句。']]]);
  const tlPath = path.join(dir, 'tl.json');
  fs.writeFileSync(tlPath, JSON.stringify({ output: { path: 'o.mp4' }, clips: [{ src: 'talk.mp4', trim: [3.0, 10] }] }));

  const r = await callTool('ob_compile', { timelinePath: tlPath });
  // 3.0 is 2.8 s into the first sentence (too far to include) but 0.5 s before its end:
  // skip the fragment and the silence after it, keeping a breath before the next sentence.
  assert.deepEqual(r.suggestedOps, [{ op: 'set', clip: 1, start: 5.88 }]);
  await callTool('ob_render', { timelinePath: tlPath, ops: r.suggestedOps });
  const after = await callTool('ob_compile', { timelinePath: tlPath });
  assert.deepEqual(after.issues, []);
  assert.equal(after.score, 100);
});

test('ob_compile 剪辑复查：台词与剧本不符、质检没过的镜头会扣分，不再给满分', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 坏片 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  for (const name of ['s01.mp4', 's02.mp4', 's03.mp4']) await makeTalk(file(name), 3, [[0.4, 2.4]]);
  cacheTranscript(file('s01.mp4'), [[[0.4, 1.4, '签了它，'], [1.4, 2.4, '你就自由了。']]]);
  cacheTranscript(file('s02.mp4'), [[[0.4, 1.4, '今天晚上'], [1.4, 2.4, '去吃火锅吧。']]]);
  cacheTranscript(file('s03.mp4'), [[[0.4, 2.4, '你不该查这件事。']]]);
  const flash = file('s04.mp4');
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=160x284:r=24:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', flash]);
  const shots = file('shots.json');
  fs.writeFileSync(shots, JSON.stringify({ shots: [
    { id: 's01', duration: 3, visual: '甲', line: '签了它，你就自由了。' },
    { id: 's02', duration: 3, visual: '乙', line: '我爸当年，也签过这份合同？' },
    { id: 's03', duration: 3, visual: '丙', line: '你不该查这件事。' },
    { id: 's04', duration: 2, visual: '丁' }
  ] }));
  const review = clips => callTool('ob_compile', { timeline: { output: { path: file('o.mp4') }, clips } });
  const clip = (name, dialogue, extra) => ({ src: file(name), dialogue, ...extra });

  const wrong = [clip('s01.mp4', '签了它，你就自由了。'), clip('s02.mp4', '我爸当年，也签过这份合同？')];
  const before = await review(wrong);
  assert.deepEqual(before.issues.map(i => `${i.code}@${i.clip}:${i.severity}`), ['LINE_MISMATCH@2:error']);
  assert.ok(before.score < 100);

  // A take split into pieces still says one line; a translated subtitle is not a mismatch.
  const fine = await review([
    clip('s01.mp4', '签了它，你就自由了。', { trim: [0, 1.4] }), clip('s01.mp4', '签了它，你就自由了。', { trim: [1.4, 3] }),
    clip('s03.mp4', 'You should not look into this.')
  ]);
  assert.ok(!fine.issues.some(i => i.code.startsWith('LINE_')), JSON.stringify(fine.issues));

  const qc = await callTool('ob_inspect', { inputs: [{ shotsPath: shots, takes: dir }], transcribe: 'false' });
  assert.equal(qc.items.find(i => i.id === 's04').verdict, 'hard_fail');
  const after = await review([...wrong, clip('s04.mp4', '')]);
  assert.ok(after.issues.some(i => i.code === 'TAKE_REJECTED' && i.clip === 3 && i.severity === 'error'), JSON.stringify(after.issues));
  assert.ok(after.score < before.score);
});
