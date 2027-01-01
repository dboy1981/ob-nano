import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { probeMedia, runFfmpeg } from '../src/ffmpeg.js';
import { rippleLayers } from '../src/ripple.js';
import { isTimeRef, remapTimeRef, resolveTimelineAnchors } from '../src/timeline-anchors.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano anchors '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const file = name => path.join(dir, name);
  const invoke = (args, input) =>
    JSON.parse(
      execFileSync(process.execPath, ['--no-warnings', BIN, ...args], {
        env: {
          ...process.env,
          OB_ROOTS: dir,
          OB_USER_WIKI_DIR: file('wiki'),
          OB_BUDGET_PATH: '',
          OB_RENDER_BUDGET_SEC: '0'
        },
        input,
        encoding: 'utf8',
        timeout: 120_000
      })
    );
  const rpc = (name, args, fails = false) => {
    const params = { name, arguments: { projectDir: dir, ...args } };
    const { result } = invoke(['mcp'], JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }) + '\n');
    assert.equal(Boolean(result.isError), fails, result.content?.[0]?.text?.slice(0, 400));
    return result.structuredContent;
  };
  return { dir, file, rpc };
}

test('timeline-anchors 纯函数：解析镜头起止/中点、链式命名锚点、duration 简写与错误拦截', () => {
  const clips = [
    { id: 'intro', timelineStart: 0, clipDuration: 2.0 },
    { id: 'hero', timelineStart: 2.0, clipDuration: 3.0 },
    { id: 'cta', timelineStart: 5.0, clipDuration: 1.5 }
  ];
  const tl = {
    anchors: {
      hero_in: { clip: 'hero', edge: 'start', offset: 0.4 },
      hero_mid: { clip: 2, edge: 'mid' },
      flash_peak: { anchor: 'hero_in', offset: 0.15 },
      cta_hit: { clip: 'cta', edge: 'end', offset: -0.3 },
      fixed_beat: 1.25
    },
    sfx: [
      { src: 'hit.wav', at: { anchor: 'hero_in' } },
      { src: 'whoosh.wav', at: { clip: 1, edge: 'start', offset: -0.5 } }
    ],
    texts: [
      { text: 'SSR', start: { anchor: 'hero_in' }, duration: 1.5, style: 'title' },
      { text: 'OUTRO', start: { anchor: 'cta_hit' }, end: { clip: 3, edge: 'end' }, style: 'plain' }
    ],
    overlays: [
      { src: 'fx.png', start: { anchor: 'flash_peak' }, duration: 0.8 }
    ],
    markers: [
      { at: { anchor: 'hero_mid' }, label: 'peak' }
    ],
    audio: {
      bgm: { src: 'bgm.mp3', start: { anchor: 'fixed_beat' }, end: { clip: 'cta', edge: 'end' } },
      voiceover: [{ src: 'vo.wav', at: { clip: 'intro', edge: 'start', offset: 0.2 } }]
    },
    subtitles: {
      cues: [{ start: { anchor: 'hero_in' }, duration: 1.2, text: '角色登场' }]
    }
  };

  const { timeline, anchors, warnings } = resolveTimelineAnchors(tl, clips, 6.5);
  assert.deepEqual(anchors, {
    hero_in: 2.4,
    hero_mid: 3.5,
    flash_peak: 2.55,
    cta_hit: 6.2,
    fixed_beat: 1.25
  });
  assert.equal(timeline.sfx[0].at, 2.4);
  assert.equal(timeline.sfx[1].at, 0);
  assert.ok(warnings.some(w => w.includes('早于片头')));
  assert.equal(timeline.texts[0].start, 2.4);
  assert.equal(timeline.texts[0].end, 3.9);
  assert.equal(timeline.texts[1].start, 6.2);
  assert.equal(timeline.texts[1].end, 6.5);
  assert.equal(timeline.overlays[0].start, 2.55);
  assert.equal(timeline.overlays[0].end, 3.35);
  assert.equal(timeline.markers[0].at, 3.5);
  assert.equal(timeline.audio.bgm.start, 1.25);
  assert.equal(timeline.audio.bgm.end, 6.5);
  assert.equal(timeline.audio.voiceover[0].at, 0.2);
  assert.equal(timeline.subtitles.cues[0].start, 2.4);
  assert.equal(timeline.subtitles.cues[0].end, 3.6);

  // Original timeline must not be mutated
  assert.equal(isTimeRef(tl.sfx[0].at), true);

  // Error checks: cycle, unknown anchor, unknown clip, invalid edge, conflicting clip+anchor
  assert.throws(() => resolveTimelineAnchors({ anchors: { a: { anchor: 'b' }, b: { anchor: 'a' } } }, clips, 6.5), /循环引用/);
  assert.throws(() => resolveTimelineAnchors({ sfx: [{ src: 'a.wav', at: { anchor: 'missing' } }] }, clips, 6.5), /未定义的锚点/);
  assert.throws(() => resolveTimelineAnchors({ sfx: [{ src: 'a.wav', at: { clip: 'nope' } }] }, clips, 6.5), /未找到对应 id/);
  assert.throws(() => resolveTimelineAnchors({ sfx: [{ src: 'a.wav', at: { clip: 9 } }] }, clips, 6.5), /超出范围/);
  assert.throws(() => resolveTimelineAnchors({ sfx: [{ src: 'a.wav', at: { clip: 1, edge: 'bad' } }] }, clips, 6.5), /start \/ end \/ mid/);
  assert.throws(() => resolveTimelineAnchors({ sfx: [{ src: 'a.wav', at: { clip: 1, anchor: 'a' } }] }, clips, 6.5), /二选一/);

  // remapTimeRef & rippleLayers keep declarative refs intact
  assert.deepEqual(remapTimeRef({ clip: 2, edge: 'start', offset: 0.2 }, [0, 2, 1]), { ref: { clip: 3, edge: 'start', offset: 0.2 }, dropped: false });
  assert.deepEqual(remapTimeRef({ clip: 2, edge: 'start' }, [0, -1, 1]), { ref: { clip: 2, edge: 'start' }, dropped: true });
  assert.deepEqual(remapTimeRef({ anchor: 'hero_in', offset: 0.1 }, [1, 0]), { ref: { anchor: 'hero_in', offset: 0.1 }, dropped: false });

  const rippled = rippleLayers({
    sfx: [{ src: 'a.wav', at: { anchor: 'hero_in' } }, { src: 'b.wav', at: 2.5 }],
    texts: [{ text: 'T', start: { clip: 'hero', edge: 'start' }, duration: 1.0 }]
  }, [{ clip: 1, start: 0, end: 0.5 }]);
  assert.deepEqual(rippled.timeline.sfx[0].at, { anchor: 'hero_in' });
  assert.equal(rippled.timeline.sfx[1].at, 2.0);
  assert.deepEqual(rippled.timeline.texts[0].start, { clip: 'hero', edge: 'start' });
});

