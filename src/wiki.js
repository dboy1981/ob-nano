// ob_wiki: Lightweight local file retrieval (grep + LLM wiki) as cross-platform Agent auxiliary memory.
// Strictly separates:
//   1. system  — Packaged read-only System LLM Wiki (<repo>/system-wiki; sanitized skills & config only, NEVER written at runtime)
//   2. user    — User's own personal LLM Wiki (~/.ob-nano/wiki or OB_USER_WIKI_DIR / OB_WIKI_DIR; read/write, NEVER packaged)
//   3. project — Optional per-project local LLM Wiki (<projectDir>/.ob-wiki; read/write, NEVER packaged)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildProductionList,
  inferOutputTitle,
  inferProjectLayout,
  inspectProjectDir,
  isOpaqueProjectName,
  makeProductionSlug,
  mergeProductionRecord,
  parseProductionBody,
  sameNormalizedPath,
  shouldAutoLog
} from './productions.js';
import { NanoError, atomicWriteFile, detectSecrets, need, readTextFile, resolveSafePath } from './security.js';

export const WIKI_CATEGORIES = Object.freeze(['preferences', 'config', 'productions', 'skills', 'entities']);
export const SYSTEM_WIKI_CATEGORIES = Object.freeze(['config', 'skills']);

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const WORKSPACE_TEXT_EXTS = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.srt']);
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', '.next', '__pycache__', '.ob-wiki', 'system-wiki']);
const MAX_PAGE_BYTES = 24 * 1024;
const MAX_SEARCH_FILE_BYTES = 256 * 1024;

export function defaultSystemWikiDir() {
  return path.join(REPO_ROOT, 'system-wiki');
}

export function defaultUserWikiDir(env = process.env) {
  return path.resolve(env.OB_USER_WIKI_DIR || env.OB_WIKI_DIR || path.join(os.homedir(), '.ob-nano', 'wiki'));
}

// Alias kept for compatibility with callers referencing defaultWikiDir.
export const defaultWikiDir = defaultUserWikiDir;

function realOrResolved(target) {
  const resolved = path.resolve(target);
  try { return fs.realpathSync(resolved); } catch {
    const parent = path.dirname(resolved);
    if (parent !== resolved) {
      try { return path.join(fs.realpathSync(parent), path.basename(resolved)); } catch {}
    }
    return resolved;
  }
}

function isSameOrInside(candidate, root) {
  const rel = path.relative(realOrResolved(root), realOrResolved(candidate));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function assertNotSystemDir(targetDir, systemDir = defaultSystemWikiDir()) {
  if (isSameOrInside(targetDir, systemDir)) {
    throw new NanoError(
      'FORBIDDEN',
      '用户自用或项目 Wiki 路径禁止指向打包用 system-wiki 目录，请将 OB_WIKI_DIR / OB_USER_WIKI_DIR 设置为独立目录以防污染发版包',
      { targetDir, systemDir }
    );
  }
}

function normalizeScope(rawScope, fallback = 'all') {
  const s = String(rawScope || fallback).trim().toLowerCase();
  if (s === 'global') return 'user';
  need(['all', 'user', 'project', 'system'].includes(s), 'scope 须为 all / user（或 global）/ project / system');
  return s;
}

export function resolveWikiRoots({ scope = 'all', projectDir = null, env = process.env, systemWikiDir = defaultSystemWikiDir() } = {}) {
  const normalized = normalizeScope(scope, 'all');
  const userDir = defaultUserWikiDir(env);
  const sysDir = path.resolve(systemWikiDir);
  let projWiki = null;
  if (projectDir) {
    const safeProj = resolveSafePath(projectDir, { extraAllowedRoots: [userDir, sysDir] });
    projWiki = path.join(safeProj, '.ob-wiki');
  }

  if (normalized === 'system') {
    return [{ scope: 'system', dir: sysDir, readOnly: true }];
  }
  if (normalized === 'project') {
    need(projWiki, 'scope="project" 时必须提供 projectDir');
    assertNotSystemDir(projWiki, sysDir);
    return [{ scope: 'project', dir: projWiki, readOnly: false }];
  }
  if (normalized === 'user') {
    assertNotSystemDir(userDir, sysDir);
    return [{ scope: 'user', dir: userDir, readOnly: false }];
  }

  // scope === 'all': highest priority first (project > user > system)
  const list = [];
  if (projWiki) {
    assertNotSystemDir(projWiki, sysDir);
    list.push({ scope: 'project', dir: projWiki, readOnly: false });
  }
  if (!isSameOrInside(userDir, sysDir)) {
    list.push({ scope: 'user', dir: userDir, readOnly: false });
  }
  list.push({ scope: 'system', dir: sysDir, readOnly: true });
  return list;
}

function normalizeSlug(slug) {
  const s = String(slug || '').trim().toLowerCase().replace(/\.md$/i, '');
  need(SLUG_RE.test(s), `slug 须为 1–64 位小写字母、数字、连字符或下划线（如 default-style）：${slug}`);
  return s;
}

function normalizeCategory(category) {
  const c = String(category || '').trim().toLowerCase();
  need(WIKI_CATEGORIES.includes(c), `category 须为 ${WIKI_CATEGORIES.join(' / ')} 之一`);
  return c;
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function normalizeExpires(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const s = String(raw).trim();
  const m = ISO_DATE_RE.exec(s);
  need(Boolean(m), `expires 须为 YYYY-MM-DD 日期格式（如 2026-12-31）：${raw}`);
  const [, y, mo, d] = m.map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  need(dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d, `expires 不是合法日期：${raw}`);
  return s;
}

function isExpiredDate(expires, nowMs = Date.now()) {
  if (!expires) return false;
  const ts = Date.parse(`${expires}T23:59:59.999Z`);
  return Number.isFinite(ts) && ts < nowMs;
}

function yamlEscape(value) {
  const s = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  if (!s) return '""';
  if (/[:#\[\]{},&*!?|<>=%@`"'\\]/.test(s) || /^\s|\s$/.test(s)) {
    return JSON.stringify(s);
  }
  return s;
}

export function parseFrontmatter(raw) {
  const text = String(raw || '').replace(/^\uFEFF/, '');
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) return { meta: {}, body: text };
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const m = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].trim();
    const val = m[2].trim();
    if (val.startsWith('[') && val.endsWith(']')) {
      meta[key] = val.slice(1, -1).split(',').map(x => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    } else if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      try { meta[key] = JSON.parse(val); } catch { meta[key] = val.slice(1, -1); }
    } else {
      meta[key] = val;
    }
  }
  return { meta, body: match[2] };
}

