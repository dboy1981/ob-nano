import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import {
  CdpClient,
  buildChromeCdpArgs,
  buildHtmlMotionFfmpegArgs,
  buildSeekExpression,
  hasHtmlSeekHook,
  hasHtmlTimelines,
  needsCdpPage,
  pageErrorText,
  planHtmlMotionWorkers,
  renderHtmlMotion,
  resolvePageScript,
  shouldAnimateHtml
} from '../src/html-motion.js';
import { locateTools, probeMedia, runFfmpeg, runFfprobe } from '../src/ffmpeg.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');

function mkTmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-html-motion-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function mcpCallSequence(requests, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, 'mcp'], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const responses = [];
    let buf = '';
    let stderr = '';
    child.stdout.on('data', chunk => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try { responses.push(JSON.parse(line)); } catch {}
      }
    });
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) return reject(new Error(`mcp exited ${code}: ${stderr}`));
      resolve(responses);
    });
    for (const req of requests) child.stdin.write(JSON.stringify(req) + '\n');
    child.stdin.end();
  });
}

test('html-motion 纯函数：自动检测 __obSeek、FFmpeg 参数构造（ProRes 4444 / VP9 Alpha / MP4）', () => {
  assert.equal(hasHtmlSeekHook('<script>window.__obSeek = (t) => {};</script>'), true);
  assert.equal(hasHtmlSeekHook('<script>function __seek(t) {}</script>'), true);
  assert.equal(hasHtmlSeekHook('<div>static card</div>'), false);

  assert.equal(shouldAnimateHtml('<div>static</div>', undefined), false);
  assert.equal(shouldAnimateHtml('<div>static</div>', true), true);
  assert.equal(shouldAnimateHtml('<script>window.__obSeek = () => {};</script>', undefined), true);
  assert.equal(shouldAnimateHtml('<script>window.__obSeek = () => {};</script>', false), false);

  assert.equal(hasHtmlTimelines('<script>window.__timelines = {};</script>'), true);
  assert.equal(hasHtmlTimelines('<script>const my__timelinesX = 1;</script>'), false);
  assert.equal(shouldAnimateHtml('<script>window.__timelines = { a: tl };</script>', undefined), true);
  assert.equal(shouldAnimateHtml('<script>window.__timelines = { a: tl };</script>', false), false);

  const movArgs = buildHtmlMotionFfmpegArgs({ fps: 24, duration: 2, transparent: true, outPath: 'a.mov' });
  assert.ok(movArgs.includes('prores_ks'));

  const webmArgs = buildHtmlMotionFfmpegArgs({ fps: 30, duration: 2, transparent: true, outPath: 'a.webm' });
  assert.ok(webmArgs.includes('libvpx-vp9') && webmArgs.includes('-auto-alt-ref'));

  const mp4Args = buildHtmlMotionFfmpegArgs({ fps: 24, duration: 2, transparent: false, outPath: 'a.mp4' });
  assert.ok(mp4Args.includes('libx264') && mp4Args.includes('anullsrc=r=48000:cl=stereo'));

  for (const [args, pixFmt] of [[movArgs, 'yuva444p10le'], [webmArgs, 'yuva420p'], [mp4Args, 'yuv420p']]) {
    const vf = args[args.indexOf('-vf') + 1];
    assert.ok(vf.includes('out_color_matrix=bt709') && vf.includes(`format=${pixFmt},`), vf);
    assert.equal(args[args.indexOf('-colorspace') + 1], 'bt709');
  }

  const expr = buildSeekExpression(0.5, 12, 24, 24);
  assert.match(expr, /window\.__obSeek/);
  assert.match(expr, /document\.getAnimations/);
});

