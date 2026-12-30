// Handing a cut over to Jianying: a draft without a render, framing and ducking as editable keyframes, and
// texts, effects, subtitles and music that stay in step when the pipeline trims a take.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runFfmpeg } from '../src/ffmpeg.js';
import { buildJianyingDraft, DUCK_LEVEL, duckingEnvelope } from '../src/jianying-draft.js';
import { TOOLS } from '../src/mcp-server.js';
import { removedRanges, rippleLayers } from '../src/ripple.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');
const pipeline = ['inspect', 'safe_fix', 'reinspect', 'render', 'verify'];
const near = (a, b, tolerance = 0.002, note = '') => assert.ok(Math.abs(a - b) <= tolerance, `${note} ${a} ≠ ${b}`);

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 草稿 #1 '"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const file = name => path.join(dir, name);
  const write = (name, data) => fs.writeFileSync(file(name), typeof data === 'string' ? data : JSON.stringify(data));
  const env = { ...process.env, OB_ROOTS: dir, OB_JIANYING_DRAFT_DIR: file('library'), OB_USER_WIKI_DIR: file('wiki') };
  const rpc = (name, args, { failed = false } = {}) => {
    const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } };
    const run = spawnSync(process.execPath, ['--no-warnings', BIN, 'mcp'], { cwd: dir, env, input: JSON.stringify(request) + '\n', encoding: 'utf8', timeout: 180_000 });
    const { result } = JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1));
    assert.equal(Boolean(result.isError), failed, result.content[0].text.slice(0, 600));
    return JSON.parse(result.content[0].text);
  };
  const draft = nlePath => JSON.parse(fs.readFileSync(path.join(nlePath, 'draft_info.json'), 'utf8'));
  return { dir, file, write, rpc, draft, env };
}

const takes = {
  // A moving picture, with a frozen tail if asked. voice: seconds of tone, standing in for speech.
  clip: (out, { d = 2, still = 0, size = '180x320' } = {}) => runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=24:duration=${d}`,
    ...(still ? ['-vf', `tpad=stop_duration=${still}:stop_mode=clone`] : []), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]),
  voice: (out, [from, to], d) => runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=300:duration=${d}`,
    '-af', `volume='between(t,${from},${to})':eval=frame`, out])
};
const track = (content, name) => content.tracks.find(x => x.name === name);
const curve = (segment, property) => segment.common_keyframes.find(k => k.property_type === property)?.keyframe_list.map(k => [k.time_offset / 1e6, k.values[0]]);

const clipSpec = more => ({ id: 'c1', absSrc: path.resolve('a.mp4'), width: 1920, height: 1080, hasAudio: false, sourceDuration: 4,
  trimStart: 0, trimEnd: 4, timelineStart: 0, clipDuration: 4, speed: 1, overlays: [], ...more });
const draftOf = (clips, more) => buildJianyingDraft({ width: 1080, height: 1920, totalDuration: 4, clips, ...more }).draftContent;

