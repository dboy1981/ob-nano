import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import {
  buildJianyingDraft,
  detectJianyingDraftRoot,
  exportNle,
  parseCssColorRgb,
  writeJianyingDraft
} from '../src/nle-export.js';
import { runFfmpeg } from '../src/ffmpeg.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');

function mkTmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-nle-'));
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

test('buildJianyingDraft：多轨完整映射、不重叠分道、转场去重叠、富文本与全引用闭合', t => {
  const dir = mkTmp(t);
  const v1 = path.join(dir, 'shot 01.mp4');
  const v2 = path.join(dir, 'shot 02.mp4');
  const logoPng = path.join(dir, '角标 #1.png');
  const alphaMov = path.join(dir, 'remotion_overlay.mov');
  const htmlPng = path.join(dir, 'html_card.png');
  const dubWav = path.join(dir, 'dub_01.wav');
  const sfx1 = path.join(dir, 'whoosh.wav');
  const sfx2 = path.join(dir, 'impact.wav');
  const bgm = path.join(dir, 'theme.m4a');

  const pkg = buildJianyingDraft({
    name: 'EP01-剪映多轨',
    width: 1080,
    height: 1920,
    fps: 24,
    totalDuration: 3.7,
    platform: 'darwin',
    nowMs: 1_700_000_000_000,
    clips: [
      {
        id: 's01',
        absSrc: v1,
        width: 1080,
        height: 1920,
        hasAudio: true,
        sourceDuration: 4,
        trimStart: 0.2,
        trimEnd: 2.2,
        timelineStart: 0,
        clipDuration: 2.0,
        speed: 1,
        audioMode: 'dub',
        absDub: dubWav,
        dubDuration: 2.0,
        jCutSec: 0,
        lCutSec: 0.2,
        fit: 'blur',
        overlays: [
          { absSrc: logoPng, still: true, width: 200, height: 100, start: 0, end: 1.5, x: 'W-w-40', y: '40' },
          { absSrc: alphaMov, still: false, width: 1080, height: 1920, duration: 1.2, hasAudio: false, start: 0.5, end: 2.0, x: '(W-w)/2', y: '(H-h)/2' }
        ]
      },
      {
        id: 's02',
        absSrc: v2,
        width: 1080,
        height: 1920,
        hasAudio: true,
        sourceDuration: 3,
        trimStart: 0,
        trimEnd: 2.0,
        timelineStart: 1.7,
        clipDuration: 2.0,
        speed: 1,
        audioMode: 'original',
        transitionIn: { type: 'dissolve', duration: 0.3 },
        dissolveDur: 0.3,
        fit: 'contain',
        overlays: []
      }
    ],
    sfx: [
      { absSrc: sfx1, at: 1.0, duration: 0.8, volume: 0.7 },
      { absSrc: sfx2, at: 1.2, duration: 0.6, volume: 0.9 }
    ],
    bgm: { absSrc: bgm, duration: 30, volume: 0.15, from: 5, fadeIn: 0.5, fadeOut: 1.0 },
    texts: [
      { text: '高能预警', style: 'huazi', color: '#ffe14d', start: 0.2, end: 1.6, size: 84, rotate: -5 },
      { text: null, html: '<div>card</div>', pngPath: htmlPng, start: 0.4, end: 1.4 }
    ],
    cues: [
      { start: 0.1, end: 1.5, text: '第一句台词。' },
      { start: 1.8, end: 3.4, text: '第二句台词！' }
    ]
  });

  // Check file set & dual-file sync (draft_info.json + draft_content.json)
  const fileNames = pkg.files.map(f => f.relPath).sort();
  assert.deepEqual(fileNames, [
    'README.txt',
    'draft_content.json',
    'draft_info.json',
    'draft_meta_info.json',
    'draft_virtual_store.json',
    'subtitles.srt'
  ]);
  const infoStr = pkg.files.find(f => f.relPath === 'draft_info.json').content;
  const contentStr = pkg.files.find(f => f.relPath === 'draft_content.json').content;
  assert.equal(infoStr, contentStr);

  const doc = pkg.draftContent;
  assert.equal(doc.canvas_config.ratio, '9:16');
  assert.equal(doc.duration, 3_700_000);
  assert.equal(doc.last_modified_platform.os, 'mac');
  assert.equal(pkg.summary.videoTracks, 1);
  // 2 overlapping clip overlays + 1 overlapping HTML PNG => 3 non-overlapping overlay tracks
  assert.equal(pkg.summary.overlayTracks, 3);
  assert.equal(pkg.summary.dubTracks, 1);
  // 2 overlapping SFX => 2 non-overlapping SFX tracks
  assert.equal(pkg.summary.sfxTracks, 2);
  assert.equal(pkg.summary.bgmTracks, 1);
  assert.equal(pkg.summary.textTracks, 1);
  assert.equal(pkg.summary.subtitleTracks, 1);

  // Main track must not overlap even with 0.3s dissolve; total end stays at 3.7s
  const mainTrack = doc.tracks[0];
  assert.equal(mainTrack.type, 'video');
  assert.equal(mainTrack.segments.length, 2);
  assert.equal(mainTrack.segments[0].target_timerange.start, 0);
  assert.equal(mainTrack.segments[0].target_timerange.duration, 1_700_000);
  assert.equal(mainTrack.segments[0].volume, 0); // dubbed clip muted on main video
  assert.equal(mainTrack.segments[1].target_timerange.start, 1_700_000);
  assert.equal(mainTrack.segments[1].target_timerange.duration, 2_000_000);
  assert.equal(mainTrack.segments[1].volume, 1);
  assert.equal(doc.materials.transitions.length, 1);
  assert.equal(doc.materials.transitions[0].name, 'dissolve');
  assert.equal(doc.materials.transitions[0].duration, 300_000);

  // Verify blur canvas on clip 1
  const blurCanvas = doc.materials.canvases.find(c => c.type === 'canvas_blur');
  assert.ok(blurCanvas && blurCanvas.blur > 0);

  // Verify overlay position expression conversion (W-w-40 = 840, center = 940 => tx ≈ +0.7407)
  const logoMat = doc.materials.videos.find(v => v.material_name === '角标 #1.png');
  assert.equal(logoMat.type, 'photo');
  const overlaySegs = doc.tracks.slice(1).filter(tr => tr.type === 'video').flatMap(tr => tr.segments);
  const logoSeg = overlaySegs.find(s => s.material_id === logoMat.id);
  assert.ok(logoSeg.render_index >= 11000);
  assert.ok(logoSeg.clip.transform.x > 0.7 && logoSeg.clip.transform.y > 0.85);

  // Verify transparent video overlay keeps video type and caps duration to source 1.2s
  const alphaMat = doc.materials.videos.find(v => v.material_name === 'remotion_overlay.mov');
  assert.equal(alphaMat.type, 'video');
  const alphaSeg = overlaySegs.find(s => s.material_id === alphaMat.id);
  assert.equal(alphaSeg.target_timerange.duration, 1_200_000);
  assert.equal(alphaSeg.clip.transform.x, 0);
  assert.equal(alphaSeg.clip.transform.y, 0);

  // Verify rich text JSON content and color conversion
  const huaziMat = doc.materials.texts.find(m => m.type === 'text');
  const huaziJson = JSON.parse(huaziMat.content);
  assert.equal(huaziJson.text, '高能预警');
  assert.deepEqual(huaziJson.styles[0].fill.content.solid.color, parseCssColorRgb('#ffe14d'));
  assert.equal(huaziJson.styles[0].bold, true);
  assert.ok(Array.isArray(huaziJson.styles[0].strokes) && huaziJson.styles[0].strokes.length === 1);

  // Verify BGM start offset & fade material
  assert.equal(doc.materials.audio_fades.length, 1);
  assert.equal(doc.materials.audio_fades[0].fade_in_duration, 500_000);
  assert.equal(doc.materials.audio_fades[0].fade_out_duration, 1_000_000);

  // Verify all tracks are strictly non-overlapping and every material_id / extra_material_ref resolves
  const allMaterialIds = new Set();
  for (const list of Object.values(doc.materials)) {
    if (!Array.isArray(list)) continue;
    for (const item of list) if (item?.id) allMaterialIds.add(item.id);
  }
  for (const tr of doc.tracks) {
    let prevEnd = -1;
    for (const seg of tr.segments) {
      assert.ok(allMaterialIds.has(seg.material_id), `missing material_id ${seg.material_id}`);
      for (const ref of seg.extra_material_refs || []) {
        assert.ok(allMaterialIds.has(ref), `missing extra_material_ref ${ref}`);
      }
      assert.ok(seg.target_timerange.start >= prevEnd, `overlapping segment on ${tr.type} track`);
      prevEnd = seg.target_timerange.start + seg.target_timerange.duration;
    }
  }

  // Verify draft_meta_info.json records materials and duration
  const meta = pkg.draftMeta;
  assert.equal(meta.draft_id, doc.id);
  assert.equal(meta.tm_duration, doc.duration);
  assert.equal(meta.draft_is_invisible, false);
  assert.ok(meta.draft_materials[0].value.length >= 6);
});