test('CdpClient：使用注入假 WebSocket 验证命令路由、事件等待与断连清理', async () => {
  const bus = new EventEmitter();
  const sent = [];
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      queueMicrotask(() => bus.emit('open'));
    }
    addEventListener(type, fn) { bus.on(type, fn); }
    removeEventListener(type, fn) { bus.off(type, fn); }
    send(raw) {
      const msg = JSON.parse(raw);
      sent.push(msg);
      queueMicrotask(() => {
        if (msg.method === 'Fail.now') {
          bus.emit('message', { data: JSON.stringify({ id: msg.id, error: { message: 'boom' } }) });
        } else {
          bus.emit('message', { data: JSON.stringify({ id: msg.id, result: { ok: true, echo: msg.method } }) });
        }
      });
    }
    close() { bus.emit('close'); }
  }

  const client = await CdpClient.connect('ws://127.0.0.1:9999/devtools/browser/test', { WebSocketImpl: FakeWebSocket });
  const r1 = await client.send('Page.enable', {}, { sessionId: 's1' });
  assert.equal(r1.ok, true);
  assert.equal(sent[0].sessionId, 's1');

  await assert.rejects(() => client.send('Fail.now'), /boom/);

  const evPromise = client.waitEvent('Page.loadEventFired', { sessionId: 's1', timeoutMs: 2000 });
  bus.emit('message', { data: JSON.stringify({ method: 'Page.loadEventFired', sessionId: 's1', params: { timestamp: 123 } }) });
  const ev = await evPromise;
  assert.equal(ev.timestamp, 123);

  client.close();
  await assert.rejects(() => client.send('Page.enable'), /已关闭/);
});

test('标准 MCP stdio：ob_synth CDP 逐帧透明动效（ProRes 4444 .mov + VP9 Alpha .webm）并接入剪映多轨草稿包', async t => {
  if (!locateTools().chrome) {
    t.skip('No local Chrome/Chromium installed');
    return;
  }
  const dir = mkTmp(t);
  const movOut = path.join(dir, 'motion_alpha.mov');
  const webmOut = path.join(dir, 'css_alpha.webm');

  // 1) Explicit window.__obSeek animation with transparent background -> ProRes 4444 .mov
  const seekHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden;}
    #box{position:absolute;top:100px;width:140px;height:140px;background:#ff3b30;border-radius:16px;}
  </style></head><body><div id="box"></div><script>
    window.__obSeek = (t, f, total) => {
      const p = total > 1 ? f / (total - 1) : 0;
      document.getElementById('box').style.left = Math.round(40 + p * 420) + 'px';
    };
  </script></body></html>`;

  // 2) Pure CSS @keyframes animation -> VP9 alpha .webm
  const cssHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden;}
    @keyframes slide { from { transform: translateX(20px); } to { transform: translateX(300px); } }
    #pill{position:absolute;top:80px;width:160px;height:60px;background:#00c853;border-radius:30px;animation:slide 0.5s linear forwards;}
  </style></head><body><div id="pill"></div></body></html>`;

  const replies = await mcpCallSequence([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ob_synth', arguments: { mode: 'html', html: seekHtml, out: movOut, duration: 0.5, fps: 12, aspect: '1:1', resolution: '720p', transparent: true } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ob_synth', arguments: { mode: 'html', html: cssHtml, out: webmOut, duration: 0.5, fps: 12, aspect: '1:1', resolution: '720p', transparent: true, animate: true } } }
  ]);

  const movRes = JSON.parse(replies.find(r => r.id === 2).result.content[0].text);
  assert.equal(movRes.mode, 'html');
  assert.equal(movRes.animated, true);
  assert.equal(movRes.transparent, true);
  assert.equal(movRes.frames, 6);
  assert.ok(fs.existsSync(movOut));

  const movProbe = await probeMedia(movOut);
  assert.equal(movProbe.video.codec, 'prores');
  assert.match(movProbe.video.pixFmt, /yuva/i);

  // Extract raw RGBA of frame 0 and frame 5 to verify both transparency (alpha=0) and frame-to-frame motion.
  const raw0 = path.join(dir, 'f0.rgba');
  const raw5 = path.join(dir, 'f5.rgba');
  await runFfmpeg(['-y', '-v', 'error', '-i', movOut, '-vf', 'select=eq(n\\,0)', '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', raw0]);
  await runFfmpeg(['-y', '-v', 'error', '-i', movOut, '-vf', 'select=eq(n\\,5)', '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', raw5]);
  const b0 = fs.readFileSync(raw0);
  const b5 = fs.readFileSync(raw5);
  assert.equal(b0[3], 0, 'top-left corner pixel should be fully transparent (alpha=0)');
  assert.equal(b5[3], 0, 'last frame corner pixel should stay transparent');
  assert.notEqual(Buffer.compare(b0, b5), 0, 'first and last frames must differ (animation actually progressed)');

  const webmRes = JSON.parse(replies.find(r => r.id === 3).result.content[0].text);
  assert.equal(webmRes.animated, true);
  assert.equal(webmRes.transparent, true);
  assert.ok(fs.existsSync(webmOut));
  const webmProbe = await probeMedia(webmOut);
  assert.equal(webmProbe.video.codec, 'vp9');

  // 3) Pipe the animated transparent .mov overlay into ob_render + Jianying multi-track draft package
  const baseClip = path.join(dir, 'base.mp4');
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x223344:s=720x720:r=24:d=1.0', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.0', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', baseClip]);
  const tlPath = path.join(dir, 'timeline.json');
  fs.writeFileSync(tlPath, JSON.stringify({
    output: { path: 'final.mp4', aspect: '1:1', resolution: '540p', fps: 24, hwAccel: 'cpu', exportNle: 'jianying', nleCopyMedia: true },
    clips: [{ id: 's01', src: 'base.mp4', trim: [0, 0.8], overlays: [{ src: 'motion_alpha.mov', start: 0.1, end: 0.7 }] }]
  }, null, 2));
  const renderReplies = await mcpCallSequence([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ob_render', arguments: { timelinePath: tlPath } } }
  ]);
  const rendered = JSON.parse(renderReplies.find(r => r.id === 2).result.content[0].text);
  assert.equal(rendered.ok, true);
  assert.ok(rendered.nlePath && fs.existsSync(path.join(rendered.nlePath, 'draft_info.json')));
  const draft = JSON.parse(fs.readFileSync(path.join(rendered.nlePath, 'draft_info.json'), 'utf8'));
  const ovMat = draft.materials.videos.find(v => v.material_name === 'motion_alpha.mov');
  assert.ok(ovMat && ovMat.type === 'video', 'animated transparent .mov should appear as editable video overlay in Jianying draft');
});

