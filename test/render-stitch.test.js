// Regression: hard cuts mixed with overlapping transitions in one render window, and still-image overlays.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runFfmpeg, runFfprobe } from '../src/ffmpeg.js';
import { callTool } from '../src/mcp-server.js';
import { planRenderWindows } from '../src/render.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');

async function solid(file, color, duration = 2) {
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:size=320x180:rate=30:duration=${duration}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
}

async function image(file, color) {
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:size=100x100`, '-frames:v', '1', file]);
}

async function rgbAt(file, t, x, y) {
  const { stdout } = await runFfmpeg(['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1',
    '-vf', `crop=8:8:${x}:${y},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  return [...Buffer.from(stdout)].slice(0, 3);
}

async function frameCount(file) {
  const { stdout } = await runFfprobe(['-v', 'error', '-select_streams', 'v:0', '-count_packets',
    '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file]);
  return Number(String(stdout).trim());
}

const isRed = ([r, g, b]) => r > 150 && g < 90 && b < 90;
const isGreen = ([r, g, b]) => g > 100 && r < 90 && b < 90;
const isBlue = ([r, g, b]) => b > 150 && r < 90 && g < 90;

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 拼接 #1 it's "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// One request over the standard stdio MCP entry, as any client would send it.
function callOverStdio(name, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('MCP timeout')); }, 90_000);
    child.on('error', reject);
    child.stdout.on('data', chunk => {
      buf += chunk;
      for (const line of buf.split(/\r?\n/).slice(0, -1)) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.id !== 2) continue;
        clearTimeout(timer);
        child.stdin.end();
        child.kill();
        resolve(msg.result);
        return;
      }
    });
    const send = m => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    send({ method: 'notifications/initialized', params: {} });
    send(name === 'resources/read' ? { id: 2, method: name, params: args }
      : { id: 2, method: 'tools/call', params: { name, arguments: args } });
  });
}

test('ob_render：同一渲染段内硬切与叠化任意交错，画面顺序与帧数准确', async t => {
  const dir = workspace(t);
  for (const c of ['red', 'lime', 'blue']) await solid(path.join(dir, `${c}.mp4`), c);
  const render = async (name, fps, clips) => {
    const timelinePath = path.join(dir, `${name}.json`);
    fs.writeFileSync(timelinePath, JSON.stringify({
      output: { path: `${name}.mp4`, aspect: '16:9', resolution: '540p', fps, hwAccel: 'none' },
      clips: clips.map(([c, transitionIn]) => ({ src: `${c}.mp4`, trim: [0, 1.5], ...(transitionIn ? { transitionIn } : {}) })),
      subtitles: { mode: 'none' }
    }));
    const out = await callTool('ob_render', { timelinePath });
    assert.equal(out.done, true, name);
    return out;
  };
  const fade = { type: 'dissolve', duration: 0.5 };

  // cut → dissolve
  const a = await render('cut-dissolve', 30, [['red'], ['lime'], ['blue', fade]]);
  assert.equal(await frameCount(a.outputPath), 120);
  assert.ok(isRed(await rgbAt(a.outputPath, 1.4, 400, 200)));
  assert.ok(isGreen(await rgbAt(a.outputPath, 1.6, 400, 200)), 'the cut lands on its own frame');
  assert.ok(isGreen(await rgbAt(a.outputPath, 2.4, 400, 200)), 'the dissolve has not started yet');
  const [, g, b] = await rgbAt(a.outputPath, 2.75, 400, 200);
  assert.ok(g > 60 && b > 60, `mid-dissolve blends both clips: g=${g} b=${b}`);
  assert.ok(isBlue(await rgbAt(a.outputPath, 3.1, 400, 200)));

  // cut → dissolve → cut → wipe, at a fractional frame rate
  const b2 = await render('mixed', 29.97, [['red'], ['lime'], ['blue', fade], ['red'], ['lime', { type: 'wipeleft', duration: 0.5 }]]);
  assert.equal(await frameCount(b2.outputPath), Math.round(6.5 * 29.97));
  assert.ok(isBlue(await rgbAt(b2.outputPath, 3.8, 400, 200)));
  assert.ok(isRed(await rgbAt(b2.outputPath, 4.2, 400, 200)));
  assert.ok(isGreen(await rgbAt(b2.outputPath, 5.4, 400, 200)));
});

