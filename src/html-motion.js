// Zero-dependency Chrome DevTools Protocol (CDP) frame-by-frame HTML motion renderer.
// Drives local Chrome/Chromium via Node 22+ native WebSocket and streams PNG frames directly
// into FFmpeg (image2pipe) to produce ProRes 4444 (.mov), VP9 alpha (.webm), or MP4 (.mp4).
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cancelSignal, endChild, killOnCancel, throwIfCancelled } from './cancel.js';
import { BT709_TAGS, bt709Filter, locateTools, synthTag } from './ffmpeg.js';
import { CANVAS_TEXT_NEXT, CANVAS_TEXT_WATCH, READ_TEXT_BOXES, subtitleGuide } from './html-text.js';
import { buildHtmlParamsScript } from './motion-recipe.js';
import { NanoError, need, resolveSafePath, withTempDir } from './security.js';

// Decide how many tabs inside one headless Chrome process capture frames in parallel.
// Only deterministic seekable pages (__obSeek / __timelines) can split frames across tabs.
export function planHtmlMotionWorkers({
  totalFrames,
  seekable = false,
  cpus = os.availableParallelism ? os.availableParallelism() : os.cpus().length,
  explicit = process.env.OB_HTML_MOTION_CONCURRENCY
} = {}) {
  const frames = Math.max(1, Math.floor(Number(totalFrames) || 1));
  if (explicit != null && String(explicit).trim() !== '') {
    const n = Math.floor(Number(explicit));
    if (Number.isFinite(n) && n >= 1) return Math.min(8, frames, n);
  }
  if (!seekable || frames < 16) return 1;
  const cores = Math.max(1, Math.floor(Number(cpus) || 1));
  return Math.max(1, Math.min(4, Math.floor(cores / 2), Math.floor(frames / 8)));
}

// Detect whether an HTML document defines an explicit seek hook (window.__obSeek or window.__seek).
export function hasHtmlSeekHook(htmlContent) {
  if (typeof htmlContent !== 'string') return false;
  return /\b(?:window\.)?__(?:obSeek|seek)\b/.test(htmlContent);
}

// Detect paused GSAP timelines registered on window.__timelines, the HyperFrames page convention.
export function hasHtmlTimelines(htmlContent) {
  return typeof htmlContent === 'string' && /\b__timelines\b/.test(htmlContent);
}

const LINKED_SCRIPT_BYTES = 4 * 1024 * 1024;

// The page plus the local scripts it links to: a shared engine.js often holds the seek hook, not the page itself.
export function htmlWithLinkedScripts(htmlContent, htmlFile = null) {
  const html = String(htmlContent || '');
  if (!htmlFile) return html;
  const parts = [html];
  let left = LINKED_SCRIPT_BYTES;
  for (const m of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<script\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    try {
      const url = new URL((m[1] ?? m[2] ?? m[3]).trim(), pathToFileURL(htmlFile));
      if (url.protocol !== 'file:') continue;
      const file = resolveSafePath(fileURLToPath(url), { mustExist: true });
      const { size } = fs.statSync(file);
      if (size > left) continue;
      left -= size;
      parts.push(fs.readFileSync(file, 'utf8'));
    } catch {} // missing or out of reach: the page check reports what fails to load
  }
  return parts.join('\n');
}

// Signs that a page moves by itself although nothing lets us seek it.
export function looksAnimated(source) {
  return /\brequestAnimationFrame\b|@keyframes\b|\bgsap\b|\.animate\s*\(/.test(String(source || ''));
}

// Resolve whether html mode should capture frame-by-frame motion instead of a static card.
export function shouldAnimateHtml(htmlContent, explicitAnimate) {
  if (explicitAnimate === true) return true;
  if (explicitAnimate === false) return false;
  return hasHtmlSeekHook(htmlContent) || hasHtmlTimelines(htmlContent);
}

// Pages that run scripts need the CDP page even for a single still: WebGL and ES modules only work
// there, and it is the only way to see script errors.
export function needsCdpPage(htmlContent) {
  return /<script\b/i.test(String(htmlContent || ''));
}

// One short line for an uncaught exception or console.error() event; null for anything else.
export function pageErrorText(msg) {
  let text = null;
  if (msg?.method === 'Runtime.exceptionThrown') {
    const d = msg.params?.exceptionDetails;
    // Error descriptions carry the stack from the second line on.
    text = String(d?.exception?.description || d?.exception?.value || d?.text || '').split(/\r?\n/)[0];
  } else if (msg?.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
    text = (msg.params.args || []).map(a => (a.subtype === 'error'
      ? String(a.description || '').split(/\r?\n/)[0]
      : String(a.value ?? a.description ?? ''))).join(' ');
  }
  text = text?.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 200) : null;
}