test('本地脚本只放行网页所在文件夹内的 .js / .mjs（含空格、中文、# 与 % 的文件名）', t => {
  const dir = mkTmp(t);
  const page = path.join(dir, 'page');
  fs.mkdirSync(path.join(page, '库 #1%'), { recursive: true });
  const inside = path.join(page, '库 #1%', "three's.module.js");
  const outside = path.join(dir, 'outside.js');
  const sibling = path.join(dir, 'page-2.js');
  const secret = path.join(page, '.env');
  for (const f of [inside, outside, sibling, secret]) fs.writeFileSync(f, 'export const x = 1;');
  const url = f => pathToFileURL(f).href;
  assert.equal(resolvePageScript(`${url(inside)}?v=1`, page), fs.realpathSync(inside));
  for (const f of [outside, sibling, secret, path.join(page, 'missing.js'), page]) assert.equal(resolvePageScript(url(f), page), null, f);
  assert.equal(resolvePageScript(`${url(page)}/../outside.js`, page), null);
  assert.equal(resolvePageScript('https://example.com/a.js', page), null);
});

test('html 静态卡片：带脚本的页面才走 CDP，且 Chrome 始终启用软件 WebGL', () => {
  assert.equal(needsCdpPage('<div>price card</div>'), false);
  assert.equal(needsCdpPage('<p>Three products, THREE colours</p>'), false);
  assert.equal(needsCdpPage('<script type="module" src="./a.js"></script>'), true);
  assert.equal(needsCdpPage("<script>c.getContext('webgl')</script>"), true);
  const args = buildChromeCdpArgs({ profileDir: 'p', width: 10, height: 20 });
  assert.ok(args.includes('--enable-unsafe-swiftshader'));
  assert.ok(!args.some(a => /allow-file-access|disable-web-security/.test(a)), '不得放开全盘文件读取');
});

