// Path safety, atomic writes, source protection, and secret-leak guards.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export class NanoError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'NanoError';
    this.code = code;
    if (details != null) this.details = details;
  }
}

export function need(condition, message, details = null) {
  if (!condition) throw new NanoError('INVALID', message, details);
}

export function configuredRoots(env = process.env) {
  const raw = env.OB_ROOTS || env.OB_NANO_ROOTS || '';
  if (!raw.trim()) return null;
  const list = raw
    .split(path.delimiter)
    .map(item => item.trim())
    .filter(Boolean)
    .map(item => path.resolve(item));
  return list.length ? list : null;
}

function isWithin(candidate, root) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function realOrResolved(target) {
  // A new cache tree can be several levels below a symlink (including macOS /var).
  // Resolve the nearest existing ancestor before checking the sandbox boundary.
  let current = path.resolve(target);
  const suffix = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...suffix);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      suffix.unshift(path.basename(current));
      current = parent;
    }
  }
}

export function resolveSafePath(inputPath, {
  cwd = process.cwd(),
  mustExist = false,
  roots = configuredRoots(),
  extraAllowedRoots = []
} = {}) {
  need(typeof inputPath === 'string' && inputPath.trim().length > 0, '路径不能为空');
  need(!inputPath.includes('\0'), '路径包含非法空字符');
  const resolved = path.isAbsolute(inputPath)
    ? path.resolve(inputPath)
    : path.resolve(cwd, inputPath);

  if (roots && roots.length) {
    const allowed = [...roots, ...extraAllowedRoots, os.tmpdir()]
      .filter(Boolean)
      .map(realOrResolved);
    const actual = realOrResolved(resolved);
    if (!allowed.some(root => isWithin(actual, root))) {
      throw new NanoError('FORBIDDEN', `路径超出 OB_ROOTS 允许范围：${inputPath}`, { path: inputPath });
    }
  }

  if (mustExist && !fs.existsSync(resolved)) {
    throw new NanoError('NOT_FOUND', `找不到文件或目录：${inputPath}`, { path: inputPath });
  }
  return resolved;
}

export function assertDistinctOutput(outPath, inputPaths = []) {
  const target = realOrResolved(outPath);
  for (const src of inputPaths) {
    if (!src) continue;
    if (realOrResolved(src) === target) {
      throw new NanoError('INVALID', '禁止覆写输入原片，请为输出指定新文件路径', { out: outPath, src });
    }
  }
}

export function atomicWriteFile(targetPath, data) {
  const resolved = path.resolve(targetPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const tmp = path.join(
    path.dirname(resolved),
    `.${path.basename(resolved)}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  );
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, resolved);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw err;
  }
  return resolved;
}

export async function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ob-nano-${prefix}-`));
  try {
    return await fn(dir);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

export function tempOutputSibling(targetPath, ext = null) {
  const resolved = path.resolve(targetPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const suffix = ext ?? (path.extname(resolved) || '.tmp');
  const stem = path.basename(resolved, path.extname(resolved));
  return path.join(
    path.dirname(resolved),
    `.${stem}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}${suffix}`
  );
}

export function commitTempOutput(tempPath, targetPath) {
  const resolved = path.resolve(targetPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.renameSync(tempPath, resolved);
  return resolved;
}

// Block obvious credentials / private keys from being written into plain-text wiki memory.
const SECRET_PATTERNS = [
  { name: 'private_key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { name: 'openai_like_key', re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/ },
  { name: 'github_token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { name: 'github_pat', re: /\bgithub_pat_[A-Za-z0-9_]{30,}\b/ },
  { name: 'aws_access_key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'google_api_key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'slack_token', re: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/ },
  { name: 'bearer_token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/i },
  {
    name: 'secret_assignment',
    re: /(?:^|[\s"'`])(?:api[_-]?key|access[_-]?token|secret[_-]?key|private[_-]?token|client[_-]?secret|password)\s*[:=]\s*["']?[A-Za-z0-9._/+~=-]{16,}["']?/i
  }
];

export function detectSecrets(text) {
  if (typeof text !== 'string' || !text) return null;
  for (const rule of SECRET_PATTERNS) {
    if (rule.re.test(text)) return rule.name;
  }
  return null;
}
