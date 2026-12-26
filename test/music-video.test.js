import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { probeMedia, runFfmpeg } from '../src/ffmpeg.js';
import { planMusicVideo, danceMotion } from '../src/music-video.js';
import { apply as applyDeepSeek } from '../plugins/deepseek/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin', 'ob-nano.js');

test('MV cues cover the selection, follow real downbeats and change on energy boundaries', () => {
  const beats = Array.from({ length: 80 }, (_, i) => i / 2 + 0.2);
  const grid = { beats, duration: 40, bpm: 120, downbeats: beats.filter((_, i) => !(i % 4)),
    sections: [{ start: 0.2, end: 6.2, energy: 0.3 }, { start: 6.2, end: 40, energy: 0.9 }] };
  const { shots } = planMusicVideo(grid, { range: [1, 38.5], performer: '歌手' });
  assert.deepEqual(shots[0].dubRange, [1, 6.2]);
  assert.equal(shots[0].danceBeats[0], 0.2);
  assert.equal(shots[1].energy, 0.9);
  assert.equal(shots[1].framing, '全景');
  assert.notEqual(shots[0].action, shots[1].action);
  assert.equal(shots.at(-1).dubRange[1], 38.5);
  for (const [i, shot] of shots.entries()) {
    if (i) assert.equal(shot.dubRange[0], shots[i - 1].dubRange[1]);
    assert.ok(shot.danceBeats.every(t => t >= 0 && t < shot.duration));
    assert.deepEqual(shot.characters, ['歌手']);
  }
  const quiet = planMusicVideo({ ...grid, beats: [], downbeats: [], sections: [] });
  assert.ok(quiet.shots.every(s => s.duration <= 12 && !s.danceBeats.length));
});