const MAX_PAGE_ERRORS = 3;

// Chrome refuses ES modules on file:// pages. Resolve a script URL to a file only when it really sits
// inside the page's own folder, so a page can use a local Three.js without opening up the whole disk.
export function resolvePageScript(url, rootDir) {
  try {
    const file = fs.realpathSync(fileURLToPath(String(url).split(/[?#]/)[0]));
    const rel = path.relative(fs.realpathSync(rootDir), file);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
    return /\.m?js$/i.test(file) && fs.statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

// Records whether the page asked for WebGL and got it; runs before any page script.
const WEBGL_WATCH = `(() => {
  const state = { ok: false, failed: false };
  Object.defineProperty(window, '__obWebgl', { value: state });
  for (const C of [window.HTMLCanvasElement, window.OffscreenCanvas]) {
    if (!C) continue;
    const original = C.prototype.getContext;
    C.prototype.getContext = function (type, ...rest) {
      const ctx = original.call(this, type, ...rest);
      if (/webgl/i.test(String(type))) state[ctx ? 'ok' : 'failed'] = true;
      return ctx;
    };
  }
})()`;

// Build FFmpeg encoding arguments for streaming PNG frames via stdin (image2pipe).
export function buildHtmlMotionFfmpegArgs({ fps, duration, transparent, ext, outPath }) {
  const lowerExt = String(ext || path.extname(outPath || '')).toLowerCase();
  const base = [
    '-nostdin', '-v', 'error', '-y',
    '-f', 'image2pipe', '-vcodec', 'png', '-framerate', String(fps), '-i', 'pipe:0'
  ];
  if (transparent) {
    if (lowerExt === '.webm') {
      return [
        ...base,
        '-c:v', 'libvpx-vp9',
        '-vf', bt709Filter('yuva420p'),
        ...BT709_TAGS,
        '-b:v', '0',
        '-crf', '24',
        '-auto-alt-ref', '0',
        '-deadline', 'good',
        '-cpu-used', '4',
        ...synthTag('html'),
        outPath
      ];
    }
    return [
      ...base,
      '-c:v', 'prores_ks',
      '-profile:v', '4444',
      '-vf', bt709Filter('yuva444p10le'),
      ...BT709_TAGS,
      ...synthTag('html'),
      outPath
    ];
  }
  return [
    ...base,
    '-f', 'lavfi', '-t', Number(duration).toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo',
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'libx264',
    '-vf', bt709Filter(),
    ...BT709_TAGS,
    '-preset', 'veryfast',
    '-crf', '18',
    '-c:a', 'aac',
    '-ar', '48000',
    '-ac', '2',
    '-shortest',
    '-movflags', '+faststart',
    ...synthTag('html'),
    outPath
  ];
}

// Runs inside the page when it has no seek hook: drive every timeline on window.__timelines and show
// each .clip only during [data-start, data-start + data-duration). Starts count from the enclosing composition.
const SEEK_TIMELINES = `(t => {
  const timelines = Object.entries(window.__timelines || {});
  if (!timelines.length) return;
  const startOf = el => {
    if (!el) return 0;
    const parent = el.parentElement;
    return (Number(el.dataset.start) || 0) + startOf(parent && parent.closest('[data-composition-id]'));
  };
  for (const [id, tl] of timelines) {
    // A timeline nested in another one is moved by its parent.
    if (!tl || (tl.parent && tl.parent.parent)) continue;
    const local = Math.max(0, t - startOf(document.querySelector('[data-composition-id="' + CSS.escape(id) + '"]')));
    if (typeof tl.pause === 'function') tl.pause();
    if (typeof tl.totalTime === 'function') {
      // GSAP skips a seek to the current time, which would leave out set() calls at 0.
      tl.totalTime(local + 0.001, true);
      tl.totalTime(local);
    } else if (typeof tl.seek === 'function') {
      tl.seek(local);
    }
  }
  for (const el of document.querySelectorAll('.clip[data-start]')) {
    if (!Number.isFinite(Number(el.dataset.start))) continue;
    const start = startOf(el);
    const length = parseFloat(el.dataset.duration);
    const shown = t >= start - 1e-6 && !(t >= start + length - 1e-6);
    if (shown) el.style.removeProperty('visibility');
    else el.style.setProperty('visibility', 'hidden', 'important');
  }
})`;

// Build the JS expression evaluated inside the page for frame f at time t (seconds).
export function buildSeekExpression(timeSec, frame, totalFrames, fps) {
  const t = Number(timeSec.toFixed(6));
  return `(async () => {
    const t = ${t}, f = ${frame}, total = ${totalFrames}, fps = ${fps};
    const fn = typeof window.__obSeek === 'function' ? window.__obSeek
      : (typeof window.__seek === 'function' ? window.__seek : null);
    if (fn) {
      await fn(t, f, total, fps);
    } else {
      ${SEEK_TIMELINES}(t);
    }
    if (typeof document !== 'undefined' && typeof document.getAnimations === 'function') {
      for (const anim of document.getAnimations()) {
        try {
          anim.pause();
          anim.currentTime = t * 1000;
        } catch {}
      }
    }
    if (typeof document !== 'undefined' && document.body) {
      void document.body.offsetHeight;
    }
    await Promise.race([
      new Promise(r => requestAnimationFrame(() => r())),
      new Promise(r => setTimeout(r, 20))
    ]);
    return true;
  })()`;
}

// Minimal zero-dependency Chrome DevTools Protocol client built on Node 22+ native WebSocket.
export class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
    this.closed = false;

    const onMessage = ev => {
      let msg;
      try {
        const raw = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8');
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg.id != null && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message || JSON.stringify(msg.error)}`));
        else entry.resolve(msg.result || {});
      } else if (msg.method) {
        for (const fn of this.listeners) fn(msg);
      }
    };

    const onClose = () => {
      this.closed = true;
      for (const [, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`CDP 连接已关闭（${entry.method}）`));
      }
      this.pending.clear();
    };

    ws.addEventListener('message', onMessage);
    ws.addEventListener('close', onClose);
    ws.addEventListener('error', onClose);
  }

  static async connect(wsUrl, { WebSocketImpl = globalThis.WebSocket, timeoutMs = 15_000 } = {}) {
    need(typeof WebSocketImpl === 'function', '当前 Node.js 环境不支持原生 WebSocket（需要 Node.js 22+）');
    const ws = new WebSocketImpl(wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(new Error('连接 Chrome CDP 超时'));
      }, timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        ws.removeEventListener('open', onOpen);
        ws.removeEventListener('error', onErr);
      };
      const onOpen = () => { cleanup(); resolve(); };
      const onErr = err => { cleanup(); reject(new Error(`连接 Chrome CDP 失败：${err?.message || 'socket error'}`)); };
      ws.addEventListener('open', onOpen);
      ws.addEventListener('error', onErr);
    });
    return new CdpClient(ws);
  }

  send(method, params = {}, { sessionId = null, timeoutMs = 30_000 } = {}) {
    if (this.closed) return Promise.reject(new Error(`CDP 已关闭，无法调用 ${method}`));
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 调用超时：${method}`));
      }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  waitEvent(method, { sessionId = null, timeoutMs = 15_000 } = {}) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.listeners.delete(handler);
        reject(new Error(`等待 CDP 事件超时：${method}`));
      }, timeoutMs);
      const handler = msg => {
        if (msg.method !== method) return;
        if (sessionId && msg.sessionId !== sessionId) return;
        clearTimeout(timer);
        this.listeners.delete(handler);
        resolve(msg.params || {});
      };
      this.listeners.add(handler);
    });
  }

  close() {
    this.closed = true;
    try { this.ws.close(); } catch {}
  }
}

