// Opt-in, per-run measurements. No prompt capture, session state or background worker.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hashKey, writeJsonCache } from './cache.js';
import { configuredRoots, isWithin, need, readJsonFile, resolveSafePath } from './security.js';

const MAX_SAMPLES = 4096;
export const AUTO_BUDGET_FILENAME = '.ob-budget.json';
const FIELDS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'];
const LIMITS = ['maxCalls', 'maxToolBytes', 'maxInputTokens', 'maxContextTokens'];
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const count = n => Number.isSafeInteger(n) && n >= 0;
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function pathHintFromArgs(args) {
  if (!args || typeof args !== 'object') return null;
  const firstInput = Array.isArray(args.inputs) ? args.inputs[0] : null;
  const candidates = [
    args.shotsPath, args.timelinePath, args.castPath, args.scenesPath,
    firstInput?.path, firstInput?.shotsPath,
    args.path, args.src, args.out, args.projectDir, args.reportPath, args.handoffPath
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return null;
}

// Discover a project-local .ob-budget.json up to maxDepth ancestors from any file argument.
// Strictly stays inside OB_ROOTS, skips symlinks and wiki folders, and returns null on any miss.
export function discoverBudgetPath(args, { maxDepth = 3, roots = configuredRoots(), env = process.env, pathApi = path } = {}) {
  if (env.OB_AUTO_BUDGET === '0') return null;
  const raw = pathHintFromArgs(args);
  if (!raw) return null;
  let resolved;
  try {
    resolved = resolveSafePath(raw, { roots });
  } catch {
    return null;
  }
  let dir;
  try {
    dir = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory() ? resolved : pathApi.dirname(resolved);
  } catch {
    dir = pathApi.dirname(resolved);
  }
  const realRoots = roots && roots.length
    ? roots.map(r => { try { return fs.realpathSync(r); } catch { return pathApi.resolve(r); } })
    : null;
  for (let depth = 0; depth <= maxDepth; depth++) {
    if (realRoots) {
      let realDir;
      try { realDir = fs.realpathSync(dir); } catch { realDir = pathApi.resolve(dir); }
      if (!realRoots.some(r => isWithin(realDir, r))) return null;
    }
    const parts = dir.split(pathApi.sep).map(p => p.toLowerCase());
    if (!parts.includes('system-wiki') && !parts.includes('.ob-wiki')) {
      const candidate = pathApi.join(dir, AUTO_BUDGET_FILENAME);
      try {
        const safe = resolveSafePath(candidate, { roots });
        if (fs.existsSync(safe) && fs.lstatSync(safe).isFile()) return safe;
      } catch {
        // Reached outside OB_ROOTS — stop ascending.
        return null;
      }
    }
    const parent = pathApi.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

// Only final, per-request usage objects. OpenAI/DeepSeek totals already include cached input.
// Anthropic reports cache reads/writes separately from ordinary input.
function tokens(row) {
  need(object(row), 'usage 每项须为单次请求的用量对象');
  let input, output, read, write;
  if (row.prompt_tokens !== undefined) {
    input = row.prompt_tokens;
    output = row.completion_tokens;
    read = row.prompt_cache_hit_tokens ?? row.prompt_tokens_details?.cached_tokens;
    write = row.prompt_tokens_details?.cache_write_tokens;
    if (row.prompt_cache_miss_tokens != null) {
      need(count(read) && count(row.prompt_cache_miss_tokens) && read + row.prompt_cache_miss_tokens === input, '缓存命中与未命中之和不等于输入');
    }
  } else if (row.cache_read_input_tokens !== undefined || row.cache_creation_input_tokens !== undefined) {
    read = row.cache_read_input_tokens;
    write = row.cache_creation_input_tokens;
    need(count(row.input_tokens) && count(read) && count(write), '须提供完整的分列缓存读写用量');
    input = row.input_tokens + read + write;
    output = row.output_tokens;
  } else if (row.input_tokens !== undefined) {
    input = row.input_tokens;
    output = row.output_tokens;
    read = row.input_tokens_details?.cached_tokens;
    write = row.input_tokens_details?.cache_write_tokens;
  } else {
    ({ inputTokens: input, outputTokens: output, cacheReadTokens: read, cacheWriteTokens: write } = row);
  }
  need(count(input) && count(output) && count(read ?? 0) && count(write ?? 0) &&
    (read ?? 0) + (write ?? 0) <= input, '用量须为非负安全整数，缓存读写合计不能超过总输入');
  return { inputTokens: input, outputTokens: output, cacheReadTokens: read ?? null, cacheWriteTokens: write ?? null };
}

export function sumUsage(rows) {
  if (rows == null || (Array.isArray(rows) && !rows.length)) return null;
  need(Array.isArray(rows) && rows.length <= 10000, 'usage 须为至多 10000 条逐次请求记录');
  const result = { requests: rows.length, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const seen = new Set();
  for (const row of rows) {
    const record = tokens(row);
    if (row.id !== undefined) {
      need(typeof row.id === 'string' && row.id.length && !seen.has(row.id), 'usage 请求 id 无效或重复');
      seen.add(row.id);
    }
    for (const key of FIELDS) {
      result[key] = result[key] == null || record[key] == null ? null : result[key] + record[key];
      need(result[key] == null || count(result[key]), '用量超出安全整数范围');
    }
  }
  return result;
}

function directory(base, run, create) {
  let dir = base;
  for (const part of ['.ob-cache', 'usage', hashKey(run)]) {
    dir = resolveSafePath(path.join(dir, part));
    if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(dir)) return null;
    need(fs.lstatSync(dir).isDirectory(), '用量目录不允许符号链接');
  }
  return dir;
}

function readTotals(dir, names) {
  const totals = { calls: 0, failed: 0, requestBytes: 0, replyBytes: 0, byTool: {}, failedByCall: {} };
  if (!dir) return totals;
  const samples = fs.readdirSync(dir).filter(name => /^[0-9a-f]{32}\.json$/.test(name));
  if (samples.length > MAX_SAMPLES) totals.truncated = true;
  for (const name of samples.sort().slice(0, MAX_SAMPLES)) {
    const file = path.join(dir, name);
    const st = fs.lstatSync(file);
    need(st.isFile() && st.size <= 512, '无效的用量记录');
    const row = readJsonFile(file);
    need(object(row) && names.includes(row.tool) && typeof row.failed === 'boolean' &&
      count(row.requestBytes) && count(row.replyBytes), '用量记录损坏');
    const tool = totals.byTool[row.tool] ??= { calls: 0, failed: 0, requestBytes: 0, replyBytes: 0 };
    for (const item of [totals, tool]) {
      item.calls++;
      item.failed += Number(row.failed);
      item.requestBytes += row.requestBytes;
      item.replyBytes += row.replyBytes;
    }
    if (row.failed && typeof row.callHash === 'string' && /^[0-9a-f]{8,32}$/.test(row.callHash)) {
      totals.failedByCall[row.callHash] = (totals.failedByCall[row.callHash] || 0) + 1;
    }
    need(count(totals.requestBytes + totals.replyBytes), '用量记录过大');
  }
  return totals;
}

function reasons(stats, calls, toolBytes) {
  const { limits, usage, contextTokens } = stats;
  const hits = [];
  if (calls >= limits.maxCalls) hits.push('calls');
  if (toolBytes >= limits.maxToolBytes) hits.push('toolBytes');
  if (usage && usage.inputTokens >= limits.maxInputTokens) hits.push('inputTokens');
  if (contextTokens != null && contextTokens >= limits.maxContextTokens) hits.push('contextTokens');
  return hits;
}

export function openBudget(budgetPath, names, readOnly) {
  const file = resolveSafePath(budgetPath, { mustExist: true });
  const st = fs.lstatSync(file);
  need(st.isFile() && st.size <= 4 * 1024 * 1024, '预算文件须为不超过 4 MiB 的普通 JSON 文件');
  const base = fs.realpathSync(path.dirname(file));
  need(!base.split(path.sep).some(part => ['system-wiki', '.ob-wiki'].includes(part.toLowerCase())), '不可在 Wiki 内记录预算');
  let config;
  try { config = readJsonFile(file); }
  catch { need(false, '预算文件 JSON 无效'); }
  need(object(config) && typeof config.run === 'string' && config.run.trim() && config.run.length <= 128, '预算文件须指定 1–128 字符的 run');
  need(Object.keys(config).every(k => [...LIMITS, 'run', 'contextTokens', 'usage'].includes(k)), '未知预算字段');
  const limits = { maxCalls: 12, maxToolBytes: 32768 };
  for (const k of LIMITS) {
    if (config[k] === undefined) continue;
    need(count(config[k]) && config[k] > 0, '预算上限须为正安全整数');
    limits[k] = config[k];
  }
  const contextTokens = config.contextTokens ?? null;
  need(contextTokens === null || count(contextTokens), 'contextTokens 须为非负安全整数');
  const usage = sumUsage(config.usage);
  const dir = directory(base, config.run, !readOnly);
  const totals = readTotals(dir, names);
  const { failedByCall, ...publicTotals } = totals;
  const repeatedFailures = Object.values(failedByCall).reduce((n, c) => n + Math.max(0, c - 1), 0);
  const toolBytes = publicTotals.requestBytes + publicTotals.replyBytes;
  const missing = [];
  if (!usage) missing.push('usage');
  if (limits.maxContextTokens && contextTokens === null) missing.push('contextTokens');
  const stats = { ...publicTotals, ...(repeatedFailures ? { repeatedFailures } : {}), toolBytes, limits, usage, contextTokens, missing };
  const atCapacity = publicTotals.calls >= MAX_SAMPLES;
  if (readOnly) return { ...stats, atCapacity, reasons: reasons(stats, publicTotals.calls, toolBytes) };
  return {
    calls: publicTotals.calls,
    failed: publicTotals.failed,
    check(requestBytes, reply) {
      return reasons(stats, publicTotals.calls + 1, toolBytes + requestBytes + bytes(reply));
    },
    failedCount(callHash) {
      return (callHash && failedByCall[callHash]) || 0;
    },
    record(tool, requestBytes, reply, failed, callHash = null) {
      if (atCapacity) return 'MEASUREMENT_LIMIT';
      try {
        const file = path.join(dir, crypto.randomBytes(16).toString('hex') + '.json');
        const row = { tool, requestBytes, replyBytes: bytes(reply), failed };
        if (failed && typeof callHash === 'string' && /^[0-9a-f]{8,32}$/.test(callHash)) row.callHash = callHash;
        writeJsonCache(file, row);
        return null;
      } catch {
        // Never turn a committed edit into a retryable error.
        return 'MEASUREMENT_UNAVAILABLE';
      }
    }
  };
}
