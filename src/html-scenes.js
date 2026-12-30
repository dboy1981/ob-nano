// ob_synth html mode: one page as a clip, several pages in one call (scenes), or stills of them at given seconds
// (times) to settle the layout before anything is rendered.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { builtinRecipe } from './builtin-recipes.js';
import { cacheDir, fileFingerprint, hashKey, readJsonCache, writeJsonCache } from './cache.js';
import { throwIfCancelled } from './cancel.js';
import { resolveCanvasSize } from './canvas-size.js';
import { BT709_TAGS, bt709Filter, callBudgetMs, locateTools, mapConcurrent, runBinary, runFfmpeg, runFfmpegWithCodecFallback, synthTag } from './ffmpeg.js';
import { captureHtmlStill, captureHtmlStills, htmlWithLinkedScripts, looksAnimated, needsCdpPage, renderHtmlMotion, shouldAnimateHtml } from './html-motion.js';
import { resolveRecipeParams, validateMotionRecipe } from './motion-recipe.js';
import { NanoError, assertDistinctOutput, commitTempOutput, isWithin, need, readJsonFile, removeSafe, resolveSafePath, tempOutputSibling, withTempDir } from './security.js';
import { fileNameOf } from './takes.js';
import { coveredText, subtitleBand } from './visual-review.js';

const MAX_SCENES = 40;
const MAX_STILLS = 60;
const STILL_EXT = /\.(png|jpe?g)$/i;
const CLIP_EXT = /\.(mp4|mov|webm)$/i;
const SHARED = ['htmlPath', 'params', 'duration', 'fps', 'aspect', 'resolution', 'transparent', 'animate', 'hwAccel', 'times'];

// Everything needed to draw one page: its source, checked parameters, size and length.
function readPage(input) {
  // A page file is opened where it is, so the images and scripts beside it load by relative path.
  // htmlPath may also name a portable recipe.json, whose entry lies beside it, or a recipe that ships with OB-Nano.
  let rawPath = null;
  let htmlFile = null;
  let htmlContent = input.html || null;
  let recipe = null;
  let params = null;
  const files = [];
  try {
    const shipped = htmlContent ? null : builtinRecipe(input.htmlPath);
    if (shipped) {
      recipe = validateMotionRecipe(shipped.recipe);
      htmlContent = shipped.html;
    } else if (!htmlContent && input.htmlPath) {
      rawPath = resolveSafePath(input.htmlPath, { mustExist: true });
      htmlFile = rawPath;
      if (path.extname(rawPath).toLowerCase() === '.json') {
        recipe = validateMotionRecipe(readJsonFile(rawPath));
        need(recipe.kind === 'html', `html 模式仅支持 kind:"html" 的动效配方（当前 ${recipe.kind}）`);
        htmlFile = resolveSafePath(recipe.entry, { cwd: path.dirname(rawPath), mustExist: true });
      }
      htmlContent = fs.readFileSync(htmlFile, 'utf8');
    }
    if (recipe) params = resolveRecipeParams(recipe.paramsSchema, recipe.defaults, input.params);
    else if (input.params != null) params = resolveRecipeParams(null, null, input.params);
    // The page gets a file parameter as an address it can load. A default belongs to the recipe's own folder.
    for (const [key, spec] of Object.entries(recipe?.paramsSchema || {})) {
      if (spec.type !== 'file' || !params[key]) continue;
      const own = input.params?.[key] == null && rawPath;
      const file = resolveSafePath(params[key], { ...(own && { cwd: path.dirname(rawPath) }), mustExist: true });
      files.push(file);
      params[key] = pathToFileURL(file).href;
    }
  } catch (err) {
    if (err instanceof NanoError) throw err;
    throw new NanoError('INVALID_INPUT', err.message);
  }
  need(htmlContent, 'html 模式需要提供 html 字符串或 htmlPath');
  const { width, height } = resolveCanvasSize(input.aspect ?? recipe?.aspect ?? '9:16', input.resolution ?? recipe?.resolution ?? '1080p');
  return {
    rawPath, htmlFile, htmlContent, recipe, params, files, width, height,
    source: htmlWithLinkedScripts(htmlContent, htmlFile),
    duration: Math.max(0.5, Math.min(30, Number(input.duration ?? recipe?.duration) || 3)),
    fps: Math.max(12, Math.min(60, Number(input.fps ?? recipe?.fps) || 24)),
    transparent: Boolean(input.transparent ?? recipe?.transparent),
    animate: input.animate ?? recipe?.animate,
    hwAccel: input.hwAccel ?? 'auto'
  };
}