export function formatWikiPage({ title, category, tags = [], summary = '', updated, body = '', extraMeta = {} }) {
  const cleanTags = [...new Set((Array.isArray(tags) ? tags : []).map(t => String(t).trim().toLowerCase()).filter(Boolean))];
  const reserved = new Set(['title', 'category', 'tags', 'summary', 'updated']);
  const lines = [
    '---',
    `title: ${yamlEscape(title)}`,
    `category: ${category}`,
    `tags: [${cleanTags.map(yamlEscape).join(', ')}]`,
    `summary: ${yamlEscape(summary)}`,
    `updated: ${updated}`
  ];
  for (const [k, v] of Object.entries(extraMeta || {})) {
    if (reserved.has(k) || !/^[a-zA-Z0-9_-]+$/.test(k) || v == null || v === '') continue;
    lines.push(`${k}: ${yamlEscape(v)}`);
  }
  lines.push('---', '', String(body || '').trim(), '');
  return lines.join('\n');
}

export function extractWikiLinks(text) {
  const links = new Set();
  const re = /\[\[([a-z0-9_-]+(?:\/[a-z0-9_-]+)?)(?:\|[^\]]+)?\]\]/gi;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    links.add(m[1].toLowerCase());
  }
  return [...links];
}

export function listWikiPages(wikiDir, scope, { allowedCategories = WIKI_CATEGORIES, nowMs = Date.now() } = {}) {
  if (!fs.existsSync(wikiDir)) return [];
  const pages = [];
  for (const cat of allowedCategories) {
    const dir = path.join(wikiDir, cat);
    if (!fs.existsSync(dir)) continue;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const slug = entry.name.slice(0, -3);
      const fullPath = path.join(dir, entry.name);
      try {
        const raw = readTextFile(fullPath);
        const { meta, body } = parseFrontmatter(raw);
        const stat = fs.statSync(fullPath);
        const expires = typeof meta.expires === 'string' && ISO_DATE_RE.test(meta.expires) ? meta.expires : null;
        pages.push({
          scope,
          readOnly: scope === 'system',
          key: `${cat}/${slug}`,
          category: cat,
          slug,
          path: fullPath,
          relPath: `${cat}/${entry.name}`,
          title: String(meta.title || slug),
          tags: Array.isArray(meta.tags) ? meta.tags : [],
          summary: String(meta.summary || body.trim().split(/\r?\n/)[0] || '').slice(0, 140),
          updated: String(meta.updated || stat.mtime.toISOString().slice(0, 10)),
          ...(expires ? { expires } : {}),
          expired: isExpiredDate(expires, nowMs),
          sizeBytes: Buffer.byteLength(raw, 'utf8'),
          links: extractWikiLinks(body),
          hasFrontmatter: Object.keys(meta).length > 0,
          meta,
          raw,
          body
        });
      } catch {}
    }
  }
  pages.sort((a, b) => a.key.localeCompare(b.key));
  return pages;
}

