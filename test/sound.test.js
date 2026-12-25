// Sound that belongs to a picture stays with it: gaps in a sound track, dubs of any length, J- and L-cuts, subtitles.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runFfmpeg } from '../src/ffmpeg.js';
import { clipSound, cutOffDubs } from '../src/sound.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');
const pipeline = ['inspect', 'safe_fix', 'reinspect', 'render', 'verify'];

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 声音 #% o'k "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  // One fresh standard MCP server per call.
  const rpc = (name, args) => {
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n';
    const raw = execFileSync(process.execPath, ['--no-warnings', BIN, 'mcp'], {
      cwd: dir, env: { ...process.env, OB_ROOTS: dir }, input, encoding: 'utf8', timeout: 120_000 });
    const { result } = JSON.parse(raw);
    assert.equal(Boolean(result.isError), false, result.content[0].text.slice(0, 400));
    return result.structuredContent;
  };
  const timeline = (clips, more = {}) =>
    fs.writeFileSync(file('timeline.json'), JSON.stringify({ output: { path: 'film.mp4', resolution: '540p' }, clips, ...more }));
  return { file, rpc, timeline };
}

// Tones between the given seconds, silence elsewhere; the track lasts from `from` to `to`.
const tones = (at, from, to) => ['-f', 'lavfi', '-i', `aevalsrc='(${at.map(([a, b]) => `between(t+${from},${a},${b})`).join('+')})*0.5*sin(2*PI*700*t)':s=48000:d=${to - from}`];
const voice = (out, at, seconds) => runFfmpeg(['-nostdin', '-y', '-v', 'error', ...tones(at, 0, seconds), out]);
const clip = (out, { d = 2, still = 0, at = null, from = 0, to = d } = {}) => runFfmpeg(['-nostdin', '-y', '-v', 'error',
  '-f', 'lavfi', '-i', `testsrc2=s=160x284:r=24:d=${d - still}`, ...(at ? ['-itsoffset', String(from), ...tones(at, from, to), '-c:a', 'aac'] : []),
  '-vf', `tpad=stop_mode=clone:stop_duration=${still}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', out]);

// Seconds at which a tone starts, by the timestamps a player goes by.
async function starts(file) {
  const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', '-i', file, '-map', '0:a:0', '-af', 'aresample=8000:async=1:first_pts=0', '-ac', '1', '-f', 's16le', '-']);
  const found = [];
  let quiet = Infinity;
  for (let i = 0; i + 1 < stdout.length; i += 2) {
    if (Math.abs(stdout.readInt16LE(i)) < 1500) { quiet++; continue; }
    if (quiet > 800) found.push(i / 2 / 8000);
    quiet = 0;
  }
  return found;
}
function assertTimes(actual, expected, slack = 0.08) {
  assert.ok(actual.length === expected.length && actual.every((t, i) => Math.abs(t - expected[i]) < slack),
    `声音在 ${actual.map(t => t.toFixed(2))}，应在 ${expected}`);
}

test('声音跟着画面（标准 MCP stdio）：音轨短了、晚了、配音短了都不影响后面，J/L-cut 不错位', async t => {
  const { file, rpc, timeline } = project(t);
  const beep = s => [s, s + 0.1];
  await Promise.all([
    clip(file('short.mp4'), { d: 3, at: [beep(1)], to: 1.5 }),
    clip(file('late.mp4'), { d: 2, at: [beep(1)], from: 0.4 }),
    clip(file('two.mp4'), { d: 3, at: [beep(1), beep(2)] }),
    clip(file('mute.mp4')),
    voice(file('vo.wav'), [beep(0.5)], 1)
  ]);
  timeline([
    { src: 'short.mp4' },
    { src: 'mute.mp4', audio: { mode: 'dub', dubSrc: 'vo.wav' } },
    { src: 'late.mp4' },
    // The first tone lies before the picture, the last one after it.
    { src: 'two.mp4', trim: [1.5, 3], audio: { jCutSec: 0.6 } },
    { src: 'two.mp4', trim: [0, 1.5], audio: { lCutSec: 0.7 } },
    { src: 'mute.mp4' }
  ], { audio: { voiceEnhance: true } });
  assert.equal(rpc('ob_render', { timelinePath: 'timeline.json', preview: true, finish: true }).done, true);
  assertTimes(await starts(file('film.preview.mp4')), [1, 3.5, 6, 6.5, 7.5, 9.5, 10.5]);

  rpc('ob_fix', { src: 'late.mp4', out: 'fixed.mp4', zoomEnd: 1.1 });
  assertTimes(await starts(file('fixed.mp4')), [1]);
});

test('配音比画面长（标准 MCP stdio）：预检、复查和一键流程都会指出，套用建议后说完整句；字幕跟着配音', async t => {
  const { file, rpc, timeline } = project(t);
  await Promise.all([
    clip(file('mute.mp4'), { d: 3 }), clip(file('talk.mp4'), { at: [[0.2, 1.8]] }),
    voice(file('long.wav'), [[0.3, 1.2], [1.8, 2.7]], 3), voice(file('fits.wav'), [[0.5, 1.4]], 1.6)
  ]);
  const dub = (dubSrc, more) => ({ src: 'mute.mp4', trim: [1, 3], dialogue: '第一句，第二句。', audio: { mode: 'dub', dubSrc }, ...more });
  timeline([dub('long.wav'), { src: 'mute.mp4', dialogue: '' }, dub('fits.wav', { trim: [0, 3], speed: 1.5 }), dub('long.wav'), { src: 'talk.mp4', dialogue: '好的' }]);
  const dry = rpc('ob_render', { timelinePath: 'timeline.json', dryRun: true });
  assert.equal(dry.warnings.filter(w => /配音/.test(w)).length, 1, dry.warnings.join('\n'));
  assert.match(dry.warnings.find(w => /配音/.test(w)), /结尾会被切掉：第 1 段 0\.7 秒、第 4 段 0\.7 秒/);
  const wanted = [{ op: 'set', clip: 1, audio: { mode: 'dub', dubSrc: 'long.wav', lCutSec: 0.85 } }];
  assert.deepEqual(dry.suggestedOps.filter(o => o.audio), wanted, '第 4 段后面有人说话，不能叠上去');
  const review = rpc('ob_compile', { timelinePath: 'timeline.json' });
  assert.deepEqual(review.issues.filter(i => i.code === 'DUB_CUT').map(i => i.clip), [1, 4]);
  assert.deepEqual(review.suggestedOps, wanted);

  timeline([dub('long.wav'), { src: 'mute.mp4', dialogue: '' }]);
  const args = { timelinePath: 'timeline.json', pipeline, finish: true };
  const stopped = rpc('ob_render', args);
  assert.deepEqual([stopped.reason, stopped.blockedClip, stopped.suggestedOps], ['DUB_CUT', 1, wanted]);
  rpc('ob_render', { timelinePath: 'timeline.json', ops: stopped.suggestedOps });
  const film = rpc('ob_render', args);
  assert.deepEqual([film.done, film.warnings], [true, undefined]);
  assertTimes(await starts(file('film.mp4')), [0.3, 1.8]);
  const cues = [...fs.readFileSync(film.srtPath, 'utf8').matchAll(/00:00:(\d+),(\d+) -->/g)].map(m => Number(`${m[1]}.${m[2]}`));
  assertTimes(cues, [0.3, 1.8]);
});

test('剪坏尾巴只剪到配音说完（标准 MCP stdio）', async t => {
  const { file, rpc, timeline } = project(t);
  await Promise.all([clip(file('tail.mp4'), { d: 4, still: 2 }), voice(file('long.wav'), [[0.2, 3.4]], 4), voice(file('fits.wav'), [[0.2, 1.5]], 1.6)]);
  rpc('ob_inspect', { inputs: [{ path: 'tail.mp4' }], transcribe: 'false' });
  timeline(['long.wav', 'fits.wav'].map(dubSrc => ({ src: 'tail.mp4', audio: { mode: 'dub', dubSrc } })));
  const { warnings, suggestedOps } = rpc('ob_render', { timelinePath: 'timeline.json', dryRun: true });
  assert.match(warnings[0], /第 1、2 段头尾还有黑场或定格没剪掉/);
  const [second, first] = suggestedOps.filter(o => o.end);
  assert.deepEqual([second.clip, second.end < 2.3, first.clip, Math.abs(first.end - 3.55) < 0.05], [2, true, 1, true], JSON.stringify(suggestedOps));
  rpc('ob_render', { timelinePath: 'timeline.json', ops: suggestedOps });
  const after = rpc('ob_render', { timelinePath: 'timeline.json', dryRun: true }).warnings.join();
  assert.doesNotMatch(after, /头尾|配音/, '剩下的定格是给台词留的');
});

test('J/L-cut 只用素材里真有的声音；配音太长时先延续，不行就多放一点素材，都不行或已锁定就不给建议', async () => {
  const take = { a: 0.2, b: 2, start: 5, speed: 2, sourceDuration: 2.5, hasAudio: true };
  const cut = { jCutSec: 1, lCutSec: 1 };
  assert.deepEqual(await clipSound(take, cut), { dub: null, lead: 0.1, tail: 0.25 });
  assert.deepEqual(await clipSound({ ...take, a: 4, sourceDuration: 9, start: 0 }, cut), { dub: null, lead: 0, tail: 1 }, '片头没有更早的位置');
  for (const audio of [{ ...cut, mode: 'mute' }, { ...cut, mode: 'dub' }]) assert.deepEqual(await clipSound(take, audio), { dub: null, lead: 0, tail: 0 });

  // Clips play the take from its second 1 on at double speed; it ends with the picture unless said otherwise.
  const at = (start, end, more) => ({ clip: {}, start, end, dissolve: 0, lead: 0, tail: 0, voiced: false,
    map: { src: s => 1 + 2 * s }, sourceDuration: 1 + 2 * (end - start), ...more });
  const dub = { speech: [[0, 3]] };
  const op = (items, trims, tl = {}) => cutOffDubs(tl, items, trims).map(c => [c.seconds, c.op && (c.op.audio?.lCutSec ?? { end: c.op.end })]);
  assert.deepEqual(op([at(0, 2, { dub }), at(2, 4)]), [[1, 1.15]]);
  assert.deepEqual(op([at(0, 2, { dub }), at(2, 3.05)]), [[1, 1.05]], '旁白说到片尾');
  assert.deepEqual(op([at(0, 2, { dub }), at(2, 4)], [{ clip: 2, removed: 1.1 }]), [[1, null]], '后面的镜头会变短');
  assert.deepEqual(op([at(0, 2, { dub, clip: { locked: true }, sourceDuration: 9 }), at(2, 4)]), [[1, null]]);
  assert.deepEqual(op([at(0, 2, { dub, tail: 1.2 }), at(2, 4)]), []);
  assert.deepEqual(op([at(0, 2, { dub, tail: 1.2 }), at(2, 2.5)]), [[0.5, null]], '影片先结束了');
  assert.deepEqual(op([at(0, 2, { dub: { speech: [] } })]), []);
  const crowded = more => [at(0, 2, { dub, ...more }), at(2, 4, { voiced: true })];
  assert.deepEqual(op(crowded({ sourceDuration: 9 })), [[1, { end: 7.3 }]], '后面有人说话，素材还有');
  assert.deepEqual(op(crowded({ sourceDuration: 7.1 })), [[1, { end: 7.1 }]]);
  assert.deepEqual(op(crowded({ sourceDuration: 6.9 })), [[1, null]]);
  assert.deepEqual(op(crowded({ sourceDuration: 9 }), [], { texts: [{ text: '标题', start: 3 }] }), [[1, null]], '标题不会跟着往后移');
});
