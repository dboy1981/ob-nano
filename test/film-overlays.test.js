// Film overlays run across cuts; stray frames beside full-screen overlays are named before anything is rendered.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runFfmpeg } from '../src/ffmpeg.js';
import { htmlWithLinkedScripts, looksAnimated, shouldAnimateHtml } from '../src/html-motion.js';
import { buildJianyingDraft } from '../src/jianying-draft.js';
import { callTool } from '../src/mcp-server.js';
import { hidesFrame, overlayFlashes } from '../src/overlay-flash.js';
import { rippleLayers } from '../src/ripple.js';
import { mergeTimelineFragments } from '../src/timeline-merge.js';
import { createFlashReader } from '../src/visual-review.js';

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 叠层 #1 it's "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const solid = (file, color, duration) => runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:size=960x540:rate=30:duration=${duration}`,
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
// One letter per frame: what the film shows.
async function look(file) {
  const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', '-i', file, '-vf', 'crop=8:8:400:200,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  const px = Buffer.from(stdout);
  let seen = '';
  for (let i = 0; i < px.length; i += 3) seen += 'RGB'[[px[i], px[i + 1], px[i + 2]].indexOf(Math.max(px[i], px[i + 1], px[i + 2]))];
  return seen;
}
const runs = s => [...s.matchAll(/(.)\1*/g)].map(m => [m[1], m[0].length]);

const full = more => ({ start: 0, end: 1, x: '0', y: '0', width: 1080, height: 1920, still: false, duration: 60, pixFmt: 'yuv420p', ...more });
const plan = (clips, overlays = [], more = {}) => overlayFlashes({
  clips: clips.map((c, i) => ({ timelineStart: clips.slice(0, i).reduce((n, x) => n + x.d, 0), clipDuration: c.d, overlays: c.ov ?? [] })),
  overlays, width: 1080, height: 1920, fps: 30, totalDuration: clips.reduce((n, c) => n + c.d, 0), ...more
});

test('剪口旁的短暂漏画面：叠层早停、素材不够长、两段之间有缝都会报出', () => {
  assert.deepEqual(plan([{ d: 2, ov: [full({ start: 1, end: 1.95 })] }, { d: 2 }]), [{ code: 'OVERLAY_GAP', start: 1.967, end: 2, frames: 1 }]);
  assert.deepEqual(plan([{ d: 2, ov: [full({ start: 1, end: 2, duration: 0.9 })] }, { d: 2, ov: [full({ end: 1 })] }])
    .map(f => [f.code, f.start, f.frames]), [['OVERLAY_GAP', 1.9, 3]], 'the source runs out');
  // Taken from a real film: the end lies a hair before a frame, which is then not covered.
  assert.deepEqual(plan([{ d: 96.467 }, { d: 2.9, ov: [full({ end: 2.7991, duration: 2.9 })] }, { d: 4 }]).map(f => [f.start, f.frames]), [[99.267, 3]]);
  assert.deepEqual(plan([{ d: 4 }], [full({ start: 1, end: 2 }), full({ start: 2.1, end: 3 })]).map(f => [f.start, f.frames]), [[2, 3]]);
  assert.deepEqual(plan([{ d: 4 }], [full({ start: 2, end: 2.1 })]).map(f => [f.code, f.frames]), [['OVERLAY_BLINK', 3]]);
});

test('正常用法不误报：片头三帧封面、首尾相接、画中画、透明叠层', () => {
  assert.deepEqual(plan([{ d: 2, ov: [full({ end: 0.0951, still: true })] }, { d: 2 }]), []);
  assert.deepEqual(plan([{ d: 2, ov: [full({ start: 1, end: 1.9991 })] }, { d: 2, ov: [full({ end: 1 })] }]), []);
  assert.deepEqual(plan([{ d: 4 }], [full({ start: 1, end: 2 }), full({ start: 2, end: 3 })]), []);
  assert.deepEqual(plan([{ d: 2, ov: [full({ start: 1, end: 1.95, width: 300, height: 300 })] }, { d: 2 }]), []);
  assert.deepEqual(plan([{ d: 2, ov: [full({ start: 1, end: 1.95, pixFmt: 'yuva444p10le' })] }, { d: 2 }]), []);
  assert.equal(hidesFrame(full({ x: 'if(gt(t,1),0,W)' }), 1080, 1920), false, 'a moving position is unknown');
  assert.equal(hidesFrame(full({ width: 720, height: 1280, displayWidth: 1080 }), 1080, 1920), true);
});

