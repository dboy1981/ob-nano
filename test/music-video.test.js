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
  assert.equal(board.shots.length, receipt.shotCount);
  assert.equal(board.timeline.audio.bgm.from, 2);
  assert.equal(board.timeline.audio.bgm.src, plan.src);
  assert.deepEqual(run([bin, 'call', 'ob_frame', '-'], args), receipt);
  let server;
  applyDeepSeek({ mcpManager: { register(_id, cfg) { server = cfg; } } });
  for (const entry of [[path.join(root, 'plugins', 'cindy', 'node', 'worker.cjs')], server.args]) {
    const res = run(entry, rpc('tools/call', { name: 'ob_frame', arguments: args }));
    assert.deepEqual(res.result.structuredContent, receipt);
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
