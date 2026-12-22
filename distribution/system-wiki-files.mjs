// Strict allowlist and anti-test-data sanitizer for packaged System LLM Wiki (system-wiki/).
// Guarantees user wiki data, production records, personal preferences, LOG.md, and test fixtures NEVER enter releases.
import fs from 'node:fs';
import path from 'node:path';
import { detectSecrets } from '../src/security.js';
import { SYSTEM_WIKI_CATEGORIES, renderIndexMarkdown, runWiki } from '../src/wiki.js';

const FORBIDDEN_SYSTEM_PATTERNS = [
  { name: 'personal_mac_path', re: /\/Users\/[^\s/"']+/ },
  { name: 'personal_linux_path', re: /\/home\/[^\s/"']+/ },
  { name: 'personal_win_path', re: /[A-Za-z]:\\Users\\[^\s\\]+/ },
  { name: 'temp_or_test_path', re: /\/tmp\/|ob-nano-wiki-|os\.tmpdir|test-fixture|mock-data|dummy-test/i }
];

export function validateSystemWiki(repoRoot) {
  const sysDir = path.join(repoRoot, 'system-wiki');
  const errors = [];
  const files = [];

  if (!fs.existsSync(sysDir)) {
    return { ok: false, errors: ['缺少 system-wiki/ 目录'], files };
  }

  const walk = (dir, relBase) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.name.startsWith('.')) {
        errors.push(`system-wiki 不得包含隐藏文件：${rel}`);
        continue;
      }
      if (entry.isDirectory()) {
        if (!relBase && !SYSTEM_WIKI_CATEGORIES.includes(entry.name)) {
          errors.push(`system-wiki 仅允许打包 ${SYSTEM_WIKI_CATEGORIES.join('/')}，禁止包含用户/制作目录：${rel}`);
          continue;
        }
        if (relBase) {
          errors.push(`system-wiki 禁止嵌套子目录：${rel}`);
          continue;
        }
        walk(full, rel);
      } else if (entry.isFile()) {
        if (rel === 'LOG.md' || entry.name.toLowerCase() === 'log.md') {
          errors.push('system-wiki 禁止包含运行日志 LOG.md');
          continue;
        }
        if (rel === 'INDEX.md') {
          files.push(`system-wiki/${rel}`);
          continue;
        }
        const parts = rel.split('/');
        if (parts.length !== 2 || !SYSTEM_WIKI_CATEGORIES.includes(parts[0]) || !/^[a-z0-9][a-z0-9_-]{0,63}\.md$/.test(parts[1])) {
          errors.push(`system-wiki 包含未授权路径或文件名：${rel}`);
          continue;
        }
        const text = fs.readFileSync(full, 'utf8');
        const secret = detectSecrets(text);
        if (secret) errors.push(`system-wiki/${rel} 命中密钥规则：${secret}`);
        for (const rule of FORBIDDEN_SYSTEM_PATTERNS) {
          if (rule.re.test(text)) {
            errors.push(`system-wiki/${rel} 包含疑似本机路径或测试/私有数据（${rule.name}）`);
          }
        }
        files.push(`system-wiki/${rel}`);
      }
    }
  };
  walk(sysDir, '');

  // Ensure INDEX.md exists and stays byte-for-byte synced with actual system-wiki pages.
  const indexPath = path.join(sysDir, 'INDEX.md');
  if (!fs.existsSync(indexPath)) {
    errors.push('缺少 system-wiki/INDEX.md');
  } else {
    const expected = renderIndexMarkdown(sysDir, { allowedCategories: SYSTEM_WIKI_CATEGORIES }).content;
    const actual = fs.readFileSync(indexPath, 'utf8');
    if (actual !== expected) {
      errors.push('system-wiki/INDEX.md 与实际系统页面不同步，请先刷新索引');
    }
  }

  // Ensure zero broken wikilinks inside packaged system-wiki.
  const lint = runWiki({ action: 'lint', scope: 'system' }, { systemWikiDir: sysDir });
  if (lint.brokenLinks.length) {
    errors.push(`system-wiki 存在断链：${lint.brokenLinks.map(b => `${b.from}->${b.target}`).join(', ')}`);
  }
  if (lint.missingFrontmatter.length) {
    errors.push(`system-wiki 缺少 YAML frontmatter：${lint.missingFrontmatter.join(', ')}`);
  }

  files.sort();
  return { ok: errors.length === 0, errors, files };
}

export function publicSystemWiki(repoRoot) {
  const res = validateSystemWiki(repoRoot);
  if (!res.ok) {
    throw Error('System LLM Wiki 打包校验未通过，已阻断构建：\n- ' + res.errors.join('\n- '));
  }
  return res;
}