test('成片逐帧扫描：两个硬切之间的一两帧会报出，正常切换、运动和片头不报', () => {
  const scan = levels => {
    const reader = createFlashReader({ fps: 30 });
    for (const y of levels) reader.push(new Uint8Array(64).fill(y));
    return reader.finish().map(f => [f.start, f.frames]);
  };
  const hold = (y, n) => Array(n).fill(y);
  assert.deepEqual(scan([...hold(40, 30), 200, ...hold(60, 30)]), [[1, 1]]);
  assert.deepEqual(scan([...hold(40, 30), ...hold(200, 3), ...hold(40, 30)]), [[1, 3]]);
  assert.deepEqual(scan([...hold(200, 3), ...hold(40, 60)]), [], 'cover at the start');
  assert.deepEqual(scan([...hold(40, 30), ...hold(200, 30), ...hold(40, 30)]), []);
  assert.deepEqual(scan(Array.from({ length: 60 }, (_, i) => 20 + (i % 12) * 18)), [], 'steady movement');

  // A cut to a graphic that dims five frames later is one picture; another picture for two frames is not.
  const graphic = gain => Uint8Array.from({ length: 64 }, (_, i) => (i % 5 ? 20 : 220) * gain);
  const other = Uint8Array.from({ length: 64 }, (_, i) => (i < 32 ? 200 : 60));
  const pictures = (...parts) => {
    const reader = createFlashReader({ fps: 30 });
    for (const [frame, n] of parts) for (let i = 0; i < n; i++) reader.push(frame);
    return reader.finish().map(f => [f.start, f.frames]);
  };
  assert.deepEqual(pictures([other, 30], [graphic(1), 5], [graphic(0.4), 30]), []);
  assert.deepEqual(pictures([graphic(1), 30], [other, 2], [graphic(1), 30]), [[1, 2]]);
});

test('全片 overlays 跨剪口、跨渲染段连续播放，帧数准确；试算、草稿与缓存一致', async t => {
  const dir = workspace(t);
  await solid(path.join(dir, 'host.mp4'), 'blue', 8);
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:size=960x540:rate=30:duration=1', '-f', 'lavfi', '-i', 'color=c=lime:size=960x540:rate=30:duration=2',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(dir, '图 表.mp4')]);
  const timelinePath = path.join(dir, 'tl.json');
  const save = overlays => fs.writeFileSync(timelinePath, JSON.stringify({
    output: { path: 'out.mp4', aspect: '16:9', resolution: '540p', fps: 30, hwAccel: 'none', visualReview: true, exportNle: 'jianying' },
    clips: [{ src: 'host.mp4', trim: [0, 2.0333] }, { src: 'host.mp4', trim: [3, 5] }], overlays, subtitles: { mode: 'none' }
  }));
  const before = process.env.OB_RENDER_SEGMENT_SEC;
  process.env.OB_RENDER_SEGMENT_SEC = '1';
  t.after(() => { if (before == null) delete process.env.OB_RENDER_SEGMENT_SEC; else process.env.OB_RENDER_SEGMENT_SEC = before; });
  const render = async more => {
    const res = await callTool('ob_render', { timelinePath, ...(more?.dryRun ? {} : { finish: true }), ...more });
    assert.ok(!res.isError, JSON.stringify(res));
    return res.structuredContent ?? res;
  };
  const graphic = { src: '图 表.mp4', x: '0', y: '0', widthRatio: 1 };
  save([{ ...graphic, start: 0.5, end: 3 }]);
  const done = await render();
  assert.deepEqual(runs(await look(path.join(dir, 'out.mp4'))), [['B', 15], ['R', 30], ['G', 45], ['B', 31]]);
  assert.doesNotMatch(JSON.stringify(done.qcWarnings), /闪/);
  const draft = JSON.parse(fs.readFileSync(path.join(done.nlePath, 'draft_info.json'), 'utf8'));
  const seg = draft.tracks.filter(x => x.type === 'video').slice(1).flatMap(x => x.segments);
  assert.deepEqual(seg.map(s => [s.target_timerange.start, s.target_timerange.duration, s.volume]), [[500000, 2500000, 0]], 'one piece across the cut');

  // Asked for longer than its picture lasts, followed by another one: two frames of the host in between.
  save([{ ...graphic, start: 0, end: 3.1 }, { ...graphic, start: 3.0667 }]);
  const plan = await render({ dryRun: true });
  assert.deepEqual(plan.visualIssues.filter(i => i.code === 'OVERLAY_GAP').map(i => [i.start, i.frames]), [[3, 2]]);
  assert.match(plan.warnings.join(), /闪出底层画面：3s（2 帧）/);
  const flawed = await render();
  assert.deepEqual(runs(await look(path.join(dir, 'out.mp4'))).slice(0, 3), [['R', 30], ['G', 60], ['B', 2]], 'the change was rendered, and the plan was right');
  assert.equal(flawed.visualIssues.filter(i => ['OVERLAY_GAP', 'FLASH_FRAMES'].includes(i.code)).length, 1, 'named once');

  save([{ ...graphic, src: '不存在.mp4', start: 0, end: 1 }]);
  await assert.rejects(callTool('ob_render', { timelinePath, dryRun: true }), { code: 'NOT_FOUND' });
  save([{ ...graphic, start: 2, end: 1 }]);
  await assert.rejects(callTool('ob_render', { timelinePath, dryRun: true }), /overlays\[0\]/);
});

