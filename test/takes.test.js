// Storyboard -> takes on disk: line check in QC, first cut from shots.json, and speech level matching.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fileFingerprint } from '../src/cache.js';
import { runFfmpeg } from '../src/ffmpeg.js';
import { checkLine, lineSimilarity } from '../src/inspect.js';
import { measureLoudness } from '../src/loudness.js';
import { findTakes, loadShots } from '../src/takes.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 粗剪 #% o'k "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ep = path.join(dir, 'ep01');
  fs.mkdirSync(path.join(ep, 'takes'), { recursive: true });
  const write = (name, value) => {
    const file = path.join(ep, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return file;
  };
  // The same replies whether or not this computer has the optional face comparison.
  const env = { ...process.env, OB_ROOTS: dir, OB_NANO_FACE_CMD: '', OB_NANO_FACE_PYTHON: path.join(dir, 'none') };
  // One fresh standard MCP server per call.
  const rpc = (name, args, failed = false) => {
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n';
    const raw = execFileSync(process.execPath, ['--no-warnings', BIN, 'mcp'], { cwd: dir, env, input, encoding: 'utf8', timeout: 90_000 });
    const { result } = JSON.parse(raw);
    assert.equal(Boolean(result.isError), failed, result.content[0].text.slice(0, 400));
    return failed ? result.content[0].text : result.structuredContent;
  };
  return { dir, ep, write, rpc };
}

