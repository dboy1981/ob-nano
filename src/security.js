// Path safety, atomic writes, source protection, and secret-leak guards.
import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const baseDirStorage = new AsyncLocalStorage();

export const activeBaseDir = () => baseDirStorage.getStore() || process.cwd();

export function withBaseDir(dir, fn) {
  if (!dir || typeof dir !== 'string') return fn();
  return baseDirStorage.run(path.resolve(dir), fn);
}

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

export function isWithin(candidate, root) {
  const rel = path.relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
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
  cwd = activeBaseDir(),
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

// Same file? Existing files compare by device + inode (also catches case-only differences on the
// case-insensitive disks Windows and macOS use by default); otherwise compare normalised paths.
export function samePath(a, b, platform = process.platform) {
  try {
    const sa = fs.statSync(a, { bigint: true });
    const sb = fs.statSync(b, { bigint: true });
    if (sa.ino !== 0n && sb.ino !== 0n) return sa.dev === sb.dev && sa.ino === sb.ino;
  } catch {}
  const norm = p => {
    const r = realOrResolved(p);
    return platform === 'win32' || platform === 'darwin' ? r.normalize('NFC').toLowerCase() : r;
  };
  return norm(a) === norm(b);
}

export function assertDistinctOutput(outPath, inputPaths = []) {
  for (const src of inputPaths) {
    if (!src) continue;
    if (samePath(src, outPath)) {
      throw new NanoError('INVALID', '禁止覆写输入原片，请为输出指定新文件路径', { out: outPath, src });
    }
  }
}

const WIN_LOCK_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY']);
const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// rename that also works across drives (EXDEV: temp folder on another volume) and survives the
// short-lived locks antivirus / indexers put on fresh files on Windows (EPERM / EBUSY / EACCES).
export function renameSafe(from, to) {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (err.code === 'EXDEV') {
        fs.copyFileSync(from, to);
        removeSafe(from);
        return;
      }
      if (process.platform === 'win32' && WIN_LOCK_CODES.has(err.code) && attempt < 10) {
        sleepSync(50 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
}

// Removes a file or folder, retrying short-lived Windows locks after a process exits or AV scans it.
export function removeSafe(targetPath, {
  recursive = false,
  platform = process.platform,
  rm = fs.rmSync,
  sleep = sleepSync
} = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      rm(targetPath, { recursive, force: true });
      return;
    } catch (err) {
      if (platform === 'win32' && WIN_LOCK_CODES.has(err?.code) && attempt < 10) {
        sleep(50 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
}

// Text and JSON written by Windows editors often start with a UTF-8 byte-order mark.
export function stripBom(text) {
  return typeof text === 'string' && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function readTextFile(file) {
  return stripBom(fs.readFileSync(file, 'utf8'));
}

export function readJsonFile(file) {
  return JSON.parse(readTextFile(file));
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
    renameSafe(tmp, resolved);
  } catch (err) {
    try { removeSafe(tmp); } catch {}
    throw err;
  }
  return resolved;
}

export async function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ob-nano-${prefix}-`));
  try {
    return await fn(dir);
  } finally {
    // Windows may keep files of a process that has just ended locked for a moment.
    try { removeSafe(dir, { recursive: true }); } catch {}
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
  renameSafe(tempPath, resolved);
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