async function waitForDevToolsWsUrl(child, profileDir, { timeoutMs = 20_000 } = {}) {
  let stderr = '';
  let resolved = false;
  return new Promise((resolve, reject) => {
    const finish = (err, url) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      clearInterval(poll);
      if (err) reject(err);
      else resolve(url);
    };

    const timer = setTimeout(() => {
      finish(new NanoError('EXEC_ERROR', `启动 Chrome CDP 超时：${stderr.trim().slice(-400)}`));
    }, timeoutMs);

    const checkPortFile = () => {
      const portFile = path.join(profileDir, 'DevToolsActivePort');
      if (!fs.existsSync(portFile)) return;
      try {
        const lines = fs.readFileSync(portFile, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        if (lines.length >= 2 && /^\d+$/.test(lines[0]) && lines[1].startsWith('/')) {
          finish(null, `ws://127.0.0.1:${lines[0]}${lines[1]}`);
        }
      } catch {}
    };

    const poll = setInterval(checkPortFile, 80);

    child.stderr?.on('data', chunk => {
      stderr += chunk.toString('utf8');
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) finish(null, m[1]);
    });
    child.once('error', err => finish(new NanoError('EXEC_ERROR', `无法启动 Chrome：${err.message}`)));
    child.once('exit', code => {
      checkPortFile();
      finish(new NanoError('EXEC_ERROR', `Chrome 提前退出（退出码 ${code}）：${stderr.trim().slice(-400)}`));
    });
  });
}

