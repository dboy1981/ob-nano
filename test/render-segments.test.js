import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { probeMedia, runFfmpeg, runFfprobe } from '../src/ffmpeg.js';
import { planRenderWindows, planSegmentConcurrency, renderTimeline, runAdaptiveSegmentQueue } from '../src/render.js';

async function makeClip(file, { duration, freq, pattern = 'testsrc2' }) {
  await runFfmpeg([
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `${pattern}=size=320x568:rate=24:duration=${duration}`,
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${duration}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
    file
  ]);
}

async function videoPackets(file) {
  const { stdout } = await runFfprobe([
    '-v', 'error', '-select_streams', 'v:0', '-count_packets',
    '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file
  ]);
  return Number(stdout.toString().trim());
}

function withEnv(t, vars) {
  const prev = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
  Object.assign(process.env, vars);
  t.after(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

test('planRenderWindows：切点优先落在镜头边界、绝不切进叠化、总帧数守恒', () => {
  const clips = [
    { timelineStart: 0, clipDuration: 4, dissolveDur: 0 },
    { timelineStart: 4, clipDuration: 5, dissolveDur: 0 },
    { timelineStart: 8.5, clipDuration: 6, dissolveDur: 0.5 },   // dissolve overlap 8.5–9.0
    { timelineStart: 14.5, clipDuration: 30, dissolveDur: 0 }    // long clip must be split inside
  ];
  const total = 44.5;
  const fps = 24;
  const wins = planRenderWindows(clips, total, fps, { targetSec: 5 });
  assert.equal(wins[0].start, 0);
  assert.equal(wins.at(-1).end, total);
  assert.equal(wins.reduce((n, w) => n + w.frames, 0), Math.round(total * fps));
  for (let i = 1; i < wins.length; i++) {
    assert.equal(wins[i].start, wins[i - 1].end);
    assert.ok(!(wins[i].start > 8.5 && wins[i].start < 9.0), `boundary ${wins[i].start} splits a dissolve`);
  }
  assert.ok(wins.some(w => w.start === 4), 'should prefer the clip boundary at 4s');
  assert.ok(wins.every(w => w.end - w.start <= 7.5 + 1e-6), 'windows stay within 1.5x target');
});

test('ob_render 分段可续接：小预算多次调用续渲、帧数精确、改片只重渲受影响分段、预览 540p', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano segments '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  withEnv(t, { OB_RENDER_SEGMENT_SEC: '1', OB_RENDER_BUDGET_SEC: '0' });

  const a = path.join(dir, 'a.mp4');
  const b = path.join(dir, 'b.mp4');
  const c = path.join(dir, 'c.mp4');
  await makeClip(a, { duration: 2.0, freq: 330 });
  await makeClip(b, { duration: 2.0, freq: 440, pattern: 'smptebars' });
  await makeClip(c, { duration: 2.0, freq: 550 });

  const out = path.join(dir, 'final cut.mp4');
  const timeline = {
    output: { path: out, aspect: '9:16', resolution: '720p', fps: 24, hwAccel: 'none' },
    audio: { loudnorm: -16 },
    subtitles: { mode: 'burn_in', vadAlign: false },
    clips: [
      { id: 's1', src: a, trim: [0, 1.5], dialogue: '第一句台词。' },
      { id: 's2', src: b, trim: [0, 1.5] },
      { id: 's3', src: c, trim: [0, 1.5], transitionIn: { type: 'dissolve', duration: 0.5 }, dialogue: '第三句。' }
    ]
  };
  const expectedTotal = 1.5 + 1.5 + 1.5 - 0.5;

  // Budget 0 forces one segment per call; every call must make progress and report it.
  const first = await renderTimeline({ timeline });
  assert.equal(first.done, false);
  assert.equal(first.pending, true);
  assert.equal(first.progress.renderedThisCall, 1);
  assert.ok(first.progress.segmentsTotal >= 3);
  assert.ok(!fs.existsSync(out), 'output must not appear before all segments are done');

  let res = first;
  for (let i = 0; i < 30 && !res.done; i++) res = await renderTimeline({ timeline });
  assert.equal(res.done, true);
  assert.equal(res.ok, true);
  assert.equal(res.verified, true);
  assert.equal(res.segments.total, first.progress.segmentsTotal);

  const probe = await probeMedia(out);
  assert.ok(Math.abs(probe.duration - expectedTotal) < 0.12, `duration ${probe.duration}`);
  assert.equal(await videoPackets(out), Math.round(expectedTotal * 24));
  assert.ok(Math.abs(probe.video.duration - probe.audio.duration) < 0.1, 'audio and video stay in sync');
  assert.equal(probe.video.width, 720);

  const renderDirs = fs.readdirSync(path.join(dir, '.ob-cache', 'render'));
  assert.equal(renderDirs.length, 1);
  const segDir = path.join(dir, '.ob-cache', 'render', renderDirs[0]);
  const segCount = () => fs.readdirSync(segDir).filter(f => f.startsWith('v-')).length;
  assert.equal(segCount(), res.segments.total);

  // Editing only the last clip must reuse the untouched leading segments.
  process.env.OB_RENDER_BUDGET_SEC = '600';
  timeline.clips[2].trim = [0.2, 1.7];
  const edited = await renderTimeline({ timeline });
  assert.equal(edited.done, true);
  assert.ok(edited.segments.reused >= 1, 'unchanged segments are reused');
  assert.ok(edited.segments.renderedThisCall < edited.segments.total);
  assert.equal(segCount(), edited.segments.total, 'stale segments are pruned');

  // Same arguments again: nothing to re-encode.
  const again = await renderTimeline({ timeline });
  assert.equal(again.segments.renderedThisCall, 0);

  const preview = await renderTimeline({ timeline, preview: true });
  assert.equal(preview.done, true);
  assert.equal(preview.preview, true);
  assert.ok(preview.outputPath.endsWith('final cut.preview.mp4'));
  assert.equal(preview.res, '540x960');
  assert.ok(fs.existsSync(out), 'preview never touches the final output');
});

test('planSegmentConcurrency：按编码器、CPU 核数、时间预算与显式环境变量决定并发度', () => {
  assert.equal(planSegmentConcurrency({ encoder: 'libx264', pendingCount: 1, cpus: 16, explicit: '' }), 1);
  assert.equal(planSegmentConcurrency({ encoder: 'libx264', pendingCount: 6, budgetMs: 0, cpus: 16, explicit: '' }), 1);
  assert.equal(planSegmentConcurrency({ encoder: 'libx264', pendingCount: 6, budgetMs: 5_000, cpus: 16, explicit: '' }), 1);
  assert.equal(planSegmentConcurrency({ encoder: 'libx264', pendingCount: 6, budgetMs: 80_000, cpus: 8, explicit: '' }), 4);
  assert.equal(planSegmentConcurrency({ encoder: 'libx264', pendingCount: 2, budgetMs: 80_000, cpus: 8, explicit: '' }), 2);
  assert.equal(planSegmentConcurrency({ encoder: 'h264_videotoolbox', pendingCount: 6, budgetMs: 80_000, cpus: 10, explicit: '' }), 3);
  assert.equal(planSegmentConcurrency({ encoder: 'h264_nvenc', pendingCount: 6, budgetMs: 80_000, cpus: 10, explicit: '' }), 2);
  assert.equal(planSegmentConcurrency({ encoder: 'libx264', pendingCount: 6, budgetMs: 80_000, cpus: 16, explicit: '6' }), 6);
  assert.equal(planSegmentConcurrency({ encoder: 'libx264', pendingCount: 6, budgetMs: 80_000, cpus: 16, explicit: '1' }), 1);
});

test('runAdaptiveSegmentQueue：并发调度、硬编会话满自适应降并发重试、单路失败回退与取消传播', async () => {
  // 1) Normal parallel execution
  const done = [];
  const r1 = await runAdaptiveSegmentQueue({
    indices: [0, 1, 2, 3],
    concurrency: 3,
    isHardware: false,
    encodeOne: async i => {
      await new Promise(r => setTimeout(r, 15));
      done.push(i);
    }
  });
  assert.equal(r1.rendered, 4);
  assert.equal(r1.budgetHit, false);
  assert.equal(r1.fallbackToCpu, false);
  assert.equal(r1.maxConcurrencyUsed, 3);
  assert.deepEqual(done.sort(), [0, 1, 2, 3]);

  // 2) Hardware session concurrency limit: fails when >1 concurrent, succeeds after adaptive backoff to 1
  const ok = new Set();
  const r2 = await runAdaptiveSegmentQueue({
    indices: [0, 1, 2],
    concurrency: 3,
    isHardware: true,
    retryDelayMs: 5,
    encodeOne: async (i, { concurrentAtLaunch }) => {
      await new Promise(r => setTimeout(r, 10));
      if (concurrentAtLaunch > 1) throw new Error('session limit reached');
      ok.add(i);
    }
  });
  assert.equal(r2.fallbackToCpu, false);
  assert.equal(r2.finalLimit, 1);
  assert.equal(r2.rendered, 3);
  assert.deepEqual([...ok].sort(), [0, 1, 2]);

  // 3) Persistent hardware failure even at concurrency 1 -> triggers CPU fallback
  const r3 = await runAdaptiveSegmentQueue({
    indices: [0, 1],
    concurrency: 2,
    isHardware: true,
    retryDelayMs: 5,
    encodeOne: async () => { throw new Error('broken hw encoder'); }
  });
  assert.equal(r3.fallbackToCpu, true);

  // 4) Cancellation propagates immediately without falling back to CPU
  const cancelErr = Object.assign(new Error('cancelled'), { code: 'CANCELLED' });
  await assert.rejects(() => runAdaptiveSegmentQueue({
    indices: [0, 1],
    concurrency: 2,
    isHardware: true,
    encodeOne: async () => { throw cancelErr; }
  }), /cancelled/);

  // 5) Tight budget pauses after first segment
  let clock = 1000;
  const r5 = await runAdaptiveSegmentQueue({
    indices: [0, 1, 2],
    concurrency: 1,
    isHardware: false,
    budgetMs: 100,
    startedAt: 1000,
    now: () => clock,
    encodeOne: async () => { clock += 90; }
  });
  assert.equal(r5.rendered, 1);
  assert.equal(r5.budgetHit, true);
});
