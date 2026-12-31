// ob_synth html over standard stdio: stills before rendering, several scenes in one call, recipes that ship with
// OB-Nano, and text that burnt-in subtitles would cover.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BUILTIN_RECIPES, builtinRecipe } from '../src/builtin-recipes.js';
import { locateTools, probeMedia, runFfmpeg } from '../src/ffmpeg.js';
import { validateMotionRecipe, resolveRecipeParams } from '../src/motion-recipe.js';
import { normalizeTexts, textBox } from '../src/text-layers.js';
import { boxesCollide, coveredText, reviewSubtitleOverlap, subtitleBand } from '../src/visual-review.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');
const { chrome } = locateTools();
const needsChrome = { skip: chrome ? false : '本机没有 Chrome' };

function workspace(t) {
  // Spaces, Chinese, # and % all have to survive the way to a file:// address.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 场景#1%-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const synth = (args, { failed = false, env = {} } = {}) => {
    const run = spawnSync(process.execPath, ['--no-warnings', BIN, 'mcp'], {
      input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ob_synth', arguments: { projectDir: dir, mode: 'html', ...args } } }) + '\n',
      encoding: 'utf8', env: { ...process.env, ...env }, timeout: 180_000
    });
    const { result } = JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1));
    assert.equal(Boolean(result.isError), failed, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  return { dir, file: (...p) => path.join(dir, ...p), synth };
}

