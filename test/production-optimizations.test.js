import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runFfmpeg } from '../src/ffmpeg.js';
import { extractFrame } from '../src/frame.js';
import { inspectBatch } from '../src/inspect.js';
import { keyPhoto, subjectBounds } from '../src/photo-core.js';
import { buildJianyingDraft, detectJianyingDraftRoot } from '../src/jianying-draft.js';
import { installJianyingDraft, writeJianyingDraft } from '../src/nle-export.js';
import { alignBackPhoto, generateReliefDepth, rasterizeMask, uprightPhoto, warpQuad } from '../src/photo-core.js';
import { inferProjectTitle } from '../src/productions.js';
import { renderTimeline } from '../src/render.js';
import { cueTrack, isMaterial } from '../src/sound-design.js';
import { formatAss, parseSrt } from '../src/subtitles.js';
import { synthesizeLocal } from '../src/synth.js';
import { normalizeTexts, textHtml } from '../src/text-layers.js';
import { listPreferenceSummaries, recordProductionEvent, runWiki } from '../src/wiki.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');

function mkTmp(t, prefix = 'ob-nano-opt-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

test('ob_env 标准 MCP 路径透出 userPreferences，且 UUID 目录自动提取可读片名', async t => {
  const dir = mkTmp(t);
  const wikiDir = path.join(dir, 'user-wiki');
  runWiki(
    {
      action: 'write',
      category: 'preferences',
      slug: 'ancient-coin-douyin',
      title: '古钱币抖音偏好',
      summary: '成片后自动导出剪映并附文案。',
      body: '成片后自动导出剪映。'
    },
    { env: { OB_USER_WIKI_DIR: wikiDir } }
  );
  const prefs = listPreferenceSummaries(wikiDir);
  assert.equal(prefs.length, 1);
  assert.equal(prefs[0].key, 'preferences/ancient-coin-douyin');

  const replies = await mcpCallSequence(
    [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ob_env', arguments: {} } }
    ],
    { OB_USER_WIKI_DIR: wikiDir }
  );
  const envReply = JSON.parse(replies.find(r => r.id === 2).result.content[0].text);
  assert.ok(Array.isArray(envReply.userPreferences));
  assert.equal(envReply.userPreferences[0].key, 'preferences/ancient-coin-douyin');
  assert.ok('jianyingDraftRoot' in envReply.optional);

  // UUID project directory title falls back to output filename stem
  const uuidDir = path.join(dir, '941788f0-84ce-4755-8bd1-f41a06e32e36');
  fs.mkdirSync(uuidDir, { recursive: true });
  assert.equal(inferProjectTitle(uuidDir, '', { outputPath: path.join(uuidDir, '王莽货币·货布.mp4') }), '王莽货币·货布');
  assert.equal(inferProjectTitle(uuidDir, '', { outputPath: path.join(uuidDir, 'final.mp4') }), '941788f0-84ce-4755-8bd1-f41a06e32e36');

  const logged = recordProductionEvent(
    {
      projectDir: uuidDir,
      status: 'rendered',
      outputPath: path.join(uuidDir, '王莽货币·货布.mp4')
    },
    { env: { OB_USER_WIKI_DIR: wikiDir, OB_AUTO_LOG: '1' } }
  );
  assert.equal(logged.logged, true);
  const pageText = fs.readFileSync(logged.path, 'utf8');
  assert.match(pageText, /title: 王莽货币·货布/);
});

test('剪映跨平台目录探测、命名轨道、竖排文字、字幕样式与原子安装到草稿库', t => {
  const dir = mkTmp(t);
  const fakeHome = path.join(dir, 'home');
  const modernMac = path.join(fakeHome, 'Movies', 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft');
  const legacyMac = path.join(fakeHome, 'Movies', 'JianyingPro Drafts');
  assert.equal(detectJianyingDraftRoot('darwin', {}, fakeHome, { existsSync: p => p === modernMac }), modernMac);
  assert.equal(detectJianyingDraftRoot('darwin', {}, fakeHome, { existsSync: p => p === legacyMac }), legacyMac);
  assert.equal(detectJianyingDraftRoot('darwin', {}, fakeHome, { existsSync: () => false }), legacyMac);
  assert.equal(
    detectJianyingDraftRoot('win32', { LOCALAPPDATA: 'D:\\Local' }, 'D:\\Users\\Demo'),
    path.join('D:\\Local', 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft')
  );

  // Build & write a self-contained draft with cover, voiceover, multi-BGM, vertical text, custom subtitle style
  const clip = path.join(dir, 'shot1.mp4');
  const vo = path.join(dir, 'narration.wav');
  const bgm1 = path.join(dir, 'strings.wav');
  const bgm2 = path.join(dir, 'score.wav');
  const cover = path.join(dir, 'cover.jpg');
  for (const f of [clip, vo, bgm1, bgm2, cover]) fs.writeFileSync(f, `stub-${path.basename(f)}`);

  const pkg = buildJianyingDraft({
    name: '货布测试',
    width: 1080,
    height: 1920,
    fps: 24,
    totalDuration: 3,
    copyMedia: true,
    coverFile: 'draft_cover.jpg',
    clips: [{ id: 's1', absSrc: clip, hasAudio: false, sourceDuration: 3, trimStart: 0, trimEnd: 3, timelineStart: 0, clipDuration: 3 }],
    voiceover: { absSrc: vo, at: 0, duration: 2.5, name: '普通话旁白' },
    bgmTracks: [
      { absSrc: bgm1, duration: 3, volume: 0.5, name: '弦乐' },
      { absSrc: bgm2, duration: 3, volume: 0.2, name: '古风配乐' }
    ],
    texts: [{ text: '悬针篆', vertical: true, letterSpacing: 12, color: '#F4CF92', start: 0.2, end: 2.0, x: 0.15, y: 0.32, size: 72 }],
    cues: [{ start: 0.1, end: 2.4, text: '一枚钱，怎么会有两只脚？' }],
    subtitleStyle: { color: '#FFF3D8', fontSize: 56, y: 0.76 }
  });

  const trackNames = pkg.draftContent.tracks.map(tr => tr.name);
  assert.deepEqual(trackNames, ['主画面', '普通话旁白', '弦乐', '古风配乐', '文字', '字幕']);
  const titleMat = pkg.draftContent.materials.texts.find(m => m.type === 'text');
  assert.equal(JSON.parse(titleMat.content).text, '悬\n针\n篆');
  assert.equal(titleMat.text_color, '#F4CF92');
  const subMat = pkg.draftContent.materials.texts.find(m => m.type === 'subtitle');
  assert.equal(subMat.text_color, '#FFF3D8');
  const subSeg = pkg.draftContent.tracks.find(tr => tr.name === '字幕').segments[0];
  assert.equal(subSeg.clip.transform.y, -0.52);

  // Write draft to disk & install into a simulated Jianying library with root_meta_info.json
  const draftDir = path.join(dir, 'out_jianying_draft');
  const written = writeJianyingDraft(draftDir, {
    name: '货布测试',
    width: 1080,
    height: 1920,
    fps: 24,
    totalDuration: 3,
    copyMedia: true,
    coverSrc: cover,
    clips: [{ id: 's1', absSrc: clip, hasAudio: false, sourceDuration: 3, trimStart: 0, trimEnd: 3, timelineStart: 0, clipDuration: 3 }],
    voiceover: { absSrc: vo, at: 0, duration: 2.5, name: '普通话旁白' },
    cues: [{ start: 0.1, end: 2.4, text: '测试字幕' }]
  });
  assert.ok(written.materialsSizeBytes > 0);
  assert.ok(fs.existsSync(path.join(draftDir, 'draft_cover.jpg')));

  const libraryRoot = path.join(dir, 'jy-library');
  fs.mkdirSync(libraryRoot, { recursive: true });
  fs.writeFileSync(
    path.join(libraryRoot, 'root_meta_info.json'),
    JSON.stringify({ root_path: libraryRoot, all_draft_store: [{ draft_id: 'EXISTING', draft_name: '货布测试' }] }, null, 2)
  );
  const installed = installJianyingDraft(draftDir, { targetRoot: libraryRoot });
  assert.equal(installed.installed, true);
  assert.equal(installed.draftName, '货布测试 (2)');
  assert.equal(installed.indexUpdated, true);
  assert.ok(fs.existsSync(path.join(draftDir, 'root_meta_info.before.json')));
  const rootMeta = JSON.parse(fs.readFileSync(path.join(libraryRoot, 'root_meta_info.json'), 'utf8'));
  assert.equal(rootMeta.all_draft_store.length, 2);
  assert.equal(rootMeta.all_draft_store[0].draft_name, '货布测试 (2)');
  const installedInfo = JSON.parse(fs.readFileSync(path.join(installed.installedDir, 'draft_info.json'), 'utf8'));
  for (const m of [...installedInfo.materials.videos, ...installedInfo.materials.audios]) {
    assert.ok(!m.path.includes('##_draftpath_placeholder_'), `placeholder should be resolved: ${m.path}`);
    assert.ok(fs.existsSync(m.path), `installed resource missing: ${m.path}`);
  }
});

test('parseSrt、formatAss 自定义位置颜色、竖排文字层与 ob_render 全链路（voiceover + bgmTracks + srtPath + nleInstall）', async t => {
  const dir = mkTmp(t);
  const parsed = parseSrt('\uFEFF1\r\n00:00:00,100 --> 00:00:01,250\r\n一枚钱，怎么会有两只脚？\r\n\r\n2\r\n00:00:01,350 --> 00:00:02,100\r\n公元十四年\r\n');
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].start, 0.1);
  assert.equal(parsed[1].text, '公元十四年');

  const ass = formatAss(parsed, { width: 1080, height: 1920, fontSize: 56, color: '#FFF3D8', y: 0.75 });
  assert.match(ass, /&H00D8F3FF/);
  assert.match(ass, /,40,40,480,1/);

  const normTexts = normalizeTexts([{ text: '货布', vertical: true, letterSpacing: 18, start: 0, end: 2 }], 2.4);
  const html = textHtml(normTexts[0], 1080, 1920);
  assert.match(html, /writing-mode:vertical-rl/);
  assert.match(html, /letter-spacing:18px/);

  // Real FFmpeg media for full render + Jianying install + missing-subtitle warning
  const shot = path.join(dir, 'shot.mp4');
  const vo = path.join(dir, 'vo.wav');
  const bgm1 = path.join(dir, 'strings.wav');
  const bgm2 = path.join(dir, 'score.wav');
  const cover = path.join(dir, 'cover.jpg');
  const srtFile = path.join(dir, 'custom.srt');
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'color=c=0x162028:s=360x640:r=24:d=2.0', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', shot]);
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'sine=frequency=320:duration=1.8', '-c:a', 'pcm_s16le', vo]);
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'sine=frequency=110:duration=2.5', '-c:a', 'pcm_s16le', bgm1]);
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=2.5', '-c:a', 'pcm_s16le', bgm2]);
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'color=c=0x2a1e12:s=360x640:d=0.1', '-frames:v', '1', cover]);
  fs.writeFileSync(srtFile, '1\n00:00:00,100 --> 00:00:01,600\n王莽货币，货布。\n', 'utf8');

  // Dry-run warns if Jianying export disables subtitles while voiceover exists
  const dryWarn = await renderTimeline({
    dryRun: true,
    timeline: {
      output: { path: path.join(dir, 'warn.mp4'), resolution: '540p', exportNle: 'jianying' },
      audio: { voiceover: { src: vo, name: '旁白' } },
      subtitles: { mode: 'none' },
      clips: [{ src: shot }]
    }
  });
  assert.ok(dryWarn.warnings.some(w => /不包含独立可编辑字幕轨/.test(w)));

  // Full render with voiceover + bgmTracks + srtPath + nleCover + nleInstall
  const jyRoot = path.join(dir, 'jy-root');
  fs.mkdirSync(jyRoot, { recursive: true });
  fs.writeFileSync(path.join(jyRoot, 'root_meta_info.json'), JSON.stringify({ root_path: jyRoot, all_draft_store: [] }));
  const outMp4 = path.join(dir, '货布成片.mp4');
  const rendered = await renderTimeline({
    finish: true,
    timeline: {
      output: {
        path: outMp4,
        aspect: '9:16',
        resolution: '540p',
        fps: 24,
        hwAccel: 'cpu',
        exportNle: 'jianying',
        nleCover: cover,
        nleInstall: jyRoot
      },
      audio: {
        voiceover: { src: vo, name: '纪录片旁白', volume: 1 },
        bgmTracks: [
          { src: bgm1, name: '低音弦乐', volume: 0.3, ducking: true, fadeIn: 0.1, fadeOut: 0.2 },
          { src: bgm2, name: '古风配乐', volume: 0.15, ducking: false, fadeIn: 0.1, fadeOut: 0.2 }
        ]
      },
      subtitles: { mode: 'soft_srt', srtPath: srtFile, y: 0.76, color: '#FFF3D8', fontSize: 52 },
      texts: [{ text: '货布', vertical: true, letterSpacing: 16, start: 0.1, end: 1.5, x: 0.16, y: 0.3, color: '#F4CF92' }],
      clips: [{ id: 's1', src: shot }]
    }
  });
  assert.equal(rendered.ok, true);
  assert.equal(rendered.cueCount, 1);
  assert.ok(rendered.nleInstalledPath && fs.existsSync(path.join(rendered.nleInstalledPath, 'draft_cover.jpg')));
  const draft = JSON.parse(fs.readFileSync(path.join(rendered.nleInstalledPath, 'draft_info.json'), 'utf8'));
  assert.deepEqual(draft.tracks.map(tr => tr.name), ['主画面', '纪录片旁白', '低音弦乐', '古风配乐', '文字', '字幕']);
});