test('singing mode preserves the first and last syllables with or without detected beats', () => {
  const grid = { duration: 42, beats: [], downbeats: [], sections: [], bpm: 0 };
  const whole = planMusicVideo(grid, { performance: 'singing' });
  assert.ok(whole.shots.every(s => s.singing && s.duration <= 12));
  assert.deepEqual(whole.shots.at(-1).dubRange, [31.5, 42]);
  const nearCut = planMusicVideo({ ...grid, beats: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
    { performance: 'singing', beatsPerShot: 4, vocalRange: [3.9, 8.1] });
  assert.deepEqual(nearCut.shots.filter(s => s.singing).map(s => s.dubRange), [[3.9, 8.1]]);
  assert.ok(nearCut.shots.every(s => s.duration >= 0.5 && s.duration <= 12));
});

test('MV motion review distinguishes on-beat, shifted, uncertain and localized jumps', () => {
  const frames = Buffer.alloc(48 * 48 * 100);
  const beats = [0.4, 1.2, 2, 2.8, 3.6];
  assert.equal(danceMotion(frames, beats).rhythm, 'uncertain');
  for (const [i, t] of beats.entries()) {
    for (let k = t * 25; k < 100; k++) {
      for (let y = 0; y < 16; y++) frames.fill(i % 2 ? 0 : 220, k * 2304 + 48 * y, k * 2304 + 48 * y + 16);
    }
  }
  const on = danceMotion(frames, beats);
  assert.equal(on.rhythm, 'aligned');
  assert.equal(on.hits, 5);
  assert.equal(on.reviewAt[0], 0.4);
  assert.equal(danceMotion(frames, beats.map(t => t + 0.2)).rhythm, 'review');
});

test('MV through stdio, CLI and both wrappers: plan, compile, slice vocal, inspect and render', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob mv 中文 #%' "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const file = (...parts) => path.join(dir, ...parts);
  const bridge = file('bridge.mjs');
  // Stub the pixels only. Enforce the real adapter contract, including the selected vocal window.
  fs.writeFileSync(bridge, `import fs from 'node:fs';
const arg = key => process.argv[process.argv.indexOf(key) + 1];
const wav = fs.readFileSync(arg('--audio'));
if (wav.toString('ascii', 0, 4) !== 'RIFF' || Math.abs(wav.length - 4 * 48000) > 256) throw Error('wrong cue');
if (process.env.BAD_BRIDGE) fs.writeFileSync(arg('--out'), 'bad');
else fs.copyFileSync(arg('--video'), arg('--out'));`);
  const env = { ...process.env, OB_NANO_LIPSYNC_CMD: bridge, OB_USER_WIKI_DIR: file('wiki'), OB_ROOTS: dir };
  function run(args, input, extra = {}) {
    return JSON.parse(execFileSync(process.execPath, args, {
      env: { ...env, ...extra }, encoding: 'utf8', input: JSON.stringify(input) + '\n', timeout: 60000
    }));
  }
  const rpc = (method, params) => ({ jsonrpc: '2.0', id: 1, method, params });
  const call = (name, args, extra = {}, fail = false) => {
    const { result } = run([bin, 'mcp'], rpc('tools/call', { name, arguments: args }), extra);
    assert.equal(Boolean(result.isError), fail, JSON.stringify(result).slice(0, 500));
    return result.structuredContent;
  };
  const uri = 'ob-nano://skills/ob-nano-music-video';
  const skill = run([bin, 'mcp'], rpc('resources/read', { uri })).result.contents[0].text;
  const [plan, fix] = [...skill.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)].map(m => JSON.parse(m[1]));
  const song = file(plan.src);
  await runFfmpeg(['-v', 'error', '-f', 'lavfi', '-i',
    "aevalsrc='sin(2*PI*80*t)*exp(-28*mod(t,0.5))':s=24000:d=20", song]);
  const args = { ...plan, src: song, out: file(plan.out) };
  const receipt = call('ob_frame', args);
  assert.equal(receipt.bpm, 120);
  assert.ok(receipt.shotCount >= 3);
  const board = JSON.parse(fs.readFileSync(args.out));
  assert.equal(board.aspect, '9:16');
  assert.equal(board.shots[0].singing, undefined);
  const vocal = { ...args, out: file('singing.json'),
    mv: { performance: 'singing', aspect: '16:9', vocalRange: [2.75, 14.1] } };
  const vocalReceipt = call('ob_frame', vocal);
  const planVocal = JSON.parse(fs.readFileSync(vocal.out));
  assert.equal(planVocal.timeline.output.aspect, '16:9');
  assert.equal(planVocal.timeline.audio.bgm.from, 2);
  assert.equal(planVocal.timeline.audio.bgm.ducking, false);
  assert.deepEqual(planVocal.shots[0].songRange, [2, 2.75]);
  assert.deepEqual(planVocal.shots.at(-1).songRange, [14.1, 18]);
  assert.equal(planVocal.shots[1].singing, true);
  for (const [i, shot] of planVocal.shots.entries()) {
    assert.ok(shot.duration >= 0.5 && shot.duration <= 12);
    if (i) assert.equal(shot.songRange[0], planVocal.shots[i - 1].songRange[1]);
    assert.equal(shot.danceBeats, undefined);
    assert.deepEqual(shot.dubRange, shot.singing ? shot.songRange : undefined);
    assert.match(shot.action, shot.singing ? /参考音频/ : /闭口/);
  }
  assert.equal(call('ob_compile', { shotsPath: vocal.out }).ok, true);
  for (const change of [{ aspect: '5:3' }, { performance: 'dance' }, { performance: 'other' },
    { vocalRange: [1, 14] }, { vocalRange: [2, 18.1] }, { vocalRange: [6, 6.2] },
    { vocalRange: [2.1, 16] }, { vocalRange: [4, 17.8] }, { vocalRange: null }]) {
    call('ob_frame', { ...vocal, mv: { ...vocal.mv, ...change } }, {}, true);
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(vocal.out)), planVocal);
  assert.deepEqual(run([bin, 'call', 'ob_frame', '-'], vocal), vocalReceipt);
  assert.equal(board.shots.length, receipt.shotCount);
  assert.equal(board.timeline.audio.bgm.from, 2);
  assert.equal(board.timeline.audio.bgm.src, plan.src);
  assert.deepEqual(run([bin, 'call', 'ob_frame', '-'], args), receipt);
  let server;
  applyDeepSeek({ mcpManager: { register(_id, cfg) { server = cfg; } } });
  for (const entry of [[path.join(root, 'plugins', 'cindy', 'node', 'worker.cjs')], server.args]) {
    const res = run(entry, rpc('tools/call', { name: 'ob_frame', arguments: args }));
    assert.deepEqual(res.result.structuredContent, receipt);
    const viaPlugin = run(entry, rpc('tools/call', { name: 'ob_frame', arguments: vocal }));
    assert.deepEqual(viaPlugin.result.structuredContent, vocalReceipt);
    assert.deepEqual(JSON.parse(fs.readFileSync(vocal.out)), planVocal);
  }
  const compiled = call('ob_compile', { shotsPath: args.out, detail: 'full' });
  assert.equal(compiled.ok, true);
  assert.ok(JSON.stringify(compiled.compiled).includes('镜内秒数'));
  call('ob_frame', { ...args, range: [2, 21] }, {}, true);
  call('ob_frame', { ...args, out: song }, {}, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(args.out)), board);
  fs.mkdirSync(file('takes'));
  const src = file(fix.src);
  const dub = file(fix.dub);
  const out = file(fix.out);
  await runFfmpeg(['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=90x160:r=25:d=9', '-c:v', 'libx264', '-preset', 'ultrafast', src]);
  await runFfmpeg(['-v', 'error', '-f', 'lavfi', '-i', "aevalsrc='gte(t,2)*sin(2*PI*330*t)*0.3':s=24000:d=7", dub]);
  const repair = { ...fix, src, dub, out, hwAccel: 'cpu' };
  assert.equal(call('ob_fix', repair).verified, true);
  const info = await probeMedia(out);
  assert.ok(info.audio && Math.abs(info.video.duration - 4) < 0.05);
  const { stdout } = await runFfmpeg(['-v', 'error', '-i', out, '-t', '0.5', '-map', '0:a:0', '-f', 's16le', '-']);
  assert.ok(stdout.some(v => v > 20), 'vocal window must start after silence');
  const saved = fs.readFileSync(out);
  call('ob_fix', repair, { BAD_BRIDGE: '1' }, true);
  call('ob_fix', { ...repair, dubRange: [5, 9] }, {}, true);
  call('ob_fix', { ...repair, out: dub }, {}, true);
  assert.deepEqual(fs.readFileSync(out), saved);
  await runFfmpeg(['-v', 'error', '-i', src, '-frames:v', '1', file('singer.png')]);
  fs.writeFileSync(file('cast.json'), JSON.stringify({ 主唱: { ref: 'singer.png' } }));
  const inspect = { inputs: [{ shotsPath: args.out, ids: ['mv001'] }], transcribe: 'false', detail: 'full' };
  const [item] = call('ob_inspect', inspect).items;
  assert.ok(item.dance && item.lipSync && item.identity, JSON.stringify(item));
  assert.equal(item.identity.ref, 'singer.png');
  // The native take has no audio, while the repaired copy has vocals.
  // Singing boards prefer native versions and suppress lip QC on the intro.
  const checkVocal = { ...inspect, inputs: [{ shotsPath: vocal.out, ids: ['mv001', 'mv002'] }] };
  fs.copyFileSync(out, file('takes', 'mv002.mp4'));
  const [intro, sung] = call('ob_inspect', { ...checkVocal, lipSync: true }).items;
  assert.equal(intro.hasAudio, false);
  assert.equal(intro.lipSync, undefined);
  assert.ok(sung.lipSync && !sung.dance);
  const withFixed = { shotsPath: vocal.out, ids: ['mv001'], takes: ['fixed', 'takes'] };
  const [forced] = call('ob_inspect', { ...inspect, inputs: [withFixed], lipSync: true }).items;
  assert.equal(forced.hasAudio, true);
  assert.equal(forced.lipSync, undefined);
  const [auto] = call('ob_inspect', { ...inspect, inputs: [{ shotsPath: vocal.out, ids: ['mv002'] }] }).items;
  assert.ok(auto.lipSync);
  const muted = call('ob_inspect', { inputs: [{ path: src, danceBeats: [0.25, 0.75, 1.25] }], transcribe: 'false', detail: 'full' });
  assert.ok(muted.items[0].issues.some(i => i.code === 'CHECK_INCOMPLETE'));
  call('ob_fix', { ...repair, audioShift: 1 }, {}, true);
  call('ob_inspect', { inputs: [{ path: out, danceBeats: [1, 0] }] }, {}, true);
  const timeline = board.timeline;
  for (const c of timeline.clips) {
    assert.equal(c.audio.mode, 'mute');
    if (file(c.src) !== src) fs.copyFileSync(src, file(c.src));
  }
  timeline.output.resolution = '540p';
  const timelinePath = file('timeline.json');
  fs.writeFileSync(timelinePath, JSON.stringify(timeline));
  call('ob_render', { timelinePath, finish: true });
  const rendered = await probeMedia(file(timeline.output.path));
  assert.ok(rendered.audio && Math.abs(rendered.duration - 16) < 0.12, String(rendered.duration));
});
