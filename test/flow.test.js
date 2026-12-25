// From checked takes to a finished film in one go: nothing the check found is lost on the way, and every fault is
// named before the first frame is encoded.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { saveTakeQc } from '../src/cache.js';
import { probeMedia, runFfmpeg } from '../src/ffmpeg.js';
import { resolveShotPrimaryRef } from '../src/identity.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');
const pipeline = ['inspect', 'safe_fix', 'reinspect', 'render', 'verify'];

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 出片 #% o'k "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  const write = (name, value) => fs.writeFileSync(file(name), JSON.stringify(value));
  const read = name => JSON.parse(fs.readFileSync(file(name), 'utf8'));
  // One fresh standard MCP server per call.
  const rpc = (name, args, { failed = false, env = {} } = {}) => {
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n';
    const raw = execFileSync(process.execPath, ['--no-warnings', BIN, 'mcp'], {
      cwd: dir, env: { ...process.env, OB_ROOTS: dir, ...env }, input, encoding: 'utf8', timeout: 120_000 });
    const { result } = JSON.parse(raw);
    assert.equal(Boolean(result.isError), failed, result.content[0].text.slice(0, 400));
    return result.structuredContent;
  };
  return { dir, file, write, read, rpc };
}

// Two seconds of a moving test picture, with a held picture before and after.
const clip = (out, { head = 0, tail = 0, size = '160x284', vf = 'null', sound = false } = {}) => {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  return runFfmpeg(['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=${size}:r=24:d=2`,
    ...(sound ? ['-f', 'lavfi', '-i', 'sine=f=300:r=48000', '-c:a', 'aac'] : []),
    '-vf', `tpad=start_mode=clone:start_duration=${head}:stop_mode=clone:stop_duration=${tail},${vf}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-shortest', out]);
};
// Stands in for the speech engine: a tone of 0.25 s per character.
const FAKE_VOICE = `import fs from 'node:fs';
const { lines, out } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const seconds = lines.join('').length / 4;
const data = Buffer.from(Int16Array.from({ length: 24000 * seconds }, (_, k) => 7000 * Math.sin(k / 12)).buffer);
const h = Buffer.alloc(44);
h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28);
h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
fs.writeFileSync(out, Buffer.concat([h, data]));
console.log(JSON.stringify({ segments: [[0, seconds]], sampleRate: 24000 }));`;
const near = (actual, expected, slack = 0.15) => assert.ok(Math.abs(actual - expected) < slack, `${actual} 应约为 ${expected}`);

test('粗剪（标准 MCP stdio）：直接用上质检结果，坏尾巴剪掉、没处理完的镜头点名', async t => {
  const { file, write, read, rpc } = project(t);
  await Promise.all([
    clip(file('takes/s1.mp4'), { tail: 2 }),
    clip(file('takes/s2.mp4'), { vf: 'trim=end_frame=1,tpad=stop_mode=clone:stop_duration=3' }),
    clip(file('takes/s3.mp4'))
  ]);
  write('shots.json', ['s1', 's2', 's3'].map(id => ({ id, duration: 3, action: 'walk' })));
  const ops = [{ op: 'from_shots', shotsPath: 'shots.json' }];
  const unchecked = rpc('ob_render', { timelinePath: 'before.json', ops });
  assert.deepEqual([unchecked.fromShots, unchecked.warnings], [{ clips: 3 }, []], '没质检过就和以前一样');

  rpc('ob_inspect', { inputs: [{ shotsPath: 'shots.json' }], transcribe: 'false' });
  const cut = rpc('ob_render', { timelinePath: 'timeline.json', ops });
  assert.deepEqual(cut.fromShots, { clips: 3, trimmed: ['s1'] });
  assert.deepEqual(cut.warnings, ['质检还有没处理完的镜头：s2（待复核：FROZEN_TAKE）']);
  const [s1, ...others] = read('timeline.json').clips;
  near(s1.trim[1], 2.1);
  assert.ok(others.every(c => !c.trim));
});

test('从分镜到成片（标准 MCP stdio）：中文编号的配音互不覆盖，粗剪接上配音，每句都说完，一次出片', async t => {
  const { file, write, read, rpc } = project(t);
  const [a, b, c, d] = ['第一场-1', '第二场-1', '第三场-1', '第四场-1'];
  await Promise.all([clip(file(`takes/${a}.mp4`), { tail: 1.5 }), clip(file(`takes/${b}.mp4`)), clip(file(`takes/${c}.mp4`)), clip(file(`takes/${d}.mp4`), { tail: 1.5 })]);
  write('shots.json', [[a, '一二三四五六七八九十'], [b, '一二三四五六七八九十甲乙'], [c, ''], [d, '一二三四']].map(([id, line]) => ({ id, duration: 2, action: 'walk', line })));
  fs.writeFileSync(file('voice.mjs'), FAKE_VOICE);
  const voices = rpc('ob_synth', { mode: 'tts', shotsPath: 'shots.json', out: 'dubs' },
    { env: { OB_NANO_KOKORO_PYTHON: process.execPath, OB_NANO_KOKORO_BRIDGE: file('voice.mjs') } });
  assert.deepEqual(voices.clips.map(v => [path.basename(v.path), Math.round(v.duration * 10) / 10]), [[`${a}.wav`, 2.5], [`${b}.wav`, 3], [`${d}.wav`, 1]]);
  assert.match(voices.warnings.join(), /第一场-1 要说 2\.5 秒（镜头 2 秒）、第二场-1 要说 3\.0 秒（镜头 2 秒）。/);

  rpc('ob_inspect', { inputs: [{ shotsPath: 'shots.json' }], transcribe: 'false' });
  const build = dubs => ({ timelinePath: 'timeline.json', ops: [{ op: 'from_shots', shotsPath: 'shots.json', dubs }] });
  assert.match(rpc('ob_render', build('takes'), { failed: true }).error.message, /takes 里没有以镜头编号命名的配音/);
  assert.match(rpc('ob_render', build(`dubs/${a}.wav`), { failed: true }).error.message, /须为文件夹/);
  const cut = rpc('ob_render', build('dubs'));
  assert.deepEqual([cut.fromShots, cut.warnings], [{ clips: 4, trimmed: [a, d], dubbed: [a, b, d] }, []], '没声音的镜头已有配音，不再要求复核');
  const { clips } = read('timeline.json');
  assert.deepEqual(clips.map(x => x.audio?.dubSrc), [`dubs/${a}.wav`, `dubs/${b}.wav`, undefined, `dubs/${d}.wav`]);
  near(clips[0].trim[1], 2.65);              // the next shot speaks: the picture stays until the line is over
  near(clips[1].audio.lCutSec, 1.15);        // the next shot is silent: the line runs on over it
  near(clips[3].trim[1], 2.1);
  const film = rpc('ob_render', { timelinePath: 'timeline.json', pipeline, finish: true, preview: true });
  assert.deepEqual([film.done, film.repaired, film.warnings], [true, 0, undefined]);
});

test('首尾帧（标准 MCP stdio 与 CLI）：编译、报告分页、按尾帧核对成片都可用', async t => {
  const { dir, file, write, rpc } = project(t);
  await clip(file('takes/s1.mp4'));
  write('cast.json', { 林晚: { look: '白衬衫长发', ref: 'lin.png' } });
  write('shots.json', { targetModel: 'seedance', shots: [
    { id: 's1', duration: 5, characters: ['林晚'], visual: '林晚站在门外', action: '林晚推门走进房间', lastVisual: '林晚站在窗边' },
    { id: 's2', duration: 4, characters: ['林晚'], visual: '林晚看向窗外', action: '林晚回头' }
  ] });
  const args = { shotsPath: file('shots.json'), castPath: file('cast.json') };
  const full = rpc('ob_compile', args);
  assert.match(full.compiled[0].lastFramePrompt, /林晚站在窗边/);
  assert.deepEqual([full.compiled[0].refs, full.compiled[0].frameRefs], [[], ['lin.png']]);
  assert.deepEqual([full.compiled[1].refs, full.compiled[1].frameRefs], [['lin.png'], undefined]);
  assert.match(full.warnings.find(w => w.code === 'MISSING_FILE').msg, /lin\.png/);

  const cli = JSON.parse(execFileSync(process.execPath, ['--no-warnings', BIN, 'call', 'ob_compile', '-'], {
    cwd: dir, env: { ...process.env, OB_ROOTS: dir }, input: JSON.stringify(args), encoding: 'utf8', timeout: 120_000 }));
  assert.deepEqual(cli.compiled, full.compiled);

  const { reportPath } = rpc('ob_compile', { ...args, detail: 'summary' });
  assert.deepEqual(rpc('ob_compile', { reportPath, section: 'compiled', id: 's1' }).items, [full.compiled[0]]);

  // The planned last frame is a picture; the take is compared near its end.
  rpc('ob_frame', { mode: 'tail', src: file('takes/s1.mp4'), out: file('s1_last.png') });
  const pair = rpc('ob_frame', { mode: 'pair', src: file('s1_last.png'), compareSrc: file('takes/s1.mp4'), times: [0, 1.9], out: file('qc/s1.jpg') });
  assert.ok(fs.existsSync(pair.out));
});

test('角色多视图（标准 MCP stdio）：Skill 里的切图和 cast 示例照抄可用，正面图排第一并用于质检', async t => {
  const { dir, file, write, rpc } = project(t);
  const skill = fs.readFileSync(path.resolve(path.dirname(BIN), '..', 'skills', 'ob-nano-prompt-craft', 'SKILL.md'), 'utf8');
  const [slice, cast] = [...skill.matchAll(/```json\r?\n([\s\S]*?)```/g)].map(m => JSON.parse(m[1]));

  // One colour per panel: front red, full green, side blue, back white.
  fs.mkdirSync(file('assets'));
  await runFfmpeg(['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=360x640',
    '-vf', 'format=rgb24,drawbox=180:0:180:320:lime:fill,drawbox=0:320:180:320:blue:fill,drawbox=180:320:180:320:white:fill',
    '-frames:v', '1', file(slice.src)]);
  const cut = rpc('ob_frame', slice);
  assert.equal(cut.warnings, undefined);
  const colour = async name => {
    const raw = file(`${path.basename(name)}.rgb`);
    await runFfmpeg(['-nostdin', '-y', '-v', 'error', '-i', file(name), '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw]);
    return [...fs.readFileSync(raw)].map(v => (v > 127 ? 1 : 0)).join('');
  };
  const { ref, refs } = cast.林晚;
  assert.deepEqual([ref, ...refs], slice.outPaths);
  assert.deepEqual(await Promise.all([ref, ...refs].map(colour)), ['100', '010', '001', '111']);

  write('cast.json', cast);
  const shot = { id: 's1', duration: 4, characters: ['林晚'], visual: '林晚背对镜头', action: '林晚转身' };
  write('shots.json', { shots: [shot] });
  const { compiled, warnings } = rpc('ob_compile', { shotsPath: file('shots.json'), castPath: file('cast.json'), targetModel: 'seedance' });
  assert.deepEqual(compiled[0].refs, slice.outPaths);
  assert.match(compiled[0].videoPrompt, /@图1、@图2、@图3、@图4 是林晚/);
  assert.ok(!warnings.some(w => w.code === 'MISSING_FILE'));
  assert.equal(path.basename(resolveShotPrimaryRef(shot, { castDict: cast, castDir: dir }).refPath), 'lin-front.png');
});

test('渲染前体检（标准 MCP stdio）：黑边、坏头尾、缺配音一次说清，套用建议后不再提醒', async t => {
  const { file, write, read, rpc } = project(t);
  await Promise.all([
    clip(file('a.mp4'), { tail: 2 }), clip(file('b.mp4'), { head: 1.5, tail: 1.5 }),
    clip(file('wide.mp4'), { size: '284x160' }), clip(file('near.mp4'), { size: '170x284' })
  ]);
  rpc('ob_inspect', { inputs: ['a', 'b', 'wide', 'near'].map(n => ({ path: `${n}.mp4` })), transcribe: 'false' });
  write('timeline.json', { output: { path: 'film.mp4', resolution: '540p' }, clips: [
    { src: 'a.mp4' }, { src: 'b.mp4' }, { src: 'wide.mp4', dialogue: '这一句台词又长又急，两秒钟之内绝对不可能说得完，你信不信？' }, { src: 'near.mp4' }] });
  const dry = rpc('ob_render', { timelinePath: 'timeline.json', dryRun: true });
  assert.deepEqual(dry.warnings, [
    '第 1、2 段头尾还有黑场或定格没剪掉',
    '第 3、4 段画幅与成片不同，会留黑边',
    '第 1、2、4 段分辨率偏低（最低 160x284，要放大 3.4 倍），成片会发虚，请换更清晰的版本',
    '第 3 段台词太长，正常语速念不完，请删短或加长镜头',
    '第 3 段有台词但没有声音，请先配音（audio.mode 设为 dub）'
  ]);
  assert.deepEqual(dry.suggestedOps.map(o => [o.op, o.clip, o.fit ?? o.output?.fit]), [
    ['set', 2, undefined], ['set', 1, undefined], ['settings', undefined, 'blur'], ['set', 4, 'cover']]);
  const summary = rpc('ob_render', { timelinePath: 'timeline.json', dryRun: true, detail: 'summary' });
  assert.deepEqual([summary.warnings, summary.suggestedOps, summary.next], [5, 4, undefined]);
  const page = rpc('ob_compile', { reportPath: summary.reportPath, section: 'suggestedOps', limit: 24 });
  assert.deepEqual(page.items, dry.suggestedOps);

  rpc('ob_render', { timelinePath: 'timeline.json', ops: dry.suggestedOps });
  const again = rpc('ob_render', { timelinePath: 'timeline.json', dryRun: true });
  assert.equal(again.suggestedOps, undefined);
  assert.ok(!again.warnings.some(w => /黑边|没剪掉/.test(w)), again.warnings.join('\n'));
  near(again.estimatedDuration, 2.15 + 2.3 + 2 + 2, 0.4);
  assert.equal(read('timeline.json').output.fit, 'blur');

  // Nobody wrote the frame shape: all footage is landscape, the default is portrait.
  write('wide.json', { output: { path: 'w.mp4', resolution: '540p' }, clips: [{ src: 'wide.mp4' }] });
  const wide = rpc('ob_render', { timelinePath: 'wide.json', dryRun: true, preview: true });
  assert.deepEqual(wide.suggestedOps, [{ op: 'settings', output: { aspect: '16:9' } }]);
});

test('渲染前体检（标准 MCP stdio）：有音效时连同音效一起前移，锁定的镜头只提醒不改', async t => {
  const { file, write, read, rpc } = project(t);
  await Promise.all([clip(file('a.mp4'), { tail: 2 }), clip(file('b.mp4'), { head: 1.5 }), clip(file('c.mp4'))]);
  rpc('ob_inspect', { inputs: ['a', 'b', 'c'].map(n => ({ path: `${n}.mp4` })), transcribe: 'false' });
  await runFfmpeg(['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=d=0.3', file('ding.wav')]);
  const clips = [{ src: 'a.mp4' }, { src: 'b.mp4' }, { src: 'c.mp4' }];
  // The sound belongs to the first moment of clip 3.
  write('timeline.json', { output: { path: 'film.mp4', resolution: '540p' }, clips, sfx: [{ src: 'ding.wav', at: 7.5 }] });
  const { suggestedOps } = rpc('ob_render', { timelinePath: 'timeline.json', dryRun: true });
  assert.deepEqual(suggestedOps.map(o => o.op), ['cut', 'cut']);
  const { clips: placed } = rpc('ob_render', { timelinePath: 'timeline.json', ops: suggestedOps });
  assert.equal(placed.length, 3);
  near(read('timeline.json').sfx[0].at, placed[2].start);

  write('locked.json', { output: { path: 'film.mp4', resolution: '540p' }, clips: clips.map(c => ({ ...c, locked: true })) });
  const locked = rpc('ob_render', { timelinePath: 'locked.json', dryRun: true });
  assert.match(locked.warnings[0], /第 1、2 段头尾/);
  assert.equal(locked.suggestedOps, undefined);
});

test('出片（标准 MCP stdio）：缺的文件一次列全；一键流程一次点出所有卡住的镜头，套用建议后直接出片', async t => {
  const { file, write, rpc } = project(t);
  write('missing.json', { output: { path: 'film.mp4' }, clips: [{ src: 'x1.mp4' }, { src: 'x2.mp4' }], audio: { bgm: { src: 'song.mp3' } } });
  for (const more of [{ dryRun: true }, { pipeline }]) {
    const { error } = rpc('ob_render', { timelinePath: 'missing.json', ...more }, { failed: true });
    assert.equal(error.code, 'NOT_FOUND');
    assert.deepEqual(error.details.missing, ['x1.mp4', 'x2.mp4', 'song.mp3']);
  }

  await Promise.all([clip(file('a.mp4'), { tail: 1.5, sound: true }), clip(file('b.mp4'), { tail: 1.5 }), clip(file('c.mp4'))]);
  // Clip 1 is trimmed by itself: the script says nobody speaks. The others were cut or sped up by hand.
  write('timeline.json', { output: { path: 'film.mp4', resolution: '540p' }, clips: [
    { src: 'a.mp4', dialogue: '' }, { src: 'b.mp4', trim: [0.5, 3.5] }, { src: 'c.mp4' }, { src: 'b.mp4', speed: 1.2 }] });
  const args = { timelinePath: 'timeline.json', pipeline, finish: true };
  const stopped = rpc('ob_render', args);
  assert.deepEqual([stopped.done, stopped.phase, stopped.blockedClip, stopped.reason], [false, 'review', 2, 'REVIEW_TRIM']);
  assert.deepEqual(stopped.checks.map(c => c.blocked), [undefined, 'REVIEW_TRIM', undefined, 'REVIEW_TRIM']);
  const summary = rpc('ob_render', { ...args, detail: 'summary' });
  assert.deepEqual([summary.blockedClips, summary.suggestedOps], [[2, 4], 2]);

  rpc('ob_render', { timelinePath: 'timeline.json', ops: stopped.suggestedOps });
  const film = rpc('ob_render', args);
  assert.deepEqual([film.done, film.repaired, film.checks[0].recheck], [true, 1, 'ok'], JSON.stringify(film).slice(0, 600));
  near(film.duration, 2.15 + 1.65 + 2 + 2.15 / 1.2, 0.4);
});

test('出片（标准 MCP stdio）：硬件编码失败换软件编码后，仍一次渲染到底', async t => {
  const { file, write, rpc } = project(t);
  await clip(file('a.mp4'));
  write('timeline.json', { output: { path: 'film.mp4', resolution: '540p', hwAccel: 'h264_nvenc' }, clips: [{ src: 'a.mp4' }, { src: 'a.mp4' }] });
  const film = rpc('ob_render', { timelinePath: 'timeline.json', finish: true }, { env: { OB_RENDER_SEGMENT_SEC: '0.6', OB_RENDER_BUDGET_SEC: '0' } });
  assert.equal(film.done, true, JSON.stringify(film));
  assert.ok((await probeMedia(file('film.mp4'))).video);
});

test('剪辑评分：同样比例的问题，长片和短片得分一样', async t => {
  const { file, write, rpc } = project(t);
  await clip(file('a.mp4'));
  const score = count => {
    const clips = Array.from({ length: count }, (_, i) => {
      const src = `n${count}-${i}.mp4`;
      fs.copyFileSync(file('a.mp4'), file(src));
      saveTakeQc(file(src), { verdict: 'review', codes: ['BLACK_GAP'] }, { full: true });
      return { src };
    });
    write('timeline.json', { output: { path: 'film.mp4' }, clips });
    // Absolute, so that both processes name the files the same way.
    const review = rpc('ob_compile', { timelinePath: file('timeline.json') });
    assert.ok(review.issues.some(i => i.code === 'TAKE_FLAGGED'));
    return review.score;
  };
  const short = score(12);
  assert.ok(short > 0 && short < 100, String(short));
  assert.equal(score(36), short);
});