test('photo 矢量抠图与侧面展平、product 暗调预设与暗底、sound-design 弓弦/古琴', async t => {
  const dir = mkTmp(t);
  // Pure unit checks for rasterizeMask & warpQuad
  const mask = rasterizeMask(40, 40, {
    polygon: [[4, 4], [36, 4], [36, 36], [4, 36]],
    holes: [{ cx: 20, cy: 20, rx: 5, ry: 5 }],
    maskFeather: 1
  });
  assert.equal(mask.data[(0 * 40 + 0) * 4], 0);
  assert.equal(mask.data[(20 * 40 + 20) * 4], 0);
  assert.ok(mask.data[(10 * 40 + 10) * 4] > 200);

  const srcPhoto = { width: 20, height: 20, data: Buffer.alloc(20 * 20 * 4, 200) };
  const strip = warpQuad(srcPhoto, [[2, 2], [18, 2], [18, 18], [2, 18]], [8, 16], { tileMirror: 2, rotate90: true });
  assert.equal(strip.width, 32);
  assert.equal(strip.height, 8);

  // End-to-end ob_frame(mode="photo") + ob_synth(mode="product") with museum_dark + vignette + bottomScrim
  const rawImg = path.join(dir, 'coin.png');
  const plateImg = path.join(dir, 'plate.png');
  const edgeImg = path.join(dir, 'edge.png');
  const shotMp4 = path.join(dir, 'product.mp4');
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'color=c=0x886644:s=120x160:d=0.1', '-frames:v', '1', rawImg]);
  const cut = await extractFrame({
    mode: 'photo',
    src: rawImg,
    out: plateImg,
    photo: {
      polygon: [[15, 10], [105, 10], [105, 150], [15, 150]],
      holes: [[45, 30, 75, 60]],
      maskFeather: 1,
      trim: true
    }
  });
  assert.ok(fs.existsSync(cut.out));
  assert.ok(cut.coverage > 0.3 && cut.coverage < 0.9);

  const edge = await extractFrame({
    mode: 'photo',
    src: rawImg,
    out: edgeImg,
    photo: {
      quad: [[20, 10], [40, 10], [40, 140], [20, 140]],
      quadSize: [12, 48],
      tileMirror: 2,
      rotate90: true
    }
  });
  assert.ok(fs.existsSync(edge.out));
  assert.deepEqual(edge.box, [0, 0, 96, 12]);

  const prod = await synthesizeLocal({
    mode: 'product',
    image: plateImg,
    out: shotMp4,
    duration: 0.5,
    fps: 12,
    aspect: '9:16',
    resolution: '540p',
    hwAccel: 'cpu',
    product: {
      preset: 'reveal',
      edge: edgeImg,
      background: 'museum_dark',
      vignette: 0.45,
      bottomScrim: 0.65,
      light: 'raking'
    }
  });
  assert.ok(fs.existsSync(prod.out));

  // sound-design bow + guqin + score
  assert.equal(isMaterial('bow'), true);
  assert.equal(isMaterial('guqin'), true);
  const pcm = cueTrack({
    room: 0.35,
    delay: 0.14,
    events: [
      { kind: 'bow', at: 0, frequency: 73.4, decay: 6, gain: 0.6 },
      { kind: 'guqin', at: 0.5, frequency: 196, decay: 2.8, pan: 0.25 }
    ]
  }, 6.5);
  assert.equal(pcm.length, Math.round(48000 * 6.5) * 4);
  const scoreOut = path.join(dir, 'guofeng.wav');
  const scoreRes = await synthesizeLocal({ mode: 'score', style: 'guofeng', duration: 2, out: scoreOut });
  assert.ok(fs.existsSync(scoreRes.out));
});