const inputsOf = page => [page.rawPath, page.htmlFile, ...page.files].filter(Boolean);

function needChrome() {
  const { chrome } = locateTools();
  if (!chrome) {
    throw new NanoError('TOOL_MISSING', 'html 模式需要本机 Chrome / Chromium（可设置 OB_NANO_CHROME 环境变量）', { tool: 'chrome' });
  }
  return chrome;
}

async function renderPage(page, out) {
  const chrome = needChrome();
  assertDistinctOutput(out, inputsOf(page));
  const { htmlContent, htmlFile, params, width, height, fps, duration, transparent, recipe } = page;
  const tmpExt = transparent ? (path.extname(out).toLowerCase() === '.webm' ? '.webm' : '.mov') : '.mp4';
  const tmp = tempOutputSibling(out, tmpExt);
  const animated = shouldAnimateHtml(page.source, page.animate);
  const reply = (extra, warnings) => ({
    mode: 'html', out, duration, transparent, animated, ...extra, res: `${width}x${height}`,
    ...(recipe && { recipe: recipe.name }), ...(warnings.length && { warnings })
  });
  try {
    if (animated) {
      const res = await renderHtmlMotion({ htmlContent, htmlFile, outPath: tmp, width, height, fps, duration, transparent, params, ext: tmpExt });
      commitTempOutput(tmp, out);
      return reply({ frames: res.frames }, res.warnings);
    }
    let warnings = [];
    await withTempDir('html', async dir => {
      const pngFile = path.join(dir, 'card.png');
      if (needsCdpPage(htmlContent) || (params && Object.keys(params).length)) {
        ({ warnings } = await captureHtmlStill({ htmlContent, htmlFile, pngPath: pngFile, width, height, transparent, params, duration, fps }));
      } else {
        let cardFile = htmlFile;
        if (!cardFile) {
          cardFile = path.join(dir, 'card.html');
          fs.writeFileSync(cardFile, htmlContent, 'utf8');
        }
        await runBinary(chrome, [
          '--headless=new',
          '--disable-gpu',
          '--hide-scrollbars',
          `--window-size=${width},${height}`,
          ...(transparent ? ['--default-background-color=00000000'] : []),
          `--screenshot=${pngFile}`,
          pathToFileURL(cardFile).href
        ], { step: 'chrome_screenshot', timeoutMs: 45_000 });
      }
      need(fs.existsSync(pngFile), 'Chrome 未生成截图');
      if (page.animate == null && looksAnimated(page.source)) {
        warnings = [...warnings, '页面里有动画代码，但没有找到 __obSeek 或 __timelines，已按静态画面输出；需要逐帧动效请传 animate:true'];
      }

      const length = duration.toFixed(3);
      const fadeOut = Math.max(0, duration - 0.25).toFixed(3);
      const still = ['-nostdin', '-v', 'error', '-y', '-loop', '1', '-t', length, '-i', pngFile];
      if (transparent) {
        const webm = tmpExt === '.webm';
        await runFfmpeg([
          ...still,
          '-vf', `fps=${fps},fade=t=in:st=0:d=0.25:alpha=1,fade=t=out:st=${fadeOut}:d=0.25:alpha=1,${bt709Filter(webm ? 'yuva420p' : 'yuva444p10le')}`,
          ...(webm
            ? ['-c:v', 'libvpx-vp9', ...BT709_TAGS, '-b:v', '0', '-crf', '24', '-auto-alt-ref', '0']
            : ['-c:v', 'prores_ks', '-profile:v', '4444', ...BT709_TAGS]),
          ...synthTag('html'), tmp
        ], { step: webm ? 'html_alpha_webm' : 'html_alpha_mov', timeoutMs: 60_000 });
      } else {
        await runFfmpegWithCodecFallback(codec => [
          ...still,
          '-f', 'lavfi', '-t', length, '-i', 'anullsrc=r=48000:cl=stereo',
          '-vf', `fps=${fps},fade=t=in:st=0:d=0.25,fade=t=out:st=${fadeOut}:d=0.25,${bt709Filter()}`,
          '-map', '0:v:0', '-map', '1:a:0', ...codec, ...BT709_TAGS, '-c:a', 'aac', '-t', length, '-movflags', '+faststart', ...synthTag('html'), tmp
        ], { hwAccel: page.hwAccel, step: 'html_mp4', timeoutMs: 60_000 });
      }
    });
    commitTempOutput(tmp, out);
    return reply({}, warnings);
  } finally {
    try { removeSafe(tmp); } catch {}
  }
}

