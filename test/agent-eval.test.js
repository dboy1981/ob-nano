// The agent jobs can be done with OB-Nano alone, are judged correctly, and calls are counted for MCP and CLI alike.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compare, prepare, score } from '../eval/agent/run.js';
import { runFfmpeg } from '../src/ffmpeg.js';
import { callTool } from '../src/mcp-server.js';
import { TOOLS } from '../src/tool-defs.js';

const RECORD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'eval', 'agent', 'record.js');
// Stands in for a voice: 0.12 s of tone per character.
const speak = async (text, file) => {
  const seconds = text.length * 0.12;
  await runFfmpeg(['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', `sine=f=300:r=48000:d=${seconds}`, file]);
  return { file, seconds };
};
const output = { path: 'final.mp4', aspect: '9:16', resolution: '540p' };

// What a good agent would do.
const SOLVED = {
  'focus-export': () => ({ timeline: { output: { ...output, maxMB: 0.25 },
    clips: [{ src: 'wide.mp4', fit: 'cover', focus: { x: 0.2, y: 0.5 } }] } }),
  'talking-head': ({ spans }) => ({ timeline: { output, clips: [0, 1, 3, 4].map(i => ({ src: 'take.mp4', trim: spans[i], dialogue: `第 ${i} 句` })), subtitles: { mode: 'burn_in' } } }),
  'visual-direction': ({ spans }) => ({ timeline: { output, clips: [{ src: 'presenter.mp4',
    overlays: ['entry.mp4', 'return.mp4'].map((src, i) => ({ src, start: spans[i + 1][0], end: spans[i + 1][1],
      widthRatio: 0.46, x: 'W*0.94-w', y: 'H*0.12' })) }] } }),
  'short-drama': () => ({ timeline: { output, clips: Array.from({ length: 10 }, (_, i) => ({ src: `takes/s${i + 1}.mp4`, trim: [0, 2], dialogue: '' })) } }),
  'bad-takes': () => ({ timeline: { output, clips: [1, 3, 4, 6, 8].map(i => ({ src: `takes/s${i}.mp4`, dialogue: '' })) }, files: { 'retake.json': ['s2', 's5', 's7'] } }),
  'one-shot': () => ({ ops: [{ op: 'set', clip: 7, src: 'takes/s7b.mp4' }] }),
  'changed-by-others': () => ({ ops: [{ op: 'remove', clip: 4 }] }),
  export: () => ({ timeline: { output: { ...output, exportNle: 'otio' }, audio: { bgm: { src: 'music.m4a' } },
    clips: ['a', 'b', 'c'].map((n, i) => ({ src: `takes/${n}.mp4`, dialogue: '', ...(i && { transitionIn: { type: 'dissolve', duration: 0.5 } }) })) } }),
  vertical: () => ({ timeline: { output: { ...output, fit: 'blur' }, clips: [{ src: 'wide.mp4', dialogue: '竖屏视频更适合在手机上观看' }], subtitles: { mode: 'burn_in' } } }),
  'parallel-merge': () => ({ ops: [{ op: 'merge', fragments: ['waves/w1.json', 'waves/w2.json'] }] }),
  'safe-zone': () => ({ ops: [{ op: 'settings', subtitles: { y: 0.72 } }] }),
  'nle-roundtrip': () => ({ ops: [{ op: 'from_nle', nlePath: 'edit.otio' }, { op: 'settings', output }] })
};

