import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { locateTools, runFfmpeg } from '../src/ffmpeg.js';
import { compareRgbFrames } from '../src/lookdev-diff.js';
import {
  buildHtmlParamsScript,
  formatRecipeWikiNote,
  isSafeRelativeEntry,
  resolveRecipeParams,
  validateMotionRecipe
} from '../src/motion-recipe.js';
import { analyzeTemporalSequence } from '../src/temporal-stability.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');

function connectMcp(env = {}) {
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'inherit']
  });
  const waiting = new Map();
  createInterface({ input: child.stdout }).on('line', line => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    waiting.get(msg.id)?.(msg);
    waiting.delete(msg.id);
  });
  let id = 0;
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    const timer = setTimeout(() => reject(new Error(`${method} 超时`)), 120_000);
    waiting.set(n, msg => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
  });
  return { child, request };
}

function solidRgb(side, r, g, b) {
  const buf = Buffer.alloc(side * side * 3);
  for (let i = 0; i < buf.length; i += 3) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
  }
  return buf;
}

function gradientRgb(side, offset = 0, shift = [0, 0, 0]) {
  const buf = Buffer.alloc(side * side * 3);
  const clamp = v => Math.max(0, Math.min(255, Math.round(v)));
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const o = (y * side + x) * 3;
      const base = ((x + offset) / side) * 160 + (y / side) * 60;
      buf[o] = clamp(base + shift[0]);
      buf[o + 1] = clamp(base + shift[1]);
      buf[o + 2] = clamp(base + shift[2]);
    }
  }
  return buf;
}

test('motion-recipe: 跨平台相对路径校验、参数校验与脚本注入安全转义', () => {
  assert.equal(isSafeRelativeEntry('effect.html'), true);
  assert.equal(isSafeRelativeEntry('sub/effect.html'), true);
  assert.equal(isSafeRelativeEntry('../secret.html'), false);
  assert.equal(isSafeRelativeEntry('/etc/passwd'), false);
  assert.equal(isSafeRelativeEntry('C:\\motion\\effect.html'), false);
  assert.equal(isSafeRelativeEntry('\\\\server\\share\\effect.html'), false);
  assert.equal(isSafeRelativeEntry('a\\..\\b.html'), false);

  const recipe = validateMotionRecipe({
    name: 'museum-sweep',
    kind: 'html',
    entry: 'sweep.html',
    description: '暗调博物馆金属扫光卡片',
    aspect: '9:16',
    resolution: '720p',
    duration: 2.5,
    fps: 24,
    transparent: false,
    paramsSchema: {
      title: { type: 'string', required: true, description: '标题文案' },
      accent: { type: 'color', description: '强调色' },
      speed: { type: 'number', min: 0.2, max: 3 },
      align: { type: 'enum', values: ['left', 'center', 'right'] }
    },
    defaults: { title: '宣德通宝', accent: '#D9B675', speed: 1, align: 'center' },
    tags: ['product', 'museum'],
    limits: ['不适合复杂三维折射']
  });
  assert.equal(recipe.name, 'museum-sweep');
  assert.equal(recipe.duration, 2.5);

  const merged = resolveRecipeParams(recipe.paramsSchema, recipe.defaults, { title: '开元通宝', speed: 1.5 });
  assert.deepEqual(merged, { title: '开元通宝', accent: '#D9B675', speed: 1.5, align: 'center' });

  assert.throws(() => resolveRecipeParams(recipe.paramsSchema, recipe.defaults, { accent: 'red' }), /颜色值/);
  assert.throws(() => resolveRecipeParams(recipe.paramsSchema, recipe.defaults, { speed: 9 }), /不能大于/);
  assert.throws(() => resolveRecipeParams(recipe.paramsSchema, recipe.defaults, { align: 'top' }), /之一/);
  assert.throws(() => resolveRecipeParams({ title: { type: 'string', required: true } }, {}, {}), /缺少必填/);

  const script = buildHtmlParamsScript(
    { text: '</script><img src=x>&\u2028\u2029', value: 42 },
    { width: 720, height: 1280, fps: 24, duration: 2.5, transparent: false }
  );
  assert.doesNotMatch(script, /<\/script>/i);
  const sandbox = { window: {} };
  vm.runInNewContext(script, sandbox);
  assert.equal(sandbox.window.__obParams.text, '</script><img src=x>&\u2028\u2029');
  assert.equal(sandbox.window.__obParams.value, 42);
  assert.deepEqual({ ...sandbox.window.__obMeta }, { width: 720, height: 1280, fps: 24, duration: 2.5, transparent: false });

  const note = formatRecipeWikiNote(recipe, { recipePath: 'recipes/museum-sweep/recipe.json', previewPath: 'recipes/museum-sweep/preview.jpg' });
  assert.match(note, /museum-sweep/);
  assert.match(note, /可调参数/);
  assert.match(note, /不适合复杂三维折射/);
});