export function buildChromeCdpArgs({ profileDir, width, height, chromeArgs = [] }) {
  return [
    '--headless=new',
    '--disable-gpu',
    '--enable-unsafe-swiftshader', // software WebGL: same result with or without a GPU
    '--disable-extensions',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--disable-dev-shm-usage',
    '--remote-debugging-port=0',
    '--remote-allow-origins=*',
    `--user-data-dir=${profileDir}`,
    `--window-size=${width},${height}`,
    ...chromeArgs,
    'about:blank'
  ];
}

// Wait for the target page to finish loading the file:// URL; re-attach if Chrome swaps renderer sessions.
async function waitTargetLoaded(cdp, targetId, initialSessionId, { timeoutMs = 15_000 } = {}) {
  let sessionId = initialSessionId;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    throwIfCancelled();
    try {
      const r = await cdp.send('Runtime.evaluate', {
        expression: 'location.protocol === "file:" && document.readyState === "complete"',
        returnByValue: true
      }, { sessionId, timeoutMs: 5_000 });
      if (r?.result?.value === true) return sessionId;
    } catch (err) {
      if (/Session with given id not found/i.test(String(err?.message))) {
        const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
        sessionId = attached.sessionId;
        await cdp.send('Page.enable', {}, { sessionId });
        await cdp.send('Runtime.enable', {}, { sessionId });
      }
    }
    await new Promise(r => setTimeout(r, 60));
  }
  throw new NanoError('EXEC_ERROR', '等待 HTML 动效页面加载完成超时');
}

// Launch one headless Chrome process with a disposable profile and an attached CDP client.
async function withChromeBrowser({ width, height, chromeBin, chromeArgs = [], deadline }, run) {
  const chrome = chromeBin || locateTools().chrome;
  if (!chrome) {
    throw new NanoError('TOOL_MISSING', 'html 动效模式需要本机 Chrome / Chromium（可设置 OB_NANO_CHROME 环境变量）', { tool: 'chrome' });
  }
  return withTempDir('html-cdp', async dir => {
    const profileDir = path.join(dir, 'chrome-profile');
    fs.mkdirSync(profileDir, { recursive: true });
    throwIfCancelled();
    const chromeChild = killOnCancel(spawn(chrome, buildChromeCdpArgs({ profileDir, width, height, chromeArgs }), {
      stdio: ['ignore', 'ignore', 'pipe']
    }));
    // Chrome's helper processes share its stderr, so 'close' comes only after the last of them has ended. Until then
    // they can write the profile folder back after it was deleted.
    const chromeGone = new Promise(resolve => {
      chromeChild.once('close', resolve);
      chromeChild.once('error', resolve);
    });

    let cdp = null;
    try {
      const browserWsUrl = await waitForDevToolsWsUrl(chromeChild, profileDir, {
        timeoutMs: Math.min(25_000, Math.max(2_000, deadline - Date.now()))
      });
      cdp = await CdpClient.connect(browserWsUrl);
      const result = await run({ cdp, dir });
      try { await cdp.send('Browser.close', {}, { timeoutMs: 2_000 }); } catch {}
      return result;
    } finally {
      if (cdp) cdp.close();
      if (chromeChild.exitCode == null && chromeChild.signalCode == null) {
        endChild(chromeChild, 'SIGTERM');
      }
      let timer;
      await Promise.race([chromeGone, new Promise(resolve => { timer = setTimeout(resolve, 2000); })]);
      clearTimeout(timer);
      chromeChild.stderr.destroy(); // a helper that is still there must not keep this process alive
    }
  });
}

