import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import {
  CdpClient,
  buildHtmlMotionFfmpegArgs,
  buildSeekExpression,
  hasHtmlSeekHook,
  shouldAnimateHtml
} from '../src/html-motion.js';
import { locateTools, probeMedia, runFfmpeg } from '../src/ffmpeg.js';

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

  const movArgs = buildHtmlMotionFfmpegArgs({ fps: 24, duration: 2, transparent: true, outPath: 'a.mov' });
  assert.ok(movArgs.includes('prores_ks') && movArgs.includes('yuva444p10le'));

  const webmArgs = buildHtmlMotionFfmpegArgs({ fps: 30, duration: 2, transparent: true, outPath: 'a.webm' });
  assert.ok(webmArgs.includes('libvpx-vp9') && webmArgs.includes('yuva420p') && webmArgs.includes('-auto-alt-ref'));

  const mp4Args = buildHtmlMotionFfmpegArgs({ fps: 24, duration: 2, transparent: false, outPath: 'a.mp4' });
  assert.ok(mp4Args.includes('libx264') && mp4Args.includes('anullsrc=r=48000:cl=stereo'));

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
