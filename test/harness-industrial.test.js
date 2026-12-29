// Industrial Media Harness regression tests (P0/P1/P2):
// rational-time, markers, platformSafeZone, SSIM fidelity gate, budget loopGuard,
// distributed windowRange + OB_CACHE_DIR, preview proxy, bidirectional NLE import (OTIO/Jianying), and blind summarize.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { summarizeBlindReviews } from '../eval/agent/blind.js';
import { deliveryChecks } from '../src/delivery.js';
import { runFfmpeg } from '../src/ffmpeg.js';
import { exportNle } from '../src/nle-export.js';
import { importJianyingDraft, importOtio } from '../src/nle-import.js';
import { formatTimecode, framesToSeconds, fromOtioRationalTime, normalizeRate, rationalRange, secondsToFrames, toOtioRationalTime } from '../src/rational-time.js';
import { parseWindowRange } from '../src/render-plan.js';
import { reviewSafeZone } from '../src/visual-review.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');

function rpc(dir, name, args, { envExtra = {}, failed = false } = {}) {
  const env = {
    ...process.env,
    OB_ROOTS: dir,
    OB_USER_WIKI_DIR: path.join(dir, '.wiki-test'),
    OB_AUTO_LOG: '0',
    OB_AUTO_BUDGET: '0',
    ...envExtra
  };
  const req = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } };
  const run = spawnSync(process.execPath, ['--no-warnings', BIN, 'mcp'], {
    cwd: dir,
    env,
    input: JSON.stringify(req) + '\n',
    encoding: 'utf8',
    timeout: 180_000
  });
  const line = run.stdout.trim().split(/\r?\n/).at(-1);
  const { result } = JSON.parse(line);
  assert.equal(Boolean(result.isError), failed, result.content[0].text.slice(0, 800));
  return JSON.parse(result.content[0].text);
}

test('P0 rational-time & safe-zone & delivery SSIM: 纯函数帧基零漂移、平台安全区与画质门禁', () => {
  assert.deepEqual(normalizeRate(23.976), { num: 24000, den: 1001 });
  assert.deepEqual(normalizeRate('30000/1001'), { num: 30000, den: 1001 });
  const range = rationalRange(1.0, 2.5, 24);
  assert.equal(range.frames, 36);
  assert.equal(formatTimecode(36, 24), '00:00:01:12');
  const rt = toOtioRationalTime(48, 24);
  assert.equal(fromOtioRationalTime(rt), 2);
  assert.equal(secondsToFrames(framesToSeconds(1000, 23.976), 23.976), 1000);

  const safeHits = reviewSafeZone(
    [{ index: 0, text: '右下按钮区标题', start: 0, end: 2, x: 0.90, y: 0.60 }, { index: 1, text: '安全区居中', start: 0, end: 2, x: 0.5, y: 0.45 }],
    'douyin',
    { subtitleY: 0.90 }
  );
  assert.equal(safeHits.length, 2);
  assert.equal(safeHits[0].zone, 'right_actions');
  assert.equal(safeHits[1].target, 'subtitles');
  assert.ok(safeHits[1].recommendedY <= 0.76);

  const lowSsim = deliveryChecks(
    { width: 540, height: 960, fps: 24, duration: 2, minSsim: 0.92 },
    { video: { width: 540, height: 960, fps: 24 }, duration: 2, sizeBytes: 10000 },
    { ssim: 0.85 }
  );
  assert.equal(lowSsim.delivery.result, 'fail');
  assert.deepEqual(lowSsim.delivery.failed, ['ssim']);

  assert.deepEqual(parseWindowRange([0, 2], 4), [0, 2]);
  assert.throws(() => parseWindowRange([0, 4], 4), /超出窗口范围/);
});