test('Agent 任务集：没做时不合格，用工具做完后合格，原素材被动过会被发现', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 任务 '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const jobs = await prepare(root, { size: 180, speak });
  assert.equal(jobs.length, 14);
  assert.match(jobs.find(j => j.id === 'resume').prompt, /handoff-/);
  assert.ok((await score(root)).every(r => !r.passed && r.failures.length), '没做的任务不能合格');

  // The long storyboard: read the counts, then page the report, as an agent has to.
  const board = jobs.find(j => j.id === 'long-board').dir;
  const paths = { shotsPath: path.join(board, 'shots.json'), castPath: path.join(board, 'cast.json') };
  const { shots } = JSON.parse(fs.readFileSync(paths.shotsPath, 'utf8'));
  delete shots[43].dependsOn;
  shots[50].characters = ['林夏'];
  fs.writeFileSync(paths.shotsPath, JSON.stringify({ shots }));
  const { reportPath, compiled } = await callTool('ob_compile', paths);
  assert.equal(compiled, undefined);
  const prompts = {};
  for (let offset = 0, more = true; more;) {
    const page = await callTool('ob_compile', { reportPath, section: 'compiled', offset, limit: 24 });
    for (const row of page.items) prompts[row.id] = row.videoPrompt;
    ({ more } = page);
    offset += page.items.length;
  }
  fs.writeFileSync(path.join(board, 'prompts.json'), JSON.stringify(prompts));

  for (const { id, dir } of jobs) {
    if (!SOLVED[id]) continue; // the title needs Chrome
    const { facts } = JSON.parse(fs.readFileSync(path.join(root, 'private', `${id}.json`), 'utf8'));
    const { timeline, files = {}, ops } = SOLVED[id](facts);
    const timelinePath = path.join(dir, 'timeline.json');
    if (timeline) fs.writeFileSync(timelinePath, JSON.stringify(timeline));
    for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
    if (ops) await callTool('ob_render', { timelinePath, ops });
    const film = await callTool('ob_render', { timelinePath, finish: true });
    assert.equal(film.done, true, id);
    if (id === 'export') {
      const doc = JSON.parse(fs.readFileSync(film.nlePath, 'utf8'));
      const videoItems = doc.tracks.children[0].children;
      assert.equal(videoItems.filter(x => x.OTIO_SCHEMA === 'Transition.1').length, 2, 'OTIO 应包含 2 个叠化转场');
      assert.ok(doc.tracks.children.some(tr => tr.kind === 'Audio' && tr.name === 'BGM'), 'OTIO 应包含 BGM 音轨');
      assert.ok(!film.qcWarnings.some(w => /没有带上转场|没有带上.*配乐/.test(w)), film.qcWarnings.join('\n'));
    }
  }
  const rows = await score(root);
  assert.deepEqual(rows.filter(r => !r.passed).map(r => r.id), ['resume'], JSON.stringify(rows.flatMap(r => r.failures)));

  const visual = jobs.find(j => j.id === 'visual-direction').dir;
  const timelinePath = path.join(visual, 'timeline.json');
  const tl = JSON.parse(fs.readFileSync(timelinePath));
  const [entry, back] = tl.clips[0].overlays;
  [entry.src, back.src] = [back.src, entry.src];
  fs.writeFileSync(timelinePath, JSON.stringify(tl));
  await callTool('ob_render', { timelinePath, finish: true });
  assert.deepEqual((await score(root)).find(r => r.id === 'visual-direction').failures, ['两段证据与口播顺序一致']);

  fs.appendFileSync(path.join(jobs.find(j => j.id === 'export').dir, 'takes', 'a.mp4'), 'x');
  assert.deepEqual((await score(root)).find(r => r.id === 'export').failures, ['原素材没被改动']);
});

test('调用记录：标准 MCP 与命令行记法一致，重复和失败的调用都算进去', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 记录 '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const [job] = await prepare(root, { only: ['export'], size: 180 });
  const log = job.command[2];
  const env = { ...process.env, ...job.env };
  const good = { mode: 'scenes', src: path.join(job.dir, 'takes', 'a.mp4') };
  const cli = args => spawnSync(process.execPath, [RECORD, log, 'call', 'ob_frame', '-'], { cwd: job.dir, env, input: JSON.stringify(args), encoding: 'utf8' });
  assert.equal(cli(good).status, 0);
  const failed = cli({ mode: 'scenes', src: 'no.mp4' });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /NOT_FOUND/);
  const call = (id, args) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'ob_frame', arguments: args } }) + '\n';
  const mcp = spawnSync(process.execPath, [RECORD, log, 'mcp'], { cwd: job.dir, env, input: call(1, good) + call(2, { mode: 'scenes', src: 'no.mp4' }), encoding: 'utf8' });
  assert.equal(mcp.stdout.trim().split('\n').length, 2, mcp.stderr);

  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(calls.map(c => Boolean(c.error)), [false, true, false, true]);
  assert.equal(calls[0].args, calls[2].args);
  const [row] = await score(root);
  assert.deepEqual([row.calls, row.failedCalls, row.repeated], [4, 2, 2]);
});

test('只有命令行时也查得到参数；写法不对时说清楚该怎么写', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 帮助 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.resolve(path.dirname(RECORD), '..', '..', 'bin', 'ob-nano.js');
  const run = (args, input) => spawnSync(process.execPath, ['--no-warnings', bin, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, OB_ROOTS: dir }, input });
  for (const { name, inputSchema } of TOOLS) {
    const { stdout, status } = run(['help', name]);
    assert.equal(status, 0);
    for (const key of Object.keys(inputSchema.properties)) assert.ok(stdout.includes(`\n  ${key}`), `${name}.${key}`);
  }
  assert.equal(run(['call', 'ob_fix', '--help']).stdout, run(['help', 'ob_fix']).stdout);
  assert.match(run(['help']).stdout, /ob_frame +Extract frames/);
  assert.match(run(['help', 'nope']).stderr, /未知工具：nope/);

  fs.writeFileSync(path.join(dir, 'a.mp4'), 'x');
  const fail = (tool, args) => run(['call', tool, '-'], JSON.stringify(args)).stderr;
  assert.match(fail('ob_inspect', { src: 'a.mp4' }), /"inputs":\[\{"path"/);
  assert.match(fail('ob_inspect', { inputs: [{ src: 'a.mp4' }] }), /inputs\[0\] 须为文件路径或/);
});

