// Disposable, content-keyed local cache under <projectDir>/.ob-cache/ (never a database, never shipped).
// Every entry can be deleted at any time; it is only recomputed on the next call.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { throwIfCancelled } from './cancel.js';
import { atomicWriteFile, resolveSafePath } from './security.js';

export const CACHE_DIR_NAME = '.ob-cache';
const FULL_HASH_MAX_BYTES = 4 * 1024 * 1024;
const SAMPLE_CHUNK_BYTES = 64 * 1024;

// Optional shared content-addressed cache root via OB_CACHE_DIR (for cross-worker/container reuse).
export function cacheRoot(baseDir, env = process.env) {
  const shared = String(env?.OB_CACHE_DIR || '').trim();
  if (shared) return resolveSafePath(shared);
  return resolveSafePath(path.join(baseDir, CACHE_DIR_NAME));
}

export function cacheDir(baseDir, ...parts) {
  const dir = resolveSafePath(path.join(cacheRoot(baseDir), ...parts));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Deterministic content digest independent of mtime/ctime and absolute path.
// Small files (<= 4 MiB) are fully SHA-256 hashed; larger files hash size + 5 fixed 64 KiB windows.
export function contentDigest(absPath) {
  const fd = fs.openSync(absPath, 'r');
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return null;
    const size = st.size;
    const hash = crypto.createHash('sha256');
    if (size <= FULL_HASH_MAX_BYTES) {
      const buf = Buffer.allocUnsafe(size);
      let offset = 0;
      while (offset < size) {
        const n = fs.readSync(fd, buf, offset, size - offset, offset);
        if (n <= 0) break;
        offset += n;
      }
      hash.update(buf.subarray(0, offset));
      return `full:${size}:${hash.digest('hex').slice(0, 32)}`;
    }
    hash.update(`sampled:${size}:`);
    const maxStart = size - SAMPLE_CHUNK_BYTES;
    const offsets = [
      0,
      Math.min(maxStart, Math.floor(size / 4)),
      Math.min(maxStart, Math.floor(maxStart / 2)),
      Math.min(maxStart, Math.floor((size * 3) / 4)),
      maxStart
    ];
    const buf = Buffer.allocUnsafe(SAMPLE_CHUNK_BYTES);
    for (const pos of offsets) {
      let read = 0;
      while (read < SAMPLE_CHUNK_BYTES) {
        const n = fs.readSync(fd, buf, read, SAMPLE_CHUNK_BYTES - read, pos + read);
        if (n <= 0) break;
        read += n;
      }
      hash.update(String(pos)).update(':').update(buf.subarray(0, read));
    }
    return `sampled:${size}:${hash.digest('hex').slice(0, 32)}`;
  } finally {
    fs.closeSync(fd);
  }
}

// Content-based local file fingerprint (immune to mtime/ctime drift across copies and workers).
export function fileFingerprint(absPath) {
  const id = path.resolve(absPath);
  const st = fs.statSync(id);
  if (st.isFile()) return `${id}|${contentDigest(id)}`;
  return `${id}|dir|${st.size}`;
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