test('取景换算：裁切、焦点与推拉在草稿里和成片落在同一位置', () => {
  const [W, H] = [1080, 1920];
  // Where the renderer puts a source point: cover crop with a clamped focus, then zoom and crop.
  const rendered = (point, focus, z, m) => {
    const fill = Math.max(W / 1920, H / 1080);
    const [iw, ih] = [1920 * fill, 1080 * fill];
    const crop = (size, canvas, f) => Math.min(size - canvas, Math.max(0, size * f - canvas / 2));
    const x = point.x * iw - crop(iw, W, focus.x);
    const y = point.y * ih - crop(ih, H, focus.y);
    return [x * z - (W * z - W) * m.x, y * z - (H * z - H) * m.y];
  };
  const drafted = (point, scale, tx, ty) => {
    const fit = Math.min(W / 1920, H / 1080) * scale;
    return [W / 2 + tx * W / 2 + (point.x - 0.5) * 1920 * fit, H / 2 - ty * H / 2 + (point.y - 0.5) * 1080 * fit];
  };
  const focus = { at: 0, x: 0.3, y: 0.5 };
  const motion = { from: { zoom: 1, x: 0.5, y: 0.5 }, to: { zoom: 1.4, x: 0.2, y: 0.9 }, ease: 'inout' };
  const [segment] = track(draftOf([clipSpec({ fit: 'cover', focus: [focus], motion })]), '主画面').segments;
  const [sx, px, py] = ['KFTypeScaleX', 'KFTypePositionX', 'KFTypePositionY'].map(p => curve(segment, p));
  assert.deepEqual([sx, px, py].map(k => k.map(([at]) => at)), [[0, 4], [0, 4], [0, 4]], '只有首尾两个关键帧，方便手调');
  for (const [i, end] of [motion.from, motion.to].entries()) {
    for (const point of [{ x: 0.3, y: 0.5 }, { x: 0.4, y: 0.1 }]) {
      const want = rendered(point, focus, end.zoom, end);
      drafted(point, sx[i][1], px[i][1], py[i][1]).forEach((v, axis) => near(v, want[axis], 1, `第 ${i} 帧`));
    }
  }
  assert.deepEqual([segment.clip.scale.x, segment.clip.transform.x], [sx[0][1], px[0][1]]);

  const plain = track(draftOf([clipSpec({ fit: 'contain' })]), '主画面').segments[0];
  assert.deepEqual([plain.clip.scale, plain.clip.transform, plain.common_keyframes], [{ x: 1, y: 1 }, { x: 0, y: 0 }, []], '没有运镜就没有关键帧');
  const edge = track(draftOf([clipSpec({ fit: 'cover', focus: [{ at: 0, x: 0, y: 0.5 }] })]), '主画面').segments[0];
  near(edge.clip.transform.x, (1920 * 1920 / 1080 - 1080) / 1080, 0.001, '焦点贴边时不露黑边');
  assert.deepEqual(edge.common_keyframes, []);

  const followed = track(draftOf([clipSpec({ fit: 'cover', focus: [{ at: 0, x: 0.4, y: 0.5 }, { at: 1.5, x: 0.6, y: 0.5 }] })]), '主画面').segments[0];
  assert.deepEqual(curve(followed, 'KFTypePositionX').map(([at]) => at), [0, 1.5, 4]);
  assert.equal(curve(followed, 'KFTypeScaleX'), undefined);
});

test('推拉遇到叠化：前一段被转场截短后，关键帧仍落在片段内', () => {
  const motion = { from: { zoom: 1, x: 0.5, y: 0.5 }, to: { zoom: 2, x: 0.5, y: 0.5 }, ease: 'linear' };
  const content = draftOf([clipSpec({ motion }), clipSpec({ timelineStart: 3, transitionIn: { type: 'dissolve', duration: 1 }, dissolveDur: 1 })], { totalDuration: 7 });
  const [first] = track(content, '主画面').segments;
  assert.equal(first.target_timerange.duration, 3_000_000);
  assert.deepEqual(curve(first, 'KFTypeScaleX'), [[0, 1], [3, 1.75]]);
});

