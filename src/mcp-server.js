// Stateless MCP JSON-RPC 2.0 server for OB-Nano (8 atomic tools + open Agent Skills MCP Resources).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverBudgetPath, openBudget } from './budget.js';
import { hashKey } from './cache.js';
import { checkCompact, compactPage, compactResult, DEFAULT_BYTES, fitReply } from './compact.js';
import { compileStoryboard } from './compile.js';
import { callBudgetMs, inspectEnv } from './ffmpeg.js';
import { fixClip } from './fix.js';
import { extractFrame } from './frame.js';
import { inspectBatch } from './inspect.js';
import { expandShotInputs } from './takes.js';
import { runRender } from './pipeline.js';
import { prepareHandoff, readHandoff, saveHandoff } from './handoff.js';
import { listSections, readReport, reportResult } from './reports.js';
import { reviewCut } from './cut-review.js';
import { NanoError, need, resolveSafePath, withBaseDir } from './security.js';
import { synthesizeLocal } from './synth.js';
import { TOOLS } from './tool-defs.js';
import { defaultSystemWikiDir, defaultUserWikiDir, listPreferenceSummaries, recordProductionFromTool, readMarkdown, runWiki } from './wiki.js';

export const PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

export { TOOLS };
const DETAILS = ['full', 'summary', 'handoff', 'compact'];

const HANDLERS = {
  ob_env: () => {
    const userWiki = defaultUserWikiDir();
    return inspectEnv({
      wikiDir: userWiki,
      systemWikiDir: defaultSystemWikiDir(),
      userPreferences: listPreferenceSummaries(userWiki)
    });
  },
  ob_wiki: args => {
    // Tool-only clients can read the same immutable resource without installing Skills separately.
    if (typeof args.key !== 'string' || !args.key.startsWith('ob-nano://')) return runWiki(args);
    need(args.action === 'read' && [undefined, 'all', 'system'].includes(args.scope), 'Skill 资源仅支持只读访问');
    const body = skillText(args.key);
    if (body == null) throw new NanoError('NOT_FOUND', '未知 Skill 资源');
    return { action: 'read', key: args.key, readOnly: true, ...readMarkdown(body, args.key, args) };
  },
  ob_compile: args => (args.timelinePath || args.timeline ? reviewCut(args) : compileStoryboard(args)),
  ob_inspect: args => inspectBatch(args, { deadline: Date.now() + callBudgetMs({ knob: 'OB_INSPECT_BUDGET_SEC' }) }),
  ob_frame: args => extractFrame(args),
  ob_fix: args => fixClip(args),
  ob_synth: args => synthesizeLocal(args),
  ob_render: runRender
};

function loadSkillCatalog() {
  const catalogFile = path.join(REPO_ROOT, 'skills', 'catalog.json');
  if (!fs.existsSync(catalogFile)) return [];
  try {
    return JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
  } catch {
    return [];
  }
}

function skillText(uri) {
  const m = /^ob-nano:\/\/skills\/([a-z0-9-]+)$/.exec(uri);
  const entry = m && loadSkillCatalog().find(x => x.dir === m[1]);
  return entry ? fs.readFileSync(path.join(REPO_ROOT, 'skills', entry.dir, 'SKILL.md'), 'utf8') : null;
}

function toolError(err) {
  return {
    error: {
      code: err instanceof NanoError ? err.code : 'INTERNAL_ERROR',
      message: String(err?.message || err),
      ...(err?.details ? { details: err.details } : {})
    }
  };
}

function inferAnchorBaseDir(args) {
  if (!args || typeof args !== 'object') return null;
  const dirCandidate = typeof args.projectDir === 'string' && path.isAbsolute(args.projectDir) ? args.projectDir : null;
  if (dirCandidate) {
    try {
      if (fs.statSync(dirCandidate).isDirectory()) return path.resolve(dirCandidate);
    } catch {}
  }
  const fileCandidates = [args.timelinePath, args.shotsPath, args.deckPath, args.htmlPath];
  if (Array.isArray(args.inputs)) {
    for (const item of args.inputs) {
      if (item && typeof item.shotsPath === 'string') fileCandidates.push(item.shotsPath);
    }
  }
  if (typeof args.budgetPath === 'string') fileCandidates.push(args.budgetPath);
  for (const p of fileCandidates) {
    if (typeof p !== 'string' || !path.isAbsolute(p)) continue;
    const parent = path.dirname(path.resolve(p));
    try {
      if (fs.statSync(parent).isDirectory()) return parent;
    } catch {}
  }
  return null;
}

export async function callTool(name, args = {}) {
  if (!Object.hasOwn(HANDLERS, name)) {
    throw new NanoError('NOT_FOUND', `未知工具：${name}`, { tool: name });
  }
  args ??= {};
  if (args.projectDir != null && !['ob_wiki','ob_env'].includes(name)) {
    const dir = resolveSafePath(args.projectDir, { mustExist: true });
    need(fs.statSync(dir).isDirectory(), 'projectDir 必须为已有目录');
    return withBaseDir(dir, () => callToolInScope(name, { ...args, projectDir: dir }));
  }
  const anchorDir = inferAnchorBaseDir(args);
  return withBaseDir(anchorDir, () => callToolInScope(name, args));
}

