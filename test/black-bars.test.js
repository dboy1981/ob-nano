// Black-bar (letterbox/pillarbox) detection in ob_inspect + proportional crop-and-refill in ob_fix,
// verified over unit cases, standard MCP stdio, and ob-nano call CLI.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { probeMedia, runFfmpeg } from '../src/ffmpeg.js';
import { parseBlackBars } from '../src/inspect.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');

function connectMcp(t, env = {}) {
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'ignore']
  });
  t.after(() => { child.stdin.end(); child.kill(); });
  const pending = new Map();
  let buf = '';
  let seq = 1;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buf += chunk;
    for (let nl; (nl = buf.indexOf('\n')) >= 0;) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    }
  });
  return (method, params = {}) => new Promise((resolve, reject) => {
    const id = seq++;
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 60_000);
    pending.set(id, msg => { clearTimeout(timer); resolve(msg.result); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

test('parseBlackBars: 识别对称/非对称上下黑边与左右黑边，忽略单边暗部、暗棚四边和微小边界', () => {
  // Asymmetric letterbox (114px top, 258px bottom on 4K 3840x2160) with Windows CRLF lines
  const asym = parseBlackBars(
    '[Parsed_cropdetect_0] crop=3840:1000:0:500\r\n[Parsed_cropdetect_0] crop=3840:1788:0:114\r\n',
    3840, 2160
  );
  assert.deepEqual(asym, {
    kind: 'letterbox',
    crop: [3840, 1788, 0, 114],
    top: 114,
    bottom: 258,
    left: 0,
    right: 0,
    share: 0.172
  });

  // Pillarbox (4:3 inside 16:9 1920x1080)
  const pillar = parseBlackBars('[Parsed_cropdetect_0] crop=1440:1080:240:0\n', 1920, 1080);
  assert.deepEqual(pillar, {
    kind: 'pillarbox',
    crop: [1440, 1080, 240, 0],
    top: 0,
    bottom: 0,
    left: 240,
    right: 240,
    share: 0.25
  });

  // Single-edge dark night sky (top only) or dark ground (bottom only) -> NOT black bars
  assert.equal(parseBlackBars('[cropdetect] crop=1920:880:0:200\n', 1920, 1080), null);
  assert.equal(parseBlackBars('[cropdetect] crop=1920:880:0:0\n', 1920, 1080), null);

  // Dark studio backdrop on all 4 sides (centered product/title) -> NOT letterbox/pillarbox
  assert.equal(parseBlackBars('[cropdetect] crop=1200:700:360:190\n', 1920, 1080), null);

  // Tiny 4px codec rounding border -> ignored
  assert.equal(parseBlackBars('[cropdetect] crop=1920:1072:0:4\n', 1920, 1080), null);

  // All-black or invalid crop -> ignored
  assert.equal(parseBlackBars('[cropdetect] crop=-16:-16:0:0\n', 1920, 1080), null);
  assert.equal(parseBlackBars('', 1920, 1080), null);
});

test('标准 MCP stdio + CLI：检出隐形黑边（上下/左右）并用 ob_fix(cropBars=true) 满屏修复', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 黑边 #1 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const file = name => path.join(dir, name);

  // 1. Asymmetric letterbox clip (320x180, top 24px + bottom 36px black bars)
  const letterbox = file('letterbox 镜头.mp4');
  await runFfmpeg([
    '-nostdin', '-y', '-v', 'error', '-f', 'lavfi',
    '-i', 'testsrc2=size=320x180:rate=24:duration=1.2,drawbox=x=0:y=0:w=iw:h=24:color=black:t=fill,drawbox=x=0:y=ih-36:w=iw:h=36:color=black:t=fill',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', letterbox
  ]);

  // 2. Pillarbox clip (320x180, left 48px + right 48px black bars)
  const pillarbox = file('pillarbox.mp4');
  await runFfmpeg([
    '-nostdin', '-y', '-v', 'error', '-f', 'lavfi',
    '-i', 'testsrc2=size=320x180:rate=24:duration=1.2,drawbox=x=0:y=0:w=48:h=ih:color=black:t=fill,drawbox=x=iw-48:y=0:w=48:h=ih:color=black:t=fill',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', pillarbox
  ]);

  // 3. Clean full-frame clip (no black bars)
  const clean = file('clean.mp4');
  await runFfmpeg([
    '-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=1.2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clean
  ]);

  const request = connectMcp(t, { OB_USER_WIKI_DIR: file('wiki') });
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });

  // Verify updated prompt-craft skill over standard MCP resource read
  const skill = (await request('resources/read', { uri: 'ob-nano://skills/ob-nano-prompt-craft' })).contents[0].text;
  assert.match(skill, /Film Reference to Executable Style/);
  assert.match(skill, /Hero Props & Uniform Views/);
  assert.match(skill, /3-Second Failure Triage/);
  assert.match(skill, /cropBars:\s*true/);

  const call = async (name, args) => {
    const res = await request('tools/call', { name, arguments: args });
    assert.ok(!res.isError, `${name}: ${res.content?.[0]?.text}`);
    return res.structuredContent;
  };

  // Inspect letterbox + clean together via MCP stdio
  const before = await call('ob_inspect', {
    inputs: [
      { id: 'lb', path: letterbox, hasPerson: false },
      { id: 'ok', path: clean, hasPerson: false }
    ]
  });
  const lbItem = before.items.find(x => x.id === 'lb');
  const okItem = before.items.find(x => x.id === 'ok');
  assert.equal(lbItem.verdict, 'review');
  const barIssue = lbItem.issues.find(i => i.code === 'BLACK_BARS');
  assert.ok(barIssue, `应检出 BLACK_BARS，实际：${JSON.stringify(lbItem.issues)}`);
  assert.equal(barIssue.bars.kind, 'letterbox');
  assert.equal(barIssue.bars.top, 24);
  assert.equal(barIssue.bars.bottom, 36);
  assert.deepEqual(lbItem.suggestedFix, { op: 'crop_bars', cropBars: true });
  assert.equal(okItem.verdict, 'ok');
  assert.ok(!okItem.issues.some(i => i.code === 'BLACK_BARS'));

  // Fix letterbox via MCP stdio ob_fix({ cropBars: true })
  const fixedLb = file('letterbox fixed.mp4');
  const fixRes = await call('ob_fix', { src: letterbox, out: fixedLb, cropBars: true, hwAccel: 'cpu' });
  assert.equal(fixRes.verified, true);
  assert.ok(fixRes.appliedOps.some(op => op.startsWith('crop_bars(letterbox,')), JSON.stringify(fixRes.appliedOps));
  const fixedInfo = await probeMedia(fixedLb);
  assert.equal(fixedInfo.video.width, 320);
  assert.equal(fixedInfo.video.height, 180);

  // Re-inspect fixed clip -> verdict ok, zero BLACK_BARS
  const afterLb = await call('ob_inspect', { inputs: [{ id: 'lb_fixed', path: fixedLb, hasPerson: false }] });
  assert.equal(afterLb.items[0].verdict, 'ok', JSON.stringify(afterLb.items[0].issues));
  assert.ok(!afterLb.items[0].issues.some(i => i.code === 'BLACK_BARS'));

  // Clean clip with cropBars: true -> harmless no-op
  const fixedClean = file('clean fixed.mp4');
  const noopRes = await call('ob_fix', { src: clean, out: fixedClean, cropBars: true, hwAccel: 'cpu' });
  assert.deepEqual(noopRes.appliedOps, ['copy_reencode']);

  // CLI parity (`ob-nano call`): detect & fix pillarbox
  const cliInspect = JSON.parse(execFileSync(
    process.execPath,
    ['--no-warnings', BIN, 'call', 'ob_inspect', '-', '--json'],
    { cwd: ROOT, encoding: 'utf8', input: JSON.stringify({ inputs: [{ id: 'pb', path: pillarbox, hasPerson: false }] }) }
  ));
  assert.equal(cliInspect.items[0].issues.find(i => i.code === 'BLACK_BARS')?.bars.kind, 'pillarbox');

  const fixedPb = file('pillarbox fixed.mp4');
  const cliFix = JSON.parse(execFileSync(
    process.execPath,
    ['--no-warnings', BIN, 'call', 'ob_fix', '-', '--json'],
    { cwd: ROOT, encoding: 'utf8', input: JSON.stringify({ src: pillarbox, out: fixedPb, cropBars: true, hwAccel: 'cpu' }) }
  ));
  assert.ok(cliFix.appliedOps.some(op => op.startsWith('crop_bars(pillarbox,')), JSON.stringify(cliFix.appliedOps));
  const afterPb = await call('ob_inspect', { inputs: [{ id: 'pb_fixed', path: fixedPb, hasPerson: false }] });
  assert.equal(afterPb.items[0].verdict, 'ok', JSON.stringify(afterPb.items[0].issues));
});