test('变速或掐过头的素材：关键帧按素材里的时间写，首尾正好落在所用片段的两端', () => {
  const motion = { from: { zoom: 1, x: 0.5, y: 0.5 }, to: { zoom: 1.6, x: 0.5, y: 0.5 }, ease: 'linear' };
  const times = more => {
    const [segment] = track(draftOf([clipSpec({ sourceDuration: 20, motion, ...more })]), '主画面').segments;
    return { at: curve(segment, 'KFTypeScaleX'), source: segment.source_timerange };
  };
  assert.deepEqual(times({ trimEnd: 8, speed: 2 }).at, [[0, 1], [8, 1.6]], '两倍速：到素材第 8 秒，也就是片段末尾');
  assert.deepEqual(times({ trimStart: 3, trimEnd: 7 }).at, [[3, 1], [7, 1.6]], '原速但从第 3 秒起剪');
  assert.deepEqual(times({ trimStart: 3, trimEnd: 5, speed: 0.5 }).at, [[3, 1], [5, 1.6]], '慢放');
  const odd = times({ trimStart: 1.234, trimEnd: 8.901, speed: 7.667 / 4 });
  near(odd.at[1][0], (odd.source.start + odd.source.duration) / 1e6, 0.00001);

  const focus = [{ at: 0, x: 0.4, y: 0.5 }, { at: 1.5, x: 0.6, y: 0.5 }];
  const followed = track(draftOf([clipSpec({ sourceDuration: 20, trimStart: 3, trimEnd: 11, speed: 2, fit: 'cover', focus })]), '主画面').segments[0];
  assert.deepEqual(curve(followed, 'KFTypePositionX').map(([at]) => at), [3, 6, 11], '中途的取景点也换算');

  const next = clipSpec({ timelineStart: 3, transitionIn: { type: 'dissolve', duration: 1 }, dissolveDur: 1 });
  const [cut] = track(draftOf([clipSpec({ sourceDuration: 20, trimStart: 2, trimEnd: 10, speed: 2, motion }), next]), '主画面').segments;
  assert.deepEqual(curve(cut, 'KFTypeScaleX'), [[2, 1], [8, 1.45]], '被转场截短后仍对齐');

  const [music] = draftOf([clipSpec()], { bgmTracks: [{ absSrc: path.resolve('a.mp3'), from: 20, volume: 0.4, duration: 60, duckRanges: [[1, 2]] }] })
    .tracks.find(x => x.type === 'audio').segments;
  assert.deepEqual(curve(music, 'KFTypeVolume').map(([at]) => at), [20.85, 21, 22, 22.35], '配乐从第 20 秒起播');
});

test('配乐避让：有人说话时压低，短停顿不来回起伏，头尾不越界', () => {
  const at = (ranges, more) => duckingEnvelope(ranges, { duration: 10, volume: 0.4, ...more }).map(p => p.map(v => Number(v.toFixed(3))));
  const low = Number((0.4 * DUCK_LEVEL).toFixed(3));
  assert.deepEqual(at([[2, 3], [3.5, 5]]), [[1.85, 0.4], [2, low], [5, low], [5.35, 0.4]]);
  assert.deepEqual(at([[0, 10]]), [[0, low], [10, low]]);
  assert.deepEqual(at([[1, 2], [6, 7]], { start: 4 }), [[1.85, 0.4], [2, low], [3, low], [3.35, 0.4]], '配乐从第 4 秒才开始');
  assert.deepEqual(at([]), []);
  for (const ranges of [[[0.05, 1], [2, 9.9]], [[1, 2], [2.81, 4]]]) {
    const times = at(ranges).map(p => p[0]);
    assert.deepEqual(times, [...times].sort((a, b) => a - b));
    assert.ok(times[0] >= 0 && times.at(-1) <= 10);
  }
  const content = draftOf([clipSpec()], { bgmTracks: [{ absSrc: path.resolve('a.mp3'), volume: 0.4, duration: 9, duckRanges: [[1, 2]] }, { absSrc: path.resolve('b.mp3'), volume: 0.2, duration: 9, name: '氛围' }] });
  const music = content.tracks.filter(x => x.type === 'audio').flatMap(x => x.segments);
  assert.deepEqual(music.map(s => Boolean(curve(s, 'KFTypeVolume'))), [true, false]);
});