test('preview 缩放一致化（texts/overlays/subtitles）、topScrim、sfx>30s、tts speed 与 photo 摆正/深度图/背面配准', async t => {
  const dir = mkTmp(t, 'ob-nano-lowtok-');

  // 1. textHtml preview scaling & text-wrap: balance
  const [norm] = normalizeTexts([{ text: '齐法化三字刀', size: 48, letterSpacing: 12, start: 0, end: 2 }], 5);
  const fullHtml = textHtml(norm, 1080, 1920, 1);
  const prevHtml = textHtml(norm, 540, 960, 0.5);
  assert.match(fullHtml, /font:48px\/1\.3/);
  assert.match(fullHtml, /letter-spacing:12px/);
  assert.match(fullHtml, /text-wrap:balance/);
  assert.match(prevHtml, /font:24px\/1\.3/);
  assert.match(prevHtml, /letter-spacing:6px/);

  // 2. Preview render with full-res 1080x1920 overlay (no widthRatio) scales proportionally without overflow
  const baseClip = path.join(dir, 'base.mp4');
  const ovPng = path.join(dir, 'ov_1080.png');
  const outMp4 = path.join(dir, 'out.mp4');
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'color=c=0x101820:s=540x960:d=1:r=24', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', baseClip]);
  await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'color=c=0xe0c080:s=1080x1920:d=0.1', '-frames:v', '1', ovPng]);
  const prevRender = await renderTimeline({
    preview: true,
    finish: true,
    timeline: {
      output: { path: outMp4, aspect: '9:16', resolution: '1080p', fps: 24, hwAccel: 'cpu' },
      clips: [{ src: baseClip, overlays: [{ src: ovPng, x: '0', y: '0', start: 0, end: 1 }] }],
      subtitles: { mode: 'none' }
    }
  });
  assert.equal(prevRender.ok, true);
  assert.equal(prevRender.res, '540x960');
  assert.ok(fs.existsSync(prevRender.outputPath));

  // 3. sfx timed cue track > 30s (e.g. 36s) succeeds; tts speed validation rejects out-of-range
  const longSfx = path.join(dir, 'long_foley.wav');
  const sfxRes = await synthesizeLocal({
    mode: 'sfx',
    duration: 36,
    out: longSfx,
    sound: { events: [{ kind: 'metal', at: 0.2, gain: 0.5 }, { kind: 'wood', at: 35.2, gain: 0.5 }] }
  });
  assert.equal(sfxRes.duration, 36);
  assert.ok(fs.existsSync(longSfx));

  await assert.rejects(
    () => synthesizeLocal({ mode: 'tts', text: '测试', speed: 3.5, out: path.join(dir, 'bad.wav') }),
    /speed/
  );

  // 4. photo-core uprightPhoto, generateReliefDepth, alignBackPhoto
  const W = 80, H = 80;
  const diag = { width: W, height: H, data: Buffer.alloc(W * H * 4) };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // Tilted bar along diagonal y - x ~ 0 (45 deg)
      const along = (x + y - 80) * 0.7071;
      const across = (x - y) * 0.7071;
      if (Math.abs(along) <= 26 && Math.abs(across) <= 7) {
        const p = (y * W + x) * 4;
        diag.data[p] = 60; diag.data[p + 1] = 160; diag.data[p + 2] = 190; diag.data[p + 3] = 255;
      }
    }
  }
  const up = uprightPhoto(diag, { pad: 8 });
  assert.ok(Math.abs(up.angle) > 35 && Math.abs(up.angle) < 55, `expected ~45deg upright angle, got ${up.angle}`);
  assert.ok(up.height > up.width, `upright plate should be taller than wide (${up.width}x${up.height})`);

  const depth = generateReliefDepth(up);
  assert.equal(depth.width, up.width);
  assert.equal(depth.height, up.height);
  const centerIdx = (Math.floor(up.height / 2) * up.width + Math.floor(up.width / 2)) * 4;
  assert.ok(depth.data[centerIdx] > 40, 'depth map centre should be raised');
  assert.equal(depth.data[0], 0, 'depth map transparent corner should be 0');

  const aligned = alignBackPhoto(up, up, { mirror: true });
  assert.ok(aligned);
  assert.equal(aligned.width, up.width);
  assert.equal(aligned.height, up.height);
  assert.ok(aligned.iou >= 0.85, `expected high mirror alignment IoU, got ${aligned.iou}`);

  // 5. End-to-end ob_frame(mode="photo") upright + depthOut + alignBack + ob_synth(mode="product") topScrim
  const rawDiag = path.join(dir, 'diag.png');
  const frontOut = path.join(dir, 'front_up.png');
  const depthOut = path.join(dir, 'front_depth.png');
  const backOut = path.join(dir, 'back_aligned.png');
  const prodOut = path.join(dir, 'topscrim.mp4');
  await runFfmpeg(['-y', '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${W}x${H}`, '-i', 'pipe:0', '-frames:v', '1', rawDiag], { input: diag.data });
  const frontRes = await extractFrame({
    mode: 'photo',
    src: rawDiag,
    out: frontOut,
    photo: { upright: true, depthOut }
  });
  assert.ok(fs.existsSync(frontRes.out));
  assert.ok(fs.existsSync(frontRes.depthOut));
  assert.ok(Math.abs(frontRes.uprightAngle) > 35);

  const backRes = await extractFrame({
    mode: 'photo',
    src: rawDiag,
    out: backOut,
    photo: { upright: true, alignBack: frontOut }
  });
  assert.ok(fs.existsSync(backRes.out));
  assert.ok(backRes.backAlign && backRes.backAlign.iou >= 0.8);

  const prodRes = await synthesizeLocal({
    mode: 'product',
    image: frontOut,
    out: prodOut,
    duration: 0.5,
    fps: 12,
    aspect: '9:16',
    resolution: '540p',
    hwAccel: 'cpu',
    product: {
      preset: 'reveal',
      back: backOut,
      depth: depthOut,
      background: 'museum_dark',
      topScrim: 0.6,
      bottomScrim: 0.5,
      vignette: 0.4
    }
  });
  assert.ok(fs.existsSync(prodRes.out));

  // 6. Standard MCP stdio exposes updated ob_synth.speed & topScrim schema
  const [listResp] = await mcpCallSequence([
    { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }
  ]);
  const synthTool = listResp.result.tools.find(tool => tool.name === 'ob_synth');
  assert.ok(synthTool.inputSchema.properties.speed);
  assert.match(synthTool.inputSchema.properties.product.description, /topScrim/);
  assert.match(synthTool.inputSchema.properties.duration.description, /sfx 0\.2-180/);
});