test('writeJianyingDraft(copyMedia: true)：自包含复制素材到 Resources/ 并使用占位符路径（含中文/空格/重名）', t => {
  const dir = mkTmp(t);
  const subA = path.join(dir, 'a');
  const subB = path.join(dir, 'b');
  fs.mkdirSync(subA, { recursive: true });
  fs.mkdirSync(subB, { recursive: true });
  const clip1 = path.join(subA, '镜头 #1.mp4');
  const clip2 = path.join(subB, '镜头 #1.mp4'); // same basename in another folder
  const bgm = path.join(dir, '配乐 100%.wav');
  fs.writeFileSync(clip1, 'video-a');
  fs.writeFileSync(clip2, 'video-b');
  fs.writeFileSync(bgm, 'audio-bgm');

  const draftDir = path.join(dir, 'out_jianying_draft');
  const res = writeJianyingDraft(draftDir, {
    name: '自包含测试',
    width: 1280,
    height: 720,
    fps: 24,
    totalDuration: 4,
    copyMedia: true,
    clips: [
      { id: 'c1', absSrc: clip1, hasAudio: false, sourceDuration: 2, trimStart: 0, trimEnd: 2, timelineStart: 0, clipDuration: 2 },
      { id: 'c2', absSrc: clip2, hasAudio: false, sourceDuration: 2, trimStart: 0, trimEnd: 2, timelineStart: 2, clipDuration: 2 }
    ],
    bgm: { absSrc: bgm, duration: 4, volume: 0.2 }
  });

  assert.equal(res.resourceCopies.length, 3);
  const copiedNames = fs.readdirSync(path.join(draftDir, 'Resources')).sort();
  assert.equal(copiedNames.length, 3);
  const info = JSON.parse(fs.readFileSync(path.join(draftDir, 'draft_info.json'), 'utf8'));
  const paths = [...info.materials.videos, ...info.materials.audios].map(m => m.path);
  for (const p of paths) {
    assert.match(p, new RegExp(`^##_draftpath_placeholder_${info.id}_##/Resources/`));
    const rel = p.split(`##_draftpath_placeholder_${info.id}_##/`)[1];
    assert.ok(fs.existsSync(path.join(draftDir, rel)), `copied resource missing: ${rel}`);
  }
  // Originals untouched
  assert.equal(fs.readFileSync(clip1, 'utf8'), 'video-a');
  assert.equal(fs.readFileSync(clip2, 'utf8'), 'video-b');
});

