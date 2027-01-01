// Offline regression tests for skill negative trigger boundaries, routing eval suite,
// AI-safe drama directing rules (over standard MCP stdio), and drama blind review mode.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { blindPair } from '../eval/agent/blind.js';
import { exportBlindPrompts, loadRoutingCases, scoreSkillRouting, validateSkillRoutingSuite } from '../eval/skills/run.js';
import { runFfmpeg } from '../src/ffmpeg.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');
const EVAL_SKILLS = path.join(ROOT, 'eval', 'skills', 'run.js');
const BLIND = path.join(ROOT, 'eval', 'agent', 'blind.js');

function connectMcp(t) {
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], {
    cwd: ROOT,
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
    const timer = setTimeout(() => reject(new Error(`MCP timeout: ${method}`)), 20_000);
    pending.set(id, msg => { clearTimeout(timer); resolve(msg.result); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

test('标准 MCP stdio：全部 14 个公开 Skill 暴露反触发边界，prompt-craft 含 AI 友好型剧情调度与判停规则', async t => {
  const request = connectMcp(t);
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });

  const { resources } = await request('resources/list');
  const skillResources = resources.filter(r => r.uri.startsWith('ob-nano://skills/'));
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'skills', 'catalog.json'), 'utf8'));
  assert.equal(skillResources.length, catalog.length);
  for (const res of skillResources) {
    assert.match(res.description, /\bNot for\b/i, `${res.uri} description 缺少反触发边界`);
  }

  const promptCraft = (await request('resources/read', { uri: 'ob-nano://skills/ob-nano-prompt-craft' })).contents[0].text;
  assert.match(promptCraft, /AI-Safe Drama Directing & Stop Rules/);
  assert.match(promptCraft, /Failure Modes & Hard Stop Rules/);
  assert.match(promptCraft, /jCutSec/);
  assert.match(promptCraft, /lCutSec/);
  assert.match(promptCraft, /blind\.js .*--drama/);

  const screenwriting = (await request('resources/read', { uri: 'ob-nano://skills/ob-nano-screenwriting' })).contents[0].text;
  assert.match(screenwriting, /AI-Safe Drama Directing & Stop Rules/);
});

test('Skill 路由正负样本集：覆盖全部公开 Skill，离线校验、盲测导出与判分准确', t => {
  const report = validateSkillRoutingSuite(ROOT);
  assert.equal(report.ok, true, report.errors.join('\n'));
  assert.equal(report.skillCount, 14);
  assert.ok(report.byKind.should_trigger >= 14);
  assert.ok(report.byKind.should_not_trigger >= 14);
  assert.ok(report.byKind.edge_case >= 14);

  const cases = loadRoutingCases(ROOT);
  const blind = exportBlindPrompts(cases);
  assert.equal(blind.length, cases.length);
  for (const row of blind) {
    assert.deepEqual(Object.keys(row).sort(), ['id', 'prompt']);
  }

  // Construct an ideal answer set -> 100% pass.
  const perfect = Object.fromEntries(cases.map(item => {
    if (item.expect?.length) return [item.id, [item.expect[0]]];
    if (item.prefer?.length) return [item.id, [item.prefer[0]]];
    return [item.id, []];
  }));
  const passScore = scoreSkillRouting(cases, perfect);
  assert.equal(passScore.failed, 0, JSON.stringify(passScore.failures));
  assert.equal(passScore.passed, cases.length);

  // Inject one false negative, one false positive, and one missing answer.
  const broken = { ...perfect };
  const pos = cases.find(c => c.kind === 'should_trigger');
  const neg = cases.find(c => c.kind === 'should_not_trigger');
  const edge = cases.find(c => c.kind === 'edge_case');
  broken[pos.id] = [];
  broken[neg.id] = [neg.skill];
  delete broken[edge.id];

  const failScore = scoreSkillRouting(cases, broken);
  assert.equal(failScore.failed, 3);
  assert.equal(failScore.missing, 1);
  assert.ok(failScore.failures.some(f => f.id === pos.id && f.reason.includes('expected_one_of')));
  assert.ok(failScore.failures.some(f => f.id === neg.id && f.reason.includes('unexpected')));
  assert.ok(failScore.failures.some(f => f.id === edge.id && f.reason === 'missing_answer'));

  // CLI path (cross-platform node invocation).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 路由 # ' "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const answersPath = path.join(dir, 'answers.json');
  fs.writeFileSync(answersPath, JSON.stringify(perfect));

  const valCli = spawnSync(process.execPath, [EVAL_SKILLS, 'validate', '--json'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(valCli.status, 0, valCli.stderr);
  assert.equal(JSON.parse(valCli.stdout).ok, true);

  const scoreCli = spawnSync(process.execPath, [EVAL_SKILLS, 'score', answersPath, '--json'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(scoreCli.status, 0, scoreCli.stderr);
  assert.equal(JSON.parse(scoreCli.stdout).passed, cases.length);
});

test('短剧视听盲评（--drama）：生成短剧专项问卷并保留脱敏匿名成片与严格 key.json', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "短剧盲评 # % ' "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sources = ['基线版.mp4', '导演版.mp4'].map(name => path.join(root, name));
  for (const [i, file] of sources.entries()) {
    await runFfmpeg([
      '-v', 'error', '-f', 'lavfi', '-i', `color=c=${i ? 'green' : 'black'}:s=90x160:d=0.5`,
      '-metadata', 'title=secret-drama-pass', '-c:v', 'libx264', file
    ]);
  }

  const target = path.join(root, 'drama-pair');
  const cli = spawnSync(process.execPath, [BLIND, ...sources, target, '--drama'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);

  const reviewMd = fs.readFileSync(path.join(target, 'review', 'review.md'), 'utf8');
  assert.match(reviewMd, /^# 短剧视听盲评/m);
  assert.match(reviewMd, /反应镜头/);
  assert.match(reviewMd, /J\/L-Cut/);
  const key = JSON.parse(fs.readFileSync(path.join(target, 'key.json'), 'utf8'));
  assert.deepEqual(Object.keys(key).sort(), ['A', 'B']);
  assert.deepEqual(Object.values(key).sort(), [1, 2]);

  await assert.rejects(blindPair(...sources, path.join(root, 'bad-mode'), { mode: 'unknown' }), /未知盲评模式/);
});