test('ob_render（stdio MCP）：只有静音音轨的短片正常出片，有声短片仍做响度标准化', async t => {
  const dir = workspace(t);
  const clip = (name, audio) => runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:size=320x180:rate=30:duration=2',
    '-f', 'lavfi', '-i', audio, '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(dir, name)]);
  await clip('静音 #1.mp4', 'anullsrc=r=48000:cl=stereo');
  await clip('tone.mp4', 'sine=frequency=440:sample_rate=48000,volume=0.1');
  const render = async (name, clips) => {
    const timelinePath = path.join(dir, `${name}.json`);
    fs.writeFileSync(timelinePath, JSON.stringify({
      output: { path: `${name}.mp4`, aspect: '16:9', resolution: '540p', fps: 24, hwAccel: 'none' }, clips, subtitles: { mode: 'none' }
    }));
    const res = await callOverStdio('ob_render', { timelinePath });
    assert.ok(!res.isError, `${name}: ${JSON.stringify(res)}`);
    const { stderr } = await runFfmpeg(['-nostdin', '-hide_banner', '-i', path.join(dir, `${name}.mp4`), '-map', '0:a:0', '-af', 'volumedetect', '-f', 'null', '-']);
    return Number(stderr.match(/max_volume:\s*(-?[\d.]+)/)[1]);
  };
  const silent = { src: '静音 #1.mp4', trim: [0, 1] };
  assert.ok(await render('silent-one', [silent]) <= -90);
  assert.ok(await render('silent-two', [silent, { ...silent, trim: [1, 2] }]) <= -90);
  // The 0.1 tone peaks near -38 dBFS; the loudness pass lifts it well above that.
  assert.ok(await render('loud', [{ src: 'tone.mp4', trim: [0, 2] }]) > -25);
});

test('ob_render（stdio MCP）：图片叠加在 start–end 内一直显示，视频叠加播完即止', async t => {
  const dir = workspace(t);
  await solid(path.join(dir, 'bg.mp4'), 'blue', 4);
  await solid(path.join(dir, 'short.mp4'), 'red', 0.5);
  await image(path.join(dir, 'logo 角标.png'), 'red');
  await image(path.join(dir, 'photo.jpg'), 'lime');
  const timelinePath = path.join(dir, 'overlay.json');
  fs.writeFileSync(timelinePath, JSON.stringify({
    output: { path: 'overlay.mp4', aspect: '16:9', resolution: '540p', fps: 30, hwAccel: 'none' },
    clips: [{
      src: 'bg.mp4', trim: [0, 4],
      overlays: [
        { src: 'logo 角标.png', start: 1, end: 3, x: '20', y: '20' },
        { src: 'photo.jpg', x: '20', y: '300' },
        { src: 'short.mp4', x: '600', y: '20' }
      ]
    }],
    subtitles: { mode: 'none' }
  }));
  const res = await callOverStdio('ob_render', { timelinePath });
  assert.ok(!res.isError, JSON.stringify(res));
  const out = path.join(dir, 'overlay.mp4');
  assert.equal(await frameCount(out), 120);
  const logo = at => rgbAt(out, at, 60, 60);
  assert.ok(isBlue(await logo(0.5)), 'hidden before start');
  for (const at of [1.1, 2, 2.9]) assert.ok(isRed(await logo(at)), `logo visible at ${at}s`);
  assert.ok(isBlue(await logo(3.2)), 'hidden after end');
  for (const at of [0.1, 2, 3.9]) assert.ok(isGreen(await rgbAt(out, at, 60, 340)), `default range covers the clip at ${at}s`);
  assert.ok(isRed(await rgbAt(out, 0.2, 700, 60)));
  assert.ok(isBlue(await rgbAt(out, 1.5, 700, 60)), 'a finished video overlay does not freeze on screen');
});

