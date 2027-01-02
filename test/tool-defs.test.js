// Tool definitions are what agents read to pick and fill in a call. MCP clients also validate every
// reply against outputSchema, so the second test checks real replies over standard stdio.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fileFingerprint } from '../src/cache.js';
import { locateTools, runFfmpeg } from '../src/ffmpeg.js';
import { TOOLS } from '../src/mcp-server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');
const HINTS = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'];

test('工具定义：参数与返回字段都有说明，标注齐全，写明边界与覆盖行为', () => {
  const names = TOOLS.map(t => t.name);
  for (const t of TOOLS) {
    assert.ok(t.title && t.title !== t.name, `${t.name} 缺少 title`);
    assert.ok(t.description.length >= 200 && t.description.length <= 1200, `${t.name} 描述长度 ${t.description.length}`);
    for (const [kind, schema] of [['参数', t.inputSchema], ['返回字段', t.outputSchema]]) {
      assert.equal(schema.type, 'object');
      for (const [key, prop] of Object.entries(schema.properties)) {
        assert.ok(prop.description?.trim(), `${t.name} 的${kind} ${key} 没有说明`);
      }
    }
    for (const key of t.inputSchema.required ?? []) assert.ok(t.inputSchema.properties[key]);
    // Replies differ by mode and detail, and errors carry only `error`: a closed schema would reject them.
    assert.equal(t.outputSchema.required, undefined);
    assert.equal(t.outputSchema.additionalProperties, undefined);
    for (const hint of HINTS) assert.equal(typeof t.annotations[hint], 'boolean', `${t.name} 缺少 ${hint}`);
    assert.ok(names.some(n => n !== t.name && t.description.includes(n)) || t.name === 'ob_wiki', `${t.name} 未说明与其他工具的分工`);
    for (const [ref] of t.description.matchAll(/\bob_[a-z]+\b/g)) assert.ok(names.includes(ref), `${t.name} 提到不存在的 ${ref}`);
    if (t.inputSchema.properties.out) assert.match(t.description, /replaced/, `${t.name} 未说明会替换同名输出`);
  }
  const hint = (name, key) => TOOLS.find(t => t.name === name).annotations[key];
  for (const name of ['ob_wiki', 'ob_inspect', 'ob_frame', 'ob_fix', 'ob_synth', 'ob_render']) assert.equal(hint(name, 'destructiveHint'), true);
  assert.equal(hint('ob_synth', 'openWorldHint'), true, 'edge-tts 会联网');
});

function typeOk(type, value) {
  if (type === 'array') return Array.isArray(value);
  if (type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
  if (type === 'integer') return Number.isInteger(value);
  return typeof value === type;
}

function connect(env) {
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  createInterface({ input: child.stdout }).on('line', line => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    waiting.get(msg.id)?.(msg);
    waiting.delete(msg.id);
  });
  let id = 0;
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    const timer = setTimeout(() => reject(new Error(`${method} 超时`)), 120_000);
    waiting.set(n, msg => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
  });
  return { child, request };
}