// scenes: each entry takes the fields of a single call; what it leaves out comes from the call itself.
function readScenes(input) {
  const single = input.scenes == null;
  if (!single) need(Array.isArray(input.scenes) && input.scenes.length > 0 && input.scenes.length <= MAX_SCENES, `scenes 须为 1–${MAX_SCENES} 个场景的数组`);
  const used = new Set();
  return (single ? [input] : input.scenes).map((scene, i) => {
    need(scene && typeof scene === 'object' && !Array.isArray(scene), `scenes[${i}] 须为对象`);
    const merged = single ? input : {
      ...Object.fromEntries(SHARED.filter(k => input[k] !== undefined).map(k => [k, input[k]])),
      ...scene,
      ...((input.params || scene.params) && { params: { ...input.params, ...scene.params } })
    };
    let page;
    try {
      page = readPage(merged);
    } catch (err) {
      if (!single) err.message = `scenes[${i}]：${err.message}`;
      throw err;
    }
    const own = page.htmlFile ? path.basename(page.htmlFile, path.extname(page.htmlFile)) : page.recipe?.name;
    let id = String(scene.id ?? (page.recipe?.name || own || i + 1));
    if (used.has(id.toLowerCase())) {
      need(scene.id == null, `scenes 里的 id 重复：${id}`);
      id = `${id}-${i + 1}`;
    }
    used.add(id.toLowerCase());
    return { id, scene, page, times: merged.times };
  });
}

function checkTimes(times, duration, where) {
  need(Array.isArray(times) && times.length > 0 && times.every(t => Number.isFinite(t) && t >= 0), `${where} 须为秒数数组，如 [0.5, 2]`);
  const late = times.filter(t => t > duration + 1e-6);
  need(!late.length, `${where} 里的 ${late.join('、')} 秒超过了场景时长 ${duration} 秒`);
  return times;
}

const escapeHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function writeStill(png, out) {
  const tmp = tempOutputSibling(out, path.extname(out).toLowerCase());
  try {
    if (/\.png$/i.test(out)) fs.copyFileSync(png, tmp);
    else await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-i', png, '-frames:v', '1', '-q:v', '3', tmp], { step: 'still_jpg', timeoutMs: 30_000 });
    commitTempOutput(tmp, out);
  } finally {
    try { removeSafe(tmp); } catch {}
  }
}