test('ob_render（stdio MCP）：视频叠加从 start 播放第一帧，在后面的片段里、跨渲染段时都接得上', async t => {
  const dir = workspace(t);
  await solid(path.join(dir, 'bg.mp4'), 'blue', 20);
  // Overlay: first half red, second half green.
  const twoTone = (name, half) => runFfmpeg(['-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=red:size=100x100:rate=30:duration=${half}`,
    '-f', 'lavfi', '-i', `color=c=lime:size=100x100:rate=30:duration=${half}`,
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(dir, name)]);
  await twoTone('短 #1.mp4', 1);
  await twoTone('long.mp4', 3);
  const render = async (name, clips) => {
    const timelinePath = path.join(dir, `${name}.json`);
    fs.writeFileSync(timelinePath, JSON.stringify({
      output: { path: `${name}.mp4`, aspect: '16:9', resolution: '540p', fps: 24, hwAccel: 'none' }, clips, subtitles: { mode: 'none' }
    }));
    const res = await callOverStdio('ob_render', { timelinePath });
    assert.ok(!res.isError, JSON.stringify(res));
    return path.join(dir, `${name}.mp4`);
  };
  const expect = async (file, x, seen) => {
    for (const [at, is, label] of seen) {
      const rgb = await rgbAt(file, at, x, 60);
      assert.ok(is(rgb), `${path.basename(file)} ${at}s ${label}: ${rgb}`);
    }
  };

  // Two overlays in the first clip, one of them late, and one in the second clip.
  const a = await render('starts', [
    { src: 'bg.mp4', trim: [0, 5], overlays: [
      { src: '短 #1.mp4', start: 1, end: 4, x: '20', y: '20' },
      { src: '短 #1.mp4', start: 2.5, end: 5, x: '600', y: '20' }
    ] },
    { src: 'bg.mp4', trim: [0, 4], overlays: [{ src: '短 #1.mp4', start: 0.5, end: 2, x: '20', y: '20' }] }
  ]);
  await expect(a, 60, [
    [0.5, isBlue, 'before start'], [1.2, isRed, 'first half'], [1.8, isRed, 'first half'], [2.5, isGreen, 'second half'], [3.5, isBlue, 'ran out'],
    [5.2, isBlue, 'before start'], [5.7, isRed, 'first half'], [6.7, isGreen, 'second half'], [7.3, isBlue, 'after end']
  ]);
  await expect(a, 640, [[2.2, isBlue, 'before start'], [3, isRed, 'first half'], [4, isGreen, 'second half'], [4.8, isBlue, 'ran out']]);

  // The film is rendered in two windows, cut at 10 s: no restart and no gap, also when start is off the frame grid.
  assert.deepEqual(planRenderWindows([{ timelineStart: 0, dissolveDur: 0 }], 20, 24).map(w => w.end), [10, 20]);
  const b = await render('windows', [{ src: 'bg.mp4', trim: [0, 20], overlays: [{ src: 'long.mp4', start: 8.01, end: 16, x: '20', y: '20' }] }]);
  await expect(b, 60, [
    [7.5, isBlue, 'before start'], [8.5, isRed, 'first half'], [9.96, isRed, 'last frame of window 1'], [10.001, isRed, 'first frame of window 2'],
    [10.05, isRed, 'window 2'], [10.8, isRed, 'first half'], [11.3, isGreen, 'second half'], [13.8, isGreen, 'second half'], [14.4, isBlue, 'ran out']
  ]);
});

async function overMcp(name, args) {
  const r = await callOverStdio(name, args);
  assert.ok(!r.isError, JSON.stringify(r));
  return r.structuredContent ?? JSON.parse(r.content[0].text);
}