export function renderIndexMarkdown(wikiDir, { allowedCategories = WIKI_CATEGORIES } = {}) {
  const pages = listWikiPages(wikiDir, 'local', { allowedCategories });
  const byCat = new Map(allowedCategories.map(c => [c, []]));
  for (const p of pages) byCat.get(p.category)?.push(p);

  const lines = [
    '# OB-Nano Wiki Index',
    '',
    `> Auto-maintained local knowledge index (${pages.length} pages). Plain Markdown; editable & forgettable.`,
    ''
  ];
  for (const cat of allowedCategories) {
    const items = byCat.get(cat) || [];
    if (!items.length) continue;
    lines.push(`## ${cat}`);
    for (const p of items) {
      const tagStr = p.tags.length ? ` [${p.tags.join(', ')}]` : '';
      lines.push(`- [${p.key}](${p.relPath}) — ${p.title}${tagStr} — ${p.summary} (${p.updated})`);
    }
    lines.push('');
  }
  return { count: pages.length, content: lines.join('\n').trimEnd() + '\n' };
}

export function rebuildIndex(wikiDir) {
  assertNotSystemDir(wikiDir);
  fs.mkdirSync(wikiDir, { recursive: true });
  const { count, content } = renderIndexMarkdown(wikiDir);
  const indexPath = path.join(wikiDir, 'INDEX.md');
  atomicWriteFile(indexPath, content);
  return { indexPath, count, content };
}

function appendLog(wikiDir, action, key, detail = '') {
  assertNotSystemDir(wikiDir);
  const logPath = path.join(wikiDir, 'LOG.md');
  const stamp = new Date().toISOString().slice(0, 19) + 'Z';
  const line = `- ${stamp} | ${action} | ${key}${detail ? ` | ${detail}` : ''}\n`;
  fs.mkdirSync(wikiDir, { recursive: true });
  if (!fs.existsSync(logPath)) {
    fs.writeFileSync(logPath, '# OB-Nano Wiki Log\n\n' + line, 'utf8');
  } else {
    fs.appendFileSync(logPath, line, 'utf8');
  }
}

function extractSection(markdown, headingQuery) {
  const target = String(headingQuery || '').trim().toLowerCase();
  if (!target) return markdown;
  const lines = markdown.split(/\r?\n/);
  let capture = false;
  let baseLevel = 0;
  const out = [];
  for (const line of lines) {
    const m = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (m) {
      const level = m[1].length;
      const title = m[2].trim().toLowerCase();
      if (!capture && (title === target || title.includes(target))) {
        capture = true;
        baseLevel = level;
        out.push(line);
        continue;
      }
      if (capture && level <= baseLevel) break;
    }
    if (capture) out.push(line);
  }
  return out.length ? out.join('\n').trim() : null;
}

export function readMarkdown(body, key, input) {
  let content = body;
  if (input.section) {
    const extracted = extractSection(content, input.section);
    if (!extracted) {
      throw new NanoError('NOT_FOUND', `页面 ${key} 中找不到章节：${input.section}`, { key, section: input.section });
    }
    content = extracted;
  }
  const maxChars = Math.max(200, Math.min(32000, Number(input.maxChars) || 4000));
  const truncated = content.length > maxChars;
  if (truncated) content = content.slice(0, maxChars) + '\n... [truncated]';
  return { truncated, body: content };
}

function compileMatcher(query, useRegex) {
  const q = String(query || '').trim();
  if (!q) return { mode: 'all', terms: [] };
  if (useRegex) {
    need(q.length <= 200, '正则表达式过长（上限 200 字符）');
    need(!/\([^)]*[+*][^)]*\)[+*]/.test(q), '为防止正则回溯风险，请简化嵌套量词表达式');
    try {
      return { mode: 'regex', re: new RegExp(q, 'i') };
    } catch (err) {
      throw new NanoError('INVALID', `正则表达式语法错误：${err.message}`);
    }
  }
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 12);
  return { mode: 'terms', terms };
}

function collectWorkspaceFiles(rootDir, maxFiles = 120) {
  const files = [];
  const walk = (dir, depth) => {
    if (depth > 4 || files.length >= maxFiles) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (files.length >= maxFiles) break;
      if (SKIP_DIRS.has(e.name) || (e.name.startsWith('.') && e.name !== '.ob-wiki')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (e.isFile() && WORKSPACE_TEXT_EXTS.has(path.extname(e.name).toLowerCase())) {
        try {
          if (fs.statSync(full).size <= MAX_SEARCH_FILE_BYTES) files.push(full);
        } catch {}
      }
    }
  };
  walk(rootDir, 0);
  return files;
}

