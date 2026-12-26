// Compact JSON is opt-in. Table encoding is local to one list, with no shared dictionary state.
import { detectSecrets, need } from './security.js';
import { reportResult } from './reports.js';

const bytes = value => Buffer.byteLength(JSON.stringify(value));
const isRecord = x => x !== null && typeof x === 'object' && !Array.isArray(x);
export const DEFAULT_BYTES = 4096;

export function checkCompact(args) {
  if (args.maxBytes !== undefined) {
    need(args.detail === 'compact' && Number.isInteger(args.maxBytes) && args.maxBytes >= 1024 && args.maxBytes <= 65536,
      'maxBytes 仅用于 compact，须为 1024–65536 的整数');
  }
}

// Only keys present in every row become columns. Sparse fields live in extras[rowIndex],
// so absent, null, false and zero never share a representation.
export function compactRows(items) {
  if (items.length < 2 || !items.every(isRecord)) return items;
  const common = Object.keys(items[0]).filter(key => items.every(row => Object.hasOwn(row, key)));
  if (!common.length) return items;
  const keys = new Set(common);
  const cols = [], defaults = Object.create(null), dict = Object.create(null);
  const rows = items.map(() => []);
  const extras = {};
  for (const key of common) {
    const values = items.map(row => row[key]);
    const index = new Map(), unique = [];
    const codes = values.map(value => {
      const json = JSON.stringify(value);
      if (!index.has(json)) {
        index.set(json, unique.length);
        unique.push(value);
      }
      return index.get(json);
    });
    if (unique.length === 1) {
      defaults[key] = unique[0];
      continue;
    }
    cols.push(key);
    // A whole cell (including a list of reference paths) can be represented by its index.
    const coded = unique.length < items.length && bytes(codes) + bytes({ [key]: unique }) + 12 < bytes(values);
    if (coded) dict[key] = unique;
    rows.forEach((row, i) => row.push(coded ? codes[i] : values[i]));
  }
  items.forEach((item, i) => {
    const fields = Object.entries(item).filter(([key]) => !keys.has(key));
    if (fields.length) extras[i] = Object.fromEntries(fields);
  });
  const table = { cols, rows };
  if (Object.keys(defaults).length) table.defaults = defaults;
  if (Object.keys(dict).length) table.dict = dict;
  if (Object.keys(extras).length) table.extras = extras;
  return bytes(table) < bytes(items) ? table : items;
}

function pack(data) {
  const result = {};
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value)) {
      if (!value.length && ['warnings', 'errors', 'qcWarnings', 'issues', 'suggestedOps'].includes(key)) continue;
      result[key] = compactRows(value);
    } else result[key] = value;
  }
  return result;
}

// Compare source clip definitions, not output timestamps: one speed change can shift every later cut.
function fields(before, after, exclude) {
  const set = Object.entries(after).filter(([k, v]) => k !== exclude && JSON.stringify(before[k]) !== JSON.stringify(v));
  const unset = Object.keys(before).filter(k => k !== exclude && !Object.hasOwn(after, k));
  return { ...(set.length && { set: Object.fromEntries(set) }), ...(unset.length && { unset }) };
}

export function timelineDelta(before, after) {
  const delta = [];
  const a = before.clips, b = after.clips;
  if (a.length === b.length) {
    b.forEach((clip, i) => {
      const diff = fields(a[i], clip);
      if (diff.set || diff.unset) delta.push({ clip: i + 1, ...diff });
    });
  } else {
    let start = 0, tail = 0;
    const max = Math.min(a.length, b.length);
    while (start < max && JSON.stringify(a[start]) === JSON.stringify(b[start])) start++;
    while (tail < max - start && JSON.stringify(a.at(-1 - tail)) === JSON.stringify(b.at(-1 - tail))) tail++;
    delta.push({ from: start + 1, remove: a.length - start - tail, insert: b.slice(start, b.length - tail) });
  }
  const settings = fields(before, after, 'clips');
  if (settings.set || settings.unset) delta.push({ settings });
  return delta;
}

export function compactPage(args, page) {
  const max = args.maxBytes ?? DEFAULT_BYTES;
  const { items, ...meta } = page;
  for (let n = items.length; n > 0; n--) {
    const reply = { ...meta, items: compactRows(items.slice(0, n)), more: n < items.length || page.more };
    if (bytes(reply) <= max) return reply;
    if (n === 1) {
      return fitReply({ ...meta, more: false, omitted: true, neededBytes: bytes(reply), reportPath: args.reportPath }, max);
    }
  }
  return page;
}

// Preserve critical status even when a host supplies an exceptionally long local path.
export function fitReply(reply, max = DEFAULT_BYTES) {
  if (bytes(reply) <= max) return reply;
  const result = { truncated: true };
  const keep = ['ok', 'done', 'pending', 'phase', 'reason', 'blockedClip', 'progress', 'verified', 'delivery', 'changed', 'scriptRev', 'needsChoice',
    'rev', 'previousRev', 'clipCount', 'shotCount', 'summary', 'mode', 'score', 'counts', 'section', 'offset',
    'omitted', 'neededBytes', 'reportError', 'handoffError', 'budgetError', 'budget', 'handoffPath', 'reportPath', 'outputPath'];
  for (const key of keep) {
    if (Object.hasOwn(reply, key) && bytes({ ...result, [key]: reply[key] }) <= max) result[key] = reply[key];
  }
  if (result.budget?.action === 'use_handoff' && !result.handoffPath) result.budget.action = 'path_too_long';
  return result;
}

export function compactResult(name, args, data, capture) {
  const max = args.maxBytes ?? DEFAULT_BYTES;
  // Match JSON semantics before grouping optional fields (undefined properties are absent).
  const text = JSON.stringify(data);
  const clean = JSON.parse(text);
  let summary;
  const report = () => summary ??= reportResult(name, { ...args, detail: 'summary' }, data);
  if (capture) capture(report);
  if (detectSecrets(text)) return fitReply(report(), max);
  let view = clean;
  if (name === 'ob_inspect' && !clean.pending) {
    const flagged = clean.items.flatMap((item, offset) =>
      item.verdict !== 'ok' || item.issues?.length || (item.lineMatch != null && item.lineMatch < 1)
        ? [{ offset, ...item }] : []);
    if (flagged.length < clean.items.length) {
      const { reportPath, reportError } = report();
      view = { summary: clean.summary, ...(clean.contactSheet && { contactSheet: clean.contactSheet }),
        ...(clean.lineCheck && { lineCheck: clean.lineCheck }), ...(clean.faceCheck && { faceCheck: clean.faceCheck }), ...(clean.missing && { missing: clean.missing }), ...(clean.picked && { picked: clean.picked }),
        ...(flagged.length && { items: flagged }), reportPath, reportError };
    }
  } else if (name === 'ob_render' && args.ops?.length) {
    const { clips, ...edit } = clean;
    view = edit;
  }
  const packed = pack(view);
  if (bytes(packed) <= max) return packed;
  return fitReply({ ...report(), truncated: true }, max);
}