function fixture(dir, clip) {
  const timelinePath = path.join(dir, '剪辑 #1.json');
  const tl = { output: { path: 'out.mp4', aspect: '16:9', resolution: '540p', fps: 24, hwAccel: 'none' },
    clips: [clip], subtitles: { mode: 'none' } };
  const save = () => fs.writeFileSync(timelinePath, JSON.stringify(tl));
  const render = (extra = {}) => {
    save();
    return overMcp('ob_render', { timelinePath, finish: true, ...extra });
  };
  save();
  return { tl, timelinePath, save, render };
}

test('stdio MCP: motion start, original-image focus and same-size overlays invalidate the right pixels', async t => {
  const dir = workspace(t);
  await runFfmpeg(['-v', 'error', '-f', 'lavfi', '-i',
    'color=red:s=320x180:r=24:d=2,drawbox=x=160:y=0:w=160:h=180:t=fill:color=blue', '-c:v', 'libx264', path.join(dir, 'take.mp4')]);
  const clip = { src: 'take.mp4', motion: { from: { zoom: 2, x: 0 }, to: { zoom: 2, x: 0.5 } } };
  const { tl, render } = fixture(dir, clip);
  const center = async (x = 480, y = 270, at = 0.5) => rgbAt((await render()).outputPath, at, x, y);
  assert.ok(isRed(await center()));
  assert.equal((await render()).segments.reused, 1);
  clip.motion.from.x = 1;
  assert.ok(isBlue(await center()));
  delete clip.motion;
  tl.output.aspect = '9:16';
  clip.fit = 'cover';
  clip.focus = { x: 0.1, y: 0.5 };
  assert.ok(isRed(await center(420, 480)));
  clip.focus = [{ at: 0, x: 0.1, y: 0.5 }, { at: 2, x: 0.9, y: 0.5 }];
  assert.ok(isRed(await center(270, 480, 0.25)));
  assert.ok(isBlue(await center(270, 480, 1.75)));
  const logo = path.join(dir, '标志.bmp');
  clip.overlays = [{ src: path.basename(logo) }];
  const replace = async color => {
    await image(logo, color);
    fs.utimesSync(logo, 1700000000, 1700000000);
    return fs.statSync(logo).size;
  };
  const size = await replace('red');
  assert.ok(isRed(await center(270, 480)));
  assert.equal(await replace('blue'), size);
  assert.ok(isBlue(await center(270, 480)));
  tl.output.path = 'cold.mp4';
  assert.ok(isBlue(await center(270, 480)));
});

test('stdio MCP: delivery measures final audio, pages failures, caps bytes and protects the previous delivery', async t => {
  const dir = workspace(t);
  await runFfmpeg(['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24:d=3',
    '-f', 'lavfi', '-i', 'sine=f=440:d=3', '-c:v', 'libx264', '-c:a', 'aac', path.join(dir, 'take.mp4')]);
  const { tl, timelinePath, render, save } = fixture(dir, { src: 'take.mp4' });
  tl.audio = { loudnorm: -16 };
  tl.output.maxTruePeakDb = -40;
  const full = await render();
  assert.equal(full.verified, true);
  assert.deepEqual(full.delivery.failed, ['maxTruePeakDb']);
  assert.equal(full.deliveryChecks.find(c => c.name === 'lufs').result, 'pass');
  tl.output.maxMB = 0.17;
  const small = await render({ detail: 'summary' });
  assert.equal(small.compressed, true);
  assert.ok(fs.statSync(small.outputPath).size <= 170000);
  assert.equal(small.delivery.result, 'fail');
  const page = await overMcp('ob_compile', { reportPath: small.reportPath, section: 'deliveryChecks', limit: 12 });
  assert.equal(page.items[0].name, 'maxTruePeakDb');
  assert.equal(page.items.find(c => c.name === 'maxBytes').result, 'pass');
  const before = fs.readFileSync(small.outputPath);
  tl.output.maxMB = 0.001;
  save();
  const refused = await callOverStdio('ob_render', { timelinePath, finish: true });
  assert.equal(refused.isError, true);
  assert.match(JSON.stringify(refused), /SIZE_LIMIT/);
  assert.deepEqual(fs.readFileSync(small.outputPath), before);
  assert.equal(fs.readdirSync(dir).some(n => n.includes('.tmp-')), false);
  tl.output.maxMB = 1;
  tl.clips[0].audio = { mode: 'mute' };
  const silent = await render();
  assert.ok(silent.delivery.unmeasured.includes('lufs'));
});