async function callToolInScope(name, args) {
  if (['ob_compile', 'ob_inspect', 'ob_render', 'ob_frame'].includes(name)) checkCompact(args);
  const request = args;
  if (name === 'ob_inspect') args = expandShotInputs(args);
  const hasExplicitBudget = args.budgetPath !== undefined;
  const envBudget = !hasExplicitBudget ? process.env.OB_BUDGET_PATH : undefined;
  const autoBudget = !hasExplicitBudget && !envBudget
    ? (discoverBudgetPath(args) || discoverBudgetPath(request))
    : null;
  const file = hasExplicitBudget ? args.budgetPath : (envBudget || autoBudget || undefined);
  const budgetSource = hasExplicitBudget ? 'arg' : (envBudget ? 'env' : (autoBudget ? 'auto' : null));
  if (file === undefined) return execute(name, args);
  const query = name === 'ob_compile' && hasExplicitBudget && Object.keys(args).length === 1;
  let budget;
  try {
    budget = openBudget(file, Object.keys(HANDLERS), query);
  } catch (err) {
    if (budgetSource === 'auto') {
      const reply = await execute(name, args);
      return { ...reply, budgetError: 'INVALID_AUTO_BUDGET' };
    }
    throw err;
  }
  if (query) return budget;
  const requestBytes = Buffer.byteLength(JSON.stringify(request));
  const { budgetPath: _file, ...input } = args;
  const production = ['ob_compile', 'ob_inspect', 'ob_render'].includes(name) &&
    input.reportPath === undefined && input.handoffPath === undefined;
  const backed = production && (name === 'ob_inspect' || input.timelinePath || input.shotsPath);
  // Preserve legacy full replies for environment-only metering; auto-discovered .ob-budget.json defaults to summary.
  if (backed && input.detail === undefined && (budgetSource === 'arg' || budgetSource === 'auto')) input.detail = 'summary';
  const callHash = hashKey([name, input], 16);
  let reply;
  try {
    let candidate;
    if (backed && ['summary', 'compact'].includes(input.detail)) {
      try { candidate = prepareHandoff(name, input); }
      catch { /* Inline or incomplete sources can still use the ordinary summary. */ }
    }
    let getSummary;
    reply = await execute(name, input, fn => { getSummary = fn; });
    const reasons = budget.check(requestBytes, reply);
    const failedHits = reply.ok === false ? budget.failedCount(callHash) + 1 : 0;
    const loopGuard = failedHits >= 2
      ? { repeatedFailures: failedHits, action: 'change_strategy', hint: '相同调用已连续失败，请改参数、降级方案或人工复核，勿原样重试' }
      : null;
    if (reasons.length || loopGuard) {
      if (reasons.length && candidate) {
        reply = saveHandoff(candidate, getSummary ? getSummary() : reply);
        if (reply.handoffPath) recordProductionFromTool(name, input, reply, reply);
      }
      const budgetHint = {
        reasons,
        calls: budget.calls + 1,
        failed: budget.failed + (reply.ok === false ? 1 : 0),
        action: reasons.length ? (reply.handoffPath ? 'use_handoff' : 'handoff_at_boundary') : 'change_strategy',
        ...(loopGuard ? { loopGuard } : {}),
        ...(budgetSource === 'auto' ? { budgetPath: file } : {})
      };
      reply = { ...reply, budget: budgetHint };
      if (input.detail === 'compact') {
        if (!candidate && getSummary && Buffer.byteLength(JSON.stringify(reply)) > (input.maxBytes ?? DEFAULT_BYTES)) {
          reply = { ...getSummary(), truncated: true, budget: budgetHint };
        }
        reply = fitReply(reply, input.maxBytes);
      }
    }
  } catch (err) {
    const failedHits = budget.failedCount(callHash) + 1;
    budget.record(name, requestBytes, toolError(err), true, callHash);
    if (failedHits >= 2 && err instanceof NanoError) {
      err.details = {
        ...(err.details || {}),
        loopGuard: { repeatedFailures: failedHits, action: 'change_strategy', hint: '相同调用已连续失败，请改参数、降级方案或人工复核，勿原样重试' }
      };
    }
    throw err;
  }
  const budgetError = budget.record(name, requestBytes, reply, reply.ok === false, callHash);
  if (budgetError) {
    const warning = { ...reply, budgetError };
    return input.detail === 'compact' ? fitReply(warning, input.maxBytes) : warning;
  }
  return reply;
}

