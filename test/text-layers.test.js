import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { locateTools, runFfmpeg } from '../src/ffmpeg.js';
import { callTool } from '../src/mcp-server.js';
import { normalizeTexts, prewarmTextPngs, textHtml, textPng } from '../src/text-layers.js';

test('texts：参数校验、默认值与 HTML 转义', () => {
  const [t] = normalizeTexts([{ text: '<b>片名</b>\n副标题', start: 1, style: 'title' }], 10);
  assert.equal(t.end, 4, 'default duration 3 s');
  assert.equal(t.animation, 'fade');
  const html = textHtml(t, 1080, 1920);
  assert.match(html, /&lt;b&gt;片名&lt;\/b&gt;<br>副标题/);
  assert.match(html, /translate\(-50%,-50%\)/, 'title is centred');
  assert.equal(normalizeTexts([{ text: 'x', start: 12 }], 10).length, 0, 'layers after the end are dropped');
  assert.throws(() => normalizeTexts([{ text: 'x', style: 'neon' }], 10), /style/);
  assert.throws(() => normalizeTexts([{ text: 'x', color: 'red;}body{display:none' }], 10), /color/);
  assert.throws(() => normalizeTexts([{ start: 1 }], 10), /text 或 html/);
});

// Average colour of a box (fractions of the frame) at time t.
async function rgbAt(file, t, fx, fy) {
  const { stdout } = await runFfmpeg(['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1',
    '-vf', `crop=6:6:(iw-6)*${fx}:(ih-6)*${fy},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  return [...Buffer.from(stdout)].slice(0, 3);
}

test('ob_render texts：文字层按时间出现、淡入淡出、不受调色影响、分段渲染一致', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-text-'));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); delete process.env.OB_RENDER_SEGMENT_SEC; });
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:size=640x360:rate=24:duration=4',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(dir, 'black.mp4')]);
  // A solid white box in the centre from 1 s to 3 s, under a strong colour grade.
  const tl = {
    output: { path: 'out.mp4', aspect: '16:9', resolution: '540p', fps: 24 },
    clips: [{ src: 'black.mp4' }],
    look: { adjust: { temperature: 2500, saturation: 2 } },
    texts: [{ html: '<div style="width:300px;height:200px;background:#fff"></div>', start: 1, end: 3, style: 'plain', position: 'center', fade: 0.5 }]
  };
  const tlPath = path.join(dir, 'tl.json');
  fs.writeFileSync(tlPath, JSON.stringify(tl));
  const out = await callTool('ob_render', { timelinePath: tlPath });
  assert.equal(out.done, true);
  if (!locateTools().chrome) {
    assert.ok(out.qcWarnings.some(w => /texts/.test(w)), 'without Chrome the layer is skipped with a warning');
    return;
  }
  const lum = ([r, g, b]) => (r + g + b) / 3;
  assert.ok(lum(await rgbAt(out.outputPath, 0.5, 0.5, 0.5)) < 30, 'not yet visible');
  const mid = lum(await rgbAt(out.outputPath, 1.25, 0.5, 0.5));
  assert.ok(mid > 60 && mid < 200, `half-way through the fade-in: ${mid}`);
  const full = await rgbAt(out.outputPath, 2, 0.5, 0.5);
  assert.ok(full.every(v => v > 235), `fully visible and not graded: ${full}`);
  assert.ok(lum(await rgbAt(out.outputPath, 3.5, 0.5, 0.5)) < 30, 'gone after the end');

  // Segment boundaries inside the layer do not change the picture.
  const one = await rgbAt(out.outputPath, 2.75, 0.5, 0.5);
  fs.rmSync(path.join(dir, '.ob-cache'), { recursive: true, force: true });
  process.env.OB_RENDER_SEGMENT_SEC = '0.5';
  const many = await callTool('ob_render', { timelinePath: tlPath });
  assert.ok(many.segments.total > 3);
  const two = await rgbAt(many.outputPath, 2.75, 0.5, 0.5);
  one.forEach((v, k) => assert.ok(Math.abs(v - two[k]) <= 4, `${one} vs ${two}`));
});

test('ob_render ops：cut 同步平移或删除文字层', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-text-edit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:size=160x90:rate=24:duration=10',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(dir, 'a.mp4')]);
  const tlPath = path.join(dir, 'tl.json');
  fs.writeFileSync(tlPath, JSON.stringify({ output: { path: 'o.mp4' }, clips: [{ src: 'a.mp4' }], texts: [
    { text: 'before', start: 0, end: 2 }, { text: 'inside', start: 3, end: 4 }, { text: 'across', start: 4.5, end: 7 }, { text: 'after', start: 8, end: 9 }
  ] }));
  await callTool('ob_render', { timelinePath: tlPath, ops: [{ op: 'cut', start: 2.5, end: 5.5 }] });
  const texts = JSON.parse(fs.readFileSync(tlPath, 'utf8')).texts;
  assert.deepEqual(texts.map(x => [x.text, x.start, x.end]), [['before', 0, 2], ['across', 2.5, 4], ['after', 5, 6]]);
});

test('prewarmTextPngs：单次 Chrome CDP 批量渲染文字层并去重复用缓存', async t => {
  if (!locateTools().chrome) {
    t.skip('No local Chrome/Chromium installed');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-text-batch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const layers = normalizeTexts([
    { text: '第一张标题', start: 0, end: 2, style: 'title' },
    { text: '花字测试', start: 2, end: 4, style: 'huazi' },
    { text: '角标', start: 0, end: 4, style: 'tag' },
    { text: '角标', start: 4, end: 6, style: 'tag' } // same visual HTML as previous layer -> deduped
  ], 10);
  const rendered = await prewarmTextPngs(layers, 640, 360, dir);
  assert.equal(rendered, 3, 'duplicate text layers should be deduplicated before capture');
  const cached = await prewarmTextPngs(layers, 640, 360, dir);
  assert.equal(cached, 0, 'second prewarm should hit disk cache');
  for (const layer of layers) {
    const p = await textPng(layer, 640, 360, dir);
    assert.ok(p && fs.existsSync(p));
    assert.ok(fs.statSync(p).size > 200);
  }
});
