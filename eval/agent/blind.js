// Prepare a local blind viewing folder. Only the organizer gets the randomization key.
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runFfmpeg } from '../../src/ffmpeg.js';
import { samePath } from '../../src/security.js';

const SHEETS = {
  visual: {
    title: '# 口播盲评',
    guide: '先在手机宽度静音各看一次，先写下理解的观点。再开声音复看。每项选 A、B 或持平，注明时间点和可见依据。',
    questions: [
      '前三秒能看出问题吗？', '第一眼能找到主体吗？', '画面提供了什么额外证据？', '静音后能复述观点吗？',
      '哪个镜头重复或停留得不合适？', '动作和口播的时机有助于理解吗？', '构图、字体和颜色是否连贯？', '结尾还记得哪个画面？'
    ]
  },
  drama: {
    title: '# 短剧视听盲评',
    guide: '先在手机宽度静音各看一次，判断仅靠画面能否看懂关系与冲突变化；再开声音复看节奏与声画配合。每项选 A、B 或持平，注明时间点和可见依据。',
    questions: [
      '前 3 秒是否直接进入冲突或悬念？',
      '景别、机位与停顿是否服务戏眼，而不是机械正面平切？',
      '关键转折是否靠反应镜头或物件细节立住，而不是只靠台词硬解释？',
      '声音桥（J/L-Cut）、环境声与静默留白是否增强张力，而非满屏铺 BGM？',
      '相邻镜头视线方向、动作衔接与转场是否自然克制（不滥用叠化/炫技运镜）？',
      '人物长相、服装、道具与光影跨镜是否稳定连贯？',
      '有没有哪一镜出现明显变脸、穿模、跳轴或多余重复？',
      '结尾钩子是否让人想看下一集？'
    ]
  }
};

export async function blindPair(first, second, folder, { mode = 'visual' } = {}) {
  const spec = SHEETS[mode];
  if (!spec) throw new Error(`未知盲评模式：${mode}（可选：visual | drama）`);
  const sources = [first, second].map(file => fs.realpathSync(file));
  if (samePath(...sources)) throw new Error('需要两份独立成片');
  const root = path.resolve(folder);
  fs.mkdirSync(root); // exclusive, never reuse a previous review
  try {
    const review = path.join(root, 'review');
    fs.mkdirSync(review);
    const a = randomInt(2);
    const order = { A: a, B: 1 - a };
    for (const [label, index] of Object.entries(order)) {
      await runFfmpeg(['-nostdin', '-n', '-v', 'error', '-i', sources[index], '-map', '0:v:0', '-map', '0:a:0?',
        '-map_metadata', '-1', '-map_chapters', '-1', '-c', 'copy', path.join(review, label + '.mp4')]);
    }
    const sheet = [spec.title, '', spec.guide,
      '', '| 观察项 | 选择 | 时间点与理由 |', '|---|---|---|', ...spec.questions.map(q => `| ${q} | | |`),
      '', '总体更愿意看完哪一版？为什么？', ''];
    fs.writeFileSync(path.join(review, 'review.md'), sheet.join('\n'));
    fs.writeFileSync(path.join(root, 'key.json'), JSON.stringify({ A: order.A + 1, B: order.B + 1 }));
    return review;
  } catch (err) {
    fs.rmSync(root, { recursive: true, force: true });
    throw err;
  }
}

export function summarizeBlindReviews(folders) {
  if (!Array.isArray(folders) || !folders.length) throw new Error('至少提供一个盲评目录');
  const byQuestion = new Map();
  let candidateWins = 0;
  let baseWins = 0;
  let ties = 0;
  let pairs = 0;
  const details = [];

  for (const dir of folders) {
    const root = path.resolve(dir);
    const key = JSON.parse(fs.readFileSync(path.join(root, 'key.json'), 'utf8'));
    const md = fs.readFileSync(path.join(root, 'review', 'review.md'), 'utf8');
    let pairCand = 0;
    let pairBase = 0;
    let pairTie = 0;
    for (const line of md.split(/\r?\n/)) {
      const m = /^\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|$/.exec(line.trim());
      if (!m) continue;
      const q = m[1].trim();
      if (q === '观察项' || /^-+$/.test(q)) continue;
      const rawChoice = m[2].trim().toUpperCase();
      if (!rawChoice) continue;
      let winner = null;
      if (rawChoice === 'A' || rawChoice === 'B') {
        winner = key[rawChoice] === 2 ? 'candidate' : 'base';
      } else if (/^(持平|平|TIE|DRAW|=)$/.test(rawChoice)) {
        winner = 'tie';
      } else continue;

      const stat = byQuestion.get(q) || { question: q, candidateWins: 0, baseWins: 0, ties: 0 };
      if (winner === 'candidate') { stat.candidateWins++; candidateWins++; pairCand++; }
      else if (winner === 'base') { stat.baseWins++; baseWins++; pairBase++; }
      else { stat.ties++; ties++; pairTie++; }
      byQuestion.set(q, stat);
    }
    pairs++;
    details.push({ dir: root, candidateWins: pairCand, baseWins: pairBase, ties: pairTie });
  }

  const totalVotes = candidateWins + baseWins + ties;
  const verdict = candidateWins > baseWins ? 'candidate_ahead' : baseWins > candidateWins ? 'base_ahead' : 'tied';
  return {
    pairs,
    totalVotes,
    verdict,
    overall: { candidateWins, baseWins, ties },
    byQuestion: [...byQuestion.values()],
    details
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === 'summarize') {
    const json = args.includes('--json');
    const dirs = args.slice(1).filter(a => a !== '--json');
    if (!dirs.length) throw new Error('用法：node eval/agent/blind.js summarize <目录1> [目录2...] [--json]');
    const report = summarizeBlindReviews(dirs);
    if (json) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(`盲评汇总（${report.pairs} 组，有效评分 ${report.totalVotes} 项）：结论 ${report.verdict}（新版胜 ${report.overall.candidateWins} / 旧版胜 ${report.overall.baseWins} / 持平 ${report.overall.ties}）`);
      console.table(Object.fromEntries(report.byQuestion.map(r => [r.question, { 新版胜: r.candidateWins, 旧版胜: r.baseWins, 持平: r.ties }])));
    }
  } else {
    let mode = 'visual';
    const positional = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--drama') mode = 'drama';
      else if (args[i] === '--mode') mode = args[++i] || '';
      else positional.push(args[i]);
    }
    if (positional.length !== 3) throw new Error('用法：node eval/agent/blind.js 旧版.mp4 新版.mp4 新目录 [--drama] | summarize <目录...> [--json]');
    console.log(await blindPair(...positional, { mode }));
  }
}