test('页面报错文本：取异常与 console.error，合并空白、去掉堆栈并截短，忽略其他事件', () => {
  const thrown = d => ({ method: 'Runtime.exceptionThrown', params: { exceptionDetails: d } });
  const logged = (type, ...args) => ({ method: 'Runtime.consoleAPICalled', params: { type, args } });
  assert.equal(pageErrorText(thrown({ text: 'Uncaught', exception: { description: 'Error: boom\r\n    at file:///x.js:1:1' } })), 'Error: boom');
  assert.equal(pageErrorText(logged('error', { value: 'Shader Error\n\nERROR: 0:1' }, { value: 7 })), 'Shader Error ERROR: 0:1 7');
  assert.equal(pageErrorText(logged('error', { subtype: 'error', description: 'TypeError: x\n    at a.js' })), 'TypeError: x');
  assert.equal(pageErrorText(logged('error', { value: 'a'.repeat(500) })).length, 200);
  for (const msg of [logged('warning', { value: 'w' }), logged('error'), { method: 'Page.loadEventFired' }, { id: 1 }]) assert.equal(pageErrorText(msg), null);
});

// Average of raw interleaved pixels. Done here because FFmpeg 9.1 can crash when it scales a
// BT.709-tagged picture straight down to 1x1.
function meanPixel(file, channels) {
  const buf = fs.readFileSync(file);
  const sum = new Array(channels).fill(0);
  for (let i = 0; i < buf.length; i++) sum[i % channels] += buf[i];
  return sum.map(v => Math.round(v / (buf.length / channels)));
}

// Mean RGB of the area given by an FFmpeg crop, for one frame of a clip.
async function meanRgb(src, frame, crop, dir) {
  const raw = path.join(dir, `rgb-${path.parse(src).name}-${frame}.raw`);
  await runFfmpeg(['-y', '-v', 'error', '-i', src, '-vf', `select=eq(n\\,${frame}),crop=${crop}`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw]);
  return meanPixel(raw, 3);
}

test('标准 MCP 与 CLI：3D 预演渲染 WebGL、加载同文件夹模块、逐帧准确并铺满画面', async t => {
  if (!locateTools().chrome) {
    t.skip('No local Chrome/Chromium installed');
    return;
  }
  const dir = mkTmp(t);
  const scene = path.join(dir, '预演 1');
  fs.mkdirSync(path.join(scene, 'lib'), { recursive: true });
  // Default drawing buffer settings, sized once from the window, like a normal Three.js page.
  fs.writeFileSync(path.join(scene, 'lib', 'gl.js'), `import { level } from './level.js';
    const c = document.createElement('canvas');
    c.width = innerWidth; c.height = innerHeight; c.style.display = 'block';
    document.body.append(c);
    const gl = c.getContext('webgl2');
    export const draw = f => { gl.clearColor(0, level(f), 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); };`);
  fs.writeFileSync(path.join(scene, 'lib', 'level.js'), 'export const level = f => (f + 1) * 40 / 255;');
  const htmlPath = path.join(scene, 'previs.html');
  fs.writeFileSync(htmlPath, `<!doctype html><body style="margin:0;background:#f00">
    <script type="module">import { draw } from './lib/gl.js'; draw(0); window.__obSeek = (t, f) => draw(f);</script></body>`);

  const mcpOut = path.join(dir, 'mcp.mp4');
  const stillOut = path.join(dir, 'still.mp4');
  const cliOut = path.join(dir, 'cli.mp4');
  const args = { mode: 'html', htmlPath, duration: 0.5, fps: 12, aspect: '9:16', resolution: '720p' };
  const replies = await mcpCallSequence([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ob_synth', arguments: { ...args, out: mcpOut } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ob_synth', arguments: { ...args, out: stillOut, animate: false, duration: 1 } } }
  ]);
  const argsFile = path.join(dir, 'args.json');
  fs.writeFileSync(argsFile, JSON.stringify({ ...args, out: cliOut }));
  const cli = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, 'call', 'ob_synth', argsFile], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', reject);
    child.on('close', code => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(err))));
  });

  for (const [res, out] of [[JSON.parse(replies.find(r => r.id === 2).result.content[0].text), mcpOut], [cli, cliOut]]) {
    assert.equal(res.animated, true);
    assert.equal(res.frames, 6);
    assert.equal(res.warnings, undefined, JSON.stringify(res.warnings));
    for (const f of [0, 2, 5]) {
      // The bottom strip turns red if the page was sized after it loaded.
      for (const crop of ['iw:ih/2:0:0', 'iw:16:0:ih-16']) {
        const [r, g] = await meanRgb(out, f, crop, dir);
        assert.ok(r < 25 && Math.abs(g - (f + 1) * 40) < 14, `frame ${f} ${crop}: r=${r} g=${g}`);
      }
    }
  }
  const still = JSON.parse(replies.find(r => r.id === 3).result.content[0].text);
  assert.equal(still.animated, false);
  assert.equal(still.warnings, undefined);
  const [r, g] = await meanRgb(stillOut, 6, 'iw:ih:0:0', dir);
  assert.ok(r < 25 && Math.abs(g - 40) < 14, `still: r=${r} g=${g}`);
});

