// The accuracy report counts correctly, and good takes that look like faults never cost a retake.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CASES, makeSamples } from '../eval/qc/samples.js';
import { compare, score } from '../eval/qc/score.js';
import { inspectBatch } from '../src/inspect.js';

test('质检评分：漏检、误判和底片自带的问题分开统计', () => {
  const sample = (name, rest = {}) => ({ id: name, base: 'b', case: name, hard: false, allow: [], ...rest });
  const result = (id, verdict, ...codes) => ({ id, verdict, issues: codes.map(code => ({ code })) });
  const report = score(
    [sample('clean'), sample('black', { want: 'BLACK_FRAME', hard: true }), sample('junk', { want: 'DECODE_ERROR', hard: true }), sample('night'), sample('pop', { want: 'LUMA_JUMP' })],
    [result('clean', 'ok', 'LOW_AUDIO'), result('black', 'hard_fail', 'BLACK_FRAME', 'LOW_AUDIO'), result('junk', 'ok'), result('night', 'hard_fail', 'BLACK_FRAME'), result('pop', 'ok', 'LUMA_JUMP')]);
  assert.deepEqual(report.hardFail, { bad: 2, caught: 1, good: 3, wrong: 1, missRate: 0.5, falseRate: 0.333 });
  assert.deepEqual(report.codes.BLACK_FRAME, { wanted: 1, found: 1, wrong: 1, missRate: 0, falseRate: 0.25 });
  assert.equal(report.codes.DECODE_ERROR.missRate, 1);
  assert.equal(report.codes.LOW_AUDIO.wrong, 1, '底片自带的问题只算一次');
  assert.throws(() => score([sample('x')], []), /没有结果/);
});

test('质检样片：坏素材都被拦下，像毛病的好素材不判重拍', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 样片 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const samples = await makeSamples(dir, { bases: ['fractal'] });
  assert.equal(samples.length, CASES.length);
  const results = [];
  for (let i = 0; i < samples.length; i += 24) {
    const inputs = samples.slice(i, i + 24).map(s => ({ ...s.input, id: s.id, path: s.path }));
    results.push(...(await inspectBatch({ inputs, transcribe: 'false' })).items);
  }
  const { hardFail, problems } = score(samples, results);
  assert.equal(hardFail.wrong, 0, JSON.stringify(problems));
  assert.equal(hardFail.caught, hardFail.bad, JSON.stringify(problems));
  assert.deepEqual(problems.filter(p => p.kind === 'missed'), []);
});

test('质检评测对比器：对比漏检与误报率变化，支持 CLI 门禁', t => {
  const base = {
    samples: 10,
    hardFail: { bad: 4, caught: 3, good: 6, wrong: 1, missRate: 0.25, falseRate: 0.167 },
    codes: { BLACK_FRAME: { wanted: 2, found: 1, wrong: 1, missRate: 0.5, falseRate: 0.125 } }
  };
  const better = {
    samples: 10,
    hardFail: { bad: 4, caught: 4, good: 6, wrong: 0, missRate: 0, falseRate: 0 },
    codes: { BLACK_FRAME: { wanted: 2, found: 2, wrong: 0, missRate: 0, falseRate: 0 } }
  };
  const worse = {
    samples: 10,
    hardFail: { bad: 4, caught: 2, good: 6, wrong: 1, missRate: 0.5, falseRate: 0.167 },
    codes: { BLACK_FRAME: { wanted: 2, found: 1, wrong: 1, missRate: 0.5, falseRate: 0.125 } }
  };

  const imp = compare(base, better);
  assert.equal(imp.verdict, 'improved');
  assert.equal(imp.hardFail.missRate.delta, -0.25);
  assert.equal(imp.hardFail.falseRate.delta, -0.167);
  assert.equal(imp.regressed.length, 0);

  const reg = compare(base, worse);
  assert.equal(reg.verdict, 'regressed');
  assert.equal(reg.hardFail.missRate.delta, 0.25);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-qc-cmp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fBase = path.join(dir, 'base.json');
  const fWorse = path.join(dir, 'worse.json');
  fs.writeFileSync(fBase, JSON.stringify(base));
  fs.writeFileSync(fWorse, JSON.stringify(worse));
  const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'eval', 'qc', 'run.js');
  const cli = spawnSync(process.execPath, [script, 'compare', fBase, fWorse, '--json', '--fail-on-regression'], { encoding: 'utf8' });
  assert.equal(cli.status, 1);
  assert.equal(JSON.parse(cli.stdout).verdict, 'regressed');
});