async function makeClip(file, { volume = 1, silent = false, duration = 1.5 } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await runFfmpeg(['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=160x284:rate=24:duration=${duration}`,
    ...(silent ? ['-an'] : ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${duration}`, '-af', `volume=${volume}`, '-c:a', 'aac', '-ar', '48000']),
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-t', String(duration), file]);
}

test('台词核对：中文按字、英文按词并看顺序；念错、没声音要提醒，没转写不算通过', () => {
  assert.ok(lineSimilarity('签了它，从今天起你自由了。', '簽了它,从今天起你自由了') > 0.85);
  assert.ok(lineSimilarity('I never signed that paper', 'You have never been one of us') < 0.3);
  assert.equal(lineSimilarity('给我3天OK吗', '给我3天 ok 吗'), 1);
  assert.equal(lineSimilarity('', '你好'), null);

  const item = { expectedLine: '你根本不配做顾家的人' };
  const code = heard => checkLine(item, heard).issue?.code;
  assert.equal(code({ hasAudio: true, asr: { text: '我爸也签过这份合同' } }), 'LINE_MISMATCH');
  assert.equal(code({ hasAudio: true, asr: { text: '你根本不配做故家的人。' } }), undefined);
  assert.equal(code({ hasAudio: true, asr: { text: '。' } }), 'LINE_UNHEARD');
  assert.equal(code({ hasAudio: false }), 'LINE_UNHEARD');
  assert.equal(code({ hasAudio: true, lufs: -70 }), 'LINE_UNHEARD');
  assert.deepEqual(checkLine(item, { hasAudio: true, lufs: -20 }), { line: 'unchecked' });
  assert.deepEqual(checkLine({ expectedLine: null }, { hasAudio: false }), {});
  // Homophones in a very short line are not worth an alarm.
  assert.equal(checkLine({ expectedLine: '他在哪' }, { hasAudio: true, asr: { text: '她在那' } }).issue, undefined);
});

test('按镜头编号找素材：最长编号优先、取最新版本、修复版优先、忽略预览与隐藏文件', t => {
  const { ep, write } = project(t);
  const shotsPath = write('shots.json', '\uFEFF' + JSON.stringify([{ id: 's1' }, { id: 's1-2' }, { id: 's10' }, { id: '镜头É' }, { id: 's3', take: 'other/x.mp4' }, { id: 's4' }]));
  for (const f of ['takes/s1.mp4', 'takes/s1_take2.mp4', 'takes/S1_take10.MP4', 'takes/s1.preview.mp4', 'takes/.s1_take99.mp4', 'takes/s1_take11.png',
    'takes/s1-2.mp4', 'takes/s10.mov', 'takes/s4.mp4', 'fixed/s4.mp4', 'other/x.mp4']) write(f, 'x');
  write(`takes/${'镜头É'.normalize('NFD')}_2.mp4`, 'x');
  const { files, missing, picked } = findTakes(loadShots(shotsPath));
  const rel = id => path.relative(ep, files.get(id)).split(path.sep).join('/').normalize('NFC');
  assert.equal(rel('s1'), 'takes/S1_take10.MP4');
  assert.equal(rel('s1-2'), 'takes/s1-2.mp4');
  assert.equal(rel('s10'), 'takes/s10.mov');
  assert.equal(rel('镜头É'), 'takes/镜头É_2.mp4');
  assert.equal(rel('s3'), 'other/x.mp4');
  assert.equal(rel('s4'), 'fixed/s4.mp4');
  assert.deepEqual(missing, []);
  assert.deepEqual(picked, ['s1: S1_take10.MP4 (3)']);
});

test('标准 MCP：ob_inspect 直接读分镜，按波次带出台词，三种回执都能看到核对结果', async t => {
  const { ep, write, rpc } = project(t);
  const shotsPath = write('shots.json', { shots: [
    { id: 's1', duration: 1.5, action: '抬头', line: '签了它。' },
    { id: 's2', duration: 1.5, action: '转身' },
    { id: 's3', duration: 1.5, tier: 'static_25d', visual: '空镜', line: '三年后。' },
    { id: 's4', duration: 1.5, action: '离开' }] });
  for (const id of ['s1', 's2', 's3']) await makeClip(path.join(ep, 'takes', `${id}.mp4`), { silent: true });

  const inputs = [{ shotsPath }];
  const full = rpc('ob_inspect', { inputs, transcribe: 'false' });
  assert.deepEqual(full.items.map(i => i.id), ['s1', 's2', 's3']);
  assert.deepEqual(full.missing, ['s4']);
  assert.deepEqual(full.lineCheck, { checked: 0, flagged: 1, unchecked: 0 });
  assert.deepEqual(full.items[0].issues.map(i => i.code), ['LINE_UNHEARD']);
  assert.equal(full.items[0].verdict, 'review');
  assert.deepEqual(full.summary, { ok: 2, review: 1, auto_trim: 0, hard_fail: 0 });
  assert.ok(!('line' in full.items[0]));
  // The finding follows the take into the cut review.
  const cutPath = write('cut.json', { output: { path: 'o.mp4' }, clips: [{ src: 'takes/s1.mp4', dialogue: '签了它。' }, { src: 'takes/s2.mp4', dialogue: '' }] });
  const cut = rpc('ob_compile', { timelinePath: cutPath });
  assert.deepEqual(cut.issues.map(i => `${i.code}@${i.clip}`), ['TAKE_FLAGGED@1']);
  assert.ok(cut.score < 100);
  assert.deepEqual(full.items[2].issues, [], '本地合成的静态镜头不要求有人声');

  const summary = rpc('ob_inspect', { inputs, transcribe: 'false', detail: 'summary' });
  assert.deepEqual(summary.flagged, [0]);
  assert.deepEqual(summary.missing, ['s4']);
  assert.equal(summary.lineCheck.flagged, 1);
  const compact = rpc('ob_inspect', { inputs, transcribe: 'false', detail: 'compact' });
  assert.equal(compact.lineCheck.flagged, 1);
  assert.deepEqual(compact.missing, ['s4']);

  const wave = rpc('ob_inspect', { inputs: [{ shotsPath, ids: ['s2'] }], transcribe: 'false', detail: 'handoff' });
  assert.ok(wave.handoffPath, JSON.stringify(wave));
  assert.ok(!wave.lineCheck);
  assert.match(rpc('ob_inspect', { inputs: [{ shotsPath, ids: ['nope'] }] }, true), /没有镜头：nope/);
  assert.match(rpc('ob_inspect', { inputs: [{ shotsPath, ids: ['s4'] }] }, true), /缺：s4/);
  // Ordinary inputs keep their old reply shape.
  assert.deepEqual(Object.keys(rpc('ob_inspect', { path: path.join(ep, 'takes', 's2.mp4'), transcribe: 'false' })), ['contactSheet', 'summary', 'items']);
});

test('标准 MCP：from_shots 从分镜建时间线、填台词，不静默漏镜头，不覆盖已剪内容，可撤销', async t => {
  const { ep, write, rpc } = project(t);
  const shots = [{ id: 's1', action: 'a', line: '签了它。' }, { id: 's2', action: 'b' }, { id: 's3', action: 'c', line: '不。' }];
  const shotsPath = write('shots.json', { aspect: '16:9', shots });
  await makeClip(path.join(ep, 'takes', 's1.mp4'));
  fs.copyFileSync(path.join(ep, 'takes', 's1.mp4'), path.join(ep, 'takes', 's3_2.mp4'));
  const timelinePath = path.join(ep, 'timeline.json');
  const build = (extra = {}, failed = false, more = []) => rpc('ob_render', { timelinePath, ops: [{ op: 'from_shots', shotsPath: 'shots.json', ...extra }, ...more] }, failed);
  const read = () => JSON.parse(fs.readFileSync(timelinePath, 'utf8'));

  assert.match(build({}, true), /缺少镜头文件：s2/);
  assert.ok(!fs.existsSync(timelinePath), '失败时不留下半成品');
  const part = build({ partial: true });
  assert.equal(part.created, true);
  assert.equal(part.canUndo, false);
  assert.deepEqual(part.fromShots, { clips: 2, missing: ['s2'] });
  assert.ok(part.warnings.some(w => /s2/.test(w)));

  fs.copyFileSync(path.join(ep, 'takes', 's1.mp4'), path.join(ep, 'takes', 's2.mp4'));
  assert.match(build({}, true), /replace:true/);
  const all = build({ replace: true }, false, [{ op: 'settings', output: { resolution: '540p' } }]);
  assert.equal(all.clipCount, 3);
  assert.deepEqual(read(), {
    clips: [{ id: 's1', src: 'takes/s1.mp4', dialogue: '签了它。' }, { id: 's2', src: 'takes/s2.mp4', dialogue: '' }, { id: 's3', src: 'takes/s3_2.mp4', dialogue: '不。' }],
    output: { path: 'ep01_final.mp4', aspect: '16:9', resolution: '540p' },
    audio: { levelMatch: true }
  });
  rpc('ob_render', { timelinePath, ops: [{ op: 'undo' }] });
  assert.equal(read().clips.length, 2);

  rpc('ob_render', { timelinePath, ops: [{ op: 'set', clip: 1, locked: true }] });
  assert.match(build({ replace: true }, true), /已锁定/);
  assert.match(build({ take: 'x' }, true), /不支持字段：take/);
  assert.match(rpc('ob_render', { timelinePath, ops: [{ op: 'retime', factor: 1 }, { op: 'from_shots', shotsPath }] }, true), /第一条/);
  assert.match(rpc('ob_render', { timelinePath: path.join(ep, 'none.json'), ops: [] }, true), /找不到/);
  assert.equal(rpc('ob_render', { timelinePath, dryRun: true }).dialogueClips, 2);
});

test('标准 MCP：人声响度默认只提醒，levelMatch 拉齐，环境声与单独关闭的镜头不动', async t => {
  const { ep, write, rpc } = project(t);
  await makeClip(path.join(ep, 'loud.mp4'), { volume: 4, duration: 3 });
  await makeClip(path.join(ep, 'soft.mp4'), { volume: 0.4, duration: 3 });
  const render = (name, audio, clips) => {
    const timelinePath = write(`${name}.json`, { output: { path: `${name}.mp4`, resolution: '540p' }, subtitles: { mode: 'none' }, clips, audio: { loudnorm: false, ...audio } });
    return rpc('ob_render', { timelinePath, finish: true });
  };
  const level = async (name, from) => (await measureLoudness(path.join(ep, `${name}.mp4`), from + 0.3, from + 2.7)).lufs;
  const speech = [{ src: 'loud.mp4', dialogue: '一。' }, { src: 'soft.mp4', dialogue: '二。' }];

  const plain = render('plain', {}, speech);
  assert.ok(plain.qcWarnings.some(w => /相差.*levelMatch/.test(w)), JSON.stringify(plain.qcWarnings));
  const gap = await level('plain', 0) - await level('plain', 3);
  assert.ok(gap > 15, `原样保留响度差 ${gap}`);

  const matched = render('matched', { levelMatch: true }, speech);
  assert.deepEqual(matched.qcWarnings, []);
  const rest = Math.abs(await level('matched', 0) - await level('matched', 3));
  assert.ok(rest < 1.5, `拉齐后仍差 ${rest}`);

  const quiet = await level('plain', 3);
  render('ambience', { levelMatch: true }, [speech[0], { src: 'soft.mp4' }]);
  assert.ok(Math.abs(await level('ambience', 3) - quiet) < 1);
  render('whisper', { levelMatch: true }, [speech[0], { ...speech[1], audio: { levelMatch: false } }]);
  assert.ok(Math.abs(await level('whisper', 3) - quiet) < 1);
  // No speech known at all: neither measured nor mentioned.
  assert.deepEqual(render('mute', {}, [{ src: 'loud.mp4' }, { src: 'soft.mp4' }]).qcWarnings, []);
});

// What ob_inspect leaves beside a take: [[start, end, word], ...], one sentence each.
function cacheTranscript(file, words) {
  const dir = path.join(path.dirname(file), '.ob-cache', 'transcripts');
  fs.mkdirSync(dir, { recursive: true });
  const segments = words.map(([s, e, w]) => ({ start: s, end: e, text: w, words: [{ s, e, w, p: 0.9 }] }));
  fs.writeFileSync(path.join(dir, `${path.basename(file)}-test.json`), JSON.stringify({
    v: 3, file: fileFingerprint(file), language: 'zh', text: segments.map(s => s.text).join(''), segments
  }));
}

test('标准 MCP：无台词镜头的环境声不进字幕、不建议剪停顿、不参与人声响度', async t => {
  const { ep, write, rpc } = project(t);
  write('shots.json', [{ id: 's1', action: 'a', line: '签了它。' }, { id: 's2', action: 'b' }]);
  const take = name => path.join(ep, 'takes', name);
  // s2: a bell at both ends and three quiet seconds between.
  const bell = "'if(between(t,1,4),0,0.4)':eval=frame";
  await makeClip(take('s1.mp4'), { volume: 4, duration: 3 });
  await makeClip(take('s2.mp4'), { volume: bell, duration: 5 });
  cacheTranscript(take('s1.mp4'), [[0.2, 2, '签了它。']]);
  const dry = (clips, more = {}) => rpc('ob_render', { dryRun: true, timeline: { output: { path: path.join(ep, 'x.mp4') }, clips, ...more } });
  const review = clips => rpc('ob_compile', { timeline: { output: { path: path.join(ep, 'x.mp4') }, clips } });
  const s2 = { src: take('s2.mp4') };

  // The script has no line for s2, so even words whisper believes it heard are not speech.
  cacheTranscript(take('s2.mp4'), [[0, 1, '你好'], [4, 5, '再见']]);
  const timelinePath = path.join(ep, 'timeline.json');
  rpc('ob_render', { timelinePath, ops: [{ op: 'from_shots', shotsPath: 'shots.json' }] });
  const cut = rpc('ob_compile', { timelinePath });
  assert.deepEqual([cut.issues, cut.suggestedOps, cut.script.map(l => l.clip)], [[], [], [1]]);
  const first = rpc('ob_render', { timelinePath, dryRun: true });
  assert.deepEqual([first.dialogueClips, first.transcriptClips, first.cueCount], [1, 0, 1]);
  assert.equal(dry([{ ...s2, dialogue: '' }], { subtitles: { source: 'transcript' } }).cueCount, 0);
  // Footage without a script keeps the old behaviour.
  assert.equal(dry([s2]).cueCount, 2);
  assert.deepEqual(review([s2]).issues.map(i => i.code), ['LONG_PAUSE']);
  // A dub added to such a shot is a voice again.
  assert.equal(dry([{ ...s2, dialogue: '', audio: { mode: 'dub', dubSrc: take('s1.mp4') } }]).cueCount, 1);

  // Sound tags are not speech, with or without a script.
  cacheTranscript(take('s2.mp4'), [[0, 1, '(Bell)'], [4, 5, '♪']]);
  assert.equal(dry([s2]).cueCount, 0);
  assert.deepEqual(review([s2]).issues, []);
  const levels = write('levels.json', { output: { path: 'levels.mp4', resolution: '540p' }, subtitles: { mode: 'none' }, audio: { loudnorm: false },
    clips: [{ src: 'takes/s1.mp4', dialogue: '签了它。' }, { src: 'takes/s2.mp4' }] });
  // Nothing about speech levels; the three seconds without any sound are named by the film check.
  const { qcWarnings } = rpc('ob_render', { timelinePath: levels, finish: true });
  assert.equal(qcWarnings.length, 1, JSON.stringify(qcWarnings));
  assert.match(qcWarnings[0], /完全没有声音：4\.\d–7\.\d 秒（第 2 段）/);
});

test('黑底白字的片尾卡不算黑屏；普通镜头黑屏仍判重拍', async t => {
  const { ep, write, rpc } = project(t);
  const shotsPath = write('shots.json', { shots: [
    { id: 's1', duration: 1.5, action: '抬头' }, { id: 's2', duration: 1.5, type: 'title', visual: '未完待续' }] });
  const black = async (id, vf) => runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=360x640:r=24:d=1.5', '-vf', vf, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(ep, 'takes', `${id}.mp4`)]);
  const card = 'drawbox=x=150:y=310:w=60:h=16:c=white:t=fill';
  for (const id of ['s1', 's2']) await black(id, card);
  const { items } = rpc('ob_inspect', { inputs: [{ shotsPath }], transcribe: 'false' });
  assert.deepEqual(items.map(i => i.verdict === 'hard_fail'), [true, false], JSON.stringify(items));
});

test('标准 MCP：成片回执带出没处理的质检提醒，每条素材只报一次，不挡渲染', async t => {
  const { ep, write, rpc } = project(t);
  const takes = path.join(ep, 'takes');
  // A still picture with a voice: the lips never move.
  await runFfmpeg(['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x446688:s=160x284:r=24:d=2.4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.4', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(takes, 's1.mp4')]);
  await makeClip(path.join(takes, 's2.mp4'));
  await makeClip(path.join(takes, 's3.mp4'), { silent: true });
  await runFfmpeg(['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=160x284:r=24:d=2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(takes, 's4.mp4')]);
  const shotsPath = write('shots.json', { shots: [
    { id: 's1', duration: 2.4, action: '抬头', line: '你好世界' }, { id: 's2', duration: 1.5, action: '转身' },
    { id: 's3', duration: 1.5, action: '回头', line: '签了它。' }, { id: 's4', duration: 2, action: '离开' }] });
  let n = 0;
  const render = (clips, extra) => {
    const timelinePath = write(`cut${++n}.json`, { output: { path: `out${n}.mp4`, aspect: '9:16', resolution: '540p' }, audio: { loudnorm: false }, clips });
    return rpc('ob_render', { timelinePath, finish: true, ...extra });
  };
  const s1 = { src: 'takes/s1.mp4', dialogue: '你好世界' };
  const s2 = { src: 'takes/s2.mp4', dialogue: '' };
  assert.deepEqual(render([s1, s2]).qcWarnings, [], '没质检过的素材不编造提醒');

  rpc('ob_inspect', { inputs: [{ shotsPath }], transcribe: 'false' });
  // One take in two pieces is one reminder; the clean take adds none.
  const split = [{ ...s1, trim: [0, 1.2] }, s2, { ...s1, trim: [1.2, 2.4], dialogue: undefined }];
  const full = render(split);
  assert.equal(full.qcWarnings.length, 1, JSON.stringify(full.qcWarnings));
  assert.match(full.qcWarnings[0], /第 1、3 段 s1\.mp4.*LIP_STATIC/);
  assert.equal(full.ok, true);
  assert.equal(full.verified, true, 'verified 仍只表示文件完整');
  const brief = render(split, { detail: 'summary' });
  assert.equal(brief.qcWarnings, 1);
  assert.deepEqual(rpc('ob_compile', { reportPath: brief.reportPath, section: 'qcWarnings' }).items, full.qcWarnings);

  // A missing line matters only where the take's own sound is used; a rejected take is named either way.
  const rest = render([{ src: 'takes/s3.mp4', dialogue: '签了它。' }, { src: 'takes/s4.mp4', dialogue: '', trim: [0.5, 2] }]).qcWarnings;
  assert.equal(rest.length, 2, JSON.stringify(rest));
  assert.match(rest[0], /s3\.mp4.*LINE_UNHEARD/);
  assert.match(rest[1], /s4\.mp4.*需重拍.*BLACK_FRAME.*坏段/);
  assert.deepEqual(render([{ src: 'takes/s3.mp4', dialogue: '签了它。', audio: { mode: 'mute' } }]).qcWarnings, []);

  // With a transcript the words decide, as in the cut review.
  cacheTranscript(path.join(takes, 's2.mp4'), [[0.2, 1.3, '今天晚上去吃火锅吧']]);
  const wrong = render([{ ...s2, dialogue: '你不该查这件事。' }]).qcWarnings;
  assert.equal(wrong.length, 1, JSON.stringify(wrong));
  assert.match(wrong[0], /第 1 段 s2\.mp4/);

  // reviewed: true acknowledges visual review warnings (via set_all), without suppressing hard_fail or LINE_UNHEARD.
  const revTimeline = write('reviewed.json', {
    output: { path: 'reviewed.mp4', aspect: '9:16', resolution: '540p' },
    audio: { loudnorm: false },
    clips: [
      { ...s1, trim: [0, 1.2] },
      { ...s1, trim: [1.2, 2.4], dialogue: '' },
      { src: 'takes/s3.mp4', dialogue: '签了它。', reviewed: true },
      { src: 'takes/s4.mp4', dialogue: '', trim: [0.5, 2], reviewed: true }
    ]
  });
  rpc('ob_render', { timelinePath: revTimeline, ops: [{ op: 'set_all', src: 'takes/s1.mp4', reviewed: true }] });
  const dry = rpc('ob_render', { timelinePath: revTimeline, dryRun: true });
  assert.ok(!dry.warnings.some(w => /s1\.mp4.*LIP_STATIC/.test(w)), `LIP_STATIC should be acknowledged: ${JSON.stringify(dry.warnings)}`);
  assert.ok(dry.warnings.some(w => /s1\.mp4.*FROZEN_TAKE/.test(w)), 'FROZEN_TAKE still requires motion or trim');
  assert.ok(dry.warnings.some(w => /s3\.mp4.*LINE_UNHEARD/.test(w)), 'LINE_UNHEARD must not be suppressed by reviewed');
  assert.ok(dry.warnings.some(w => /s4\.mp4.*需重拍.*BLACK_FRAME/.test(w)), 'hard_fail must not be suppressed by reviewed');
});
