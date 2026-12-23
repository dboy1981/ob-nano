// Zero-dependency Chrome DevTools Protocol (CDP) frame-by-frame HTML motion renderer.
// Drives local Chrome/Chromium via Node 22+ native WebSocket and streams PNG frames directly
// into FFmpeg (image2pipe) to produce ProRes 4444 (.mov), VP9 alpha (.webm), or MP4 (.mp4).
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { locateTools } from './ffmpeg.js';
import { NanoError, need, withTempDir } from './security.js';

// Detect whether an HTML document defines an explicit seek hook (window.__obSeek or window.__seek).
export function hasHtmlSeekHook(htmlContent) {
  if (typeof htmlContent !== 'string') return false;
  return /\b(?:window\.)?__(?:obSeek|seek)\b/.test(htmlContent);
}

// Resolve whether html mode should capture frame-by-frame motion instead of a static card.
export function shouldAnimateHtml(htmlContent, explicitAnimate) {
  if (explicitAnimate === true) return true;
  if (explicitAnimate === false) return false;
  return hasHtmlSeekHook(htmlContent);
}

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
        '-pix_fmt', 'yuva420p',
        '-b:v', '0',
        '-crf', '24',
        '-auto-alt-ref', '0',
        '-deadline', 'good',
        '-cpu-used', '4',
        outPath
      ];
    }
    return [
      ...base,
      '-c:v', 'prores_ks',
      '-profile:v', '4444',
      '-pix_fmt', 'yuva444p10le',
      outPath
    ];
  }
  return [
    ...base,
    '-f', 'lavfi', '-t', Number(duration).toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo',
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-preset', 'veryfast',
    '-crf', '18',
    '-c:a', 'aac',
    '-ar', '48000',
    '-ac', '2',
    '-shortest',
    '-movflags', '+faststart',
    outPath
  ];
}

// Build the JS expression evaluated inside the page for frame f at time t (seconds).
export function buildSeekExpression(timeSec, frame, totalFrames, fps) {
  const t = Number(timeSec.toFixed(6));
  return `(async () => {
    const t = ${t}, f = ${frame}, total = ${totalFrames}, fps = ${fps};
    const fn = typeof window.__obSeek === 'function' ? window.__obSeek
      : (typeof window.__seek === 'function' ? window.__seek : null);
    if (fn) {
      await fn(t, f, total, fps);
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

function buildChromeCdpArgs({ profileDir, width, height }) {
  return [
    '--headless=new',
    '--disable-gpu',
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
    'about:blank'
  ];
}

// Wait for the target page to finish loading the file:// URL; re-attach if Chrome swaps renderer sessions.
async function waitTargetLoaded(cdp, targetId, initialSessionId, { timeoutMs = 15_000 } = {}) {
  let sessionId = initialSessionId;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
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

// Render an animated HTML page frame-by-frame via Chrome CDP and encode to outPath (.mov / .webm / .mp4).
export async function renderHtmlMotion({
  htmlContent,
  outPath,
  width,
  height,
  fps = 24,
  duration = 3,
  transparent = false,
  chromeBin = null,
  ffmpegBin = null,
  ext = null,
  timeoutMs = 180_000
}) {
  const tools = locateTools();
  const chrome = chromeBin || tools.chrome;
  if (!chrome) {
    throw new NanoError('TOOL_MISSING', 'html 动效模式需要本机 Chrome / Chromium（可设置 OB_NANO_CHROME 环境变量）', { tool: 'chrome' });
  }
  const ffmpeg = ffmpegBin || tools.ffmpeg;
  if (!ffmpeg) {
    throw new NanoError('TOOL_MISSING', '缺少 FFmpeg，无法编码 HTML 动效视频', { tool: 'ffmpeg' });
  }

  const totalFrames = Math.max(1, Math.min(1800, Math.round(duration * fps)));
  const deadline = Date.now() + timeoutMs;

  await withTempDir('html-cdp', async dir => {
    const htmlFile = path.join(dir, 'motion.html');
    const profileDir = path.join(dir, 'chrome-profile');
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(htmlFile, htmlContent, 'utf8');

    const pageUrl = pathToFileURL(htmlFile).href;
    const chromeChild = spawn(chrome, buildChromeCdpArgs({ profileDir, width, height }), {
      stdio: ['ignore', 'ignore', 'pipe']
    });

    let cdp = null;
    let ff = null;
    try {
      const browserWsUrl = await waitForDevToolsWsUrl(chromeChild, profileDir, { timeoutMs: Math.min(25_000, deadline - Date.now()) });
      cdp = await CdpClient.connect(browserWsUrl);

      const { targetId } = await cdp.send('Target.createTarget', { url: pageUrl });
      const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      let sessionId = attached.sessionId;
      await cdp.send('Page.enable', {}, { sessionId });
      await cdp.send('Runtime.enable', {}, { sessionId });

      sessionId = await waitTargetLoaded(cdp, targetId, sessionId, { timeoutMs: Math.min(15_000, deadline - Date.now()) });
      const opts = { sessionId };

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

      // Wait briefly for web fonts (never block offline runs for more than 1.5 s).
      await cdp.send('Runtime.evaluate', {
        expression: 'Promise.race([document.fonts ? document.fonts.ready : Promise.resolve(), new Promise(r => setTimeout(r, 1500))])',
        awaitPromise: true,
        returnByValue: true
      }, opts);

      const ffArgs = buildHtmlMotionFfmpegArgs({ fps, duration, transparent, ext, outPath });
      ff = spawn(ffmpeg, ffArgs, { stdio: ['pipe', 'ignore', 'pipe'] });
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

      for (let f = 0; f < totalFrames; f++) {
        if (ffFailed) throw ffFailed;
        if (Date.now() > deadline) throw new NanoError('EXEC_ERROR', `HTML 动效逐帧渲染超时（已完成 ${f}/${totalFrames} 帧）`);
        const timeSec = f / fps;
        const evalRes = await cdp.send('Runtime.evaluate', {
          expression: buildSeekExpression(timeSec, f, totalFrames, fps),
          awaitPromise: true,
          returnByValue: true
        }, opts);
        if (evalRes.exceptionDetails) {
          const msg = evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text || '页面脚本错误';
          throw new NanoError('EXEC_ERROR', `HTML 动效第 ${f} 帧脚本异常：${msg}`);
        }
        const shot = await cdp.send('Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
          omitBackground: transparent
        }, opts);
        need(shot?.data, `第 ${f} 帧截图为空`);
        const pngBuf = Buffer.from(shot.data, 'base64');
        if (!ff.stdin.write(pngBuf)) {
          await once(ff.stdin, 'drain');
        }
      }

      ff.stdin.end();
      await ffExit;
      try { await cdp.send('Browser.close', {}, { timeoutMs: 2_000 }); } catch {}
    } finally {
      if (cdp) cdp.close();
      if (ff && ff.exitCode == null) {
        try { ff.stdin?.destroy(); } catch {}
        try { ff.kill(); } catch {}
      }
      if (chromeChild.exitCode == null) {
        try { chromeChild.kill(); } catch {}
        await new Promise(resolve => {
          const t = setTimeout(resolve, 2000);
          chromeChild.once('exit', () => { clearTimeout(t); resolve(); });
        });
      }
    }
  });

  return { frames: totalFrames, fps, duration, transparent, width, height };
}