test('stdio MCP: numbered speech edit rejects changed words, respects locks and undo, writes nothing over duration', async t => {
  const { fileFingerprint } = await import('../src/cache.js');
  const dir = workspace(t);
  const file = path.join(dir, 'talk.mp4');
  await runFfmpeg(['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=24:d=5',
    '-f', 'lavfi', '-i', 'sine=f=440:d=5', '-c:v', 'libx264', '-c:a', 'aac', file]);
  const { tl, timelinePath, render, save } = fixture(dir, { src: 'talk.mp4' });
  tl.output.maxSeconds = 2.5;
  assert.equal((await render()).needsChoice, true);
  assert.ok(!fs.existsSync(path.join(dir, 'out.mp4')));
  const folder = path.join(dir, '.ob-cache', 'transcripts');
  fs.mkdirSync(folder, { recursive: true });
  const write = word => {
    const words = [word, '乙。', '丙。'].map((w, i) => ({ w, s: 0.3 + 1.5 * i, e: 1.2 + 1.5 * i, p: 1 }));
    fs.writeFileSync(path.join(folder, 'talk.mp4-test.json'), JSON.stringify({ file: fileFingerprint(file), v: 3,
      language: 'zh', segments: [{ text: words.map(w => w.w).join(''), start: 0.3, end: 4.2, words }] }));
  };
  write('甲。');
  const review = () => overMcp('ob_compile', { timelinePath });
  const choose = r => ({ timelinePath, expect: r.rev, ops: [{ op: 'keep_sentences', scriptRev: r.scriptRev, ids: [1, 3] }] });
  const first = await review();
  assert.deepEqual(first.script.map(r => r.id), [1, 2, 3]);
  assert.equal(first.needsChoice, true);
  write('新。');
  assert.equal((await callOverStdio('ob_render', choose(first))).isError, true);
  tl.clips[0].locked = true;
  save();
  assert.equal((await callOverStdio('ob_render', choose(await review()))).isError, true);
  delete tl.clips[0].locked;
  save();
  const before = fs.readFileSync(timelinePath, 'utf8');
  const edited = await overMcp('ob_render', choose(await review()));
  assert.equal(edited.keptSentences, 2);
  assert.deepEqual((await review()).script.map(r => r.text), ['新。', '丙。']);
  assert.ok((await overMcp('ob_render', { timelinePath, finish: true })).duration <= 2.5);
  await overMcp('ob_render', { timelinePath, expect: edited.rev, ops: [{ op: 'undo' }] });
  assert.equal(fs.readFileSync(timelinePath, 'utf8'), before);
});

test('stdio MCP and CLI: time strip follows source seconds, ambiguous auto framing preserves the picture', async t => {
  const dir = workspace(t);
  const src = path.join(dir, 'red blue.mp4');
  await runFfmpeg(['-v', 'error', '-f', 'lavfi', '-i',
    'color=red:s=320x180:r=24:d=2,drawbox=color=blue:t=fill:enable=gte(t\\,1)', '-c:v', 'libx264', src]);
  const args = { mode: 'strip', src, out: path.join(dir, '色带.png'), range: [0, 2] };
  const strip = await overMcp('ob_frame', args);
  assert.equal(strip.rows, 1);
  assert.ok(isRed(await rgbAt(strip.out, 0, 200, 42)));
  assert.ok(isBlue(await rgbAt(strip.out, 0, 900, 42)));
  const cli = spawnSync(process.execPath, [BIN, 'call', 'ob_frame', '-'], { input: JSON.stringify(args), encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout), strip);
  const { tl, render } = fixture(dir, { src: path.basename(src), focus: 'auto' });
  tl.output.aspect = '9:16';
  const out = await render();
  assert.equal(out.framing[0].fit, 'blur');
  assert.match(out.qcWarnings.join(' '), /blur/);
});

