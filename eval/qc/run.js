// Measures how often ob_inspect is wrong. See eval/README.md.
//   node eval/qc/run.js                       made-up takes
//   node eval/qc/run.js --footage <folder>    faults put into your own good takes (at most 12)
//   node eval/qc/run.js --labels <file.json>  takes you judged yourself: [{ path, want?, hard?, allow?, input? }]
//   node eval/qc/run.js compare <base.json> <candidate.json> [--json] [--fail-on-regression]
// --json prints the full result, --keep <folder> keeps the made samples.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { callTool } from '../../src/mcp-server.js';
import { makeSamples } from './samples.js';
import { compare, score } from './score.js';

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    footage: { type: 'string' },
    labels: { type: 'string' },
    keep: { type: 'string' },
    json: { type: 'boolean' },
    'fail-on-regression': { type: 'boolean' }
  }
});

if (positionals[0] === 'compare') {
  const [, baseFile, candFile] = positionals;
  if (!baseFile || !candFile) throw new Error('用法：node eval/qc/run.js compare <基准.json> <候选.json> [--json] [--fail-on-regression]');
  const diff = compare(
    JSON.parse(fs.readFileSync(path.resolve(baseFile), 'utf8')),
    JSON.parse(fs.readFileSync(path.resolve(candFile), 'utf8'))
  );
  if (opt.json) console.log(JSON.stringify(diff, null, 2));
  else {
    const pct = n => (n == null ? '-' : `${(n * 100).toFixed(1)}%`);
    const spct = n => (n == null ? '-' : `${n > 0 ? '+' : ''}${(n * 100).toFixed(1)}%`);
    const { hardFail: h } = diff;
    console.log(`结论：${diff.verdict}\nhard_fail 漏检率：${pct(h.missRate.base)} → ${pct(h.missRate.candidate)}（${spct(h.missRate.delta)}），误判率：${pct(h.falseRate.base)} → ${pct(h.falseRate.candidate)}（${spct(h.falseRate.delta)}）\n`);
    console.table(Object.fromEntries(Object.entries(diff.codes).map(([code, c]) => [code, {
      漏检率变化: `${pct(c.missRate.base)} → ${pct(c.missRate.candidate)} (${spct(c.missRate.delta)})`,
      误报率变化: `${pct(c.falseRate.base)} → ${pct(c.falseRate.candidate)} (${spct(c.falseRate.delta)})`
    }])));
  }
  if (opt['fail-on-regression'] && diff.verdict === 'regressed') process.exitCode = 1;
} else {
  process.env.OB_AUTO_LOG = '0';
  process.env.OB_AUTO_BUDGET = '0';
  process.env.OB_INSPECT_BUDGET_SEC = '3600';

  const dir = opt.keep ? path.resolve(opt.keep) : fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-eval-'));
  fs.mkdirSync(dir, { recursive: true });
  try {
    let samples;
    if (opt.labels) {
      const base = path.dirname(path.resolve(opt.labels));
      samples = JSON.parse(fs.readFileSync(opt.labels, 'utf8')).map((s, i) => ({ ...s, id: s.id || `${i + 1}-${path.basename(s.path)}`, path: path.resolve(base, s.path) }));
    } else {
      const footage = opt.footage && fs.readdirSync(opt.footage).filter(f => /\.(mp4|mov|webm|mkv)$/i.test(f)).sort().slice(0, 12).map(f => path.resolve(opt.footage, f));
      if (footage && !footage.length) throw new Error(`文件夹里没有视频：${opt.footage}`);
      samples = await makeSamples(dir, { footage });
    }
    const results = [];
    for (let i = 0; i < samples.length; i += 24) {
      const inputs = samples.slice(i, i + 24).map(s => ({ ...s.input, id: s.id, path: s.path }));
      results.push(...(await callTool('ob_inspect', { inputs, transcribe: opt.labels ? 'auto' : 'false' })).items);
    }
    const report = score(samples, results);
    if (opt.json) console.log(JSON.stringify(report, null, 2));
    else {
      const pct = n => (n == null ? '-' : `${(n * 100).toFixed(1)}%`);
      const { hardFail: h } = report;
      console.log(`样片 ${report.samples} 条\nhard_fail：漏检 ${h.bad - h.caught}/${h.bad}（${pct(h.missRate)}），误判 ${h.wrong}/${h.good}（${pct(h.falseRate)}）\n`);
      console.table(Object.fromEntries(Object.entries(report.codes).map(([code, c]) => [code, { 应报: c.wanted, 报出: c.found, 漏检率: pct(c.missRate), 误报: c.wrong, 误报率: pct(c.falseRate) }])));
      for (const p of report.problems) console.log(`${p.kind}  ${p.id}  ${p.code || ''}  ${(p.codes || []).join(',')}`);
    }
  } finally {
    if (!opt.keep) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