test('剪掉坏头尾时：文字、音效、字幕、配乐进出点跟着画面走，会受损的点名', () => {
  const item = (start, end) => ({ start, end, map: { out: s => s } });
  const items = [item(0, 4), item(4, 8), item(8, 12)];
  const ranges = removedRanges(items, [{ clip: 1, trim: [0, 3] }, { clip: 2, trim: [0.5, 4] }]);
  assert.deepEqual(ranges, [{ clip: 1, start: 3, end: 4 }, { clip: 2, start: 4, end: 4.5 }]);
  const tl = {
    texts: [{ text: '片名', start: 0, end: 2 }, { text: '跨段', start: 2, end: 7 }, { text: '默认时长', start: 9 }],
    sfx: [{ src: 'a.wav', at: 1 }, { src: 'b.wav', at: 4 }, { src: 'c.wav', at: 8 }],
    audio: { bgm: { src: 'm.mp3', volume: 0.2 }, bgmTracks: [{ src: 'n.mp3', start: 8, end: 12 }], voiceover: { src: 'v.wav', at: 9 } },
    subtitles: { cues: [{ start: 8, end: 9, text: '第三段' }] }
  };
  const before = structuredClone(tl);
  const { timeline, moved, blocked } = rippleLayers(tl, ranges, { voiceDurations: [2] });
  assert.deepEqual(tl, before, '不改传入的时间线');
  assert.deepEqual(timeline.texts, [{ text: '片名', start: 0, end: 2 }, { text: '跨段', start: 2, end: 5.5 }, { text: '默认时长', start: 7.5 }]);
  assert.deepEqual(timeline.sfx.map(s => s.at), [1, 3, 6.5], '压在切点上的音效仍在切点');
  assert.deepEqual(timeline.audio, { bgm: { src: 'm.mp3', volume: 0.2 }, bgmTracks: [{ src: 'n.mp3', start: 6.5, end: 10.5 }], voiceover: { src: 'v.wav', at: 7.5 } });
  assert.deepEqual(timeline.subtitles.cues, [{ start: 6.5, end: 7.5, text: '第三段' }]);
  assert.deepEqual([moved, blocked.size], [7, 0]);

  const hurt = (layers, details) => [...rippleLayers(layers, ranges, details).blocked];
  assert.deepEqual(hurt({ sfx: [{ at: 3.5 }] }), [[1, ['sfx']]]);
  assert.deepEqual(hurt({ texts: [{ start: 3.1, end: 4 }] }), [[1, ['texts']]]);
  assert.deepEqual(hurt({ subtitles: { srtPath: 'x.srt' } }, { cues: [{ start: 4, end: 4.6, text: '短' }] }), [[2, ['subtitles']]]);
  assert.deepEqual(hurt({ audio: { narration: 'v.wav' } }, { voiceDurations: [12] }), [[1, ['voiceover']], [2, ['voiceover']]], '旁白不能被剪短');
});

