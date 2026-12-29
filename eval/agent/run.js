// Gives an agent real jobs and judges what it delivers. See eval/README.md.
//   node eval/agent/run.js prepare <folder> [--only id,id] [--voice name]   makes the projects and prints what to tell the agent
//   node eval/agent/run.js score <folder> [--json]           judges the finished projects
//   node eval/agent/run.js compare <base> <candidate> [--json] [--fail-on-regression]   compares two runs (JSON files or folders)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { TASKS, project } from './tasks.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const digest = file => crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
const isMedia = f => /\.(mp4|m4a)$/i.test(f) && f !== 'final.mp4' && !f.split(path.sep).includes('.ob-cache');
const mediaIn = dir => Object.fromEntries(fs.readdirSync(dir, { recursive: true }).map(String).filter(isMedia).map(f => [f, digest(path.join(dir, f))]));

// <root>/work/<id> is the agent's project; answers and call logs stay in <root>/private.
const placesOf = (root, id) => ({ dir: path.join(root, 'work', id), answer: path.join(root, 'private', `${id}.json`), log: path.join(root, 'private', `${id}.jsonl`) });

export async function prepare(root, { only, ...options } = {}) {
  const jobs = [];
  for (const task of TASKS.filter(t => !only || only.includes(t.id))) {
    const { dir, answer, log } = placesOf(root, task.id);
    if (fs.existsSync(dir)) throw new Error(`已经有 ${dir}，请换一个文件夹`);
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.dirname(answer), { recursive: true });
    const facts = await task.make(project(dir, options)) || {};
    fs.writeFileSync(answer, JSON.stringify({ facts, media: mediaIn(dir) }));
    const prompt = typeof task.prompt === 'function' ? task.prompt(facts) : task.prompt;
    jobs.push({ id: task.id, title: task.title, dir, prompt, env: { OB_ROOTS: dir, OB_USER_WIKI_DIR: path.join(root, 'private', 'wiki') },
      command: [process.execPath, path.join(HERE, 'record.js'), log] });
  }
  return jobs;
}

export async function score(root) {
  const rows = [];
  for (const task of TASKS) {
    const { dir, answer, log } = placesOf(root, task.id);
    if (!fs.existsSync(answer)) continue;
    const { facts, media } = JSON.parse(fs.readFileSync(answer, 'utf8'));
    let checks;
    try {
      checks = await task.check(project(dir), facts);
    } catch (err) {
      checks = { '交付了能检查的文件': err.message.replaceAll(dir, '.') };
    }
    const now = mediaIn(dir);
    checks['原素材没被改动'] = Object.entries(media).every(([f, hash]) => now[f] === hash);
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse) : [];
    const seen = new Set();
    let repeated = 0;
    // The same call again is wasted, unless the last reply asked for it.
    calls.forEach((c, i) => {
      const key = `${c.tool} ${c.args}`;
      if (seen.has(key) && !calls.slice(0, i).findLast(x => `${x.tool} ${x.args}` === key).pending) repeated++;
      seen.add(key);
    });
    const sum = key => calls.reduce((n, c) => n + c[key], 0);
    rows.push({
      id: task.id, title: task.title, passed: Object.values(checks).every(v => v === true),
      failures: Object.entries(checks).filter(([, v]) => v !== true).map(([name, v]) => (v ? `${name}（${v}）` : name)),
      calls: calls.length, failedCalls: calls.filter(c => c.error).length, repeated, bytesIn: sum('bytesIn'), bytesOut: sum('bytesOut'), toolSeconds: Math.round(sum('ms') / 1000),
      errors: calls.filter(c => c.error).map(c => `${c.tool}: ${c.error}`)
    });
  }
  return rows;
}

const round3 = n => Math.round(n * 1000) / 1000;
const diffMetric = (base, candidate, decimals = 0) => {
  const b = Number(base) || 0;
  const c = Number(candidate) || 0;
  const scale = 10 ** decimals;
  return { base: Math.round(b * scale) / scale, candidate: Math.round(c * scale) / scale, delta: Math.round((c - b) * scale) / scale };
};