test('lookdev-diff: 准确量化同帧、亮暗色偏、局部修改与结构差异', () => {
  const side = 64;
  const base = gradientRgb(side);
  const identical = compareRgbFrames(base, Buffer.from(base), side);
  assert.equal(identical.similarity, 1);
  assert.equal(identical.meanAbsDiff, 0);
  assert.equal(identical.lumaDelta, 0);
  assert.equal(identical.changedRatio, 0);
  assert.equal(identical.hints, undefined);

  // Brighter + warmer cast
  const warmBright = gradientRgb(side, 0, [36, 16, -6]);
  const warmDiff = compareRgbFrames(base, warmBright, side);
  assert.ok(warmDiff.lumaDelta > 15, `expected positive lumaDelta, got ${warmDiff.lumaDelta}`);
  assert.ok(warmDiff.rgbShift[0] > warmDiff.rgbShift[2] + 20);
  assert.ok(warmDiff.hints?.some(h => h.includes('偏亮')));
  assert.ok(warmDiff.hints?.some(h => h.includes('色偏')));

  // Single-quadrant edit: changedRatio stays around 0.25
  const localEdit = Buffer.from(base);
  for (let y = 0; y < side / 2; y++) {
    for (let x = 0; x < side / 2; x++) {
      const o = (y * side + x) * 3;
      localEdit[o] = 250;
      localEdit[o + 1] = 20;
      localEdit[o + 2] = 20;
    }
  }
  const localDiff = compareRgbFrames(base, localEdit, side);
  assert.ok(localDiff.changedRatio >= 0.2 && localDiff.changedRatio <= 0.3, `got ${localDiff.changedRatio}`);
  assert.deepEqual(localDiff.changedBounds, [0, 0, 0.5, 0.5]);

  // Targeted edit verification: edit box changed, outside_edit protect stayed completely untouched
  const targeted = compareRgbFrames(base, localEdit, side, { edit: [0, 0, 0.5, 0.5] });
  assert.equal(targeted.protectMode, 'outside_edit');
  assert.ok(targeted.edit.changedRatio >= 0.9, `expected strong edit change, got ${targeted.edit.changedRatio}`);
  assert.equal(targeted.protect.changedRatio, 0);
  assert.equal(targeted.protect.similarity, 1);
  assert.ok(!targeted.hints?.some(h => h.includes('保护区域') || h.includes('目标修改区')));

  // Unintended drift outside edit box -> protect drift warning
  const leakyEdit = Buffer.from(localEdit);
  for (let y = side / 2; y < side; y++) {
    for (let x = side / 2; x < side; x++) {
      const o = (y * side + x) * 3;
      leakyEdit[o] = 20;
      leakyEdit[o + 1] = 220;
      leakyEdit[o + 2] = 40;
    }
  }
  const leaky = compareRgbFrames(base, leakyEdit, side, { edit: [0, 0, 0.5, 0.5] });
  assert.ok(leaky.protect.changedRatio >= 0.25);
  assert.ok(leaky.hints?.some(h => h.includes('目标区外的保护区域出现明显变化')));

  // No-op edit inside specified edit box -> no-op warning
  const noop = compareRgbFrames(base, localEdit, side, { edit: [0.5, 0.5, 0.5, 0.5], protect: [0, 0, 0.5, 0.5] });
  assert.equal(noop.protectMode, 'explicit');
  assert.equal(noop.edit.changedRatio, 0);
  assert.ok(noop.hints?.some(h => h.includes('目标修改区几乎没有变化')));
  assert.ok(noop.hints?.some(h => h.includes('保护区出现明显变化')));

  // Structure inversion -> low similarity + hint
  const inverted = Buffer.from(base.map(v => 255 - v));
  const invDiff = compareRgbFrames(base, inverted, side);
  assert.ok(invDiff.similarity < 0.5, `expected low similarity, got ${invDiff.similarity}`);
  assert.ok(invDiff.hints?.some(h => h.includes('构图或主体形态')));
});