test('只出草稿（标准 MCP stdio）：不渲染视频，关键帧齐全，装进草稿库；预览也写草稿但不安装', async t => {
  const { dir, file, write, rpc, draft } = project(t);
  await Promise.all([takes.clip(file('a.mp4'), { d: 3, size: '320x180' }), takes.clip(file('b.mp4')), takes.voice(file('v.wav'), [1, 2], 3), takes.voice(file('m.wav'), [0, 5], 5)]);
  write('timeline.json', {
    output: { path: '成片.mp4', resolution: '720p', nleInstall: true, nleDraftName: '测试 草稿' },
    clips: [{ src: 'a.mp4', fit: 'cover', motion: { to: { zoom: 1.2 } }, overlays: [{ src: 'b.mp4', widthRatio: 0.3 }] }, { src: 'b.mp4', look: { grade: 'vivid' } }],
    audio: { voiceover: 'v.wav', bgm: { src: 'm.wav', volume: 0.2 } },
    subtitles: { cues: [{ start: 1, end: 2, text: '你好' }], fontSize: 48 }
  });
  const args = { timelinePath: 'timeline.json', draftOnly: true };
  const only = rpc('ob_render', args);
  assert.deepEqual([only.done, only.ok, only.draftOnly, only.outputPath, only.duration], [true, true, true, undefined, 5]);
  assert.match(only.qcWarnings.join(), /没有带上调色/);
  assert.ok(!fs.readdirSync(dir).some(name => name.endsWith('.mp4') && !['a.mp4', 'b.mp4'].includes(name)), '没有产出视频');
  assert.deepEqual(fs.readdirSync(file('library')), ['测试 草稿']);
  const content = draft(only.nlePath);
  const main = track(content, '主画面').segments[0];
  near(main.clip.scale.x, (1280 / 180) / (720 / 320), 0.001);
  assert.equal(curve(main, 'KFTypeScaleX').length, 2);
  const volume = curve(content.tracks.find(x => x.type === 'audio' && x.segments[0].common_keyframes.length).segments[0], 'KFTypeVolume');
  assert.equal(volume.length, 4);
  near(volume[1][0], 1, 0.15);
  near(volume[2][0], 2, 0.15);

  const preview = rpc('ob_render', { ...(({ draftOnly, ...rest }) => rest)(args), preview: true, finish: true });
  assert.equal(preview.done, true);
  assert.equal(preview.nlePath, null, '没有要求导出工程');
  const tl = JSON.parse(fs.readFileSync(file('timeline.json'), 'utf8'));
  tl.output.exportNle = 'jianying';
  write('timeline.json', tl);
  const both = rpc('ob_render', { timelinePath: 'timeline.json', preview: true, finish: true });
  assert.ok(fs.existsSync(both.outputPath));
  assert.equal(both.nleInstalledPath, undefined);
  assert.match(both.qcWarnings.join(), /没有装进剪映/);
  assert.deepEqual(fs.readdirSync(file('library')), ['测试 草稿'], '预览不往草稿库里堆副本');
  const small = draft(both.nlePath);
  assert.deepEqual(small.canvas_config, content.canvas_config, '草稿按成片尺寸，不按预览尺寸');
  const shape = c => c.tracks.map(x => x.segments.map(s => [s.clip, s.volume, s.target_timerange, s.common_keyframes.map(k => k.keyframe_list.map(f => [f.time_offset, f.values]))]));
  assert.deepEqual(shape(small), shape(content));
  assert.deepEqual(small.materials.texts.map(x => x.font_size), content.materials.texts.map(x => x.font_size));

  for (const more of [{ preview: true }, { dryRun: true }]) assert.equal(rpc('ob_render', { ...args, ...more }, { failed: true }).error.code, 'INVALID');
  write('sound.json', { output: { path: 'mix.mp3' }, clips: [{ src: 'v.wav' }] });
  assert.match(rpc('ob_render', { timelinePath: 'sound.json', draftOnly: true }, { failed: true }).error.message, /纯音频/);
  tl.output.exportNle = 'otio';
  write('timeline.json', tl);
  assert.equal(path.extname(rpc('ob_render', { ...args, detail: 'summary' }).nlePath), '.otio');
  const { handoffPath, handoffError } = rpc('ob_render', { ...args, detail: 'handoff' });
  assert.equal(handoffError, undefined);
  assert.equal(rpc('ob_compile', { handoffPath }).stale, false);
});