test('3D 预演：WebGL 不可用或脚本没有加载时，回执给出提醒而不是静默成功', async t => {
  if (!locateTools().chrome) {
    t.skip('No local Chrome/Chromium installed');
    return;
  }
  const dir = mkTmp(t);
  const base = { width: 320, height: 320, fps: 12, duration: 0.5 };
  const glHtml = `<body><canvas id="c"></canvas><script>
    const gl = document.getElementById('c').getContext('webgl2') || document.getElementById('c').getContext('webgl');
    window.__obSeek = () => { if (gl) gl.clear(gl.COLOR_BUFFER_BIT); };</script></body>`;
  const off = await renderHtmlMotion({ ...base, htmlContent: glHtml, outPath: path.join(dir, 'off.mp4'), chromeArgs: ['--disable-3d-apis'] });
  assert.equal(off.warnings.length, 1);
  assert.match(off.warnings[0], /WebGL/);

  const page = path.join(dir, 'page');
  fs.mkdirSync(page);
  fs.writeFileSync(path.join(dir, 'outside.js'), 'export const x = 1;');
  const htmlFile = path.join(page, 'p.html');
  fs.writeFileSync(htmlFile, '<body><script type="module">import "../outside.js"; window.__obSeek = () => {};</script></body>');
  const blocked = await renderHtmlMotion({ ...base, htmlFile, htmlContent: fs.readFileSync(htmlFile, 'utf8'), outPath: path.join(dir, 'blocked.mp4') });
  assert.equal(blocked.warnings.length, 1);
  assert.match(blocked.warnings[0], /__obSeek/);
});

