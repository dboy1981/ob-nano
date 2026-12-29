// Offline skill-routing contract validator and cross-Agent answer scorer.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KINDS = new Set(['should_trigger', 'should_not_trigger', 'edge_case']);
const NEGATIVE_BOUNDARY_RE = /\b(?:Not for|Do not use)\b|不用于|不要用于/i;

function readFrontmatterDescription(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!match) return '';
  const line = /^description:\s*(.+)$/m.exec(match[1]);
  return line ? line[1].trim() : '';
}

function normalizeSelected(value) {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (Array.isArray(value)) return [...new Set(value.map(v => String(v ?? '').trim()).filter(Boolean))];
  return [];
}

export function loadRoutingCases(repoRoot = ROOT) {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, 'eval', 'skills', 'cases.json'), 'utf8'));
}

export function validateSkillRoutingSuite(repoRoot = ROOT) {
  const catalogPath = path.join(repoRoot, 'skills', 'catalog.json');
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  const skillNames = new Set(catalog.map(entry => entry.dir));
  const cases = loadRoutingCases(repoRoot);
  const errors = [];

  for (const entry of catalog) {
    if (!NEGATIVE_BOUNDARY_RE.test(String(entry.description ?? ''))) {
      errors.push(`catalog.json 缺少反触发边界：${entry.dir}`);
    }
    const skillPath = path.join(repoRoot, 'skills', entry.dir, 'SKILL.md');
    const skillText = fs.readFileSync(skillPath, 'utf8');
    const frontDesc = readFrontmatterDescription(skillText);
    if (!NEGATIVE_BOUNDARY_RE.test(frontDesc)) {
      errors.push(`skills/${entry.dir}/SKILL.md frontmatter 缺少反触发边界`);
    }
  }

  const seenIds = new Set();
  const byKind = { should_trigger: 0, should_not_trigger: 0, edge_case: 0 };
  const bySkill = Object.fromEntries(
    [...skillNames].map(name => [name, { should_trigger: 0, should_not_trigger: 0, edge_case: 0 }])
  );

  for (const item of cases) {
    if (!item?.id || typeof item.id !== 'string') {
      errors.push('存在缺少 id 的路由用例');
      continue;
    }
    if (seenIds.has(item.id)) errors.push(`重复的用例 id：${item.id}`);
    seenIds.add(item.id);
    if (!skillNames.has(item.skill)) errors.push(`用例 ${item.id} 指向未知 skill：${item.skill}`);
    if (!KINDS.has(item.kind)) errors.push(`用例 ${item.id} 的 kind 无效：${item.kind}`);
    if (typeof item.prompt !== 'string' || !item.prompt.trim()) errors.push(`用例 ${item.id} 缺少 prompt`);

    for (const field of ['expect', 'notExpect', 'prefer']) {
      if (item[field] === undefined) continue;
      if (!Array.isArray(item[field]) || !item[field].length) {
        errors.push(`用例 ${item.id} 的 ${field} 必须是非空数组`);
        continue;
      }
      for (const ref of item[field]) {
        if (!skillNames.has(ref)) errors.push(`用例 ${item.id} 的 ${field} 含未知 skill：${ref}`);
      }
    }

    if (item.kind === 'should_trigger' && !item.expect?.includes(item.skill)) {
      errors.push(`正例 ${item.id} 的 expect 必须包含 ${item.skill}`);
    }
    if (item.kind === 'should_not_trigger' && !item.notExpect?.includes(item.skill)) {
      errors.push(`反例 ${item.id} 的 notExpect 必须包含 ${item.skill}`);
    }
    if (item.kind === 'edge_case' && !item.expect?.length && !item.notExpect?.length) {
      errors.push(`边界用例 ${item.id} 必须声明 expect 或 notExpect`);
    }

    if (KINDS.has(item.kind)) byKind[item.kind]++;
    if (bySkill[item.skill] && KINDS.has(item.kind)) bySkill[item.skill][item.kind]++;
  }

  for (const [name, counts] of Object.entries(bySkill)) {
    for (const kind of KINDS) {
      if (counts[kind] < 1) errors.push(`skill ${name} 缺少 ${kind} 路由用例`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    skillCount: skillNames.size,
    caseCount: cases.length,
    byKind,
    bySkill
  };
}

export function exportBlindPrompts(cases, { skill } = {}) {
  return cases
    .filter(item => !skill || item.skill === skill)
    .map(({ id, prompt }) => ({ id, prompt }));
}

export function scoreSkillRouting(cases, rawAnswers) {
  const answerMap = new Map();
  if (Array.isArray(rawAnswers)) {
    for (const row of rawAnswers) {
      if (row && typeof row.id === 'string') answerMap.set(row.id, normalizeSelected(row.selected));
    }
  } else if (rawAnswers && typeof rawAnswers === 'object') {
    for (const [id, selected] of Object.entries(rawAnswers)) {
      answerMap.set(id, normalizeSelected(selected));
    }
  }

  const byKind = {
    should_trigger: { total: 0, passed: 0 },
    should_not_trigger: { total: 0, passed: 0 },
    edge_case: { total: 0, passed: 0 }
  };
  const bySkill = {};
  const failures = [];
  let passed = 0;
  let missing = 0;

  for (const item of cases) {
    byKind[item.kind].total++;
    bySkill[item.skill] ??= { total: 0, passed: 0 };
    bySkill[item.skill].total++;

    if (!answerMap.has(item.id)) {
      missing++;
      failures.push({ id: item.id, skill: item.skill, kind: item.kind, reason: 'missing_answer', selected: [] });
      continue;
    }

    const selected = answerMap.get(item.id);
    const reasons = [];
    if (item.expect?.length) {
      const hit = item.expectAll
        ? item.expect.every(name => selected.includes(name))
        : item.expect.some(name => selected.includes(name));
      if (!hit) reasons.push(`expected_one_of:${item.expect.join(',')}`);
    }
    if (item.notExpect?.length) {
      const forbidden = item.notExpect.filter(name => selected.includes(name));
      if (forbidden.length) reasons.push(`unexpected:${forbidden.join(',')}`);
    }

    if (reasons.length === 0) {
      passed++;
      byKind[item.kind].passed++;
      bySkill[item.skill].passed++;
    } else {
      failures.push({ id: item.id, skill: item.skill, kind: item.kind, reason: reasons.join('; '), selected });
    }
  }

  return {
    total: cases.length,
    passed,
    failed: cases.length - passed,
    missing,
    byKind,
    bySkill,
    failures
  };
}

function main(argv) {
  const json = argv.includes('--json');
  const args = argv.filter(arg => arg !== '--json');
  const cmd = args[0] || 'validate';

  if (cmd === 'validate') {
    const report = validateSkillRoutingSuite(ROOT);
    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else if (report.ok) {
      console.log(`Skill routing suite OK: ${report.skillCount} skills, ${report.caseCount} cases ` +
        `(should_trigger=${report.byKind.should_trigger}, should_not_trigger=${report.byKind.should_not_trigger}, edge_case=${report.byKind.edge_case})`);
    } else {
      console.error('Skill routing suite failed:\n- ' + report.errors.join('\n- '));
    }
    if (!report.ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'prompts') {
    const idx = args.indexOf('--skill');
    const skill = idx >= 0 ? args[idx + 1] : undefined;
    const rows = exportBlindPrompts(loadRoutingCases(ROOT), { skill });
    console.log(JSON.stringify(rows, null, 2));
    return;
  }

  if (cmd === 'score') {
    const answerFile = args[1];
    if (!answerFile) throw new Error('用法：node eval/skills/run.js score <answers.json> [--json]');
    const answers = JSON.parse(fs.readFileSync(path.resolve(answerFile), 'utf8'));
    const report = scoreSkillRouting(loadRoutingCases(ROOT), answers);
    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`Skill routing score: ${report.passed}/${report.total} passed (missing=${report.missing})`);
      for (const f of report.failures) {
        console.log(`  FAIL ${f.id} [${f.kind}] -> ${f.reason} (got: ${f.selected.join(', ') || 'none'})`);
      }
    }
    if (report.failed > 0) process.exitCode = 1;
    return;
  }

  throw new Error('用法：node eval/skills/run.js [validate|prompts|score <answers.json>] [--json]');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