// Above this size a file-backed reply without detail becomes a summary with a report. 0 turns it off.
// A long storyboard fills the context with prompts that are needed a few at a time; other tools only do it on request.
function autoSummaryBytes(name) {
  const text = String(process.env.OB_AUTO_SUMMARY_BYTES ?? '').trim();
  const bytes = Number(text);
  if (text && Number.isSafeInteger(bytes) && bytes >= 0) return bytes;
  return name === 'ob_compile' ? 16384 : 0;
}

async function execute(name, args, capture) {
  const fn = HANDLERS[name];
  if (args.handoffPath !== undefined) {
    need(name === 'ob_compile' && Object.keys(args).length === 1, '仅用 ob_compile({handoffPath}) 只读交接');
    return readHandoff(args.handoffPath);
  }
  if (name === 'ob_compile' && args.reportPath !== undefined) {
    need(args.detail !== 'handoff', '报告分页不能单独创建交接');
    const page = readReport(args);
    return args.detail === 'compact' ? compactPage(args, page) : page;
  }
  if (name === 'ob_frame' && args.detail === 'compact') return compactResult(name, args, await fn(args), capture);
  if (!['ob_compile', 'ob_inspect', 'ob_render'].includes(name)) return fn(args);
  need(args.detail === undefined || DETAILS.includes(args.detail), 'detail 须为 full、summary、handoff 或 compact');
  const snapshot = args.detail === 'handoff' ? prepareHandoff(name, args) : null;
  if (snapshot) args = { ...args, detail: 'summary' };
  if (['summary', 'compact'].includes(args.detail) && name === 'ob_render' && args.ops !== undefined) {
    need(args.timelinePath, '摘要编辑须提供 timelinePath，内联编辑请使用 full');
  }
  const result = await fn(args);
  if (args.detail === 'compact') {
    const compacted = compactResult(name, args, result, capture);
    recordProductionFromTool(name, args, result, compacted);
    return compacted;
  }
  let reply = reportResult(name, args, result);
  if (args.detail === undefined && !reply.pending) {
    const cap = autoSummaryBytes(name);
    const size = Buffer.byteLength(JSON.stringify(reply));
    const backed = name === 'ob_inspect' || Boolean(args.timelinePath || args.shotsPath);
    if (backed && cap && size > cap) {
      const short = reportResult(name, { ...args, detail: 'summary' }, result);
      // Without a saved report the rows would be lost, so the full reply stays.
      if (short.reportPath) {
        reply = { ...short, next: `Only counts: the full reply is ${size} bytes. Read the rows you need with ob_compile({reportPath, section, offset, limit (max 24)}), ` +
          `errors and warnings first. Sections: ${listSections(result)}. detail:"full" returns everything.` };
      }
    }
  }
  const finalReply = snapshot ? saveHandoff(snapshot, reply) : reply;
  recordProductionFromTool(name, args, result, finalReply);
  return finalReply;
}

export async function handleRpcMessage(msg) {
  if (!msg || typeof msg !== 'object') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
  }
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
  const method = msg.method;
  const params = msg.params || {};

  // Notifications have no id and expect no reply.
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null;
  }

  if (method === 'initialize') {
    const reqVer = params.protocolVersion;
    const protocolVersion = SUPPORTED_VERSIONS.has(reqVer) ? reqVer : PROTOCOL_VERSION;
    return {
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false }
        },
        serverInfo: { name: 'ob-nano', version: PKG.version },
        instructions: 'OB-Nano is a stateless, zero-database MCP video engine + lightweight local grep/LLM wiki memory. Prefer detail=summary for ob_compile, ob_inspect and ob_render. For needed rows use compact (cols/rows, defaults, zero-based dict and extras) or page the report. At stage boundaries use detail=handoff with a short brief. In a fresh session call ob_compile({handoffPath}) first. Optional budgetPath tracks calls. On budget.action=use_handoff pass handoffPath to a fresh session. Never replay edits. See ob-nano://skills/ob-nano.'
      }
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id: msg.id, result: {} };
  }

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } };
  }

  if (method === 'resources/list') {
    const catalog = loadSkillCatalog();
    return {
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        resources: catalog.map(item => ({
          uri: `ob-nano://skills/${item.dir}`,
          name: item.name,
          description: item.description,
          mimeType: 'text/markdown'
        }))
      }
    };
  }

  if (method === 'resources/read') {
    const uri = String(params.uri || '');
    const text = skillText(uri);
    if (text == null) {
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `Unknown resource: ${uri}` } };
    }
    return {
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        contents: [{ uri, mimeType: 'text/markdown', text }]
      }
    };
  }

  if (method === 'tools/call') {
    const name = params.name;
    const args = params.arguments || {};
    try {
      const data = await callTool(name, args);
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(data) }],
          structuredContent: data
        }
      };
    } catch (err) {
      const errorObj = toolError(err);
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify(errorObj) }],
          structuredContent: errorObj
        }
      };
    }
  }

  if (!hasId) return null;
  return {
    jsonrpc: '2.0',
    id: msg.id,
    error: { code: -32601, message: `Method not found: ${method}` }
  };
}