test('标准 MCP：HTML 成片按 BT.709 编码，颜色与网页一致，经 ob_render 剪辑或叠加后不变', async t => {
  if (!locateTools().chrome) {
    t.skip('No local Chrome/Chromium installed');
    return;
  }
  const dir = mkTmp(t);
  const rgb = [220, 40, 60];
  const html = `<!doctype html><style>body{margin:0;background:transparent}
    div{position:absolute;left:160px;top:160px;width:400px;height:400px;background:rgb(${rgb})}</style><div></div>`;
  const jobs = [false, true].flatMap(animate => ['mp4', 'mov', 'webm'].map(ext => ({ animate, ext, out: path.join(dir, `${animate ? 'anim' : 'still'}.${ext}`) })));
  const init = { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } };
  const replies = await mcpCallSequence([init, ...jobs.map((j, i) => ({
    jsonrpc: '2.0', id: i + 1, method: 'tools/call',
    params: { name: 'ob_synth', arguments: { mode: 'html', html, out: j.out, animate: j.animate, transparent: j.ext !== 'mp4', duration: 1, fps: 12, aspect: '1:1', resolution: '720p' } }
  }))]);

  // Decode as BT.709 whatever the tags say, the way an HD player does.
  const colorAt = async (file, at, crop = '8:8:356:356') => {
    const raw = path.join(dir, 'px.raw');
    const decoder = file.endsWith('.webm') ? ['-c:v', 'libvpx-vp9'] : [];
    await runFfmpeg(['-y', '-v', 'error', ...decoder, '-ss', String(at), '-i', file, '-frames:v', '1',
      '-vf', `scale=in_color_matrix=bt709:in_range=tv,format=rgba,crop=${crop}`, '-f', 'rawvideo', raw]);
    return meanPixel(raw, 4);
  };
  const near = (got, label) => assert.ok(rgb.every((v, i) => Math.abs(v - got[i]) <= 5), `${label}: ${got}`);

  for (const [i, j] of jobs.entries()) {
    const res = JSON.parse(replies.find(r => r.id === i + 1).result.content[0].text);
    assert.equal(res.animated, j.animate);
    const { stdout } = await runFfprobe(['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=color_range,color_space,color_primaries,color_transfer', '-of', 'json', j.out]);
    const { color_range: range, ...tags } = JSON.parse(stdout.toString('utf8')).streams[0];
    assert.deepEqual(tags, { color_space: 'bt709', color_transfer: 'bt709', color_primaries: 'bt709' }, j.out);
    // ProRes stores no range; older FFmpeg versions leave it out instead of reporting the implied tv.
    assert.ok(range === 'tv' || (j.ext === 'mov' && range === undefined), `${j.out}: color_range=${range}`);
    near(await colorAt(j.out, 0.5), path.basename(j.out));
    if (j.ext !== 'mp4') assert.equal((await colorAt(j.out, 0.5, '8:8:0:0'))[3], 0, `${j.out} 的空白处应保持透明`);
  }

  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x223344:s=720x720:r=24:d=1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(dir, 'base.mp4')]);
  const timelinePath = path.join(dir, 'timeline.json');
  fs.writeFileSync(timelinePath, JSON.stringify({
    output: { path: 'final.mp4', aspect: '1:1', resolution: '720p', fps: 24, hwAccel: 'cpu' },
    clips: [
      { id: 's01', src: 'base.mp4', trim: [0, 0.8], overlays: [{ src: 'anim.mov', start: 0, end: 0.8 }] },
      { id: 's02', src: 'anim.mp4', trim: [0, 0.8] }
    ]
  }));
  const rendered = await mcpCallSequence([init, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ob_render', arguments: { timelinePath } } }]);
  assert.equal(JSON.parse(rendered.find(r => r.id === 1).result.content[0].text).ok, true);
  near(await colorAt(path.join(dir, 'final.mp4'), 0.4), '叠加层');
  near(await colorAt(path.join(dir, 'final.mp4'), 1.2), '剪辑片段');
});

test('标准 MCP：页面脚本报错时照常出片，并在 warnings 里给出去重后的原因', async t => {
  if (!locateTools().chrome) {
    t.skip('No local Chrome/Chromium installed');
    return;
  }
  const dir = mkTmp(t);
  const pages = {
    logged: '<script>window.__obSeek = () => { console.error("Shader Error\\n\\nERROR: 0:1"); };</script>',
    thrown: '<script>window.__obSeek = () => {};</script><script>throw new Error("scene setup failed")</script>',
    card: '<b>card</b><script>missingFunction()</script>',
    many: '<script>window.__obSeek = (t, f) => { console.error("bad frame " + f); };</script>',
    fine: '<b>card</b><script>console.warn("ok"); document.body.style.background = "red";</script>'
  };
  const names = Object.keys(pages);
  const replies = await mcpCallSequence([
    { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
    ...names.map((n, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: { name: 'ob_synth', arguments: { mode: 'html', html: `<!doctype html><body>${pages[n]}</body>`, out: path.join(dir, `${n}.mp4`), duration: 0.5, fps: 12, aspect: '1:1', resolution: '720p' } } }))
  ]);
  const results = Object.fromEntries(names.map((n, i) => [n, JSON.parse(replies.find(r => r.id === i + 1).result.content[0].text)]));
  for (const n of names) assert.ok(fs.existsSync(path.join(dir, `${n}.mp4`)), `${n}: ${JSON.stringify(results[n])}`);
  const warnings = Object.fromEntries(names.map(n => [n, results[n].warnings]));
  const prefix = '页面脚本报错，画面可能不完整：';
  assert.deepEqual(warnings.logged, [`${prefix}Shader Error ERROR: 0:1`]);
  assert.deepEqual(warnings.thrown, [`${prefix}Error: scene setup failed`]);
  assert.equal(warnings.card.length, 1);
  assert.match(warnings.card[0], /missingFunction is not defined/);
  assert.deepEqual(warnings.many, [`${prefix}bad frame 0；bad frame 1；bad frame 2`]);
  assert.equal(warnings.fine, undefined);
});