test('temporal-stability: 捕获细微高频抖动与运动掉帧，平滑镜头与静帧不误报', () => {
  const N = 64 * 64;
  const makeMoving = (count, dropIndices = new Set()) => {
    const frames = [];
    let pos = 0;
    for (let f = 0; f < count; f++) {
      if (!dropIndices.has(f)) pos += 2;
      const buf = new Uint8Array(N);
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          const band = (x + pos) % 16 < 8 ? 180 : 40;
          buf[y * 64 + x] = band;
        }
      }
      frames.push(buf);
    }
    return frames;
  };

  // Smooth motion: clean
  const smooth = analyzeTemporalSequence(makeMoving(36), { fps: 24 });
  assert.equal(smooth.subtleFlicker, null);
  assert.equal(smooth.stutter, null);

  // Subtle alternating brightness flicker (+/-12, well below harsh LUMA_STEP=38)
  const flickerFrames = Array.from({ length: 24 }, (_, f) => new Uint8Array(N).fill(f % 2 === 0 ? 110 : 124));
  const flk = analyzeTemporalSequence(flickerFrames, { fps: 24 });
  assert.ok(flk.subtleFlicker, 'should detect subtle flicker');
  assert.ok(flk.subtleFlicker.swings >= 4);
  assert.ok(flk.subtleFlicker.maxStep >= 12);

  // Isolated duplicate frames mid-motion -> stutter detected
  const stutterFrames = makeMoving(36, new Set([5, 11, 17, 23, 29]));
  const stt = analyzeTemporalSequence(stutterFrames, { fps: 24 });
  assert.ok(stt.stutter, 'should detect mid-motion frame drops');
  assert.equal(stt.stutter.dropCount, 5);

  // Static frame sequence -> no stutter false positive
  const stillFrames = Array.from({ length: 36 }, () => new Uint8Array(N).fill(90));
  const st = analyzeTemporalSequence(stillFrames, { fps: 24 });
  assert.equal(st.subtleFlicker, null);
  assert.equal(st.stutter, null);
});