export function compare(baseRows, candRows) {
  if (!Array.isArray(baseRows) || !Array.isArray(candRows)) {
    throw new Error('compare 需要两组评分数组（来自 score --json）');
  }
  const baseById = new Map(baseRows.map(r => [r.id, r]));
  const candById = new Map(candRows.map(r => [r.id, r]));
  const onlyInBase = baseRows.filter(r => !candById.has(r.id)).map(r => r.id);
  const onlyInCandidate = candRows.filter(r => !baseById.has(r.id)).map(r => r.id);

  const tasks = [];
  const regressed = [];
  const fixed = [];
  for (const b of baseRows) {
    const c = candById.get(b.id);
    if (!c) continue;
    const basePassed = Boolean(b.passed);
    const candPassed = Boolean(c.passed);
    const status = !basePassed && candPassed ? 'fixed' : basePassed && !candPassed ? 'regressed' : 'unchanged';
    if (status === 'regressed') regressed.push(b.id);
    if (status === 'fixed') fixed.push(b.id);
    tasks.push({
      id: b.id,
      title: c.title || b.title || b.id,
      basePassed,
      candPassed,
      status,
      delta: {
        calls: (c.calls || 0) - (b.calls || 0),
        failedCalls: (c.failedCalls || 0) - (b.failedCalls || 0),
        repeated: (c.repeated || 0) - (b.repeated || 0),
        bytesIn: (c.bytesIn || 0) - (b.bytesIn || 0),
        bytesOut: (c.bytesOut || 0) - (b.bytesOut || 0),
        toolSeconds: (c.toolSeconds || 0) - (b.toolSeconds || 0)
      }
    });
  }

  const matchedBase = tasks.map(t => baseById.get(t.id));
  const matchedCand = tasks.map(t => candById.get(t.id));
  const sum = (list, key) => list.reduce((acc, r) => acc + (Number(r[key]) || 0), 0);
  const basePassCount = matchedBase.filter(r => r.passed).length;
  const candPassCount = matchedCand.filter(r => r.passed).length;
  const count = tasks.length;

  const totals = {
    tasks: count,
    passed: diffMetric(basePassCount, candPassCount),
    passRate: diffMetric(count ? round3(basePassCount / count) : 0, count ? round3(candPassCount / count) : 0, 3),
    calls: diffMetric(sum(matchedBase, 'calls'), sum(matchedCand, 'calls')),
    failedCalls: diffMetric(sum(matchedBase, 'failedCalls'), sum(matchedCand, 'failedCalls')),
    repeated: diffMetric(sum(matchedBase, 'repeated'), sum(matchedCand, 'repeated')),
    bytesIn: diffMetric(sum(matchedBase, 'bytesIn'), sum(matchedCand, 'bytesIn')),
    bytesOut: diffMetric(sum(matchedBase, 'bytesOut'), sum(matchedCand, 'bytesOut')),
    toolSeconds: diffMetric(sum(matchedBase, 'toolSeconds'), sum(matchedCand, 'toolSeconds'))
  };

  let verdict = 'unchanged';
  if (regressed.length > 0) {
    verdict = 'regressed';
  } else if (fixed.length > 0) {
    verdict = 'improved';
  } else {
    const effDeltas = [totals.calls.delta, totals.failedCalls.delta, totals.repeated.delta, totals.bytesOut.delta];
    const hasBetter = effDeltas.some(d => d < 0);
    const hasWorse = effDeltas.some(d => d > 0);
    if (hasBetter && !hasWorse) verdict = 'improved';
    else if (hasWorse && !hasBetter) verdict = 'degraded';
    else if (hasBetter && hasWorse) verdict = 'mixed';
  }

  return { verdict, totals, fixed, regressed, onlyInBase, onlyInCandidate, tasks };
}

async function loadScoredRows(target) {
  const full = path.resolve(target);
  const st = fs.statSync(full);
  if (st.isDirectory()) return score(full);
  return JSON.parse(fs.readFileSync(full, 'utf8'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values, positionals: [action, first, second] } = parseArgs({
    allowPositionals: true,
    options: {
      only: { type: 'string' },
      voice: { type: 'string' },
      json: { type: 'boolean' },
      'fail-on-regression': { type: 'boolean' }
    }
  });
  process.env.OB_AUTO_LOG = '0';
  process.env.OB_AUTO_BUDGET = '0';
  if (action === 'compare') {
    if (!first || !second) throw new Error('用法：run.js compare <基准.json|目录> <候选.json|目录> [--json] [--fail-on-regression]');
    const report = compare(await loadScoredRows(first), await loadScoredRows(second));
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else {
      const signed = n => (n > 0 ? `+${n}` : String(n));
      const t = report.totals;
      console.log(`结论：${report.verdict}（对比 ${t.tasks} 项任务，通过 ${t.passed.base} → ${t.passed.candidate}，调用 ${t.calls.base} → ${t.calls.candidate} [${signed(t.calls.delta)}]，重复 ${t.repeated.base} → ${t.repeated.candidate} [${signed(t.repeated.delta)}]，回执 ${(t.bytesOut.base / 1024).toFixed(1)}KB → ${(t.bytesOut.candidate / 1024).toFixed(1)}KB）`);
      console.table(Object.fromEntries(report.tasks.map(r => [r.title, {
        状态: r.status,
        合格: `${r.basePassed ? '是' : '否'} → ${r.candPassed ? '是' : '否'}`,
        调用变化: signed(r.delta.calls),
        失败变化: signed(r.delta.failedCalls),
        重复变化: signed(r.delta.repeated),
        回执KB变化: signed(+(r.delta.bytesOut / 1024).toFixed(1))
      }])));
      if (report.regressed.length) console.log(`回归任务：${report.regressed.join(', ')}`);
      if (report.fixed.length) console.log(`修复任务：${report.fixed.join(', ')}`);
    }
    if (values['fail-on-regression'] && report.verdict === 'regressed') process.exitCode = 1;
  } else {
    if (!first || !['prepare', 'score'].includes(action)) throw new Error('用法：run.js prepare|score <文件夹> [--only id,id] [--json] | compare <基准> <候选> [--json] [--fail-on-regression]');
    const root = path.resolve(first);
    if (action === 'prepare') {
      console.log(JSON.stringify(await prepare(root, { only: values.only?.split(','), voice: values.voice }), null, 2));
    } else {
      const rows = await score(root);
      if (values.json) console.log(JSON.stringify(rows, null, 2));
      else {
        console.table(Object.fromEntries(rows.map(r => [r.title, { 合格: r.passed ? '是' : '否', 调用: r.calls, 失败调用: r.failedCalls, 重复调用: r.repeated, 回执KB: +(r.bytesOut / 1024).toFixed(1), 工具耗时秒: r.toolSeconds }])));
        for (const r of rows) for (const f of [...r.failures, ...r.errors]) console.log(`${r.title}：${f}`);
      }
    }
  }
}