async function openPreparedTab(cdp, { pageFile, interceptScripts, width, height, transparent, loadTimeoutMs, deadline, wantsHook, wantsTimelines, initScript = null }) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  let sessionId = attached.sessionId;
  await cdp.send('Page.enable', {}, { sessionId });
  await cdp.send('Runtime.enable', {}, { sessionId });
  if (interceptScripts) {
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'file://*', resourceType: 'Script' }] }, { sessionId });
  }
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: WEBGL_WATCH }, { sessionId });
  if (initScript) {
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: initScript }, { sessionId });
  }
  // Size the page before it loads: 3D scenes read innerWidth/innerHeight once, at start-up.
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false
  }, { sessionId });
  if (transparent) {
    await cdp.send('Emulation.setDefaultBackgroundColorOverride', {
      color: { r: 0, g: 0, b: 0, a: 0 }
    }, { sessionId });
  }
  await cdp.send('Page.navigate', { url: pathToFileURL(pageFile).href }, { sessionId });
  sessionId = await waitTargetLoaded(cdp, targetId, sessionId, { timeoutMs: Math.min(loadTimeoutMs, Math.max(2_000, deadline - Date.now())) });
  const opts = { sessionId };

  // Wait briefly for web fonts (never block offline runs for more than 1.5 s).
  await cdp.send('Runtime.evaluate', {
    expression: 'Promise.race([document.fonts ? document.fonts.ready : Promise.resolve(), new Promise(r => setTimeout(r, 1500))])',
    awaitPromise: true,
    returnByValue: true
  }, opts);

  let hookReady = true;
  if (wantsHook || wantsTimelines) {
    const hook = await cdp.send('Runtime.evaluate', {
      expression: `(async () => {
        const ready = () => typeof window.__obSeek === 'function' || typeof window.__seek === 'function'
          || (${!wantsHook} && Object.keys(window.__timelines || {}).length > 0);
        for (let i = 0; i < 30 && !ready(); i++) await new Promise(r => setTimeout(r, 100));
        return ready();
      })()`,
      awaitPromise: true,
      returnByValue: true
    }, opts);
    hookReady = hook?.result?.value === true;
  }
  return { cdp, opts, targetId, sessionId, hookReady };
}

// Open one (or several parallel) HTML tab(s) in a single headless Chrome process and hand them to run({ cdp, opts, pages }).
// htmlFile is loaded in place, so relative images, scripts and ES modules next to it work;
// htmlContent goes through a temp file and has no folder of its own.
async function withHtmlPage({ htmlContent, htmlFile, width, height, transparent, chromeBin, chromeArgs, deadline, loadTimeoutMs = 15_000, tabCount = 1, initScript = null }, run) {
  return withChromeBrowser({ width, height, chromeBin, chromeArgs, deadline }, async ({ cdp, dir }) => {
    let pageFile = htmlFile;
    if (!pageFile) {
      pageFile = path.join(dir, 'motion.html');
      fs.writeFileSync(pageFile, htmlContent, 'utf8');
    }
    const source = htmlWithLinkedScripts(htmlContent ?? fs.readFileSync(pageFile, 'utf8'), htmlFile);
    const pageErrors = new Set();
    cdp.listeners.add(msg => {
      const errorText = pageErrorText(msg);
      if (errorText) {
        if (pageErrors.size < MAX_PAGE_ERRORS) pageErrors.add(errorText);
      } else if (msg.method === 'Fetch.requestPaused') {
        const { requestId, request } = msg.params;
        const file = resolvePageScript(request.url, path.dirname(pageFile));
        const reply = file
          ? cdp.send('Fetch.fulfillRequest', {
            requestId,
            responseCode: 200,
            responseHeaders: [
              { name: 'Content-Type', value: 'text/javascript; charset=utf-8' },
              { name: 'Access-Control-Allow-Origin', value: '*' }
            ],
            body: fs.readFileSync(file).toString('base64')
          }, { sessionId: msg.sessionId })
          : cdp.send('Fetch.continueRequest', { requestId }, { sessionId: msg.sessionId });
        reply.catch(() => {});
      }
    });

    const wantsHook = hasHtmlSeekHook(source);
    const wantsTimelines = hasHtmlTimelines(source);
    const count = Math.max(1, Math.floor(Number(tabCount) || 1));
    const tabOpts = {
      pageFile,
      interceptScripts: Boolean(htmlFile),
      width,
      height,
      transparent,
      loadTimeoutMs,
      deadline,
      wantsHook,
      wantsTimelines,
      initScript
    };
    const pages = await Promise.all(Array.from({ length: count }, () => openPreparedTab(cdp, tabOpts)));
    const primary = pages[0];
    const opts = primary.opts;

    const warnings = [];
    if ((wantsHook || wantsTimelines) && !primary.hookReady) {
      const [pageError] = pageErrors;
      pageErrors.delete(pageError);
      warnings.push(`页面没有成功${wantsHook ? '定义 window.__obSeek' : '在 window.__timelines 注册动画时间线'}，画面可能空白或静止${pageError ? `：${pageError}` : '；请检查脚本路径，本地模块须放在网页所在文件夹内并用 htmlPath 传入'}`);
    }

    const { frozen, ...result } = await run({ cdp, opts, pages, source });
    if (pageErrors.size) warnings.push(`页面脚本报错，画面可能不完整：${[...pageErrors].join('；')}`);
    const gl = await cdp.send('Runtime.evaluate', {
      expression: 'Boolean(window.__obWebgl && window.__obWebgl.failed && !window.__obWebgl.ok)',
      returnByValue: true
    }, opts);
    if (gl?.result?.value === true) {
      warnings.push('页面需要 WebGL，但本机 Chrome 无法提供，3D 画面没有渲染；请更新 Chrome 后重试');
    }
    if (!wantsHook && wantsTimelines) {
      const media = await cdp.send('Runtime.evaluate', {
        expression: "Boolean(document.querySelector('video, audio, [data-composition-src]'))",
        returnByValue: true
      }, opts);
      if (media?.result?.value === true) {
        warnings.push('页面里的 <video>、<audio> 和 data-composition-src 子页面不会随时间线播放；请把视频和声音放进 timeline.json，子页面分别渲染');
      }
    }
    // Any warning above already explains a still picture.
    if (frozen && !warnings.length) {
      warnings.push('整段画面没有变化，动画可能没有生效；请用 window.__obSeek(t)、CSS @keyframes 或注册到 window.__timelines 的 GSAP 时间线驱动画面');
    }
    return { ...result, warnings };
  });
}

