// Static contract gates for Cindy plugin packages (schemaVersion 3) for OB-Nano.
import fs from 'node:fs';
import path from 'node:path';

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ICON_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const MAX_TOOLS = 48;
const MAX_SCHEMA_BYTES = 16384;
const MAX_LOCALE_BYTES = 64 * 1024;
const MAX_ICON_BYTES = 184320;
const MAX_WHEN_TO_USE_CHARS = 300;
const MAX_TOOL_DESCRIPTION_CHARS = 1024;
export const NODE_REQUEST_TIMEOUT_MS = Object.freeze({ min: 1000, max: 120000 });
// Everything here is loaded into the agent's context. The budget leaves room to document every
// parameter while staying below the 20KB of legacy OpenBacklot.
export const TOOLS_BUDGET_BYTES = 19500;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ID_RE = /^[a-z0-9-]{1,32}$/;
const GITHUB_RELEASE_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function existsExactCase(root, relPath) {
  if (typeof relPath !== 'string' || !relPath || path.isAbsolute(relPath)) return false;
  const parts = relPath.split('/').filter(Boolean);
  if (!parts.length || parts.some(p => p === '.' || p === '..' || p.includes('\\'))) return false;
  let current = root;
  for (const part of parts) {
    let entries;
    try { entries = fs.readdirSync(current); } catch { return false; }
    if (!entries.includes(part)) return false;
    current = path.join(current, part);
  }
  return fs.existsSync(current);
}