test('剪辑操作、自动修头尾与合并都会带上全片 overlays', async t => {
  const dir = workspace(t);
  await solid(path.join(dir, 'a.mp4'), 'blue', 6);
  const timelinePath = path.join(dir, 'tl.json');
  const read = () => JSON.parse(fs.readFileSync(timelinePath, 'utf8'));
  const save = () => fs.writeFileSync(timelinePath, JSON.stringify({
    output: { path: 'o.mp4', aspect: '16:9' }, clips: [{ id: 'x', src: 'a.mp4', trim: [0, 2] }, { id: 'y', src: 'a.mp4', trim: [2, 4] }, { id: 'z', src: 'a.mp4', trim: [4, 6] }],
    overlays: [{ src: 'a.mp4', start: 1, end: 3 }, { src: 'a.mp4', start: 4.5, end: 5 }, { src: 'a.mp4', start: 5 }]
  }));
  const edit = async (...ops) => {
    const res = await callTool('ob_render', { timelinePath, ops });
    assert.ok(!res.isError, JSON.stringify(res));
    return read().overlays.map(o => [o.start, o.end]);
  };
  save();
  assert.deepEqual(await edit({ op: 'cut', start: 0, end: 0.5 }), [[0.5, 2.5], [4, 4.5], [4.5, undefined]]);
  save();
  assert.deepEqual(await edit({ op: 'remove', clip: 2 }), [[1, 2], [2.5, 3], [3, undefined]]);
  save();
  assert.deepEqual(await edit({ op: 'settings', overlays: [{ src: 'a.mp4', start: 0, end: 1 }] }), [[0, 1]]);

  const moved = rippleLayers({ clips: [], overlays: [{ start: 2, end: 4 }, { start: 5 }] }, [{ clip: 1, start: 0, end: 1 }]);
  assert.deepEqual(moved.timeline.overlays, [{ start: 1, end: 3 }, { start: 4 }]);
  const base = { clips: [{ id: 'x', src: 'a.mp4' }], overlays: [{ src: 'b.png', start: 3 }] };
  const merged = mergeTimelineFragments(base, [{ clips: base.clips, overlays: [{ src: 'c.png', start: 1 }, { src: 'b.png', start: 3 }] }]);
  assert.deepEqual(merged.timeline.overlays.map(o => o.src), ['c.png', 'b.png']);
});