test('一键流程（标准 MCP stdio）：有文字、音效、字幕和配乐也能自动剪坏尾巴，时间一起前移；会伤到旁白时才停', async t => {
  const { file, write, rpc, draft } = project(t);
  await Promise.all([takes.clip(file('a.mp4'), { d: 2.5, still: 1.5 }), takes.clip(file('b.mp4')), takes.voice(file('ding.wav'), [0, 0.3], 0.4),
    takes.voice(file('m.wav'), [0, 8], 8), takes.voice(file('v.wav'), [0.2, 5.5], 5.8)]);
  const srt = '1\n00:00:04,200 --> 00:00:05,200\n第二段\n';
  write('字幕.srt', srt);
  const base = {
    output: { path: 'film.mp4', resolution: '540p', exportNle: 'jianying' }, clips: [{ src: 'a.mp4' }, { src: 'b.mp4' }],
    texts: [{ text: '第二段标题', start: 4.2, end: 5.4 }], sfx: [{ src: 'ding.wav', at: 4 }], audio: { bgm: { src: 'm.wav', volume: 0.2 } }, subtitles: { srtPath: '字幕.srt' }
  };
  write('timeline.json', base);
  const saved = fs.readFileSync(file('timeline.json'), 'utf8');
  const args = { timelinePath: 'timeline.json', pipeline, finish: true };
  const quick = rpc('ob_render', { ...args, draftOnly: true });
  assert.deepEqual([quick.done, quick.repaired, quick.realigned], [true, 1, 3], JSON.stringify(quick).slice(0, 800));
  const cut = quick.checks[0].trim[1];
  assert.ok(cut > 2.3 && cut < 3, String(cut));
  const content = draft(quick.nlePath);
  const starts = name => track(content, name).segments[0].target_timerange.start / 1e6;
  near(starts('文字'), 4.2 - (4 - cut), 0.05);
  near(starts('字幕'), 4.2 - (4 - cut), 0.05);
  near(starts('音效'), cut, 0.05);
  assert.equal(content.duration, Math.round((cut + 2) * 1e6));

  const film = rpc('ob_render', args);
  assert.deepEqual([film.done, film.ok, film.realigned], [true, true, 3]);
  near(film.duration, cut + 2, 0.15);
  assert.match(fs.readFileSync(film.srtPath, 'utf8'), /00:00:02,\d+ -->/);
  assert.deepEqual([fs.readFileSync(file('字幕.srt'), 'utf8'), fs.readFileSync(file('timeline.json'), 'utf8')], [srt, saved], '原字幕和时间线不变');

  // Shifted times written over the subtitle file they came from would be shifted again next time.
  write('film.srt', srt);
  write('own.json', { ...base, subtitles: { srtPath: 'film.srt' } });
  const own = rpc('ob_render', { ...args, timelinePath: 'own.json' });
  assert.deepEqual([own.reason, own.checks[0].affects, own.suggestedOps], ['REVIEW_TRIM', ['subtitles'], undefined]);
  assert.equal(fs.readFileSync(file('film.srt'), 'utf8'), srt);

  write('voice.json', { ...base, audio: { voiceover: 'v.wav' }, subtitles: { mode: 'none' } });
  const stopped = rpc('ob_render', { ...args, timelinePath: 'voice.json' });
  assert.deepEqual([stopped.reason, stopped.checks[0].affects, stopped.suggestedOps], ['REVIEW_TRIM', ['voiceover'], undefined]);
});

test('PPT 与合成配乐不再列入工具说明，旧调用仍可用（标准 MCP stdio）', t => {
  const { file, rpc } = project(t);
  const synth = TOOLS.find(x => x.name === 'ob_synth');
  const modes = synth.inputSchema.properties.mode.enum;
  assert.ok(!modes.includes('ppt') && !modes.includes('score') && modes.includes('sfx') && modes.includes('product'));
  assert.doesNotMatch(JSON.stringify(synth), /ppt|score/i);
  assert.equal(rpc('ob_synth', { mode: 'score', style: 'guofeng', bpm: 90, duration: 1, out: 'music.wav' }).mode, 'score');
  rpc('ob_synth', { mode: 'ppt', deck: { title: 'Deck', slides: [{ layout: 'cover', title: 'Deck' }] }, out: 'deck.pptx' });
  assert.ok(fs.existsSync(file('music.wav')) && fs.existsSync(file('deck.pptx')));
});