test('标准 MCP：window.__timelines 时间线逐帧生效，.clip 按时间显隐，画面不动时给出提醒', async t => {
  if (!locateTools().chrome) {
    t.skip('No local Chrome/Chromium installed');
    return;
  }
  const dir = mkTmp(t);
  // Like GSAP: seconds, and a seek to the current time does nothing.
  const lib = `const timeline = draw => ({ at: 0, pause() {}, totalTime(s) { if (s !== this.at) { this.at = s; draw(s); } } });
    const level = (id, v) => { document.getElementById(id).style.background = 'rgb(0,' + Math.round(v) + ',0)'; };`;
  const page = (body, script) => `<!doctype html><style>body{margin:0;background:#000}
    div div{position:absolute;left:0;width:720px;height:240px}</style><div data-composition-id="main" data-start="0">${body}</div>
    <script>${lib}${script}</script>`;
  const pages = {
    // top: timeline; middle: clip shown for [0.25, 0.5); bottom: composition that starts at 0.25 s
    moving: page(`<div id="a" style="top:0"></div>
      <div class="clip" data-start="0.25" data-duration="0.25" style="top:240px;background:rgb(0,200,0)"></div>
      <div id="b" data-composition-id="late" data-start="0.25" style="top:480px"></div>`,
    `window.__timelines = { main: timeline(s => level('a', 40 + s * 200)), late: timeline(s => level('b', 40 + s * 200)) };`),
    hookWins: page('<div id="a" style="top:0"></div>', `window.__timelines = { main: timeline(() => level('a', 250)) };
      window.__obSeek = s => level('a', 40 + s * 200);`),
    frozen: page('<div id="a" style="top:0"></div>', 'window.__timelines = { main: timeline(() => {}) };'),
    missing: page('', 'window.__timelines = window.__timelines || {}; window.__timelines.main = gsap.timeline({ paused: true });'),
    media: page('<div id="a" style="top:0"></div><audio></audio>', `window.__timelines = { main: timeline(s => level('a', 40 + s * 200)) };`)
  };
  const names = Object.keys(pages);
  const replies = await mcpCallSequence([
    { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
    ...names.map((n, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: { name: 'ob_synth', arguments: { mode: 'html', html: pages[n], out: path.join(dir, `${n}.mp4`), duration: 0.75, fps: 12, aspect: '1:1', resolution: '720p' } } }))
  ]);
  const res = Object.fromEntries(names.map((n, i) => [n, JSON.parse(replies.find(r => r.id === i + 1).result.content[0].text)]));
  for (const n of names) assert.equal(res[n].animated, true, n);

  assert.equal(res.moving.warnings, undefined, JSON.stringify(res.moving.warnings));
  const green = async (n, f, y) => (await meanRgb(path.join(dir, `${n}.mp4`), f, `400:160:160:${y}`, dir))[1];
  for (const f of [0, 3, 5, 6, 8]) {
    const s = f / 12;
    const want = [40 + s * 200, f >= 3 && f < 6 ? 200 : 0, 40 + Math.max(0, s - 0.25) * 200];
    for (const [i, y] of [40, 280, 520].entries()) {
      const got = await green('moving', f, y);
      assert.ok(Math.abs(got - want[i]) < 14, `frame ${f} row ${i}: ${got} != ${want[i]}`);
    }
  }
  assert.equal(res.hookWins.warnings, undefined);
  assert.ok(Math.abs(await green('hookWins', 6, 40) - 140) < 14, '__obSeek 应优先于 __timelines');

  assert.equal(res.frozen.warnings.length, 1);
  assert.match(res.frozen.warnings[0], /画面没有变化/);
  assert.equal(res.missing.warnings.length, 1);
  assert.match(res.missing.warnings[0], /__timelines.*gsap is not defined/);
  assert.equal(res.media.warnings.length, 1);
  assert.match(res.media.warnings[0], /<audio>/);
});

