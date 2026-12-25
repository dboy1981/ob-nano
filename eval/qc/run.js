// Measures how often ob_inspect is wrong. See eval/README.md.
//   node eval/qc/run.js                       made-up takes
//   node eval/qc/run.js --footage <folder>    faults put into your own good takes (at most 12)
//   node eval/qc/run.js --labels <file.json>  takes you judged yourself: [{ path, want?, hard?, allow?, input? }]
// --json prints the full result, --keep <folder> keeps the made samples.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { callTool } from '../../src/mcp-server.js';
import { makeSamples } from './samples.js';
import { score } from './score.js';

const { values: opt } = parseArgs({ options: { footage: { type: 'string' }, labels: { type: 'string' }, keep: { type: 'string' }, json: { type: 'boolean' } } });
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