test('stdio MCP: head trim reuses source-aligned windows with no loss of frames', async t => {
  const dir = workspace(t);
  const clip = { src: 'long.mp4' };
  await runFfmpeg(['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=160x90:r=12:d=40',
    '-c:v', 'libx264', path.join(dir, clip.src)]);
  const { tl, render } = fixture(dir, clip);
  tl.output.fps = 12;
  assert.equal((await render()).segments.total, 4);
  clip.trim = [1, 40];
  const out = await render();
  assert.equal(out.segments.reused, 3);
  assert.equal(await frameCount(out.outputPath), 39 * 12);
});

test('stdio MCP: flashes and tones agree across mixed-rate cuts and reveal a two-frame audio slip', async t => {
  const dir = workspace(t);
  for (const [i, rate] of [24, 30].entries()) {
    await runFfmpeg(['-v', 'error', '-f', 'lavfi', '-i',
      `color=gray:s=160x90:r=${rate}:d=2,drawbox=color=white:t=fill:enable=between(t\\,1\\,1.12)`,
      '-f', 'lavfi', '-i', "aevalsrc='0.5*sin(2*PI*440*t)*between(t,1,1.12)':s=48000:d=2",
      '-c:v', 'libx264', '-c:a', 'aac', path.join(dir, `sync${i}.mp4`)]);
  }
  const { tl, render } = fixture(dir, { src: 'sync0.mp4' });
  tl.clips.push({ src: 'sync1.mp4' });
  tl.audio = { loudnorm: false };
  const { outputPath } = await render();
  const capture = async args => (await runFfmpeg(['-v', 'error', '-i', outputPath, ...args, '-'])).stdout;
  const luma = await capture(['-an', '-vf', 'scale=1:1,format=gray', '-f', 'rawvideo']);
  const flashes = [...luma].flatMap((v, i) => v > 200 && luma[i - 1] <= 200 ? [i / 24] : []);
  assert.deepEqual(flashes, [1, 3]);
  async function offsets(delay) {
    const audio = await capture(['-vn', '-af', `adelay=${delay}:all=1`, '-ac', '1', '-ar', '48000', '-f', 's16le']);
    const onsets = [];
    let last = -48000;
    for (let i = 0; i < audio.length / 2; i++) {
      if (Math.abs(audio.readInt16LE(i * 2)) < 2000) continue;
      if (i - last > 4800) onsets.push(i / 48000);
      last = i;
    }
    assert.equal(onsets.length, flashes.length);
    return onsets.map((s, i) => Math.round((s - flashes[i]) * 24));
  }
  assert.ok((await offsets(0)).every(frames => frames === 0));
  assert.deepEqual(await offsets(83), [2, 2]);
});