test('planHtmlMotionWorkers 与多 Tab 并发抓帧：有序写出到 FFmpeg 且保持透明与单调帧序', async t => {
  assert.equal(planHtmlMotionWorkers({ totalFrames: 48, seekable: false, cpus: 10, explicit: '' }), 1);
  assert.equal(planHtmlMotionWorkers({ totalFrames: 12, seekable: true, cpus: 10, explicit: '' }), 1);
  assert.equal(planHtmlMotionWorkers({ totalFrames: 48, seekable: true, cpus: 10, explicit: '' }), 4);
  assert.equal(planHtmlMotionWorkers({ totalFrames: 24, seekable: true, cpus: 10, explicit: '' }), 3);
  assert.equal(planHtmlMotionWorkers({ totalFrames: 24, seekable: true, cpus: 10, explicit: '2' }), 2);
  assert.equal(planHtmlMotionWorkers({ totalFrames: 24, seekable: true, cpus: 10, explicit: '1' }), 1);

  if (!locateTools().chrome) {
    t.skip('No local Chrome/Chromium installed');
    return;
  }
  const dir = mkTmp(t);
  const out = path.join(dir, 'multi_tab.mp4');
  // Green channel ramps linearly with frame index (20 -> 250); any out-of-order frame breaks monotonicity.
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden;}
    #panel{width:100%;height:100%;}
  </style></head><body><div id="panel"></div><script>
    window.__obSeek = (t, f, total) => {
      const g = Math.round(20 + (f / Math.max(1, total - 1)) * 230);
      document.getElementById('panel').style.background = 'rgb(0,' + g + ',0)';
    };
  </script></body></html>`;
  const res = await renderHtmlMotion({
    htmlContent: html,
    outPath: out,
    width: 320,
    height: 320,
    fps: 12,
    duration: 2,
    transparent: false,
    concurrency: 3
  });
  assert.equal(res.frames, 24);
  assert.equal(res.workers, 3);
  assert.equal(res.warnings.length, 0, JSON.stringify(res.warnings));

  const sampled = [];
  for (const f of [0, 6, 12, 18, 23]) {
    const [, g] = await meanRgb(out, f, '160:160:80:80', dir);
    sampled.push(g);
  }
  for (let i = 1; i < sampled.length; i++) {
    assert.ok(sampled[i] > sampled[i - 1] + 25, `frames must increase monotonically: ${JSON.stringify(sampled)}`);
  }
});

test('口播视觉导演的 HTML 示例可通过标准 MCP 生成，回访和未回访圆片正确分离', async t => {
  if (!locateTools().chrome) return t.skip('requires Chrome');
  const dir = mkTmp(t);
  const skill = fs.readFileSync(path.join(ROOT, 'skills', 'ob-nano-visual-director', 'SKILL.md'), 'utf8');
  const html = skill.match(/```html\r?\n([\s\S]*?)\r?\n```/)[1];
  const out = path.join(dir, 'proof.mp4');
  const replies = await mcpCallSequence([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ob_synth', arguments: {
      mode: 'html', html, out, duration: 4, aspect: '9:16', resolution: '720p', fps: 12
    } } }
  ]);
  const res = replies.find(r => r.id === 2).result;
  assert.ok(res.structuredContent?.animated, JSON.stringify(res));
  const pixel = async (time, x, y) => (await runFfmpeg(['-v', 'error', '-ss', String(time), '-i', out, '-frames:v', '1',
    '-vf', `crop=8:8:${x}:${y},scale=1:1,format=rgb24`, '-f', 'rawvideo', '-'])).stdout;
  const initial = await pixel(1, 415, 505);
  const retained = await pixel(3, 145, 505);
  const moved = await pixel(3, 415, 850);
  assert.ok(initial[1] > initial[0] + 45 && retained[1] > retained[0] + 45);
  assert.ok(moved[0] > moved[1] + 45);
});