test('口播盲评生成独立匿名成片和问卷，答案留在评审目录外，重复运行不覆盖', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "口播盲评 # % ' "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sources = ['旧版', '新版'].map(name => path.join(root, name + '.mp4'));
  for (const [i, file] of sources.entries()) {
    await runFfmpeg(['-v', 'error', '-f', 'lavfi', '-i', `color=c=${i ? 'red' : 'blue'}:s=90x160:d=0.5`,
      '-metadata', 'title=private-variant', '-c:v', 'libx264', file]);
  }
  const target = path.join(root, 'pair');
  const { blindPair } = await import('../eval/agent/blind.js');
  await assert.rejects(blindPair(sources[0], sources[0], target), /两份/);
  const review = await blindPair(...sources, target);
  assert.deepEqual(fs.readdirSync(review).sort(), ['A.mp4', 'B.mp4', 'review.md']);
  const order = JSON.parse(fs.readFileSync(path.join(target, 'key.json'), 'utf8'));
  assert.deepEqual(Object.values(order).sort(), [1, 2]);
  for (const [label, index] of Object.entries(order)) {
    const video = path.join(review, label + '.mp4');
    assert.ok(!fs.readFileSync(video).includes('private-variant'));
    const { stdout } = await runFfmpeg(['-v', 'error', '-i', video, '-frames:v', '1', '-vf', 'scale=1:1,format=rgb24', '-f', 'rawvideo', '-']);
    assert.equal(stdout[0] > stdout[2], index === 2);
  }
  await assert.rejects(blindPair(...sources, target), { code: 'EEXIST' });
});

test('Agent 评测对比器：识别修复、回归与效率变化，并支持 --fail-on-regression 门禁', t => {
  const base = [
    { id: 't1', title: '任务一', passed: false, calls: 8, failedCalls: 2, repeated: 2, bytesIn: 2000, bytesOut: 9000, toolSeconds: 12 },
    { id: 't2', title: '任务二', passed: true, calls: 5, failedCalls: 0, repeated: 1, bytesIn: 1000, bytesOut: 4000, toolSeconds: 6 }
  ];
  const improved = [
    { id: 't1', title: '任务一', passed: true, calls: 6, failedCalls: 0, repeated: 0, bytesIn: 1500, bytesOut: 6000, toolSeconds: 8 },
    { id: 't2', title: '任务二', passed: true, calls: 4, failedCalls: 0, repeated: 0, bytesIn: 900, bytesOut: 3200, toolSeconds: 5 }
  ];
  const regressed = [
    { id: 't1', title: '任务一', passed: false, calls: 8, failedCalls: 2, repeated: 2, bytesIn: 2000, bytesOut: 9000, toolSeconds: 12 },
    { id: 't2', title: '任务二', passed: false, calls: 6, failedCalls: 1, repeated: 1, bytesIn: 1000, bytesOut: 4500, toolSeconds: 7 }
  ];

  const good = compare(base, improved);
  assert.equal(good.verdict, 'improved');
  assert.deepEqual(good.fixed, ['t1']);
  assert.deepEqual(good.regressed, []);
  assert.equal(good.totals.calls.delta, -3);
  assert.equal(good.totals.repeated.delta, -3);
  assert.equal(good.totals.passRate.delta, 0.5);

  const bad = compare(base, regressed);
  assert.equal(bad.verdict, 'regressed');
  assert.deepEqual(bad.regressed, ['t2']);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-eval-cmp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fBase = path.join(dir, 'base.json');
  const fGood = path.join(dir, 'good.json');
  const fBad = path.join(dir, 'bad.json');
  fs.writeFileSync(fBase, JSON.stringify(base));
  fs.writeFileSync(fGood, JSON.stringify(improved));
  fs.writeFileSync(fBad, JSON.stringify(regressed));

  const runScript = path.resolve(path.dirname(RECORD), 'run.js');
  const okCli = spawnSync(process.execPath, [runScript, 'compare', fBase, fGood, '--json', '--fail-on-regression'], { encoding: 'utf8' });
  assert.equal(okCli.status, 0, okCli.stderr);
  assert.equal(JSON.parse(okCli.stdout).verdict, 'improved');

  const badCli = spawnSync(process.execPath, [runScript, 'compare', fBase, fBad, '--json', '--fail-on-regression'], { encoding: 'utf8' });
  assert.equal(badCli.status, 1);
  assert.equal(JSON.parse(badCli.stdout).verdict, 'regressed');
});