test('Issue #69：nleInstall 白名单、silent 跳过转写、product subjectBox、photo isolateSubject 与显式 verifySheet', async t => {
  const dir = mkTmp(t, 'ob-nano-i69-');

  // 1. photo-core isolateSubject: 去除四角红水印与光滑暗投影，保留中心主体与内部穿孔
  const w = 180;
  const h = 240;
  const buf = Buffer.alloc(w * h * 4);
  const put = (x, y, r, g, b, a = 255) => {
    const i = (y * w + x) * 4;
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = a;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Uniform light gray backdrop
      put(x, y, 175, 176, 182, 255);
      // Corner red watermarks (top-left & bottom-right)
      if ((x < 28 && y < 22) || (x >= w - 28 && y >= h - 22)) {
        put(x, y, 215, 70, 68, 255);
      }
      // Smooth cast shadow to the right of coin (darker neutral gray, low texture)
      if (x >= 122 && x < 146 && y >= 58 && y < 186) {
        put(x, y, 118, 119, 123, 255);
      }
      // Central bronze coin body with a circular center hole
      if (x >= 56 && x < 122 && y >= 54 && y < 186) {
        const dx = x - 89;
        const dy = y - 120;
        if (dx * dx + dy * dy > 14 * 14) {
          const grain = ((x * 13 + y * 7) % 19) - 9;
          put(x, y, 92 + grain, 128 + grain, 84, 255);
        }
      }
    }
  }
  const rawPhoto = { data: buf, width: w, height: h };
  const plainKeyed = keyPhoto(rawPhoto, { key: 'auto', tolerance: 28, feather: 10 });
  const plainBounds = subjectBounds(plainKeyed);
  assert.ok(plainBounds.box[0] === 0 && plainBounds.box[1] === 0, '旧 auto 模式会包含角落水印');

  const isolated = keyPhoto(rawPhoto, { key: 'auto', tolerance: 28, feather: 10, isolateSubject: true });
  const isoBounds = subjectBounds(isolated);
  assert.ok(isoBounds, 'isolateSubject 应保留中心主体');
  // Top-left & bottom-right watermarks cleared
  assert.equal(isolated.data[(8 * w + 8) * 4 + 3], 0, '左上角水印应被清除');
  assert.equal(isolated.data[((h - 8) * w + (w - 8)) * 4 + 3], 0, '右下角水印应被清除');
  // Smooth cast shadow suppressed
  assert.ok(isolated.data[(120 * w + 136) * 4 + 3] < 60, '右侧光滑软阴影应被抑制');
  // Coin body intact
  assert.ok(isolated.data[(72 * w + 89) * 4 + 3] > 200, '主体像素应完整保留');
  // Center hole stays transparent
  assert.ok(isolated.data[(120 * w + 89) * 4 + 3] < 30, '主体内部穿孔不应被填实');
  assert.ok(isoBounds.box[0] >= 50 && isoBounds.box[2] <= 80, `主体宽度应紧贴实体而非吞入水印/阴影: ${isoBounds.box}`);

  // 2. Write a clean transparent plate via ob_frame(photo, isolateSubject:true) & render product with subjectBox
  const rawPng = path.join(dir, 'coin_raw.png');
  await runFfmpeg(
    ['-v', 'error', '-y', '-f', 'rawvideo', '-pixel_format', 'rgba', '-video_size', `${w}x${h}`, '-i', 'pipe:0', '-frames:v', '1', rawPng],
    { step: 'i69_raw_png', input: buf }
  );
  const frontPng = path.join(dir, 'coin_front.png');
  const cutRes = await extractFrame({
    mode: 'photo',
    src: rawPng,
    out: frontPng,
    photo: { key: 'auto', isolateSubject: true, trim: true, targetWidth: 360 }
  });
  assert.ok(fs.existsSync(cutRes.out));
  assert.ok(cutRes.box[0] >= 50 && cutRes.box[1] >= 48);

  const shotPath = path.join(dir, 's01.mp4');
  const prodRes = await synthesizeLocal({
    mode: 'product',
    image: frontPng,
    out: shotPath,
    duration: 0.8,
    fps: 12,
    aspect: '9:16',
    resolution: '540p',
    hwAccel: 'cpu',
    product: {
      background: 'museum_dark',
      keys: [
        { at: 0, zoom: 0.78, y: 0.48, yaw: -12 },
        { at: 0.8, zoom: 0.78, y: 0.48, yaw: 12 }
      ]
    }
  });
  assert.ok(prodRes.subjectBox, 'ob_synth(product) 应返回归一化 subjectBox');
  assert.ok(prodRes.subjectBox.top > 0.05 && prodRes.subjectBox.bottom < 0.95, `全景应暴露清晰上下留白: ${JSON.stringify(prodRes.subjectBox)}`);
  assert.ok(prodRes.subjectBox.w > 0.1 && prodRes.subjectBox.h > 0.1);

  // 3. ob_inspect skips auto Whisper on silent product clips
  const inspectRes = await inspectBatch({
    hasPerson: false,
    inputs: [{ id: 'S01', path: shotPath, hasPerson: false, silent: true }]
  });
  assert.equal(inspectRes.summary.ok, 1);
  assert.equal(inspectRes.items[0].transcriptPath, undefined, 'silent 片段不应触发自动转写并输出 transcriptPath');

  // 4. ob_render dryRun accepts nleInstall / nleDraftName / nleCover with zero unknown-field warnings,
  //    and explicit string verifySheet generates a contact sheet even with zero film alerts.
  const coverJpg = path.join(dir, 'cover.jpg');
  await extractFrame({ mode: 'times', src: shotPath, out: coverJpg, times: [0.4], width: 270 });
  const jyRoot = path.join(dir, 'jy_root');
  fs.mkdirSync(jyRoot, { recursive: true });
  const outMp4 = path.join(dir, 'final.mp4');
  const sheetPath = path.join(dir, 'qc_sheet.jpg');
  const tl = {
    output: {
      path: outMp4,
      aspect: '9:16',
      resolution: '540p',
      fps: 12,
      hwAccel: 'cpu',
      verifySheet: sheetPath,
      exportNle: 'jianying',
      nleCopyMedia: true,
      nleInstall: jyRoot,
      nleDraftName: '测试桥足布草稿',
      nleCover: coverJpg
    },
    clips: [{ id: 'S01', src: shotPath, dialogue: '', audio: { mode: 'mute' } }],
    subtitles: { mode: 'none' }
  };

  const dry = await renderTimeline({ timeline: tl, dryRun: true });
  assert.equal(dry.ok, true);
  assert.deepEqual(
    (dry.warnings || []).filter(w => w.includes('未识别的字段')),
    [],
    `nleInstall/nleDraftName/nleCover 不应被报未识别: ${JSON.stringify(dry.warnings)}`
  );

  const rendered = await renderTimeline({ timeline: tl, finish: true });
  assert.equal(rendered.done, true);
  assert.equal(rendered.ok, true);
  assert.equal(rendered.verifySheet, sheetPath, '显式传入 verifySheet 路径在零告警时也应生成审片图');
  assert.ok(fs.existsSync(sheetPath), '审片联系表文件应实际存在');
  assert.ok(rendered.nleInstalledPath && fs.existsSync(rendered.nleInstalledPath), '应自动安装剪映草稿到目标目录');
  assert.ok(fs.existsSync(path.join(rendered.nleInstalledPath, 'draft_cover.jpg')), '应写入草稿封面图');

  // 5. Standard MCP stdio exposes isolateSubject in ob_frame schema
  const [listResp] = await mcpCallSequence([
    { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }
  ]);
  const frameTool = listResp.result.tools.find(tool => tool.name === 'ob_frame');
  assert.match(frameTool.inputSchema.properties.photo.description, /isolateSubject/);
});