test('P0 标准 MCP stdio: 平台安全区预检、未解决标记提醒、预算 loopGuard 与压缩 SSIM/交付清单', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-p0-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const src = path.join(dir, 'clip.mp4');
  await runFfmpeg([
    '-nostdin', '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=24:duration=2.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src
  ]);

  const tlPath = path.join(dir, 'timeline.json');
  fs.writeFileSync(tlPath, JSON.stringify({
    output: { path: 'final.mp4', aspect: '9:16', resolution: '540p', platformSafeZone: 'douyin', visualReview: true, maxMB: 0.14 },
    subtitles: { mode: 'burn_in', y: 0.92 },
    markers: [{ at: 0.5, severity: 'warn', note: '检查构图', resolved: false }],
    clips: [{ id: 's1', src: 'clip.mp4', dialogue: '安全区字幕测试' }]
  }));

  const dry = rpc(dir, 'ob_render', { timelinePath: 'timeline.json', dryRun: true });
  assert.ok(dry.renderPlan && dry.renderPlan.windowCount >= 1);
  assert.ok(dry.warnings.some(w => w.includes('未解决标记')));
  assert.ok(dry.warnings.some(w => w.includes('douyin 平台遮挡区')));
  assert.ok(dry.suggestedOps.some(op => op.op === 'settings' && op.subtitles?.y <= 0.76));
  assert.ok(dry.visualIssues.some(i => i.code === 'SAFE_ZONE_OVERLAP'));

  // Apply suggestedOps + finish render -> compressed triggers SSIM fidelity + delivery manifest
  rpc(dir, 'ob_render', { timelinePath: 'timeline.json', ops: dry.suggestedOps });
  const done = rpc(dir, 'ob_render', { timelinePath: 'timeline.json', finish: true });
  assert.equal(done.done, true);
  assert.equal(done.compressed, true);
  assert.ok(done.fidelity && typeof done.fidelity.ssim === 'number' && done.fidelity.ssim > 0.5);
  assert.ok(done.manifest && done.manifest.outputDigest && done.manifest.timelineRev);
  assert.equal(done.manifest.unresolvedMarkers, 1);

  // Budget loopGuard triggers after 2 identical failed calls
  const budgetPath = path.join(dir, '.ob-budget.json');
  fs.writeFileSync(budgetPath, JSON.stringify({ run: 'loop-test', maxCalls: 20, maxToolBytes: 999999 }));
  const bad1 = rpc(dir, 'ob_inspect', { path: 'missing.mp4', budgetPath }, { failed: true });
  assert.equal(bad1.error.details?.loopGuard, undefined);
  const bad2 = rpc(dir, 'ob_inspect', { path: 'missing.mp4', budgetPath }, { failed: true });
  assert.equal(bad2.error.details?.loopGuard?.action, 'change_strategy');
  assert.equal(bad2.error.details?.loopGuard?.repeatedFailures, 2);
  const usage = rpc(dir, 'ob_compile', { budgetPath });
  assert.equal(usage.repeatedFailures, 1);
});

test('P1 标准 MCP stdio: 分布式 windowRange 跨目录共享 OB_CACHE_DIR 并行渲染拼装与 preview proxy', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-p1-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const workerA = path.join(root, 'worker-a');
  const workerB = path.join(root, 'worker-b');
  const sharedCache = path.join(root, 'shared-cache');
  fs.mkdirSync(workerA, { recursive: true });
  fs.mkdirSync(workerB, { recursive: true });
  fs.mkdirSync(sharedCache, { recursive: true });

  const clipA = path.join(workerA, 'long.mp4');
  await runFfmpeg([
    '-nostdin', '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=24:duration=4',
    '-f', 'lavfi', '-i', 'sine=frequency=330:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clipA
  ]);
  const tl = {
    output: { path: 'out.mp4', aspect: '9:16', resolution: '540p', hwAccel: 'cpu', proxy: true },
    clips: [{ id: 'c1', src: 'long.mp4', trim: [0, 2] }, { id: 'c2', src: 'long.mp4', trim: [2, 4] }]
  };
  fs.writeFileSync(path.join(workerA, 'timeline.json'), JSON.stringify(tl));
  fs.cpSync(workerA, workerB, { recursive: true });

  const envShared = { OB_ROOTS: root, OB_CACHE_DIR: sharedCache, OB_RENDER_SEGMENT_SEC: '2' };
  const dry = rpc(workerA, 'ob_render', { timelinePath: 'timeline.json', dryRun: true }, { envExtra: envShared });
  assert.equal(dry.renderPlan.windowCount, 2);

  // Worker A renders window [0,0], Worker B renders window [1,1] into shared OB_CACHE_DIR
  const chunk0 = rpc(workerA, 'ob_render', { timelinePath: 'timeline.json', windowRange: [0, 0] }, { envExtra: envShared });
  assert.equal(chunk0.phase, 'window_chunk');
  assert.equal(chunk0.progress.renderedThisCall, 1);

  const chunk1 = rpc(workerB, 'ob_render', { timelinePath: 'timeline.json', windowRange: [1, 1] }, { envExtra: envShared });
  assert.equal(chunk1.phase, 'window_chunk');
  assert.equal(chunk1.progress.segmentsDone, 2);

  // Final stitch on Worker A reuses 100% of segments (renderedThisCall === 0)
  const stitched = rpc(workerA, 'ob_render', { timelinePath: 'timeline.json', finish: true }, { envExtra: envShared });
  assert.equal(stitched.done, true);
  assert.equal(stitched.segments.total, 2);
  assert.equal(stitched.segments.renderedThisCall, 0);
  assert.equal(stitched.segments.reused, 2);

  // Preview with proxy:true creates cached proxy without touching original
  const prev = rpc(workerA, 'ob_render', { timelinePath: 'timeline.json', preview: true, finish: true }, { envExtra: envShared });
  assert.equal(prev.done, true);
  assert.ok(fs.existsSync(path.join(sharedCache, 'proxies')) && fs.readdirSync(path.join(sharedCache, 'proxies')).length >= 1);
});