test('剪映草稿：全片叠层在片段叠层之上、网页文字之下', () => {
  const ov = name => ({ absSrc: path.resolve(name), start: 0, end: 2, still: true, width: 1080, height: 1920, x: '0', y: '0' });
  const pkg = buildJianyingDraft({
    clips: [{ absSrc: path.resolve('a.mp4'), trimStart: 0, trimEnd: 4, timelineStart: 0, clipDuration: 4, speed: 1, overlays: [ov('clip.png')] }],
    overlays: [ov('film.png')], texts: [{ html: '<b>x</b>', pngPath: path.resolve('text.png'), start: 0, end: 2 }], totalDuration: 4
  });
  const doc = pkg.content ?? pkg.draftInfo ?? pkg.draft ?? pkg.doc ?? Object.values(pkg).find(v => v?.tracks);
  const names = doc.tracks.filter(x => x.type === 'video').slice(1).map(x => doc.materials.videos.find(v => v.id === x.segments[0].material_id).material_name);
  assert.deepEqual(names, ['clip.png', 'film.png', 'text.png']);
});

test('网页动效：定位函数写在外部脚本里也能识别，网络脚本与缺失文件不读取', t => {
  const dir = workspace(t);
  fs.writeFileSync(path.join(dir, '引擎 1.js'), 'window.__obSeek = s => {};');
  const page = path.join(dir, 'p.html');
  const linked = html => htmlWithLinkedScripts(html, page);
  assert.equal(shouldAnimateHtml(linked(`<script defer src="${encodeURIComponent('引擎 1.js')}?v=2"></script>`)), true);
  assert.equal(shouldAnimateHtml(linked("<script src='./引擎 1.js'></script>")), true);
  assert.equal(shouldAnimateHtml(linked('<!-- <script src="引擎 1.js"></script> -->')), false);
  for (const src of ['https://example.com/a.js', '//example.com/a.js', 'missing.js', 'data:text/javascript,1']) {
    assert.equal(shouldAnimateHtml(linked(`<script src="${src}"></script>`)), false, src);
  }
  assert.equal(shouldAnimateHtml('<script src="引擎 1.js"></script>'), false, 'inline source has no folder of its own');
  assert.equal(looksAnimated('<script>requestAnimationFrame(tick)</script>'), true);
  assert.equal(looksAnimated('<div>card</div>'), false);
});

test('标准 MCP stdio 与 CLI：全片 overlays 渲染、短暂漏画面提醒一致', async t => {
  const dir = workspace(t);
  await solid(path.join(dir, 'host.mp4'), 'blue', 4);
  await solid(path.join(dir, '图 表.mp4'), 'lime', 2);
  const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');
  const run = (argv, input) => execFileSync(process.execPath, ['--no-warnings', bin, ...argv], {
    cwd: dir, env: { ...process.env, OB_ROOTS: dir }, input, encoding: 'utf8', timeout: 90_000 });
  const rpc = args => {
    const { result } = JSON.parse(run(['mcp'], JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ob_render', arguments: args } }) + '\n'));
    assert.ok(!result.isError, result.content[0].text.slice(0, 400));
    return result.structuredContent;
  };
  const timeline = overlays => ({
    output: { path: 'out.mp4', aspect: '16:9', resolution: '540p', fps: 30, hwAccel: 'none' },
    clips: [{ src: 'host.mp4', trim: [0, 1] }, { src: 'host.mp4', trim: [2, 3] }], overlays, subtitles: { mode: 'none' }
  });
  const graphic = { src: '图 表.mp4', x: '0', y: '0', widthRatio: 1 };
  rpc({ timeline: timeline([{ ...graphic, start: 0.5, end: 1.5 }]), finish: true });
  assert.deepEqual(runs(await look(path.join(dir, 'out.mp4'))), [['B', 15], ['G', 30], ['B', 15]]);

  const args = { timeline: timeline([{ ...graphic, start: 0.5, end: 0.9333 }]), dryRun: true };
  assert.match(rpc(args).warnings.join(), /闪出底层画面：0.933s（2 帧）/);
  assert.match(run(['call', 'ob_render', '-'], JSON.stringify(args)), /闪出底层画面：0.933s（2 帧）/);
});