test('标准 MCP stdio：8 个工具各种回执的真实返回都符合 outputSchema', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 定义 '));
  const { child, request } = connect({ OB_USER_WIKI_DIR: path.join(dir, 'wiki'), OB_BUDGET_PATH: undefined,
    OB_RENDER_BUDGET_SEC: '0', OB_INSPECT_BUDGET_SEC: '0', OB_RENDER_SEGMENT_SEC: '0.5' });
  t.after(() => {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await request('initialize', { protocolVersion: '2025-06-18' });
  const { tools } = (await request('tools/list')).result;
  assert.deepEqual(tools, JSON.parse(JSON.stringify(TOOLS)), 'tools/list 应原样给出定义');

  const seen = Object.fromEntries(tools.map(tool => [tool.name, new Set()]));
  const call = async (name, args, fails = false) => {
    const { result } = await request('tools/call', { name, arguments: args });
    const data = result.structuredContent;
    const label = `${name} ${JSON.stringify(args).slice(0, 160)}`;
    assert.equal(Boolean(result.isError), fails, `${label}: ${result.content[0].text.slice(0, 300)}`);
    const tool = tools.find(x => x.name === name);
    for (const key of Object.keys(args)) assert.ok(tool.inputSchema.properties[key], `${label}: 未声明参数 ${key}`);
    for (const [key, prop] of Object.entries(tool.outputSchema.properties)) {
      if (!Object.hasOwn(data, key)) continue;
      seen[name].add(key);
      if (prop.type) assert.ok(typeOk(prop.type, data[key]), `${label}: ${key} 应为 ${prop.type}，实际 ${JSON.stringify(data[key])?.slice(0, 80)}`);
    }
    return data;
  };
  const file = name => path.join(dir, name);
  const writeJson = (name, data) => { fs.writeFileSync(file(name), JSON.stringify(data)); return file(name); };

  await call('ob_env', {});

  const page = { category: 'preferences', slug: 'pace' };
  await call('ob_wiki', { action: 'write', ...page, body: 'Fast cuts. See [[entities/nobody]].', tags: ['edit'] });
  await call('ob_wiki', { action: 'write', ...page, body: 'More.', mode: 'append' });
  await call('ob_wiki', { action: 'index' });
  await call('ob_wiki', { action: 'productions' });
  await call('ob_wiki', { action: 'search', query: 'cuts' });
  await call('ob_wiki', { action: 'read', ...page });
  await call('ob_wiki', { action: 'lint' });
  await call('ob_wiki', { action: 'forget', ...page });
  await call('ob_wiki', { action: 'read', ...page }, true);

  const clip = file('a.mp4');
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=180x320:rate=24:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip]);

  const shotsPath = writeJson('shots.json', [{ id: 's1', action: 'walk' }, { id: 's2', action: 'run', dependsOn: 's1' }, { id: 's3' }]);
  await call('ob_compile', { shotsPath });
  const { reportPath } = await call('ob_compile', { shotsPath, detail: 'summary' });
  await call('ob_compile', { shotsPath, detail: 'compact' });
  await call('ob_compile', { reportPath, section: 'compiled', id: 's1' });
  await call('ob_compile', { reportPath, section: 'compiled', limit: 3, detail: 'compact' });
  const { handoffPath } = await call('ob_compile', { shotsPath, detail: 'handoff', brief: 'check' });
  await call('ob_compile', { handoffPath });
  const budgetPath = writeJson('budget.json', { run: 'defs', maxCalls: 1 });
  await call('ob_compile', { shotsPath, budgetPath });
  await call('ob_compile', { budgetPath });

  await call('ob_inspect', { inputs: [{ path: clip, id: 'a', expectedDuration: 9 }], contactSheetOut: file('sheet.jpg'), transcribe: 'false' });
  for (const detail of ['summary', 'compact', 'handoff']) await call('ob_inspect', { path: clip, transcribe: 'false', detail });

  await call('ob_inspect', { path: clip, transcribe: 'false', budgetPath });
  // No time budget: only the files already started are checked, the rest needs another call.
  const batch = Array.from({ length: 6 }, (_, i) => ({ path: file(`b${i}.mp4`) }));
  for (const b of batch) fs.copyFileSync(clip, b.path);
  assert.equal((await call('ob_inspect', { inputs: batch, transcribe: 'false' })).pending, true);
  // Storyboard-driven check: one shot has two takes, one has none.
  fs.mkdirSync(file('takes'));
  for (const name of ['s1.mp4', 's1_2.mp4']) fs.copyFileSync(clip, path.join(dir, 'takes', name));
  const boardPath = writeJson('board.json', [{ id: 's1', duration: 2, action: 'walk', line: 'Hello there' }, { id: 's2', action: 'run' }]);
  for (const detail of ['full', 'summary', 'compact']) await call('ob_inspect', { inputs: [{ shotsPath: boardPath }], transcribe: 'false', detail });
  const cut = await call('ob_render', { timelinePath: file('rough.json'), ops: [{ op: 'from_shots', shotsPath: 'board.json', partial: true }] });
  assert.equal(cut.fromShots.clips, 1);
  await call('ob_render', { timelinePath: file('rough.json'), ops: [{ op: 'merge', fragments: [{ clips: [{ id: 's1', note: 'merged' }] }] }] });
  const otioOut = await call('ob_render', { timelinePath: file('rough.json'), draftOnly: true });
  await call('ob_render', { timelinePath: file('from-nle.json'), ops: [{ op: 'from_nle', nlePath: otioOut.nlePath }] });

  await call('ob_frame', { mode: 'tail', src: clip, out: file('tail.png') });
  await call('ob_frame', { mode: 'times', src: clip, times: [0, 1], out: file('t.png') });
  // Pad filename so 12 frame paths exceed maxBytes=1024 even on short /tmp paths (Linux).
  await call('ob_frame', { mode: 'times', src: clip, times: Array.from({ length: 12 }, (_, i) => i / 10), out: file(`many-${'x'.repeat(80)}.png`), detail: 'compact', maxBytes: 1024 });
  await call('ob_frame', { mode: 'extract_audio', src: clip, out: file('voice.wav') });
  await call('ob_frame', { mode: 'slice_grid', src: file('tail.png'), grid: { cols: 2, rows: 2 }, out: file('g.png') });
  const odd = await call('ob_frame', { mode: 'slice_grid', src: file('tail.png'), grid: { cols: 2, rows: 1, aspect: '9:16' }, out: file('odd.png') });
  assert.equal(odd.warnings.length, 1);
  await call('ob_frame', { mode: 'pair', src: clip, compareSrc: clip, out: file('pair.jpg') });
  await call('ob_frame', { mode: 'seam', src: clip, compareSrc: clip, out: file('seam.mp4') });
  await call('ob_frame', { mode: 'join', src: clip, compareSrc: clip, times: [0], out: file('join.jpg') });
  const castBoardPath = writeJson('cast_shots.json', [{ id: 's1', duration: 2, characters: ['Lead'], action: 'walk' }]);
  const castFilePath = writeJson('cast.json', { Lead: { look: 'short hair', ref: 'tail.png' } });
  await call('ob_frame', { mode: 'cast_sheet', src: castBoardPath, compareSrc: castFilePath, out: file('cast_sheet.jpg') });
  await call('ob_frame', { mode: 'scenes', src: clip, out: file('scenes.jpg') });
  await call('ob_frame', { mode: 'scenes', src: clip, detail: 'compact' });
  await call('ob_frame', { mode: 'similar', src: file('tail.png'), compareSrc: clip });
  await call('ob_frame', { mode: 'sync', src: clip, compareSrc: file('voice.wav') });

  await call('ob_fix', { src: clip, out: file('fixed.mp4'), cuts: [[0.5, 1]], speed: 1.25 });
  await call('ob_fix', { src: clip, out: file('dubbed.mp4'), dub: file('voice.wav'), dubFit: true, audioShift: 0.05 });
  await call('ob_fix', { splice: [{ src: clip, start: 0, end: 1, audioMaster: true }, { src: clip, start: 1, end: 2 }], out: file('spliced.mp4') });
  await call('ob_fix', { src: clip, out: clip }, true);
  // A figure almost in the colour of its backdrop: usable, with a warning to look at the edge.
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xd2c5c9:s=180x320:r=12:d=1', '-f', 'lavfi', '-i', 'color=c=0xdec5be:s=60x200:r=12:d=1',
    '-filter_complex', '[0:v][1:v]overlay=x=40+40*t:y=80', '-c:v', 'libx264', '-crf', '10', '-pix_fmt', 'yuv420p', file('pale.mp4')]);
  await call('ob_fix', { src: file('pale.mp4'), out: file('scene.png'), trim: [0.5, 0.6], backdrop: { src: clip } });

  // Left out of the definitions, kept for older callers.
  await call('ob_synth', { mode: 'score', out: file('score.wav'), duration: 4 });
  await call('ob_synth', { mode: 'sfx', out: file('hit.wav') });
  await call('ob_synth', { mode: '25d', image: file('tail.png'), out: file('move.mp4'), duration: 0.5, resolution: '720p' });
  const hasChrome = Boolean(locateTools().chrome);
  if (hasChrome) {
    const html = '<body><script>throw new Error("boom"); window.__obSeek = () => {};</script></body>';
    const broken = await call('ob_synth', { mode: 'html', html, out: file('broken.mp4'), duration: 0.5, fps: 12, resolution: '720p' });
    assert.match(broken.warnings[0], /boom/);
    fs.writeFileSync(file('card.html'), '<body><script>document.body.style.background=(window.__obParams&&window.__obParams.bg)||"#000";</script></body>', 'utf8');
    const recipePath = writeJson('card.recipe.json', { name: 'card-demo', kind: 'html', entry: 'card.html', duration: 0.5, fps: 12, resolution: '540p', defaults: { bg: '#224466' } });
    const rec = await call('ob_synth', { mode: 'html', htmlPath: recipePath, params: { bg: '#336699' }, out: file('recipe.mp4') });
    const scenes = [{ id: 'a', html: '<p style="position:absolute;top:70%">字</p>' }, { id: 'b', html: '<b>b</b>' }];
    const stills = await call('ob_synth', { mode: 'html', scenes, times: [0], subtitles: { y: 0.76 }, duration: 0.5, resolution: '540p', out: file('stills.jpg') });
    assert.equal(stills.stills, 2);
    const batch = await call('ob_synth', { mode: 'html', scenes, duration: 0.5, resolution: '540p', out: file('batch') });
    assert.equal(batch.scenes.length, 2);
    assert.equal(rec.recipe, 'card-demo');
  }
  await call('ob_synth', { mode: 'animatic', slides: [{ image: file('tail.png'), duration: 0.5 }], out: file('animatic.mp4') });
  await call('ob_frame', { mode: 'beats', src: file('score.wav') });
  await call('ob_frame', { mode: 'beats', src: file('score.wav'), out: file('hits.json') });
  await call('ob_frame', { mode: 'music_video', src: file('score.wav'), out: file('mv.json') });

  const timelinePath = writeJson('timeline.json', {
    output: { path: 'film.mp4', resolution: '540p', visualReview: true },
    clips: [{ src: 'a.mp4', trim: [0, 1], dialogue: 'Hello' }, { src: 'a.mp4', trim: [1, 2] }]
  });
  for (const detail of ['full', 'summary', 'compact']) await call('ob_compile', { timelinePath, detail });
  const { rev } = await call('ob_render', { timelinePath, ops: [] });
  await call('ob_render', { timelinePath, ops: [{ op: 'set', clip: 1, end: 0.8 }], expect: rev, detail: 'compact' });
  await call('ob_render', { timelinePath, ops: [{ op: 'undo' }] });
  await call('ob_render', { timelinePath, ops: [], expect: 'stale' }, true);
  assert.deepEqual((await call('ob_render', { timelinePath, dryRun: true })).visualIssues, []);
  // A talk cut to its script, with music under it.
  const talk = file('talk.mp4');
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=180x320:rate=24:duration=4',
    '-f', 'lavfi', '-i', "aevalsrc='between(t,0.4,3.4)*0.5*sin(2*PI*440*t)*abs(sin(PI*t*(2.5+sin(t*1.7))))':s=48000:d=4", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', talk]);
  const words = [...'大家好今天说说怎么剪口播视频吧'].map((w, i) => ({ s: 0.4 + i * 0.2, e: 0.6 + i * 0.2, w, p: 0.9 }));
  fs.mkdirSync(file('.ob-cache/transcripts'), { recursive: true });
  writeJson('.ob-cache/transcripts/talk.mp4-fixture.json', { v: 3, file: fileFingerprint(talk), language: 'zh', text: '', segments: [{ start: 0.4, end: 3.4, text: words.map(w => w.w).join(''), words }] });
  const talkPath = writeJson('talk.json', { output: { path: 'talk-cut.mp4', resolution: '540p' }, audio: { bgm: { src: 'score.wav' } }, clips: [{ src: 'talk.mp4' }] });
  const script = '今天说说怎么剪口播视频吧。';
  for (const detail of ['summary', 'compact']) await call('ob_compile', { timelinePath: talkPath, script, detail });
  const plan = await call('ob_compile', { timelinePath: talkPath, script });
  await call('ob_render', { timelinePath: talkPath, ops: plan.suggestedOps, expect: plan.rev });
  let talked;
  for (let i = 0; i < 12 && !talked?.done; i++) talked = await call('ob_render', { timelinePath: talkPath });
  assert.ok(talked.balance && talked.voiceSync, JSON.stringify(talked));
  const barsPath = writeJson('bars.json', { output: { path: 'bars.mp4', aspect: '16:9' }, clips: [{ src: 'a.mp4' }] });
  for (const detail of ['full', 'summary', 'compact']) await call('ob_render', { timelinePath: barsPath, dryRun: true, detail });
  // No time budget: every call renders one segment and asks to be repeated.
  let draft;
  for (let i = 0; i < 12 && !draft?.done; i++) draft = await call('ob_render', { timelinePath, preview: true, detail: 'summary' });
  assert.equal(draft.done, true);
  await call('ob_render', { timelinePath, finish: true, pipeline: ['inspect', 'safe_fix', 'reinspect', 'render', 'verify'] });
  await call('ob_render', { timelinePath, dryRun: true, budgetPath, detail: 'summary' });
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:size=180x320:rate=24:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file('black.mp4')]);
  const badCut = writeJson('bad.json', { output: { path: 'bad-out.mp4' }, clips: [{ src: 'black.mp4' }] });
  const stopped = await call('ob_render', { timelinePath: badCut, pipeline: ['inspect', 'safe_fix', 'reinspect', 'render', 'verify'] });
  assert.equal(stopped.phase, 'review');

  // Speech engines and Chrome are optional, so their fields cannot be produced on every machine.
  const unreachable = { ob_synth: ['engine', 'segments', 'pending', ...(hasChrome ? [] : ['warnings', 'recipe', 'scenes', 'overlaps'])] };
  for (const tool of tools) {
    const missing = Object.keys(tool.outputSchema.properties).filter(k => !seen[tool.name].has(k) && !unreachable[tool.name]?.includes(k));
    assert.deepEqual(missing, [], `${tool.name} 声明了从未返回的字段`);
  }
});