test('P2 双向 NLE 往返（OTIO + 剪映草稿）与盲评汇总 summarizeBlindReviews', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-p2-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const clipA = path.join(dir, 'a.mp4');
  const clipB = path.join(dir, 'b.mp4');
  const bgm = path.join(dir, 'bgm.wav');
  await Promise.all([
    runFfmpeg(['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=360x640:r=24:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clipA]),
    runFfmpeg(['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=360x640:r=24:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clipB]),
    runFfmpeg(['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=f=220:d=4', bgm])
  ]);

  // 1) OTIO export with markers + transition + BGM -> from_nle import via standard MCP stdio
  const otioPath = exportNle({
    format: 'otio',
    baseOutputPath: path.join(dir, 'cut.mp4'),
    clips: [
      { id: 'c1', absSrc: clipA, trimStart: 0.25, clipDuration: 1.5, timelineStart: 0 },
      { id: 'c2', absSrc: clipB, trimStart: 0, clipDuration: 1.5, timelineStart: 1.0, transitionIn: { type: 'dissolve', duration: 0.5 }, dissolveDur: 0.5 }
    ],
    width: 540,
    height: 960,
    fps: 24,
    totalDuration: 2.5,
    bgm: { absSrc: bgm, volume: 0.2 },
    markers: [{ at: 1.2, severity: 'warn', note: '转场复看' }]
  });
  const imported = rpc(dir, 'ob_render', { timelinePath: 'imported.json', ops: [{ op: 'from_nle', nlePath: path.basename(otioPath) }] });
  assert.equal(imported.fromNle.format, 'otio');
  assert.equal(imported.fromNle.clips, 2);
  assert.equal(imported.fromNle.markers, 1);
  const tl = JSON.parse(fs.readFileSync(path.join(dir, 'imported.json'), 'utf8'));
  assert.equal(tl.clips[0].src, 'a.mp4');
  assert.deepEqual(tl.clips[0].trim, [0.25, 1.75]);
  assert.equal(tl.clips[1].transitionIn.type, 'dissolve');
  assert.equal(tl.markers[0].note, '转场复看');

  // 2) Jianying draft export -> pure importJianyingDraft round-trip
  const jyDir = exportNle({
    format: 'jianying',
    baseOutputPath: path.join(dir, 'jy.mp4'),
    clips: [{ id: 'c1', absSrc: clipA, trimStart: 0, clipDuration: 1.5, timelineStart: 0, width: 360, height: 640, sourceDuration: 2, hasAudio: false, speed: 1, overlays: [] }],
    width: 1080,
    height: 1920,
    fps: 24,
    totalDuration: 1.5,
    texts: [{ text: '开场标题', start: 0, end: 1.2 }]
  });
  const jyImported = importJianyingDraft(JSON.parse(fs.readFileSync(path.join(jyDir, 'draft_info.json'), 'utf8')), { baseDir: dir, draftDir: jyDir });
  assert.equal(jyImported.format, 'jianying');
  assert.equal(jyImported.timeline.clips[0].src, 'a.mp4');
  assert.equal(jyImported.timeline.texts[0].text, '开场标题');

  // 3) OTIO pure check
  const otioPure = importOtio(JSON.parse(fs.readFileSync(otioPath, 'utf8')), { baseDir: dir });
  assert.equal(otioPure.timeline.audio.bgm.src, 'bgm.wav');

  // 4) Blind review summarize
  const pairDir = path.join(dir, 'pair1');
  fs.mkdirSync(path.join(pairDir, 'review'), { recursive: true });
  fs.writeFileSync(path.join(pairDir, 'key.json'), JSON.stringify({ A: 2, B: 1 }));
  fs.writeFileSync(path.join(pairDir, 'review', 'review.md'), [
    '# 口播盲评',
    '| 观察项 | 选择 | 时间点与理由 |',
    '|---|---|---|',
    '| 前三秒能看出问题吗？ | A | 0:02 清晰 |',
    '| 第一眼能找到主体吗？ | 持平 | 差不多 |',
    '| 结尾还记得哪个画面？ | A | 结尾呼应 |'
  ].join('\n'));
  const summary = summarizeBlindReviews([pairDir]);
  assert.equal(summary.verdict, 'candidate_ahead');
  assert.deepEqual(summary.overall, { candidateWins: 2, baseWins: 0, ties: 1 });
});