// Render multiple self-contained HTML cards/subtitles into PNGs inside a single headless Chrome instance.
export async function captureHtmlBatch(items, {
  width,
  height,
  transparent = true,
  chromeBin = null,
  chromeArgs = [],
  timeoutMs = 120_000,
  onCapture = null
} = {}) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const deadline = Date.now() + timeoutMs;
  const buffers = onCapture ? null : new Array(items.length);
  await withChromeBrowser({ width, height, chromeBin, chromeArgs, deadline }, async ({ cdp }) => {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const opts = { sessionId };
    await cdp.send('Page.enable', {}, opts);
    await cdp.send('Runtime.enable', {}, opts);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false
    }, opts);
    if (transparent) {
      await cdp.send('Emulation.setDefaultBackgroundColorOverride', {
        color: { r: 0, g: 0, b: 0, a: 0 }
      }, opts);
    }
    const { frameTree } = await cdp.send('Page.getFrameTree', {}, opts);
    const frameId = frameTree?.frame?.id;
    need(frameId, '无法获取 Chrome 主 Frame ID');

    for (let i = 0; i < items.length; i++) {
      throwIfCancelled();
      if (Date.now() > deadline) {
        throw new NanoError('EXEC_ERROR', `批量 HTML 截图超时（已完成 ${i}/${items.length} 张）`);
      }
      const item = items[i];
      const html = typeof item === 'string' ? item : item.html;
      await cdp.send('Page.setDocumentContent', { frameId, html }, opts);
      await cdp.send('Runtime.evaluate', {
        expression: `Promise.race([document.fonts ? document.fonts.ready : Promise.resolve(), new Promise(r => setTimeout(r, 1500))])
          .then(() => { if (document.body) void document.body.offsetHeight; })
          .then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))`,
        awaitPromise: true,
        returnByValue: true
      }, opts);
      const shot = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        omitBackground: transparent,
        optimizeForSpeed: true
      }, opts);
      need(shot?.data, `批量截图第 ${i + 1} 张为空`);
      const buf = Buffer.from(shot.data, 'base64');
      if (onCapture) await onCapture(buf, i, item);
      else buffers[i] = buf;
    }
  });
  return buffers || [];
}

async function seekPage({ cdp, opts }, { frame, totalFrames, fps }) {
  const evalRes = await cdp.send('Runtime.evaluate', {
    expression: buildSeekExpression(frame / fps, frame, totalFrames, fps),
    awaitPromise: true,
    returnByValue: true
  }, opts);
  if (evalRes.exceptionDetails) {
    const msg = evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text || '页面脚本错误';
    throw new NanoError('EXEC_ERROR', `HTML 动效第 ${frame} 帧脚本异常：${msg}`);
  }
}