function grepLines(text, matcher, maxSnippets = 4) {
  const lines = String(text || '').split(/\r?\n/);
  const matches = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lower = line.toLowerCase();
    const hit = matcher.mode === 'regex'
      ? matcher.re.test(line)
      : matcher.mode === 'terms'
        ? matcher.terms.some(t => lower.includes(t))
        : false;
    if (hit) {
      matches.push({ line: i + 1, text: line.trim().slice(0, 180) });
      if (matches.length >= maxSnippets) break;
    }
  }
  return matches;
}

export function runWiki(input = {}, { env = process.env, systemWikiDir = defaultSystemWikiDir(), nowMs = Date.now() } = {}) {
  const action = String(input.action || 'index').trim().toLowerCase();
  const validActions = ['index', 'search', 'read', 'write', 'forget', 'lint', 'productions'];
  need(validActions.includes(action), `action 须为 ${validActions.join(' / ')}`);

  const defaultScope = (action === 'write' || action === 'forget' || action === 'lint') ? 'user' : 'all';
  const scope = normalizeScope(input.scope, defaultScope);

  if ((action === 'write' || action === 'forget') && scope === 'system') {
    throw new NanoError(
      'FORBIDDEN',
      '系统内置 Wiki（system）为只读打包资产，禁止写入或删除；请使用 scope="user"（用户自用）或 scope="project"（项目本地）层覆盖'
    );
  }
  if ((action === 'write' || action === 'forget') && scope === 'all') {
    throw new NanoError('INVALID', `${action} 操作必须指定明确写入层（user 或 project），不能为 all`);
  }

  const roots = resolveWikiRoots({ scope, projectDir: input.projectDir, env, systemWikiDir });

  // Merge pages with priority: project > user > system.
  const loadMergedPages = () => {
    const byKey = new Map();
    for (const r of [...roots].reverse()) {
      const allowedCategories = r.scope === 'system' ? SYSTEM_WIKI_CATEGORIES : WIKI_CATEGORIES;
      for (const page of listWikiPages(r.dir, r.scope, { allowedCategories, nowMs })) {
        byKey.set(page.key, page);
      }
    }
    return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
  };

  if (action === 'index') {
    const catFilter = input.category ? normalizeCategory(input.category) : null;
    const pages = loadMergedPages().filter(p => !catFilter || p.category === catFilter);
    const countsByScope = { system: 0, user: 0, project: 0 };
    for (const p of pages) countsByScope[p.scope] = (countsByScope[p.scope] || 0) + 1;
    return {
      action: 'index',
      scope,
      wikiDirs: roots.map(r => ({ scope: r.scope, dir: r.dir, readOnly: r.readOnly, exists: fs.existsSync(r.dir) })),
      count: pages.length,
      countsByScope,
      pages: pages.map(p => ({
        key: p.key,
        scope: p.scope,
        readOnly: p.readOnly,
        category: p.category,
        title: p.title,
        tags: p.tags,
        summary: p.summary,
        updated: p.updated,
        ...(p.expires ? { expires: p.expires } : {}),
        ...(p.expired ? { expired: true } : {}),
        ...(p.links.length ? { links: p.links } : {})
      }))
    };
  }

  if (action === 'productions') {
    const matcher = compileMatcher(input.query, Boolean(input.regex));
    const userDir = defaultUserWikiDir(env);
    const { scannedDirs, total, productions } = buildProductionList({
      wikiPages: loadMergedPages(),
      scanDirs: input.scanDirs,
      projectDir: input.projectDir,
      matcher,
      maxResults: input.maxResults,
      env,
      extraAllowedRoots: [userDir, path.resolve(systemWikiDir)]
    });
    return {
      action: 'productions',
      scope,
      query: input.query || '',
      count: productions.length,
      total,
      scannedDirs,
      productions
    };
  }

  if (action === 'read') {
    let key = null;
    if (input.key) {
      const parts = String(input.key).replace(/\.md$/i, '').split('/');
      need(parts.length === 2, 'key 格式应为 category/slug');
      key = `${normalizeCategory(parts[0])}/${normalizeSlug(parts[1])}`;
    } else if (input.category && input.slug) {
      key = `${normalizeCategory(input.category)}/${normalizeSlug(input.slug)}`;
    } else {
      throw new NanoError('INVALID', 'read 需要提供 category + slug（或 key="category/slug"）');
    }
    const page = loadMergedPages().find(p => p.key === key);
    if (!page) throw new NanoError('NOT_FOUND', `Wiki 中找不到页面：${key}`, { key });

    return {
      action: 'read',
      key: page.key,
      scope: page.scope,
      readOnly: page.readOnly,
      path: page.path,
      title: page.title,
      category: page.category,
      tags: page.tags,
      summary: page.summary,
      updated: page.updated,
      ...(page.expires ? { expires: page.expires, expired: page.expired } : {}),
      links: page.links,
      ...readMarkdown(page.body.trim(), key, input)
    };
  }

  if (action === 'write') {
    const category = normalizeCategory(input.category);
    const slug = normalizeSlug(input.slug);
    const targetRoot = roots[0];
    assertNotSystemDir(targetRoot.dir, systemWikiDir);
    const mode = input.mode || 'replace';
    need(['replace', 'append'].includes(mode), 'mode 须为 replace 或 append');

    const bodyText = String(input.body ?? '').trim();
    need(bodyText.length > 0, 'body 不能为空');

    const title = String(input.title || slug).trim();
    const summary = String(input.summary || bodyText.split(/\r?\n/)[0].replace(/^#+\s*/, '')).trim().slice(0, 140);
    const secretHit = detectSecrets(`${title}\n${summary}\n${bodyText}`);
    if (secretHit) {
      throw new NanoError(
        'SECRET_BLOCKED',
        `检测到疑似敏感凭据（${secretHit}），OB-Nano Wiki 严禁存储 API Key、Token 或私钥。请仅记录非敏感配置（如模型名称与参数）。`,
        { rule: secretHit }
      );
    }

    const hasExplicitExpires = Object.prototype.hasOwnProperty.call(input, 'expires');
    const explicitExpires = hasExplicitExpires ? normalizeExpires(input.expires) : undefined;

    const filePath = path.join(targetRoot.dir, category, `${slug}.md`);
    let finalBody = bodyText;
    let finalTitle = title;
    let finalSummary = summary;
    let finalTags = Array.isArray(input.tags) ? input.tags : [];
    let extraMeta = {};

    if (mode === 'append' && fs.existsSync(filePath)) {
      const existing = parseFrontmatter(readTextFile(filePath));
      finalTitle = input.title ? title : String(existing.meta.title || title);
      finalSummary = input.summary ? summary : String(existing.meta.summary || summary);
      finalTags = [...new Set([...(Array.isArray(existing.meta.tags) ? existing.meta.tags : []), ...finalTags])];
      finalBody = `${existing.body.trim()}\n\n${bodyText}`.trim();
      extraMeta = { ...existing.meta };
    }

    if (hasExplicitExpires) {
      if (explicitExpires) extraMeta.expires = explicitExpires;
      else delete extraMeta.expires;
    }
    const finalExpires = typeof extraMeta.expires === 'string' && ISO_DATE_RE.test(extraMeta.expires) ? extraMeta.expires : null;

    const updated = new Date(nowMs).toISOString().slice(0, 10);
    const markdown = formatWikiPage({
      title: finalTitle,
      category,
      tags: finalTags,
      summary: finalSummary,
      updated,
      body: finalBody,
      extraMeta
    });
    const bytes = Buffer.byteLength(markdown, 'utf8');
    need(bytes <= MAX_PAGE_BYTES, `单页 Wiki 超出 ${MAX_PAGE_BYTES} 字节上限，请拆分页面以保持轻量检索`);

    atomicWriteFile(filePath, markdown);
    const idx = rebuildIndex(targetRoot.dir);
    appendLog(targetRoot.dir, mode === 'append' ? 'append' : 'write', `${category}/${slug}`, finalTitle);

    return {
      action: 'write',
      scope: targetRoot.scope,
      key: `${category}/${slug}`,
      path: filePath,
      indexPath: idx.indexPath,
      totalPages: idx.count,
      sizeBytes: bytes,
      updated,
      ...(finalExpires ? { expires: finalExpires } : {})
    };
  }

  if (action === 'forget') {
    const category = normalizeCategory(input.category);
    const slug = normalizeSlug(input.slug);
    const targetRoot = roots[0];
    assertNotSystemDir(targetRoot.dir, systemWikiDir);
    const filePath = path.join(targetRoot.dir, category, `${slug}.md`);
    if (!fs.existsSync(filePath)) {
      throw new NanoError('NOT_FOUND', `找不到要遗忘的页面：${category}/${slug}`);
    }
    fs.rmSync(filePath, { force: true });
    const idx = rebuildIndex(targetRoot.dir);
    appendLog(targetRoot.dir, 'forget', `${category}/${slug}`);
    return {
      action: 'forget',
      scope: targetRoot.scope,
      key: `${category}/${slug}`,
      deleted: true,
      totalPages: idx.count
    };
  }

  if (action === 'search') {
    const catFilter = input.category ? normalizeCategory(input.category) : null;
    const tagFilter = Array.isArray(input.tags)
      ? input.tags.map(t => String(t).trim().toLowerCase()).filter(Boolean)
      : [];
    const matcher = compileMatcher(input.query, Boolean(input.regex));
    const maxResults = Math.max(1, Math.min(25, Number(input.maxResults) || 8));

    const results = [];
    const includeExpired = Boolean(input.includeExpired);
    let skippedExpired = 0;
    for (const p of loadMergedPages()) {
      if (catFilter && p.category !== catFilter) continue;
      if (tagFilter.length && !tagFilter.every(t => p.tags.includes(t))) continue;
      if (p.expired && !includeExpired) {
        skippedExpired++;
        continue;
      }

      let score = 0;
      let matches = [];
      if (matcher.mode === 'all') {
        score = 1;
      } else if (matcher.mode === 'regex') {
        if (matcher.re.test(p.title)) score += 10;
        if (p.tags.some(t => matcher.re.test(t))) score += 8;
        if (matcher.re.test(p.summary)) score += 6;
        matches = grepLines(p.body, matcher, 4);
        score += matches.length * 3;
      } else {
        const titleLower = p.title.toLowerCase();
        const summaryLower = p.summary.toLowerCase();
        const keyLower = p.key.toLowerCase();
        const bodyLower = p.body.toLowerCase();
        let matchedTerms = 0;
        for (const t of matcher.terms) {
          let hitTerm = false;
          if (titleLower.includes(t) || keyLower.includes(t)) { score += 10; hitTerm = true; }
          if (p.tags.some(tag => tag.includes(t))) { score += 8; hitTerm = true; }
          if (summaryLower.includes(t)) { score += 6; hitTerm = true; }
          if (bodyLower.includes(t)) { score += 3; hitTerm = true; }
          if (hitTerm) matchedTerms++;
        }
        if (matchedTerms === matcher.terms.length && matcher.terms.length > 1) score += 8;
        if (score > 0) matches = grepLines(p.body, matcher, 4);
      }

      if (score > 0) {
        results.push({
          source: 'wiki',
          scope: p.scope,
          readOnly: p.readOnly,
          key: p.key,
          category: p.category,
          title: p.title,
          tags: p.tags,
          summary: p.summary,
          updated: p.updated,
          ...(p.expires ? { expires: p.expires } : {}),
          ...(p.expired ? { expired: true } : {}),
          score,
          matches,
          ...(p.links.length ? { links: p.links } : {})
        });
      }
    }

    if (input.includeWorkspace && input.projectDir && matcher.mode !== 'all') {
      const safeProj = resolveSafePath(input.projectDir, { mustExist: true });
      for (const file of collectWorkspaceFiles(safeProj)) {
        try {
          const text = readTextFile(file);
          const matches = grepLines(text, matcher, 3);
          if (matches.length) {
            results.push({
              source: 'workspace',
              path: path.relative(safeProj, file),
              absPath: file,
              score: matches.length * 2,
              matches
            });
          }
        } catch {}
      }
    }

    results.sort((a, b) => b.score - a.score || String(a.key || a.path).localeCompare(String(b.key || b.path)));
    return {
      action: 'search',
      scope,
      query: input.query || '',
      totalMatches: results.length,
      ...(skippedExpired ? { skippedExpired } : {}),
      results: results.slice(0, maxResults)
    };
  }

  // action === 'lint': checks broken wikilinks, orphans, frontmatter, size, staleness, expiry, duplicate titles.
  // For system scope, runs strictly read-only without mutating packaged files.
  const targetRoot = scope === 'all'
    ? resolveWikiRoots({ scope: 'user', projectDir: input.projectDir, env, systemWikiDir })[0]
    : roots[0];
  const allowedCategories = targetRoot.scope === 'system' ? SYSTEM_WIKI_CATEGORIES : WIKI_CATEGORIES;
  const pages = listWikiPages(targetRoot.dir, targetRoot.scope, { allowedCategories, nowMs });
  const keys = new Set(pages.map(p => p.key));
  const slugs = new Set(pages.map(p => p.slug));
  const incoming = new Map(pages.map(p => [p.key, 0]));
  const brokenLinks = [];
  const missingFrontmatter = [];
  const oversized = [];
  const stale = [];
  const expired = [];
  const titlesByCat = new Map();

  for (const p of pages) {
    if (!p.hasFrontmatter) missingFrontmatter.push(p.key);
    if (p.sizeBytes > 16 * 1024) oversized.push({ key: p.key, sizeBytes: p.sizeBytes });
    if (p.expired) {
      expired.push({ key: p.key, expires: p.expires, updated: p.updated });
    }
    const parsedTime = Date.parse(p.updated);
    if (Number.isFinite(parsedTime) && (nowMs - parsedTime) > 90 * 86400_000) {
      stale.push({ key: p.key, updated: p.updated });
    }
    const normTitle = `${p.category}\0${p.title.trim().toLowerCase()}`;
    if (!titlesByCat.has(normTitle)) titlesByCat.set(normTitle, { category: p.category, title: p.title, keys: [] });
    titlesByCat.get(normTitle).keys.push(p.key);
    for (const link of p.links) {
      if (keys.has(link)) {
        incoming.set(link, (incoming.get(link) || 0) + 1);
      } else if (!link.includes('/') && slugs.has(link)) {
        const resolved = pages.find(x => x.slug === link);
        if (resolved) incoming.set(resolved.key, (incoming.get(resolved.key) || 0) + 1);
      } else {
        brokenLinks.push({ from: p.key, target: link });
      }
    }
  }

  const duplicateTitles = [...titlesByCat.values()]
    .filter(entry => entry.keys.length > 1)
    .map(entry => ({ category: entry.category, title: entry.title, keys: entry.keys }));

  const orphans = pages
    .filter(p => p.category === 'entities' && (incoming.get(p.key) || 0) === 0)
    .map(p => p.key);

  let indexRebuilt = false;
  if (!targetRoot.readOnly) {
    rebuildIndex(targetRoot.dir);
    appendLog(targetRoot.dir, 'lint', `pages=${pages.length}`, `broken=${brokenLinks.length} expired=${expired.length}`);
    indexRebuilt = true;
  }

  return {
    action: 'lint',
    scope: targetRoot.scope,
    readOnly: targetRoot.readOnly,
    wikiDir: targetRoot.dir,
    indexRebuilt,
    totalPages: pages.length,
    brokenLinks,
    orphans,
    missingFrontmatter,
    oversized,
    stale,
    expired,
    duplicateTitles
  };
}

// Return compact user preference summaries for ob_env so agents never overlook active user workflow defaults.
export function listPreferenceSummaries(wikiDir = defaultUserWikiDir(), { limit = 12, nowMs = Date.now() } = {}) {
  const cap = Math.max(1, Math.min(50, Math.floor(Number(limit) || 12)));
  return listWikiPages(wikiDir, 'user', { allowedCategories: ['preferences'], nowMs })
    .filter(p => !p.expired)
    .slice(0, cap)
    .map(p => ({ key: p.key, title: p.title, summary: p.summary }));
}

// Auto-log a production milestone into the user's writable wiki (productions/<slug>.md).
// Best-effort & safe: never touches system-wiki, skips os.tmpdir() unless OB_AUTO_LOG=1, blocks secrets.
export function recordProductionEvent(event = {}, {
  env = process.env,
  systemWikiDir = defaultSystemWikiDir(),
  platform = process.platform,
  tmpDir = os.tmpdir()
} = {}) {
  const layout = event.filePath ? inferProjectLayout(event.filePath, { platform }) : null;
  const projectDir = event.projectDir || layout?.projectDir || null;
  if (!projectDir) return { logged: false, skipped: true, reason: 'NO_PROJECT_DIR' };

  const userDir = defaultUserWikiDir(env);
  const sysDir = path.resolve(systemWikiDir);
  if (!shouldAutoLog(projectDir, { env, platform, tmpDir, userWikiDir: userDir, systemWikiDir: sysDir })) {
    return { logged: false, skipped: true, reason: 'AUTO_LOG_SKIPPED' };
  }

  const existingPages = listWikiPages(userDir, 'user', { allowedCategories: ['productions'] });
  const matchedPage = existingPages.find(p => {
    const dir = p.meta?.projectDir || parseProductionBody(p.body, null, { platform }).projectDir;
    return dir && sameNormalizedPath(dir, projectDir, { platform });
  });

  const existingParsed = matchedPage
    ? {
        ...parseProductionBody(matchedPage.body, matchedPage.meta?.projectDir || projectDir, { platform }),
        title: matchedPage.title,
        tags: matchedPage.tags
      }
    : null;

  const disk = inspectProjectDir(projectDir, { env });
  const inferredOutTitle = inferOutputTitle(event.outputPath);
  const existingTitle = existingParsed?.title;
  const diskTitle = disk?.title;
  const resolvedTitle = [
    event.title,
    existingTitle && !isOpaqueProjectName(existingTitle) ? existingTitle : null,
    diskTitle && !isOpaqueProjectName(diskTitle) ? diskTitle : null,
    inferredOutTitle,
    existingTitle,
    diskTitle
  ].find(Boolean);
  const mergedInput = {
    ...event,
    projectDir,
    episode: event.episode || layout?.episode || 'main',
    title: resolvedTitle,
    storyPath: event.storyPath || existingParsed?.storyPath || disk?.storyPath,
    castPath: event.castPath || existingParsed?.castPath || disk?.castPath,
    characters: [...new Set([...(disk?.characters || []), ...(event.characters || [])])]
  };

  const merged = mergeProductionRecord(existingParsed, mergedInput, { platform });
  if (merged.skipped) return { logged: false, skipped: true, reason: merged.reason };

  const slug = matchedPage ? matchedPage.slug : makeProductionSlug(projectDir, merged.title, { platform });
  const filePath = path.join(userDir, 'productions', `${slug}.md`);
  const markdown = formatWikiPage({
    title: merged.title,
    category: 'productions',
    tags: merged.tags,
    summary: merged.summary,
    updated: merged.record.updated,
    body: merged.body,
    extraMeta: merged.extraMeta
  });
  const bytes = Buffer.byteLength(markdown, 'utf8');
  if (bytes > MAX_PAGE_BYTES) return { logged: false, skipped: true, reason: 'PAGE_TOO_LARGE' };

  assertNotSystemDir(userDir, sysDir);
  atomicWriteFile(filePath, markdown);
  rebuildIndex(userDir);
  appendLog(userDir, matchedPage ? 'auto-update' : 'auto-log', `productions/${slug}`, `${merged.title} (${merged.record.latestEpisode}:${merged.record.status})`);
  return {
    logged: true,
    key: `productions/${slug}`,
    path: filePath,
    projectDir,
    episode: merged.record.latestEpisode,
    status: merged.record.status
  };
}

// Extract safe production milestones from ob_compile / ob_render completions without ever failing the tool.
export function recordProductionFromTool(toolName, args = {}, result = null, reply = null, opts = {}) {
  try {
    if (!result || result.error) return { logged: false, skipped: true };
    const handoffPath = reply?.handoffPath || null;

    if (toolName === 'ob_compile') {
      if (args.reportPath || args.handoffPath) return { logged: false, skipped: true };
      if (args.shotsPath && result.ok !== false) {
        const shotsPath = resolveSafePath(args.shotsPath);
        const castPath = args.castPath ? resolveSafePath(args.castPath) : null;
        const inlineChars = args.cast && typeof args.cast === 'object' && !Array.isArray(args.cast)
          ? Object.keys(args.cast)
          : [];
        return recordProductionEvent({
          filePath: shotsPath,
          status: 'compiled',
          shots: result.shotCount ?? result.compiled?.length ?? null,
          targetModel: result.targetModel || args.targetModel || null,
          aspect: result.aspect || args.aspect || null,
          shotsPath,
          castPath,
          characters: inlineChars,
          handoffPath
        }, opts);
      }
      if (args.timelinePath) {
        const timelinePath = resolveSafePath(args.timelinePath);
        return recordProductionEvent({
          filePath: timelinePath,
          status: 'reviewed',
          timelinePath,
          handoffPath
        }, opts);
      }
      return { logged: false, skipped: true };
    }

    if (toolName === 'ob_render') {
      if (args.dryRun) return { logged: false, skipped: true };
      if (args.ops !== undefined) {
        if (!Array.isArray(args.ops) || !args.ops.length || !args.timelinePath || !result.rev) {
          return { logged: false, skipped: true };
        }
        const timelinePath = resolveSafePath(args.timelinePath);
        return recordProductionEvent({
          filePath: timelinePath,
          status: 'edited',
          timelinePath,
          handoffPath
        }, opts);
      }
      if (result.done === true && result.ok === true) {
        const timelinePath = args.timelinePath ? resolveSafePath(args.timelinePath) : null;
        const anchor = timelinePath || result.outputPath;
        if (!anchor) return { logged: false, skipped: true };
        return recordProductionEvent({
          filePath: anchor,
          status: result.draftOnly ? 'drafted' : result.preview ? 'previewed' : 'rendered',
          timelinePath,
          outputPath: result.outputPath || null,
          srtPath: result.srtPath || null,
          nlePath: result.nlePath || null,
          duration: result.duration ?? null,
          res: result.res || null,
          handoffPath
        }, opts);
      }
      if (handoffPath && args.timelinePath) {
        const timelinePath = resolveSafePath(args.timelinePath);
        return recordProductionEvent({
          filePath: timelinePath,
          timelinePath,
          handoffPath
        }, opts);
      }
    }
  } catch {
    return { logged: false, skipped: true, reason: 'AUTO_LOG_ERROR' };
  }
  return { logged: false, skipped: true };
}
