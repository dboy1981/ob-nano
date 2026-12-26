import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { detectSubtitleFont, inspectEnv, probeMedia, runFfmpeg } from '../src/ffmpeg.js';
import { fixClip } from '../src/fix.js';
import { extractFrame } from '../src/frame.js';
import { inspectBatch } from '../src/inspect.js';
import { renderTimeline } from '../src/render.js';
import { resolveSafePath } from '../src/security.js';
import { formatAss, splitDialogueClauses, wrapAvoidEdgePunctuation } from '../src/subtitles.js';
import { synthesizeLocal } from '../src/synth.js';

async function makeMovingClip(file, { duration = 2.0, freq = 440, color = 'testsrc2' } = {}) {
  const vIn = color === 'testsrc2'
    ? `testsrc2=size=360x640:rate=24:duration=${duration}`
    : `color=c=${color}:size=360x640:rate=24:d=${duration}`;
  await runFfmpeg([
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', vIn,
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${duration}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
    file
  ]);
}

async function makeFlickerClip(file) {
  await runFfmpeg([
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:size=320x320:rate=24:d=2.0',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.0',
    '-vf', "geq=lum='if(lt(mod(T,1.0),0.5),16,235)':cb=128:cr=128",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    file
  ]);
}

async function makeGridImage(file) {
  await runFfmpeg([
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x1e293b:size=400x400:d=0.1',
    '-vf', [
      'drawbox=x=0:y=0:w=200:h=200:color=0xef4444:t=fill',
      'drawbox=x=200:y=0:w=200:h=200:color=0x22c55e:t=fill',
      'drawbox=x=0:y=200:w=200:h=200:color=0x3b82f6:t=fill',
      'drawbox=x=200:y=200:w=200:h=200:color=0xeab308:t=fill'
    ].join(','),
    '-frames:v', '1', file
  ]);
}