async function capturePagePng(page, { frame, totalFrames, fps, transparent }) {
  const { cdp, opts } = page;
  await seekPage(page, { frame, totalFrames, fps });
  const shot = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    omitBackground: transparent,
    optimizeForSpeed: true
  }, opts);
  need(shot?.data, `第 ${frame} 帧截图为空`);
  return Buffer.from(shot.data, 'base64');
}

// One still of a page that runs scripts, for static html cards. CSS animations are left alone.
export async function captureHtmlStill({
  htmlContent, htmlFile = null, pngPath, width, height, transparent = false,
  params = null, duration = 3, fps = 24,
  chromeBin = null, chromeArgs = [], timeoutMs = 45_000
}) {
  const initScript = buildHtmlParamsScript(params || {}, { width, height, fps, duration, transparent });
  return withHtmlPage({
    htmlContent, htmlFile, width, height, transparent, initScript, chromeBin, chromeArgs, deadline: Date.now() + timeoutMs, loadTimeoutMs: timeoutMs
  }, async ({ cdp, opts }) => {
    const shot = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      omitBackground: transparent,
      optimizeForSpeed: true
    }, opts);
    need(shot?.data, 'Chrome 未生成截图');
    fs.writeFileSync(pngPath, Buffer.from(shot.data, 'base64'));
    return {};
  });
}

// Stills of a page at given seconds. With band (where subtitles will lie, in page pixels) every still shows that
// place and onStill also gets the text boxes on the page.
export async function captureHtmlStills({
  htmlContent, htmlFile = null, times, band = null, onStill, width, height, transparent = false,
  params = null, duration = 3, fps = 24,
  chromeBin = null, chromeArgs = [], timeoutMs = 90_000
}) {
  const setup = buildHtmlParamsScript(params || {}, { width, height, fps, duration, transparent });
  const totalFrames = Math.max(1, Math.round(duration * fps));
  return withHtmlPage({
    htmlContent, htmlFile, width, height, transparent, chromeBin, chromeArgs,
    initScript: band ? `${setup}\n${CANVAS_TEXT_WATCH}` : setup, deadline: Date.now() + timeoutMs
  }, async ({ cdp, opts, pages: [page] }) => {
    const run = expression => cdp.send('Runtime.evaluate', { expression, returnByValue: true }, opts);
    for (const [i, t] of times.entries()) {
      const at = { frame: Math.min(totalFrames - 1, Math.round(t * fps)), totalFrames, fps };
      if (band) await run(CANVAS_TEXT_NEXT);
      await seekPage(page, at);
      let boxes = [];
      if (band) {
        boxes = (await run(READ_TEXT_BOXES))?.result?.value ?? [];
        await run(subtitleGuide(band));
      }
      onStill(await capturePagePng(page, { ...at, transparent }), i, boxes);
    }
    return {};
  });
}