test('detectJianyingDraftRoot 与 Windows 平台元数据注入测试', () => {
  assert.equal(
    detectJianyingDraftRoot('darwin', {}, '/Users/demo'),
    path.join('/Users/demo', 'Movies', 'JianyingPro Drafts')
  );
  assert.equal(
    detectJianyingDraftRoot('win32', { LOCALAPPDATA: 'C:\\Users\\Demo\\AppData\\Local' }, 'C:\\Users\\Demo'),
    path.join('C:\\Users\\Demo\\AppData\\Local', 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft')
  );
  assert.equal(detectJianyingDraftRoot('linux', {}, '/home/demo'), null);
  assert.equal(
    detectJianyingDraftRoot('linux', { OB_JIANYING_DRAFT_DIR: '/custom/jy' }, '/home/demo'),
    path.resolve('/custom/jy')
  );

  const winPkg = buildJianyingDraft({
    name: 'win-test',
    platform: 'win32',
    width: 1920,
    height: 1080,
    fps: 30,
    totalDuration: 1,
    clips: [{ id: 'c1', absSrc: '/tmp/a.mp4', hasAudio: false, sourceDuration: 1, trimStart: 0, trimEnd: 1, timelineStart: 0, clipDuration: 1 }]
  });
  assert.equal(winPkg.draftContent.last_modified_platform.os, 'windows');
  assert.equal(winPkg.draftContent.canvas_config.ratio, '16:9');
});

test('标准 MCP stdio：ob_render 导出剪映多轨草稿包（含透明叠加/转场/字幕/SFX/BGM）并支持 handoff 恢复', async t => {
  const dir = mkTmp(t);
  const clipA = path.join(dir, 's01.mp4');
  const clipB = path.join(dir, 's02.mp4');
  const logoPng = path.join(dir, 'badge.png');
  const sfxWav = path.join(dir, 'pop.wav');
  const bgmWav = path.join(dir, 'bgm.wav');

  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'color=c=0x1e3a5f:s=360x640:r=24:d=1.2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clipA]);
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'color=c=0x5f1e3a:s=360x640:r=24:d=1.2', '-f', 'lavfi', '-i', 'sine=frequency=520:duration=1.2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clipB]);
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'color=c=0xffcc00:s=80x40:d=0.1', '-frames:v', '1', logoPng]);
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=0.4', '-c:a', 'pcm_s16le', sfxWav]);
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=3.0', '-c:a', 'pcm_s16le', bgmWav]);

  const timelinePath = path.join(dir, 'timeline.json');
  const outMp4 = path.join(dir, 'ep01.mp4');
  fs.writeFileSync(timelinePath, JSON.stringify({
    output: { path: 'ep01.mp4', aspect: '9:16', resolution: '540p', fps: 24, hwAccel: 'cpu', exportNle: 'jianying', nleCopyMedia: true },
    audio: { bgm: { src: 'bgm.wav', volume: 0.15, from: 0.2, fadeIn: 0.2, fadeOut: 0.3 } },
    subtitles: { mode: 'soft_srt', vadAlign: false },
    texts: [{ text: '开场花字', style: 'huazi', start: 0.1, end: 1.0 }],
    sfx: [{ src: 'pop.wav', at: 0.8, volume: 0.7 }],
    clips: [
      { id: 's01', src: 's01.mp4', trim: [0, 1.1], dialogue: '第一镜测试。', overlays: [{ src: 'badge.png', start: 0, end: 0.9, x: 'W-w-20', y: '20' }] },
      { id: 's02', src: 's02.mp4', trim: [0, 1.1], transitionIn: { type: 'dissolve', duration: 0.2 }, dialogue: '第二镜测试。' }
    ]
  }, null, 2));

  const replies = await mcpCallSequence([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ob_render', arguments: { timelinePath, detail: 'handoff', brief: '验证剪映草稿包与交接' } } }
  ]);
  const renderPayload = JSON.parse(replies.find(r => r.id === 2).result.content[0].text);
  assert.equal(renderPayload.ok, true);
  assert.ok(renderPayload.nlePath, 'nlePath should be returned');
  assert.ok(fs.statSync(renderPayload.nlePath).isDirectory(), 'jianying nlePath should be a draft directory');
  assert.ok(fs.existsSync(path.join(renderPayload.nlePath, 'draft_info.json')));
  assert.ok(fs.existsSync(path.join(renderPayload.nlePath, 'draft_content.json')));
  assert.ok(fs.existsSync(path.join(renderPayload.nlePath, 'draft_meta_info.json')));
  assert.ok(fs.existsSync(path.join(renderPayload.nlePath, 'subtitles.srt')));
  assert.ok(fs.readdirSync(path.join(renderPayload.nlePath, 'Resources')).length >= 5);
  assert.ok(renderPayload.handoffPath && !renderPayload.handoffError, `handoff should succeed: ${JSON.stringify(renderPayload)}`);

  // Resume handoff via standard MCP stdio to confirm directory output stamp verifies cleanly
  const resumeReplies = await mcpCallSequence([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ob_compile', arguments: { handoffPath: renderPayload.handoffPath } } }
  ]);
  const resumed = JSON.parse(resumeReplies.find(r => r.id === 2).result.content[0].text);
  assert.equal(resumed.stale, false);
  assert.equal(resumed.summary.nlePath, renderPayload.nlePath);
  assert.ok(fs.existsSync(outMp4));
});