test('标准 MCP stdio：ob_render 锚点解析、settings 合并、剪辑重排映射与实际渲染', async t => {
  const { file, rpc } = project(t);
  await runFfmpeg([
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=#203040:s=360x640:r=24:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    file('c1.mp4')
  ]);
  await runFfmpeg([
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=#502820:s=360x640:r=24:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=660:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    file('c2.mp4')
  ]);
  await runFfmpeg([
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=880:duration=0.4',
    file('hit.wav')
  ]);
  await runFfmpeg([
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=#f0c040:s=80x80:d=0.1',
    '-frames:v', '1', file('badge.png')
  ]);

  const tlPath = file('timeline.json');
  fs.writeFileSync(tlPath, JSON.stringify({
    output: { path: 'out.mp4', aspect: '9:16', resolution: '540p', fps: 24, hwAccel: 'cpu' },
    clips: [
      { id: 'intro', src: 'c1.mp4' },
      { id: 'hero', src: 'c2.mp4' }
    ],
    anchors: {
      hero_reveal: { clip: 'hero', edge: 'start', offset: 0.2 },
      second_end: { clip: 2, edge: 'end', offset: -0.2 }
    },
    sfx: [{ src: 'hit.wav', at: { anchor: 'hero_reveal' } }],
    overlays: [{ src: 'badge.png', start: { anchor: 'hero_reveal' }, duration: 1.0, x: '20', y: '20' }],
    subtitles: { mode: 'none' }
  }, null, 2));

  // dryRun shows resolved anchors under renderPlan.anchors
  const dry1 = rpc('ob_render', { timelinePath: 'timeline.json', dryRun: true });
  assert.deepEqual(dry1.renderPlan.anchors, { hero_reveal: 2.2, second_end: 3.8 });

  // Trim clip 1 shorter (0..1s): hero_reveal automatically shifts from 2.2s -> 1.2s without touching sfx/overlays
  const edited = rpc('ob_render', {
    timelinePath: 'timeline.json',
    ops: [{ op: 'set', clip: 1, trim: [0, 1] }]
  });
  const afterTrim = JSON.parse(fs.readFileSync(tlPath, 'utf8'));
  assert.deepEqual(afterTrim.sfx[0].at, { anchor: 'hero_reveal' });
  const dry2 = rpc('ob_render', { timelinePath: 'timeline.json', dryRun: true });
  assert.deepEqual(dry2.renderPlan.anchors, { hero_reveal: 1.2, second_end: 2.8 });

  // Insert a clip at position 1: numeric clip:2 in second_end remaps to clip:3, string id stays declarative
  rpc('ob_render', {
    timelinePath: 'timeline.json',
    expect: edited.rev,
    ops: [
      { op: 'insert', to: 1, clip: { id: 'teaser', src: 'c1.mp4', trim: [0, 0.5] } },
      { op: 'settings', anchors: { teaser_mid: { clip: 'teaser', edge: 'mid' } } }
    ]
  });
  const afterInsert = JSON.parse(fs.readFileSync(tlPath, 'utf8'));
  assert.deepEqual(afterInsert.anchors.second_end, { clip: 3, edge: 'end', offset: -0.2 });
  assert.deepEqual(afterInsert.anchors.teaser_mid, { clip: 'teaser', edge: 'mid' });

  // Full render succeeds with resolved anchor overlays & sfx
  const rendered = rpc('ob_render', { timelinePath: 'timeline.json', finish: true });
  assert.equal(rendered.done, true);
  assert.equal(rendered.ok, true);
  const outInfo = await probeMedia(file('out.mp4'));
  assert.ok(outInfo.video && outInfo.audio && outInfo.duration > 3.2);

  // Pure-audio timeline also resolves anchors
  const audioDry = rpc('ob_render', {
    dryRun: true,
    timeline: {
      output: { path: 'mix.mp3' },
      clips: [{ id: 'a1', src: 'hit.wav' }, { id: 'a2', src: 'hit.wav' }],
      anchors: { drop: { clip: 'a2', edge: 'start' } },
      sfx: [{ src: 'hit.wav', at: { anchor: 'drop' } }]
    }
  });
  assert.equal(audioDry.ok, true);
});
