// Gives an agent real jobs and judges what it delivers. See eval/README.md.
//   node eval/agent/run.js prepare <folder> [--only id,id] [--voice name]   makes the projects and prints what to tell the agent
//   node eval/agent/run.js score <folder> [--json]           judges the finished projects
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values, positionals: [action, folder] } = parseArgs({ allowPositionals: true, options: { only: { type: 'string' }, voice: { type: 'string' }, json: { type: 'boolean' } } });
  if (!folder || !['prepare', 'score'].includes(action)) throw new Error('用法：run.js prepare|score <文件夹> [--only id,id] [--json]');
  const root = path.resolve(folder);
  process.env.OB_AUTO_LOG = '0';
  process.env.OB_AUTO_BUDGET = '0';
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