// Render an animated HTML page frame-by-frame via Chrome CDP and encode to outPath (.mov / .webm / .mp4).
export async function renderHtmlMotion({
  htmlContent,
  htmlFile = null,
  outPath,
  width,
  height,
  fps = 24,
  duration = 3,
  transparent = false,
  params = null,
  chromeBin = null,
  chromeArgs = [],
  ffmpegBin = null,
  ext = null,
  timeoutMs = 180_000,
  concurrency = undefined
}) {
  const ffmpeg = ffmpegBin || locateTools().ffmpeg;
  if (!ffmpeg) {
    throw new NanoError('TOOL_MISSING', '缺少 FFmpeg，无法编码 HTML 动效视频', { tool: 'ffmpeg' });
  }

  const totalFrames = Math.max(1, Math.min(1800, Math.round(duration * fps)));
  const deadline = Date.now() + timeoutMs;
  const source = htmlWithLinkedScripts(htmlContent ?? (htmlFile ? fs.readFileSync(htmlFile, 'utf8') : ''), htmlFile);
  const seekable = hasHtmlSeekHook(source) || hasHtmlTimelines(source);
  const tabCount = planHtmlMotionWorkers({
    totalFrames,
    seekable,
    explicit: concurrency ?? process.env.OB_HTML_MOTION_CONCURRENCY
  });
  const initScript = buildHtmlParamsScript(params || {}, { width, height, fps, duration, transparent });

  const { warnings } = await withHtmlPage({
    htmlContent, htmlFile, width, height, transparent, initScript, chromeBin, chromeArgs, deadline, tabCount
  }, async ({ pages }) => {
    const ffArgs = buildHtmlMotionFfmpegArgs({ fps, duration, transparent, ext, outPath });
    const ff = killOnCancel(spawn(ffmpeg, ffArgs, { stdio: ['pipe', 'ignore', 'pipe'] }));
    try {
      let ffStderr = '';
      let ffFailed = null;
      ff.stderr?.on('data', d => { ffStderr += d.toString('utf8'); });
      ff.once('error', err => { ffFailed = err; });
      const ffExit = new Promise((resolve, reject) => {
        ff.once('exit', (code, signal) => {
          if (code === 0) resolve();
          else reject(new NanoError('EXEC_ERROR', `FFmpeg 编码 HTML 动效失败（${code ?? signal}）：${ffStderr.trim().slice(-500)}`));
        });
      });
      ffExit.catch(() => {});
      ff.stdin.on('error', err => {
        if (err.code !== 'EPIPE') ffFailed = err;
      });

      let first = null;
      let frozen = totalFrames > 1;
      const writeFrame = async pngBuf => {
        first ??= pngBuf;
        if (frozen && first !== pngBuf) frozen = pngBuf.equals(first);
        if (!ff.stdin.write(pngBuf)) {
          await once(ff.stdin, 'drain', { signal: cancelSignal() });
        }
      };

      if (pages.length === 1) {
        const page = pages[0];
        for (let f = 0; f < totalFrames; f++) {
          if (ffFailed) throw ffFailed;
          if (Date.now() > deadline) throw new NanoError('EXEC_ERROR', `HTML 动效逐帧渲染超时（已完成 ${f}/${totalFrames} 帧）`);
          const pngBuf = await capturePagePng(page, { frame: f, totalFrames, fps, transparent });
          await writeFrame(pngBuf);
        }
      } else {
        // Bounded out-of-order multi-tab capture with strictly ordered writes into FFmpeg stdin.
        const maxInFlight = pages.length * 2;
        const ready = new Map();
        let nextDispatch = 0;
        let nextWrite = 0;
        let fatal = null;
        let wakeWriter = null;
        const wakeWorkers = [];

        const notifyWriter = () => {
          const fn = wakeWriter;
          wakeWriter = null;
          if (fn) fn();
        };
        const notifyWorkers = () => {
          while (wakeWorkers.length) wakeWorkers.shift()();
        };

        const workerPromises = pages.map(page => (async () => {
          while (!fatal && !ffFailed) {
            while (!fatal && !ffFailed && nextDispatch < totalFrames && nextDispatch - nextWrite >= maxInFlight) {
              await new Promise(resolve => wakeWorkers.push(resolve));
            }
            if (fatal || ffFailed || nextDispatch >= totalFrames) return;
            if (Date.now() > deadline) {
              fatal = new NanoError('EXEC_ERROR', `HTML 动效逐帧渲染超时（已完成 ${nextWrite}/${totalFrames} 帧）`);
              notifyWriter();
              notifyWorkers();
              return;
            }
            const f = nextDispatch++;
            try {
              const pngBuf = await capturePagePng(page, { frame: f, totalFrames, fps, transparent });
              ready.set(f, pngBuf);
              notifyWriter();
            } catch (err) {
              if (!fatal) fatal = err;
              notifyWriter();
              notifyWorkers();
              return;
            }
          }
        })());

        const writerPromise = (async () => {
          while (nextWrite < totalFrames) {
            if (fatal) throw fatal;
            if (ffFailed) throw ffFailed;
            if (!ready.has(nextWrite)) {
              await new Promise(resolve => { wakeWriter = resolve; });
              continue;
            }
            const pngBuf = ready.get(nextWrite);
            ready.delete(nextWrite);
            nextWrite++;
            notifyWorkers();
            await writeFrame(pngBuf);
          }
        })();

        try {
          await writerPromise;
          await Promise.all(workerPromises);
        } catch (err) {
          if (!fatal) fatal = err;
          notifyWorkers();
          await Promise.allSettled(workerPromises);
          throw err;
        }
        if (fatal) throw fatal;
        if (ffFailed) throw ffFailed;
      }

      ff.stdin.end();
      await ffExit;
      return { frozen };
    } finally {
      if (ff.exitCode == null) {
        try { ff.stdin?.destroy(); } catch {}
        endChild(ff, 'SIGTERM');
      }
    }
  });

  return { frames: totalFrames, fps, duration, transparent, width, height, workers: tabCount, warnings };
}