test('OTIO 与 FCPXML 导出：包含叠化转场、配音、配乐与多道音效轨道', t => {
  const dir = mkTmp(t);
  const base = path.join(dir, 'drama.mp4');
  const clips = [
    {
      id: 's01', absSrc: path.join(dir, 's01.mp4'), hasAudio: true, sourceDuration: 4,
      trimStart: 0.25, timelineStart: 0, clipDuration: 2.0,
      absDub: path.join(dir, 'dub 01.wav'), dubDuration: 1.8
    },
    {
      id: 's02', absSrc: path.join(dir, 's02.mp4'), hasAudio: true, sourceDuration: 4,
      trimStart: 0, timelineStart: 1.5, clipDuration: 2.0,
      transitionIn: { type: 'dissolve', duration: 0.5 }, dissolveDur: 0.5
    }
  ];
  const bgm = { absSrc: path.join(dir, 'theme #1.m4a'), duration: 20, from: 2, volume: 0.25, fadeIn: 0.5, fadeOut: 0.5 };
  const sfx = [
    { absSrc: path.join(dir, 'whoosh.wav'), at: 0.5, duration: 0.8, volume: 0.8 },
    { absSrc: path.join(dir, 'impact.wav'), at: 0.7, duration: 0.6, volume: 1.0 }
  ];

  // 1) OTIO
  const otioPath = exportNle({
    format: 'otio', baseOutputPath: base, clips, width: 1080, height: 1920, fps: 24, totalDuration: 3.5, bgm, sfx
  });
  const doc = JSON.parse(fs.readFileSync(otioPath, 'utf8'));
  const video = doc.tracks.children[0];
  assert.equal(video.kind, 'Video');
  assert.deepEqual(video.children.map(x => x.OTIO_SCHEMA), ['Clip.2', 'Transition.1', 'Clip.2']);
  assert.equal(video.children[1].transition_type, 'SMPTE_Dissolve');
  assert.equal(video.children[1].in_offset.value + video.children[1].out_offset.value, 12);

  const audioTracks = doc.tracks.children.filter(tr => tr.kind === 'Audio');
  assert.deepEqual(audioTracks.map(tr => tr.name), ['Dub', 'SFX 1', 'SFX 2', 'BGM']);
  assert.equal(audioTracks.find(tr => tr.name === 'SFX 1').children[0].OTIO_SCHEMA, 'Gap.1');
  assert.equal(audioTracks.find(tr => tr.name === 'SFX 1').children[0].source_range.duration.value, 12);
  const bgmClip = audioTracks.find(tr => tr.name === 'BGM').children[0];
  assert.equal(bgmClip.source_range.start_time.value, 48);
  assert.equal(bgmClip.metadata.ob_nano.volume, 0.25);

  // 2) FCPXML
  const fcpPath = exportNle({
    format: 'fcpxml', baseOutputPath: base, clips, width: 1080, height: 1920, fps: 24, totalDuration: 3.5, bgm, sfx
  });
  const xml = fs.readFileSync(fcpPath, 'utf8');
  assert.match(xml, /<effect id="e1" name="Cross Dissolve"/);
  assert.match(xml, /<transition name="dissolve" offset="36\/24s" duration="12\/24s"><filter-video ref="e1" name="dissolve"\/><\/transition>/);
  assert.match(xml, /role="dialogue"/);
  assert.match(xml, /role="music"/);
  assert.match(xml, /<adjust-volume amount="-12\.0dB"\/>/);
  assert.match(xml, /role="effects"/);
  assert.match(xml, /lane="-3"/, 'overlapping SFX split onto separate negative lanes');
  assert.match(xml, /lane="-4"/);
});