test('再次导出：没动过的剪映草稿原位更新；改过的先保住，nleReplace 才替换并备份', async t => {
  const { file, write, rpc, draft } = project(t);
  await takes.clip(file('a.mp4'), { d: 3, size: '320x180' });
  const args = { timelinePath: 'timeline.json', draftOnly: true };
  const put = (text, output = {}) => write('timeline.json', {
    output: { path: '成片.mp4', resolution: '720p', nleInstall: true, nleDraftName: '口播 草稿', ...output },
    clips: [{ src: 'a.mp4' }], subtitles: { cues: [{ start: 1, end: 2, text }] }
  });
  const library = () => fs.readdirSync(file('library')).filter(n => n !== 'root_meta_info.json').sort();
  const store = () => JSON.parse(fs.readFileSync(path.join(file('library'), 'root_meta_info.json'), 'utf8')).all_draft_store;
  const says = (dir, text) => JSON.stringify(draft(dir)).includes(text);
  fs.mkdirSync(file('library'), { recursive: true });
  fs.writeFileSync(path.join(file('library'), 'root_meta_info.json'), JSON.stringify({ all_draft_store: [{ draft_id: 'OTHER', draft_name: '别的草稿' }] }));

  put('第一版');
  const first = rpc('ob_render', args);
  const id = draft(first.nleInstalledPath).id;
  put('第二版');
  const second = rpc('ob_render', args);
  assert.equal(second.nleInstalledPath, first.nleInstalledPath);
  assert.match(second.qcWarnings.join(), /已更新剪映里原来的草稿/);
  assert.deepEqual(library(), ['口播 草稿']);
  assert.ok(says(first.nleInstalledPath, '第二版') && !says(first.nleInstalledPath, '第一版'));
  assert.equal(draft(first.nleInstalledPath).id, id, '草稿编号不变');
  assert.deepEqual(store().map(d => d.draft_name), ['口播 草稿', '别的草稿']);
  assert.equal(store()[0].draft_id, id);
  assert.ok(!fs.readdirSync(first.nleInstalledPath).some(n => /installed|before/.test(n)), '记录只留在项目里');

  // Somebody works on it in Jianying.
  const content = path.join(first.nleInstalledPath, 'draft_content.json');
  fs.writeFileSync(content, JSON.stringify({ ...JSON.parse(fs.readFileSync(content, 'utf8')), edited: '手工改动' }));
  put('第三版');
  const third = rpc('ob_render', args);
  assert.match(third.qcWarnings.join(), /改动过，为保住改动另存/);
  assert.deepEqual(library(), ['口播 草稿', '口播 草稿 (2)']);
  assert.match(fs.readFileSync(content, 'utf8'), /手工改动/);

  const newest = path.join(third.nleInstalledPath, 'draft_info.json');
  fs.appendFileSync(newest, ' ');
  put('第四版', { nleReplace: true });
  const fourth = rpc('ob_render', args);
  assert.equal(fourth.nleInstalledPath, third.nleInstalledPath);
  assert.ok(says(fourth.nleInstalledPath, '第四版'));
  assert.deepEqual(library(), ['口播 草稿', '口播 草稿 (2)']);
  const kept = fs.readdirSync(path.dirname(fourth.nlePath)).filter(n => n.includes('_replaced_'));
  assert.equal(kept.length, 1);
  assert.ok(says(path.join(path.dirname(fourth.nlePath), kept[0]), '第三版'), '改过的旧版留在项目里');

  // Another name is another draft; one deleted by hand is made again.
  put('第五版', { nleDraftName: '新名字' });
  rpc('ob_render', args);
  assert.deepEqual(library(), ['口播 草稿', '口播 草稿 (2)', '新名字'].sort());
  fs.rmSync(path.join(file('library'), '新名字'), { recursive: true });
  assert.ok(fs.existsSync(rpc('ob_render', args).nleInstalledPath));
});

test('字幕压住文字层：预检就指出是哪一层；marginBottom 按离底比例算安全区', async t => {
  const { file, write, rpc } = project(t);
  await takes.clip(file('a.mp4'), { d: 3, size: '320x180' });
  const timeline = {
    output: { path: '成片.mp4', visualReview: true, platformSafeZone: 'douyin' }, clips: [{ src: 'a.mp4' }],
    texts: [{ text: '图片来源：馆藏', y: 0.74, start: 0, end: 3 }, { text: '标题', y: 0.2, start: 0, end: 3 }],
    subtitles: { mode: 'burn_in', y: 0.76, cues: [{ start: 1, end: 2, text: '压力要看这里' }] }
  };
  write('timeline.json', timeline);
  const check = () => rpc('ob_render', { timelinePath: 'timeline.json', dryRun: true });
  assert.deepEqual(check().visualIssues, [{ code: 'SUBTITLE_OVERLAP', layers: [1], cues: 1, start: 1, end: 2 }]);
  timeline.texts[0].y = 0.3;
  timeline.subtitles = { ...timeline.subtitles, y: undefined, marginBottom: 0.24 };
  write('timeline.json', timeline);
  const clean = check();
  assert.deepEqual(clean.visualIssues, []);
  assert.doesNotMatch(clean.warnings.join(), /遮挡区/);
});