test('标准 MCP stdio 回归：ob_frame pair diff、ob_inspect 时序检测与 ob_synth 参数化配方', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-lookdev-'));
  const { child, request } = connectMcp({ OB_USER_WIKI_DIR: path.join(dir, 'wiki'), OB_BUDGET_PATH: '' });
  t.after(() => {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  await request('initialize', { protocolVersion: '2025-06-18' });

  // 1. ob_frame(mode="pair") quantitative lookdev diff on two synthetic frames
  const targetPng = path.join(dir, 'target.png');
  const warmPng = path.join(dir, 'warm.png');
  const pairOut = path.join(dir, 'pair.jpg');
  await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=#406080:s=160x160:d=0.1', '-frames:v', '1', targetPng], { step: 'mk_target' });
  await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=#906850:s=160x160:d=0.1', '-frames:v', '1', warmPng], { step: 'mk_warm' });

  const pairRes = (await request('tools/call', {
    name: 'ob_frame',
    arguments: { mode: 'pair', src: targetPng, compareSrc: warmPng, out: pairOut }
  })).result;
  assert.equal(Boolean(pairRes.isError), false, pairRes.content?.[0]?.text);
  const pairData = pairRes.structuredContent;
  assert.ok(pairData.diff, 'pair should return quantitative diff');
  assert.deepEqual(pairData.diff.changedBounds, [0, 0, 1, 1]);

  // 1b. ob_frame(mode="pair") with regions:{edit, protect} on targeted edit vs unintended drift
  const beforePng = path.join(dir, 'before.png');
  const cleanAfterPng = path.join(dir, 'after-clean.png');
  const leakyAfterPng = path.join(dir, 'after-leaky.png');
  await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=#304050:s=160x160:d=0.1', '-frames:v', '1', beforePng], { step: 'mk_before' });
  await runFfmpeg([
    '-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=#304050:s=160x160:d=0.1',
    '-vf', 'drawbox=x=0:y=0:w=80:h=80:color=#e03030:t=fill', '-frames:v', '1', cleanAfterPng
  ], { step: 'mk_clean_after' });
  await runFfmpeg([
    '-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=#304050:s=160x160:d=0.1',
    '-vf', 'drawbox=x=0:y=0:w=80:h=80:color=#e03030:t=fill,drawbox=x=80:y=80:w=80:h=80:color=#30d050:t=fill', '-frames:v', '1', leakyAfterPng
  ], { step: 'mk_leaky_after' });

  const cleanRegionRes = (await request('tools/call', {
    name: 'ob_frame',
    arguments: {
      mode: 'pair',
      src: beforePng,
      compareSrc: cleanAfterPng,
      regions: { edit: [0, 0, 80, 80] },
      out: path.join(dir, 'pair-clean.jpg')
    }
  })).result;
  assert.equal(Boolean(cleanRegionRes.isError), false, cleanRegionRes.content?.[0]?.text);
  assert.ok(cleanRegionRes.structuredContent.diff.edit.changedRatio > 0.9);
  assert.equal(cleanRegionRes.structuredContent.diff.protect.changedRatio, 0);
  assert.equal(cleanRegionRes.structuredContent.diff.protectMode, 'outside_edit');
  assert.equal(cleanRegionRes.structuredContent.warnings, undefined);

  const leakyRegionRes = (await request('tools/call', {
    name: 'ob_frame',
    arguments: {
      mode: 'pair',
      src: beforePng,
      compareSrc: leakyAfterPng,
      regions: { edit: [0, 0, 80, 80], protect: [80, 80, 80, 80] },
      out: path.join(dir, 'pair-leaky.jpg')
    }
  })).result;
  assert.equal(Boolean(leakyRegionRes.isError), false, leakyRegionRes.content?.[0]?.text);
  assert.equal(leakyRegionRes.structuredContent.diff.protectMode, 'explicit');
  assert.ok(leakyRegionRes.structuredContent.diff.protect.changedRatio > 0.8);
  assert.ok(leakyRegionRes.structuredContent.warnings?.some(w => w.includes('保护区出现明显变化')));

  // Out-of-bounds region rejected cleanly
  const badRegionRes = (await request('tools/call', {
    name: 'ob_frame',
    arguments: {
      mode: 'pair',
      src: beforePng,
      compareSrc: cleanAfterPng,
      regions: { edit: [120, 120, 80, 80] },
      out: path.join(dir, 'pair-bad.jpg')
    }
  })).result;
  assert.equal(Boolean(badRegionRes.isError), true);
  assert.equal(typeof pairData.diff.similarity, 'number');
  assert.ok(pairData.diff.rgbShift[0] > 40, `expected warm R shift, got ${pairData.diff.rgbShift}`);
  assert.ok(pairData.diff.hints?.some(h => h.includes('色偏')));

  // 2. ob_inspect subtle flicker vs clean smooth clip
  const flickerMp4 = path.join(dir, 'subtle-flicker.mp4');
  const cleanMp4 = path.join(dir, 'clean-pan.mp4');
  await runFfmpeg([
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', "nullsrc=s=160x160:r=24:d=1.5,format=yuv420p,geq=lum='120+12*if(mod(N,2),1,-1)':cb=128:cr=128",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', flickerMp4
  ], { step: 'mk_subtle_flicker' });
  await runFfmpeg([
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', "nullsrc=s=160x160:r=24:d=1.5,format=yuv420p,geq=lum='clip(40+140*mod(X+N*4,160)/160,0,255)':cb=128:cr=128",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', cleanMp4
  ], { step: 'mk_clean_pan' });

  const inspRes = (await request('tools/call', {
    name: 'ob_inspect',
    arguments: {
      hasPerson: false,
      transcribe: 'false',
      inputs: [
        { id: 'flk', path: flickerMp4 },
        { id: 'ok', path: cleanMp4 }
      ]
    }
  })).result;
  assert.equal(Boolean(inspRes.isError), false, inspRes.content?.[0]?.text);
  const byId = Object.fromEntries(inspRes.structuredContent.items.map(i => [i.id, i]));
  assert.ok(byId.flk.issues.some(i => i.code === 'SUBTLE_FLICKER'), `expected SUBTLE_FLICKER, got ${JSON.stringify(byId.flk.issues)}`);
  assert.equal(byId.flk.verdict, 'review');
  assert.equal(byId.ok.issues.some(i => i.code === 'SUBTLE_FLICKER' || i.code === 'FRAME_STUTTER'), false);

  // 3. ob_synth(mode="html") with portable recipe.json + params injection
  const recipeDir = path.join(dir, 'recipe');
  fs.mkdirSync(recipeDir, { recursive: true });
  const entryHtml = path.join(recipeDir, 'card.html');
  fs.writeFileSync(entryHtml, `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden}</style><canvas id="c"></canvas><script>
const p = Object.assign({ bg: '#102030', accent: '#f0b040' }, window.__obParams || {});
const c = document.getElementById('c');
const m = window.__obMeta || { width: 540, height: 540 };
c.width = m.width; c.height = m.height;
const ctx = c.getContext('2d');
window.__obSeek = t => {
  ctx.fillStyle = p.bg;
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = p.accent;
  ctx.fillRect(Math.round(t * 160), 120, 120, 120);
};
</script>`, 'utf8');
  const recipePath = path.join(recipeDir, 'recipe.json');
  fs.writeFileSync(recipePath, JSON.stringify({
    name: 'demo-sweep',
    kind: 'html',
    entry: 'card.html',
    aspect: '1:1',
    resolution: '540p',
    duration: 0.6,
    fps: 12,
    paramsSchema: {
      bg: { type: 'color' },
      accent: { type: 'color' }
    },
    defaults: { bg: '#102030', accent: '#f0b040' }
  }, null, 2), 'utf8');

  // Invalid recipe param must fail cleanly with INVALID_INPUT even before rendering
  const badRes = (await request('tools/call', {
    name: 'ob_synth',
    arguments: { mode: 'html', htmlPath: recipePath, params: { bg: 'not-a-color' }, out: path.join(dir, 'bad.mp4') }
  })).result;
  assert.equal(Boolean(badRes.isError), true);

  if (locateTools().chrome) {
    const outA = path.join(dir, 'recipe-a.mp4');
    const outB = path.join(dir, 'recipe-b.mp4');
    const resA = (await request('tools/call', {
      name: 'ob_synth',
      arguments: { mode: 'html', htmlPath: recipePath, out: outA }
    })).result;
    assert.equal(Boolean(resA.isError), false, resA.content?.[0]?.text);
    assert.equal(resA.structuredContent.recipe, 'demo-sweep');
    assert.equal(resA.structuredContent.res, '540x540');

    const resB = (await request('tools/call', {
      name: 'ob_synth',
      arguments: { mode: 'html', htmlPath: recipePath, params: { bg: '#c83232' }, out: outB }
    })).result;
    assert.equal(Boolean(resB.isError), false, resB.content?.[0]?.text);

    // Verify the parameter override visibly changed the rendered pixels via ob_frame pair diff
    const cmpRes = (await request('tools/call', {
      name: 'ob_frame',
      arguments: { mode: 'pair', src: outA, compareSrc: outB, times: [0.25, 0.25], out: path.join(dir, 'recipe-pair.jpg') }
    })).result;
    assert.equal(Boolean(cmpRes.isError), false, cmpRes.content?.[0]?.text);
    assert.ok(cmpRes.structuredContent.diff.rgbShift[0] > 100, `expected red bg override, got ${JSON.stringify(cmpRes.structuredContent.diff)}`);
  }
});