// All stills on one labelled sheet, scene by scene. Chrome lays it out, as FFmpeg often lacks drawtext.
async function writeSheet(shots, out, dir, { perScene }) {
  const [{ width, height }] = shots;
  const tall = height > width;
  let cols = shots.length <= (tall ? 5 : 3) ? shots.length : (tall ? 6 : 3);
  if (perScene > 1 && perScene <= cols) cols = Math.floor(cols / perScene) * perScene;
  const gap = 12;
  const cell = Math.floor(Math.min(tall ? 360 : 720, (2400 - gap) / cols - gap));
  const picture = Math.round(cell * height / width);
  const label = 34;
  const rows = Math.ceil(shots.length / cols);
  const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#1b1b1f;color:#fff;font:600 22px/${label}px "PingFang SC","Noto Sans CJK SC","Microsoft YaHei",sans-serif}
main{display:grid;grid-template-columns:repeat(${cols},${cell}px);gap:${gap}px;padding:${gap}px}
div{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.bad{color:#ff7d9c}
img{display:block;width:${cell}px;height:${picture}px;object-fit:contain;background:repeating-conic-gradient(#555 0 25%,#444 0 50%) 0 0/24px 24px}
</style><main>${shots.map(s => `<div${s.covered ? ' class="bad"' : ''}>${escapeHtml(s.label)}<img src="${path.basename(s.png)}"></div>`).join('')}</main>`;
  const htmlFile = path.join(dir, 'sheet.html');
  const png = path.join(dir, 'sheet.png');
  fs.writeFileSync(htmlFile, html, 'utf8');
  await captureHtmlStill({
    htmlContent: html, htmlFile, pngPath: png,
    width: cols * (cell + gap) + gap, height: rows * (picture + label + gap) + gap
  });
  await writeStill(png, out);
}

async function renderStills(input, out) {
  need(STILL_EXT.test(out), 'times 只出静帧，out 须为 .png 或 .jpg');
  const guide = input.subtitles ?? null;
  need(guide == null || (typeof guide === 'object' && !Array.isArray(guide)), 'subtitles 须为对象，如 {"y":0.76}');
  const scenes = readScenes(input);
  for (const [i, s] of scenes.entries()) s.times = checkTimes(s.times, s.page.duration, input.scenes ? `scenes[${i}].times` : 'times');
  const total = scenes.reduce((n, s) => n + s.times.length, 0);
  need(total <= MAX_STILLS, `一次最多 ${MAX_STILLS} 张静帧，当前 ${total} 张`);
  assertDistinctOutput(out, scenes.flatMap(s => inputsOf(s.page)));
  needChrome();
  return withTempDir('html-stills', async dir => {
    const perScene = await mapConcurrent(scenes, 3, async ({ id, page, times }, n) => {
      const band = guide && subtitleBand(guide, page);
      const shots = [];
      const { warnings } = await captureHtmlStills({
        ...page, times, band,
        onStill: (buf, k, boxes) => {
          const png = path.join(dir, `${n}-${k}.png`);
          fs.writeFileSync(png, buf);
          const covered = band ? coveredText(boxes, band) : [];
          shots.push({ png, scene: id, t: times[k], width: page.width, height: page.height, covered: covered.length ? covered.join(' ').slice(0, 60) : null,
            label: `${scenes.length > 1 ? `${id} · ` : ''}${times[k]}s` });
        }
      });
      return { id, shots, warnings };
    });
    const shots = perScene.flatMap(s => s.shots);
    if (shots.length === 1) await writeStill(shots[0].png, out);
    else await writeSheet(shots, out, dir, { perScene: scenes.every(s => s.times.length === scenes[0].times.length) ? scenes[0].times.length : 0 });
    const overlaps = shots.filter(s => s.covered).map(s => ({ scene: s.scene, t: s.t, text: s.covered }));
    const warnings = perScene.flatMap(s => s.warnings.map(w => (scenes.length > 1 ? `${s.id}：${w}` : w)));
    const { width, height } = scenes[0].page;
    return {
      mode: 'html', out, stills: shots.length, res: `${width}x${height}`,
      ...(guide && { overlaps }), ...(warnings.length && { warnings })
    };
  });
}

// What a page can depend on: files in its folder, and quoted paths that lead out of it. Size and time are enough here.
function filesAround(page, skip) {
  const stamp = file => {
    try {
      const st = fs.statSync(file);
      return st.isFile() ? [st.size, st.mtimeMs] : null;
    } catch {
      return null;
    }
  };
  const seen = {};
  if (page.htmlFile) {
    const root = path.dirname(page.htmlFile);
    let left = 3000;
    const walk = dir => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name.startsWith('.') || e.name === 'node_modules' || left-- <= 0) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (!skip(full)) seen[path.relative(root, full)] = stamp(full);
      }
    };
    walk(root);
    for (const [, ref] of page.source.matchAll(/["'(]([^"'()\r\n<>]{0,400}\.\.\/[^"'()\r\n<>]{1,400})["')]/g)) {
      seen[ref] = stamp(path.resolve(root, ref.split(/[?#]/)[0]));
    }
  }
  for (const file of page.files) seen[file] = stamp(file);
  return Object.entries(seen).sort(([a], [b]) => (a < b ? -1 : 1));
}

async function renderScenes(input, outDir) {
  need(!CLIP_EXT.test(outDir) && !STILL_EXT.test(outDir), 'scenes 一次出多个视频，out 须为文件夹；只看静帧请加 times');
  const deadline = Date.now() + callBudgetMs({ knob: 'OB_SYNTH_BUDGET_SEC' });
  const scenes = readScenes(input);
  const names = new Set();
  for (const s of scenes) {
    const name = s.scene.out ?? `${fileNameOf(s.id)}${s.page.transparent ? '.mov' : '.mp4'}`;
    need(typeof name === 'string' && CLIP_EXT.test(name), `场景 ${s.id} 的 out 须为 .mp4 / .mov / .webm 文件名`);
    s.out = resolveSafePath(path.resolve(outDir, name));
    need(isWithin(s.out, outDir), `场景 ${s.id} 的 out 须在输出文件夹内`);
    s.name = path.relative(outDir, s.out);
    need(!names.has(s.name.toLowerCase()), `两个场景写到同一个文件：${s.name}`);
    names.add(s.name.toLowerCase());
  }
  const sources = scenes.flatMap(s => inputsOf(s.page));
  for (const s of scenes) assertDistinctOutput(s.out, sources);
  needChrome();
  fs.mkdirSync(outDir, { recursive: true });
  const store = cacheDir(outDir, 'scenes');
  const outputs = new Set(scenes.map(s => s.out));
  const done = [];
  let worked = false;
  for (const { id, page, out, name } of scenes) {
    throwIfCancelled();
    const { htmlFile, htmlContent, source, recipe, files, ...rest } = page;
    const record = path.join(store, `${hashKey(out)}.json`);
    const key = hashKey({ v: 1, rest, html: source, around: filesAround(page, file => outputs.has(file)) });
    const row = { id, out: name, duration: page.duration };
    const last = readJsonCache(record);
    if (last?.key === key && fs.existsSync(out) && last.file === fileFingerprint(out)) {
      done.push({ ...row, reused: true, ...(last.warnings && { warnings: last.warnings }) });
      continue;
    }
    // One scene per call always gets done, so repeating the call always ends.
    if (worked && Date.now() >= deadline) {
      return {
        mode: 'html', out: outDir, pending: true, scenes: done, progress: { done: done.length, total: scenes.length },
        next: '用同样的参数再调用一次，已完成的场景会直接沿用'
      };
    }
    worked = true;
    let made;
    try {
      made = await renderPage(page, out);
    } catch (err) {
      err.message = `场景 ${id}：${err.message}`;
      throw err;
    }
    try { writeJsonCache(record, { key, file: fileFingerprint(out), ...(made.warnings && { warnings: made.warnings }) }); } catch {}
    done.push({ ...row, ...(made.warnings && { warnings: made.warnings }) });
  }
  return { mode: 'html', out: outDir, scenes: done, duration: Number(done.reduce((n, s) => n + s.duration, 0).toFixed(3)) };
}

export async function synthHtml(input, out) {
  if (input.times != null || input.scenes?.some?.(s => s?.times != null)) return renderStills(input, out);
  need(input.subtitles == null, 'subtitles 只用于静帧检查，请同时传 times');
  if (input.scenes != null) return renderScenes(input, out);
  need(!STILL_EXT.test(out), '要出静帧请加 times，如 times:[1.5]');
  return renderPage(readPage(input), out);
}