test('全媒体流水线端到端闭环（含空格目录路径）：ob_env / ob_synth / ob_frame / ob_inspect / ob_fix / ob_render + NLE', async t => {
  const env = await inspectEnv();
  assert.equal(env.ready, true, '测试环境应检测到 ffmpeg 与 ffprobe');

  // Include space in directory name to verify path-escaping safety (especially burn-in ASS/SRT).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano pipeline '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // 1) ob_synth: sfx, score, 25d, animatic
  const gridImg = path.join(dir, 'grid.png');
  await makeGridImage(gridImg);

  const sfxOut = path.join(dir, 'hit.wav');
  const sfxRes = await synthesizeLocal({ mode: 'sfx', sfxKind: 'impact', duration: 0.6, out: sfxOut });
  assert.ok(fs.existsSync(sfxRes.out));

  const bgmOut = path.join(dir, 'score.wav');
  const bgmRes = await synthesizeLocal({ mode: 'score', style: 'suspense', duration: 4, out: bgmOut });
  assert.ok(fs.existsSync(bgmRes.out));

  const clip25d = path.join(dir, 'shot_25d.mp4');
  const res25d = await synthesizeLocal({ mode: '25d', image: gridImg, motion: 'zoom_in', duration: 1.5, aspect: '9:16', resolution: '720p', out: clip25d });
  assert.equal(res25d.zeroPaidVideoCall, true);
  assert.ok(fs.existsSync(clip25d));

  const animaticOut = path.join(dir, 'animatic.mp4');
  const animRes = await synthesizeLocal({ mode: 'animatic', slides: [{ image: gridImg, duration: 1.0 }], aspect: '9:16', resolution: '720p', out: animaticOut });
  assert.equal(animRes.slideCount, 1);

  // 2) ob_frame: slice_grid, tail, times+crop, extract_audio, pair, seam
  const panels = [1, 2, 3, 4].map(n => path.join(dir, `panel_${n}.png`));
  const sliced = await extractFrame({ mode: 'slice_grid', src: gridImg, grid: { cols: 2, rows: 2, trimBorder: 4, outPaths: panels } });
  assert.equal(sliced.panels.length, 4);
  assert.ok(panels.every(p => fs.existsSync(p)));

  const clipA = path.join(dir, 'take_a.mp4');
  const clipB = path.join(dir, 'take_b.mp4');
  const blackClip = path.join(dir, 'black.mp4');
  const flickerClip = path.join(dir, 'flicker.mp4');
  await Promise.all([
    makeMovingClip(clipA, { duration: 2.0, freq: 440 }),
    makeMovingClip(clipB, { duration: 1.8, freq: 520 }),
    makeMovingClip(blackClip, { duration: 1.5, color: 'black' }),
    makeFlickerClip(flickerClip)
  ]);

  const tailPng = path.join(dir, 'tail_a.png');
  const tailRes = await extractFrame({ mode: 'tail', src: clipA, out: tailPng });
  assert.ok(fs.existsSync(tailRes.out));

  const cropOut = path.join(dir, 'crop.png');
  const cropRes = await extractFrame({ mode: 'times', src: clipA, times: [0.5], crop: [20, 20, 160, 160], width: 240, out: cropOut });
  assert.equal(cropRes.frames.length, 1);

  const voiceWav = path.join(dir, 'voice.wav');
  const audioRes = await extractFrame({ mode: 'extract_audio', src: clipA, range: [0, 1.5], out: voiceWav });
  assert.equal(audioRes.sampleRate, 24000);
  assert.equal(audioRes.channels, 1);

  const pairJpg = path.join(dir, 'pair.jpg');
  await extractFrame({ mode: 'pair', src: clipA, compareSrc: clipB, out: pairJpg });
  assert.ok(fs.existsSync(pairJpg));

  const seamMp4 = path.join(dir, 'seam.mp4');
  const seamRes = await extractFrame({ mode: 'seam', src: clipA, compareSrc: clipB, out: seamMp4 });
  assert.ok(fs.existsSync(seamRes.out));
  assert.ok(Number.isFinite(seamRes.seamMetric?.meanAbsDiff));

  // 3) ob_inspect: batch triage + 1-image contact sheet
  const sheetJpg = path.join(dir, 'wave1_sheet.jpg');
  const qc = await inspectBatch({
    inputs: [
      { id: 's01', path: clipA, expectedDuration: 2.0 },
      { id: 's02_black', path: blackClip },
      { id: 's03_flicker', path: flickerClip },
      { id: 'img_ref', path: panels[0] }
    ],
    contactSheetOut: sheetJpg,
    framesPerClip: 2,
    tileWidth: 200,
    transcribe: 'false'
  });
  assert.equal(qc.items.find(i => i.id === 's01').verdict, 'ok');
  assert.equal(qc.items.find(i => i.id === 's02_black').verdict, 'hard_fail');
  assert.equal(qc.items.find(i => i.id === 's03_flicker').verdict, 'hard_fail');
  assert.equal(qc.items.find(i => i.id === 'img_ref').verdict, 'ok');
  assert.ok(fs.existsSync(sheetJpg));

  // 4) ob_fix: refuses overwriting src; trim + speed + splice with audioMaster
  await assert.rejects(() => fixClip({ src: clipA, out: clipA, trim: [0, 1] }), err => err.code === 'INVALID');
  await assert.rejects(() => fixClip({ src: clipA, out: tailPng.replace(/png$/, 'mp4'), trim: { start: 0, end: 1 } }), /trim 须为/);

  const fixedClip = path.join(dir, 'fixed_a.mp4');
  const fixedRes = await fixClip({ src: clipA, out: fixedClip, trim: [0.2, 1.8], speed: 1.1, colorRef: tailPng });
  assert.equal(fixedRes.verified, true);
  assert.ok(fixedRes.duration < 1.7);

  const splicedClip = path.join(dir, 'spliced.mp4');
  const splicedRes = await fixClip({
    out: splicedClip,
    splice: [
      { src: clipA, start: 0, end: 0.9, audioMaster: true },
      { src: clipB, start: 0.2, end: 1.0 }
    ]
  });
  assert.equal(splicedRes.verified, true);
  assert.ok(splicedRes.appliedOps.includes('splice_with_audio_master'));

  // 5) ob_render: dryRun + full single-pass render with BGM ducking, SFX, burn_in subtitles, and NLE export
  const finalMp4 = path.join(dir, 'ep01_final.mp4');
  const timeline = {
    output: { path: finalMp4, aspect: '9:16', resolution: '720p', fps: 24, hwAccel: 'auto', exportNle: 'jianying' },
    look: { grade: 'natural_film', grain: 2, vignette: true },
    audio: { loudnorm: -16, crossfadeMs: 20, roomTone: 'indoor_quiet', bgm: { src: bgmOut, volume: 0.14, ducking: true } },
    subtitles: { mode: 'burn_in', vadAlign: true, avoidEdgePunctuation: true, fontSize: 36 },
    clips: [
      { id: 's01', src: clipA, trim: [0, 1.6], dialogue: '这支针剂不是退烧药。' },
      { id: 's02', src: clipB, trim: [0, 1.5], transitionIn: { type: 'dissolve', duration: 0.25 }, dialogue: '快把它交出来！' }
    ],
    sfx: [{ src: sfxOut, at: 1.4, volume: 0.6 }]
  };

  const dry = await renderTimeline({ timeline, dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.ok, true);
  assert.equal(dry.clipCount, 2);

  const rendered = await renderTimeline({ timeline });
  assert.equal(rendered.ok, true);
  assert.equal(rendered.verified, true);
  assert.ok(fs.existsSync(finalMp4));
  assert.ok(fs.existsSync(rendered.srtPath));
  assert.ok(fs.existsSync(rendered.nlePath));
  assert.equal(rendered.cueCount, 2);
  const finalProbe = await probeMedia(finalMp4);
  assert.ok(finalProbe.video && finalProbe.audio);
  assert.ok(finalProbe.duration > 2.2);

  // Also test FCPXML export in dry+quick render
  const fcpxOut = path.join(dir, 'ep01_fcpx.mp4');
  const fcpxRes = await renderTimeline({
    timeline: {
      output: { path: fcpxOut, aspect: '16:9', resolution: '720p', fps: 24, exportNle: 'fcpxml' },
      subtitles: { mode: 'soft_srt' },
      clips: [{ id: 's01', src: clipA, trim: [0, 1.2], dialogue: '横屏测试。' }]
    }
  });
  assert.match(fs.readFileSync(fcpxRes.nlePath, 'utf8'), /<fcpxml version="1\.9">/);
});

test('字幕分句与避头尾标点换行 & OB_ROOTS 路径沙箱隔离', () => {
  const clauses = splitDialogueClauses('这支针剂不是退烧药。快把它交出来！', 16);
  assert.deepEqual(clauses, ['这支针剂不是退烧药。', '快把它交出来！']);
  const wrapped = wrapAvoidEdgePunctuation('一二三四五六七八九十。后面一句', 10);
  assert.ok(!wrapped.split('\n')[1].startsWith('。'));

  const safeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-root-'));
  try {
    assert.throws(
      () => resolveSafePath('/etc/hosts', { roots: [safeRoot] }),
      err => err.code === 'FORBIDDEN'
    );
  } finally {
    fs.rmSync(safeRoot, { recursive: true, force: true });
  }
});

test('字幕换行避免末尾孤字、自然断句、英文不断词与 ASS 卡拉 OK 换行保持', () => {
  // 17 chars: balanced 9 + 8 instead of 16 + 1 orphan character.
  const orphan = wrapAvoidEdgePunctuation('今天我们来看看这个横屏转竖屏的效果', 16).split('\n');
  assert.deepEqual(orphan, ['今天我们来看看这个', '横屏转竖屏的效果']);

  // 16 chars + trailing closing punctuation stays on one line (no orphan punctuation line).
  assert.equal(wrapAvoidEdgePunctuation('今天我们来看看这个横屏转竖屏效。', 16), '今天我们来看看这个横屏转竖屏效。');
  assert.equal(wrapAvoidEdgePunctuation('今天我们来看看这个横屏转竖屏效。”', 16), '今天我们来看看这个横屏转竖屏效。”');

  // Natural comma break preferred when both halves stay balanced.
  assert.deepEqual(
    wrapAvoidEdgePunctuation('今天天气真好，我们一起去公园散步吧。', 16).split('\n'),
    ['今天天气真好，', '我们一起去公园散步吧。']
  );

  // Reject a comma break that would leave a single-character tail.
  const noTail = wrapAvoidEdgePunctuation('一二三四五六七八九十十一十二十三，啊', 16).split('\n');
  assert.equal(noTail.length, 2);
  assert.ok([...noTail[1]].length >= 4, noTail.join(' | '));

  // Opening quote / bracket never dangles at line end.
  const openQuote = wrapAvoidEdgePunctuation('一二三四五六七八「九十十一十二十三四', 16).split('\n');
  assert.ok(!openQuote[0].endsWith('「'), openQuote.join(' | '));

  // Mixed Chinese + English keeps ASCII words intact.
  const mixed = wrapAvoidEdgePunctuation('这个版本的OpenBacklot太好用了吧', 16).split('\n');
  assert.ok(mixed.some(line => line.includes('OpenBacklot')), mixed.join(' | '));

  // English sentence wraps on spaces without splitting words.
  const en = wrapAvoidEdgePunctuation('The quick brown fox jumps over the lazy dog', 24).split('\n');
  assert.equal(en.length, 2);
  assert.ok(en.every(line => line.length <= 24), en.join(' | '));
  assert.equal(en.join(' '), 'The quick brown fox jumps over the lazy dog');

  // 3-line subtitle balances evenly instead of 16 + 16 + 1.
  const three = wrapAvoidEdgePunctuation('一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥终', 16).split('\n');
  assert.equal(three.length, 3);
  assert.ok([...three[2]].length >= 8, three.join(' | '));

  // Pathological repeated punctuation always terminates.
  assert.ok(wrapAvoidEdgePunctuation('（'.repeat(20), 10).includes('\n'));
  assert.ok(wrapAvoidEdgePunctuation('。'.repeat(20), 10).includes('\n'));

  // Karaoke mode keeps ASS \N line breaks intact instead of splitting \ and N.
  const ass = formatAss([{ start: 0, end: 2, text: '今天我们来看看这个横屏转竖屏的效果' }], { karaoke: true, fontName: 'Custom,Font\nEvil' });
  assert.match(ass, /^Style: Default,Custom Font Evil,/m);
  assert.ok(ass.includes('\\N'), 'ASS 卡拉 OK 应保留完整 \\N 换行符');
  assert.ok(!ass.includes('}\\{\\kf'), '不应把 \\N 拆成单独字符');
});

test('跨平台中文字幕字体探测：macOS / Windows / Linux 与 OB_SUBTITLE_FONT 覆盖', () => {
  assert.equal(detectSubtitleFont({ platform: 'darwin', env: {} }), 'PingFang SC');
  assert.equal(detectSubtitleFont({ platform: 'win32', env: {} }), 'Microsoft YaHei');
  assert.equal(
    detectSubtitleFont({ platform: 'linux', env: {}, listLinuxFonts: () => ['DejaVu Sans', 'WenQuanYi Micro Hei', 'Noto Sans CJK SC'] }),
    'Noto Sans CJK SC'
  );
  assert.equal(
    detectSubtitleFont({ platform: 'linux', env: {}, listLinuxFonts: () => ['WenQuanYi Micro Hei'] }),
    'WenQuanYi Micro Hei'
  );
  assert.equal(
    detectSubtitleFont({ platform: 'linux', env: {}, listLinuxFonts: () => ['Custom Zh Sans'] }),
    'Custom Zh Sans'
  );
  assert.equal(
    detectSubtitleFont({ platform: 'linux', env: {}, listLinuxFonts: () => [] }),
    'Noto Sans CJK SC'
  );
  for (const platform of ['darwin', 'win32', 'linux']) {
    assert.equal(
      detectSubtitleFont({ platform, env: { OB_SUBTITLE_FONT: 'Source Han Sans SC' }, listLinuxFonts: () => [] }),
      'Source Han Sans SC'
    );
  }
});