export function validateCindyPlugin(pluginDir) {
  const errors = [];
  const warnings = [];
  const manifestPath = path.join(pluginDir, 'ghost.json');
  if (!fs.existsSync(manifestPath)) return { ok: false, errors: ['缺少 ghost.json'], warnings };

  let ghost;
  try { ghost = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); }
  catch (err) { return { ok: false, errors: [`ghost.json 不是合法 JSON：${err.message}`], warnings }; }

  if (ghost.schemaVersion !== 3) errors.push(`schemaVersion 必须为 3（当前：${ghost.schemaVersion}）`);
  if (!ID_RE.test(String(ghost.id ?? ''))) errors.push(`id 不合规：${ghost.id}`);
  if (!SEMVER_RE.test(String(ghost.version ?? ''))) errors.push(`version 须符合 SemVer：${ghost.version}`);
  if (!SEMVER_RE.test(String(ghost.minCindyVersion ?? ''))) errors.push(`minCindyVersion 须符合 SemVer：${ghost.minCindyVersion}`);
  if (Object.hasOwn(ghost, 'namespace') || Object.hasOwn(ghost, 'anonymous')) errors.push('ghost.json 不得声明 namespace 或 anonymous');
  if (Object.hasOwn(ghost, 'skill')) errors.push('ghost.json 不得声明内嵌 skill 字段');
  // Cindy refuses to install a manifest whose whenToUse is missing or longer than 300 characters.
  const whenToUse = typeof ghost.whenToUse === 'string' ? ghost.whenToUse.trim() : '';
  if (!whenToUse || [...ghost.whenToUse].length > MAX_WHEN_TO_USE_CHARS) {
    errors.push(`whenToUse 必须是 1–${MAX_WHEN_TO_USE_CHARS} 字符的非空字符串（当前 ${[...String(ghost.whenToUse ?? '')].length}）`);
  }

  if (ghost.githubRelease !== undefined) {
    if (!GITHUB_RELEASE_RE.test(String(ghost.githubRelease))) errors.push(`githubRelease 格式无效：${ghost.githubRelease}`);
    if (!ghost.settingsHtml) errors.push('声明 githubRelease 时必须同时声明 settingsHtml');
  }

  if (ghost.icon) {
    const ext = path.extname(String(ghost.icon)).toLowerCase();
    if (!ICON_EXTS.has(ext)) errors.push(`icon 扩展名不支持：${ghost.icon}`);
    if (!existsExactCase(pluginDir, ghost.icon)) errors.push(`icon 缺失或大小写不匹配：${ghost.icon}`);
    else if (fs.statSync(path.join(pluginDir, ghost.icon)).size > MAX_ICON_BYTES) errors.push('icon 超过体积上限');
  }

  const tools = Array.isArray(ghost.tools) ? ghost.tools : [];
  if (!tools.length) errors.push('tools 不能为空');
  if (tools.length > MAX_TOOLS) errors.push(`工具数量超出上限：${tools.length}`);
  const totalBytes = Buffer.byteLength(JSON.stringify(tools), 'utf8');
  if (totalBytes > TOOLS_BUDGET_BYTES) errors.push(`ghost.tools 总体积超 OB-Nano 预算（${totalBytes} > ${TOOLS_BUDGET_BYTES} B）`);

  const toolMap = new Map();
  for (const t of tools) {
    if (!t?.name || RESERVED_KEYS.has(t.name)) { errors.push(`非法工具名：${t?.name}`); continue; }
    if (toolMap.has(t.name)) errors.push(`工具名重复：${t.name}`);
    toolMap.set(t.name, t);
    // Cindy refuses to install the whole plugin when one description is empty or too long.
    const description = typeof t.description === 'string' ? t.description : '';
    if (!description.trim() || description.length > MAX_TOOL_DESCRIPTION_CHARS) {
      errors.push(`工具 ${t.name} 的 description 必须是 1–${MAX_TOOL_DESCRIPTION_CHARS} 字符的非空字符串（当前 ${description.length}）`);
    }
    const bytes = Buffer.byteLength(JSON.stringify(t.parameters ?? {}), 'utf8');
    if (bytes > MAX_SCHEMA_BYTES) errors.push(`工具 ${t.name} 参数体积超限`);
  }

  const refs = [
    ['entry', ghost.entry],
    ['settingsHtml', ghost.settingsHtml],
    ['node.entry', ghost.node?.entry],
    ...Object.entries(ghost.readme ?? {}).map(([k, v]) => [`readme.${k}`, v])
  ].filter(([, v]) => Boolean(v));
  for (const [label, rel] of refs) {
    if (!existsExactCase(pluginDir, rel)) errors.push(`${label} 文件缺失：${rel}`);
  }

  // Cindy rejects cindy.node.request() timeouts outside this range, which fails every tool call.
  if (ghost.entry && existsExactCase(pluginDir, ghost.entry)) {
    const entrySrc = fs.readFileSync(path.join(pluginDir, ghost.entry), 'utf8');
    for (const m of entrySrc.matchAll(/timeoutMs\s*:\s*([0-9_]+)/g)) {
      const ms = Number(m[1].replaceAll('_', ''));
      if (!(ms >= NODE_REQUEST_TIMEOUT_MS.min && ms <= NODE_REQUEST_TIMEOUT_MS.max)) {
        errors.push(`${ghost.entry} 的 timeoutMs=${ms} 超出 Cindy 允许范围 ${NODE_REQUEST_TIMEOUT_MS.min}–${NODE_REQUEST_TIMEOUT_MS.max}`);
      }
    }
  }

  if (ghost.locales) {
    if (!ghost.locales.en) errors.push('声明 locales 时必须提供 en');
    for (const [lang, rel] of Object.entries(ghost.locales)) {
      if (!existsExactCase(pluginDir, rel)) { errors.push(`locales.${lang} 缺失：${rel}`); continue; }
      const full = path.join(pluginDir, rel);
      if (fs.statSync(full).size > MAX_LOCALE_BYTES) errors.push(`locales.${lang} 体积超限`);
      const data = JSON.parse(fs.readFileSync(full, 'utf8'));
      for (const toolName of Object.keys(data.tools ?? {})) {
        if (!toolMap.has(toolName)) errors.push(`locales.${lang} 包含未声明工具：${toolName}`);
      }
    }
  }

  const bundledPkg = path.join(pluginDir, 'node/ob-nano/package.json');
  if (fs.existsSync(bundledPkg)) {
    const bp = JSON.parse(fs.readFileSync(bundledPkg, 'utf8'));
    if (bp.version !== ghost.version) errors.push(`随包版本 (${bp.version}) 与 ghost.json (${ghost.version}) 不一致`);
  }

  return { ok: errors.length === 0, errors, warnings, toolCount: tools.length, toolsBytes: totalBytes };
}
