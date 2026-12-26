// Disposable, content-keyed local cache under <projectDir>/.ob-cache/ (never a database, never shipped).
// Every entry can be deleted at any time; it is only recomputed on the next call.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { throwIfCancelled } from './cancel.js';
import { atomicWriteFile, resolveSafePath } from './security.js';

export const CACHE_DIR_NAME = '.ob-cache';

export function cacheDir(baseDir, ...parts) {
  const dir = resolveSafePath(path.join(baseDir, CACHE_DIR_NAME, ...parts));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Cheap metadata for large footage. Small assets can change without changing size or mtime.
export function fileFingerprint(absPath) {
  const st = fs.statSync(absPath);
  const id = path.resolve(absPath);
  if (st.isFile() && st.size <= 4 * 1024 * 1024) {
    return `${id}|${crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex')}`;
  }
  return `${id}|${st.size}|${st.mtimeMs}|${st.ctimeMs}`;
}

export function hashKey(value, length = 20) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, length);
}

export function readJsonCache(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function writeJsonCache(file, value) {
  throwIfCancelled(); // a check that was stopped halfway must not be remembered
  atomicWriteFile(file, JSON.stringify(value) + '\n');
  return file;
}

// Memoize an async analysis result as JSON keyed by `key` inside <baseDir>/.ob-cache/<bucket>/.
// keep: false for a result that must not be remembered, such as a check that failed.
export async function cachedJson(baseDir, bucket, key, compute, { keep = () => true } = {}) {
  if (!baseDir) return compute();
  let file;
  try {
    file = path.join(cacheDir(baseDir, bucket), `${hashKey(key)}.json`);
  } catch {
    return compute();
  }
  const hit = readJsonCache(file);
  if (hit && Object.hasOwn(hit, 'value')) return hit.value;
  const value = await compute();
  if (keep(value)) {
    try { writeJsonCache(file, { value }); } catch {}
  }
  return value;
}

// Last ob_inspect result of a take, kept beside it: { verdict, codes, full, keep?, live?, still?, titleCard?, silent? }.
// It tells the cut review when a flagged take was used, and later calls what the script says about the take.
const takeQcFile = absPath => path.join(path.dirname(absPath), CACHE_DIR_NAME, 'qc', `${hashKey(fileFingerprint(absPath))}.json`);

export function readTakeQc(absPath) {
  try { return readJsonCache(takeQcFile(absPath)); } catch { return null; }
}

// A check without the script (full: false) knows less and must not replace one made with it.
export function saveTakeQc(absPath, qc, { full }) {
  try {
    const file = takeQcFile(absPath);
    cacheDir(path.dirname(absPath), 'qc');
    if (full || !readJsonCache(file)?.full) writeJsonCache(file, { ...qc, full });
  } catch {}
}