const picture = (file, color, size) => runFfmpeg(['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:d=1`, '-frames:v', '1', file]);

async function pixel(file, x, y) {
  const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', '-i', file, '-vf', `format=rgb24,crop=1:1:${x}:${y}`, '-frames:v', '1', '-f', 'rawvideo', '-'], { encoding: 'buffer' });
  return [...stdout];
}

test('字幕位置：y 是字幕底边；只擦到边不算遮挡，压住文字才算', () => {
  const canvas = { width: 1080, height: 1920 };
  const [x0, y0, x1, y1] = subtitleBand({ y: 0.76, fontSize: 50 }, canvas);
  assert.ok(Math.abs(y1 - (0.76 * 1920 + 8)) <= 1);
  assert.ok(Math.abs(y0 - (0.76 * 1920 - 135 - 8)) <= 1);
  assert.equal(x0 + x1, 1080);
  assert.deepEqual(subtitleBand({ marginBottom: 0.24, fontSize: 50 }, canvas), [x0, y0, x1, y1], 'marginBottom 是离底边的比例');
  const half = subtitleBand({ y: 0.76, fontSize: 50 }, { width: 540, height: 960 });
  assert.ok(half.every((v, i) => Math.abs(v - [x0, y0, x1, y1][i] / 2) <= 1), '小尺寸静帧按比例缩小');

  const band = [100, 1300, 980, 1460];
  assert.equal(boxesCollide([200, 1200, 400, 1305], band), false);
  assert.equal(boxesCollide([200, 1260, 400, 1340], band), true);
  assert.equal(boxesCollide([0, 1300, 90, 1400], band), false);
  assert.deepEqual(coveredText([{ text: '来源', box: [200, 1320, 400, 1360] }, { text: '来源', box: [201, 1321, 401, 1361] }, { text: '标题', box: [200, 100, 400, 200] }], band), ['来源']);
});

test('文字层与字幕：同一时间压在一起才提示，每层一条', () => {
  const texts = normalizeTexts([
    { text: '图片来源：馆藏', y: 0.74, start: 0, end: 4 },
    { text: '标题', style: 'title', y: 0.2, start: 0, end: 4 },
    { text: '晚一点', y: 0.74, start: 6, end: 8 }
  ], 10);
  const layers = texts.map(t => ({ ...t, box: textBox(t, 1080, 1920) }));
  const box = subtitleBand({ y: 0.76, fontSize: 52, lines: 1, units: 10 }, { width: 1080, height: 1920, scale: 1 });
  const issues = reviewSubtitleOverlap(layers, [{ start: 1, end: 2, box }, { start: 2, end: 3, box }, { start: 4, end: 6, box }]);
  assert.deepEqual(issues, [{ code: 'SUBTITLE_OVERLAP', layers: [1], cues: 2, start: 1, end: 3 }]);
  assert.equal(textBox({ text: null, html: '<b>x</b>' }, 1080, 1920), null);
});

test('自带配方：符合配方规则，名称写错时列出可用的', () => {
  for (const [name, { recipe, html }] of Object.entries(BUILTIN_RECIPES)) {
    const checked = validateMotionRecipe(recipe);
    assert.equal(checked.name, name);
    assert.match(html, /window\.__obSeek = /);
    assert.doesNotMatch(html, /https?:\/\//, '离线可用');
    const required = Object.keys(checked.paramsSchema).filter(k => checked.paramsSchema[k].required);
    assert.ok(required.length);
    assert.throws(() => resolveRecipeParams(checked.paramsSchema, checked.defaults, {}), /缺少必填/);
  }
  assert.equal(builtinRecipe('scenes/recipe.json'), null);
  assert.equal(builtinRecipe('C:\\scenes\\compare.html'), null);
  assert.throws(() => builtinRecipe('recipe:nope'), /recipe:compare/);
  assert.throws(() => builtinRecipe('recipe:toString'), /没有自带配方/);
});

test('参数错误在启动 Chrome 之前就指出', t => {
  const { file, synth } = workspace(t);
  const page = '<script>window.__obSeek = () => {}</script>';
  const bad = args => synth(args, { failed: true }).error.message;
  assert.match(bad({ html: page, out: 'a.mp4', times: [0] }), /\.png 或 \.jpg/);
  assert.match(bad({ html: page, out: 'a.png', duration: 2, times: [0, 5] }), /5 秒超过/);
  assert.match(bad({ html: page, out: 'a.png' }), /请加 times/);
  assert.match(bad({ html: page, out: 'a.mp4', subtitles: { y: 0.7 } }), /同时传 times/);
  assert.match(bad({ scenes: [{ html: page }], out: 'a.mp4' }), /须为文件夹/);
  assert.match(bad({ scenes: [{ id: 'a', html: page }, { id: 'A', html: page }], out: 'clips' }), /重复/);
  assert.match(bad({ scenes: [{ html: page, out: '../x.mp4' }], out: 'clips' }), /文件夹内/);
  assert.match(bad({ htmlPath: 'recipe:zoom', params: { image: '没有.png' }, out: 'a.mp4' }), /找不到/);
  assert.equal(fs.existsSync(file('clips')), false);
});

test('静帧（标准 MCP stdio）：指定秒数、多场景拼图，指出会被字幕压住的网页文字和画布文字', needsChrome, async t => {
  const { file, synth } = workspace(t);
  fs.writeFileSync(file('dom.html'), `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000">
<div id="a" style="position:absolute;left:0;width:100%;text-align:center;top:72%;font-size:30px;color:#fff">图片来源</div>
<div style="position:absolute;top:73%;left:40%;opacity:0">看不见的字</div>
<script>window.__obSeek = t => { document.body.style.background = t < 1 ? '#f00' : '#00f'; document.getElementById('a').style.top = t < 1 ? '72%' : '20%'; };</script>`);
  fs.writeFileSync(file('canvas.html'), `<!doctype html><meta charset="utf-8"><body style="margin:0"><canvas id="c" width="1080" height="1920" style="width:100vw;height:100vh"></canvas>
<script>const x = document.getElementById('c').getContext('2d');
window.__obSeek = t => { x.fillStyle = '#000000'; x.fillRect(0, 0, 1080, 1920); x.fillStyle = '#ffffff'; x.font = '60px sans-serif'; x.textAlign = 'center'; x.fillText('画布标题', 540, t < 1 ? 1400 : 400); };</script>`);

  const one = synth({ htmlPath: 'dom.html', out: 'one.png', resolution: '540p', times: [1.5] });
  assert.deepEqual([one.stills, one.res, one.overlaps], [1, '540x960', undefined]);
  const { video: still } = await probeMedia(file('one.png'));
  assert.deepEqual([still.width, still.height], [540, 960]);
  const [r, , b] = await pixel(file('one.png'), 5, 5);
  assert.ok(b > 200 && r < 40, '是 1.5 秒的画面');

  const both = synth({ out: 'sheet.jpg', resolution: '540p', subtitles: { y: 0.76 }, times: [0, 1.5], scenes: [{ htmlPath: 'dom.html' }, { id: 'c2', htmlPath: 'canvas.html' }] });
  assert.equal(both.stills, 4);
  assert.deepEqual(both.overlaps, [{ scene: 'dom', t: 0, text: '图片来源' }, { scene: 'c2', t: 0, text: '画布标题' }]);
  const { video: sheet } = await probeMedia(file('sheet.jpg'));
  assert.ok(sheet.width <= 2400 && sheet.width > sheet.height / 2);
});

test('批量渲染（标准 MCP stdio）：到时限先交回已完成的，重复调用接着做；没改的直接沿用', needsChrome, async t => {
  const { file, synth } = workspace(t);
  fs.mkdirSync(file('scenes'));
  fs.writeFileSync(file('scenes', 'engine.js'), 'window.__obSeek = t => { document.body.style.background = window.__obParams.color; document.body.textContent = t.toFixed(2); };');
  fs.writeFileSync(file('scenes', 'page.html'), '<!doctype html><body><script src="engine.js"></script></body>');
  const args = {
    out: 'clips', htmlPath: 'scenes/page.html', duration: 0.5, fps: 12, resolution: '540p', aspect: '1:1',
    scenes: [{ id: 'c1', params: { color: '#ff0000' } }, { id: 'c2', params: { color: '#00ff00' } }, { id: 'c3', params: { color: '#0000ff' }, out: 'sub/third.mp4' }]
  };
  const env = { OB_SYNTH_BUDGET_SEC: '0' };
  const first = synth(args, { env });
  assert.deepEqual([first.pending, first.progress], [true, { done: 1, total: 3 }]);
  const second = synth(args, { env });
  assert.deepEqual([second.pending, second.scenes.map(s => Boolean(s.reused))], [true, [true, false]]);
  const done = synth(args, { env });
  assert.equal(done.pending, undefined);
  assert.deepEqual(done.scenes.map(s => [s.id, s.out, Boolean(s.reused)]), [['c1', 'c1.mp4', true], ['c2', 'c2.mp4', true], ['c3', path.join('sub', 'third.mp4'), false]]);
  const [r, g] = await pixel(file('clips', 'c2.mp4'), 300, 300);
  assert.ok(g > 180 && r < 60, '每个场景用自己的参数');

  args.scenes[1].params.color = '#ffff00';
  assert.deepEqual(synth(args).scenes.map(s => Boolean(s.reused)), [true, false, true], '只重做改了的场景');
  fs.appendFileSync(file('scenes', 'engine.js'), '\n// changed');
  assert.deepEqual(synth(args).scenes.map(s => Boolean(s.reused)), [false, false, false], '共用脚本改了就全部重做');
});

test('自带配方出片：图片路径含空格、中文、# 和 % 也能载入', needsChrome, async t => {
  const { file, synth } = workspace(t);
  await Promise.all([picture(file('正面 #1.png'), 'red', '400x400'), picture(file('反面 50%.png'), 'blue', '400x400')]);
  const params = { left: '正面 #1.png', right: '反面 50%.png', leftLabel: '真品', rightLabel: '仿品' };
  const shot = synth({ htmlPath: 'recipe:compare', params, out: 'compare.png', resolution: '540p', times: [3] });
  assert.equal(shot.warnings, undefined);
  // Two square pictures are larger side by side, also on a tall canvas.
  const y = Math.round(960 * 0.37);
  const [left, right] = [await pixel(file('compare.png'), 135, y), await pixel(file('compare.png'), 405, y)];
  assert.ok(left[0] > 180 && left[2] < 60, `左图 ${left}`);
  assert.ok(right[2] > 180 && right[0] < 60, `右图 ${right}`);

  // Both names lie right under their pictures: a subtitle band placed there finds them.
  const names = synth({ htmlPath: 'recipe:compare', params, out: 'names.png', resolution: '540p', times: [3], subtitles: { y: 0.545 } });
  assert.equal(names.overlaps[0]?.text, '真品 仿品');

  const clip = synth({ htmlPath: 'recipe:zoom', params: { image: '正面 #1.png', x: 1, y: 0, scale: 5, label: '边缘' }, out: 'zoom.mp4', duration: 1, fps: 12, resolution: '540p' });
  assert.deepEqual([clip.recipe, clip.animated, clip.warnings], ['zoom', true, undefined]);
  const marks = synth({ htmlPath: 'recipe:callout', params: { image: '正面 #1.png', marks: [{ x: 0.5, y: 0.5, text: '看这里', at: 0 }, { y: 1 }] }, out: 'marks.png', resolution: '540p', times: [2], subtitles: { y: 0.76 } });
  assert.match(marks.warnings.join(), /marks/);
  assert.deepEqual(marks.overlaps, []);
});

test('自带配方 recipe:previs（标准 MCP stdio）：零依赖 3D 白模先出审片静帧表，再渲染干净动态视频', needsChrome, async t => {
  const { file, synth } = workspace(t);
  const baseParams = {
    actors: [
      { name: '林晚', color: '#d9534f', path: [[-1.5, 0], [1.5, -6]] },
      { name: '顾沉', color: '#3b82f6', path: [[1.5, 1], [-1.5, -4]] }
    ],
    props: [{ x: 0, z: -3, w: 0.8, h: 2.2, d: 0.8 }],
    camera: { mode: 'orbit', from: [0, 2.2, 6.5], lookAt: '林晚', orbitDeg: 45, fov: 45 }
  };

  // Review sheet with labels:true produces multi-frame contact sheet with zero warnings.
  const sheet = synth({
    htmlPath: 'recipe:previs',
    params: { ...baseParams, labels: true },
    out: 'previs-sheet.png',
    duration: 2,
    resolution: '540p',
    aspect: '16:9',
    times: [0, 1, 2]
  });
  assert.deepEqual([sheet.stills, sheet.warnings], [3, undefined]);
  const { video: sheetInfo } = await probeMedia(file('previs-sheet.png'));
  assert.ok(sheetInfo.width > sheetInfo.height);

  // Clean video render with labels:false (default) moves across frames without warnings.
  const vid = synth({
    htmlPath: 'recipe:previs',
    params: baseParams,
    out: 'previs.mp4',
    duration: 1,
    fps: 12,
    resolution: '540p',
    aspect: '16:9'
  });
  assert.deepEqual([vid.recipe, vid.animated, vid.warnings], ['previs', true, undefined]);
  const { video: vidInfo } = await probeMedia(file('previs.mp4'));
  assert.deepEqual([vidInfo.width, vidInfo.height], [960, 540]);

  // Empty actors warns before wasting downstream video tokens.
  const bad = synth({
    htmlPath: 'recipe:previs',
    params: { actors: [] },
    out: 'empty.png',
    duration: 1,
    resolution: '540p',
    times: [0]
  });
  assert.match((bad.warnings || []).join(), /actors/);
});