test('视觉导演 Skill 的分镜与插镜实例通过标准 MCP，预览和正片等比，缩放使缓存失效', async t => {
  const dir = workspace(t);
  const uri = 'ob-nano://skills/ob-nano-visual-director';
  const resource = await callOverStdio('resources/read', { uri });
  const text = resource.contents[0].text;
  const [board, timeline] = [...text.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)].map(m => JSON.parse(m[1]));
  assert.ok((await callOverStdio('ob_compile', board)).structuredContent.ok);
  const timelinePath = path.join(dir, 'timeline.json');
  const save = () => fs.writeFileSync(timelinePath, JSON.stringify(timeline));
  const render = async args => {
    save();
    const reply = await callOverStdio('ob_render', { timelinePath, finish: true, ...args });
    assert.ok(!reply.isError, JSON.stringify(reply));
    return reply.structuredContent;
  };
  const clip = timeline.clips[0];
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=180x320:r=24:d=8',
    '-f', 'lavfi', '-i', 'sine=f=440:d=8', '-c:v', 'libx264', '-c:a', 'aac', path.join(dir, clip.src)]);
  const ov = clip.overlays[0];
  await solid(path.join(dir, ov.src), 'red', 3);
  const before = fs.readFileSync(path.join(dir, ov.src));
  timeline.output.hwAccel = 'none';
  const preview = await render({ preview: true });
  assert.ok(preview.verified);
  assert.ok(isBlue(await rgbAt(preview.outputPath, 1, 300, 132)));
  assert.ok(isRed(await rgbAt(preview.outputPath, 3, 300, 132)));
  assert.ok(isBlue(await rgbAt(preview.outputPath, 3, 235, 132)));
  timeline.output.exportNle = 'jianying';
  const film = await render({});
  assert.ok(isRed(await rgbAt(film.outputPath, 3, 600, 264)));
  assert.ok(isBlue(await rgbAt(film.outputPath, 3, 470, 264)));
  assert.ok(isBlue(await rgbAt(film.outputPath, 6, 600, 264)));
  const draft = JSON.parse(fs.readFileSync(path.join(film.nlePath, 'draft_content.json'), 'utf8'));
  const pip = draft.tracks.filter(tr => tr.type === 'video')[1].segments[0];
  assert.ok(Math.abs(pip.clip.scale.x - 0.46) < 0.002);
  assert.ok(Math.abs(pip.clip.transform.x - 0.42) < 0.002);
  ov.widthRatio = 0.2;
  const smaller = await render({ preview: true });
  assert.ok(isBlue(await rgbAt(smaller.outputPath, 3, 300, 132)));
  assert.ok(smaller.visualIssues.some(i => i.code === 'LOW_CHANGE'));
  assert.ok(smaller.verifySheet);
  const badge = path.join(dir, '证据.png');
  await image(badge, 'lime');
  ov.src = path.basename(badge);
  ov.widthRatio = 0.46;
  const still = await render({ preview: true });
  assert.ok(isGreen(await rgbAt(still.outputPath, 3, 300, 132)));
  ov.widthRatio = 1.01;
  save();
  assert.ok((await callOverStdio('ob_render', { timelinePath, dryRun: true })).isError);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'proof.mp4')), before);
});

test('视觉提示按需开启，MCP、CLI、分页报告和 compact 等价', async t => {
  const dir = workspace(t);
  const timelinePath = path.join(dir, 'timeline.json');
  await solid(path.join(dir, '底色.mp4'), 'blue', 1);
  const timeline = { output: { path: 'out.mp4' }, clips: [{ src: '底色.mp4' }, { src: '底色.mp4' }],
    texts: [{ text: '标题' }, { text: '同位置的文字多得来不及读', end: 1 }] };
  const args = { timelinePath, dryRun: true };
  const check = async detail => (await callOverStdio('ob_render', { ...args, detail })).structuredContent;
  fs.writeFileSync(timelinePath, JSON.stringify(timeline));
  assert.equal((await check('full')).visualIssues, undefined);
  timeline.output.visualReview = true;
  fs.writeFileSync(timelinePath, JSON.stringify(timeline));
  const full = await check('full');
  assert.deepEqual(full.visualIssues.map(i => i.code), ['TEXT_LOAD', 'TEXT_ANCHOR', 'REUSED_RANGE']);
  const summary = await check('summary');
  assert.equal(summary.visualIssues, 3);
  const page = await callOverStdio('ob_compile', { reportPath: summary.reportPath, section: 'visualIssues', limit: 5 });
  assert.deepEqual(page.structuredContent.items, full.visualIssues);
  const compact = await check('compact');
  assert.ok(Buffer.byteLength(JSON.stringify(compact)) <= 4096);
  assert.deepEqual(compact.visualIssues, full.visualIssues);
  const cli = spawnSync(process.execPath, [BIN, 'call', 'ob_render', '-'], { encoding: 'utf8', input: JSON.stringify(args) });
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout).visualIssues, full.visualIssues);
  assert.ok(!fs.existsSync(path.join(dir, 'out.mp4')));
});
