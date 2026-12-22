// Stateless MCP JSON-RPC 2.0 server for OB-Nano (8 atomic tools + open Agent Skills MCP Resources).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBudget } from './budget.js';
import { checkCompact, compactPage, compactResult, DEFAULT_BYTES, fitReply } from './compact.js';
import { compileStoryboard } from './compile.js';
import { inspectEnv } from './ffmpeg.js';
import { fixClip } from './fix.js';
import { extractFrame } from './frame.js';
import { inspectBatch } from './inspect.js';
import { expandShotInputs } from './takes.js';
import { runRender } from './pipeline.js';
import { prepareHandoff, readHandoff, saveHandoff } from './handoff.js';
import { readReport, reportResult } from './reports.js';
import { reviewCut } from './cut-review.js';
import { NanoError, need } from './security.js';
import { synthesizeLocal } from './synth.js';
import { WIKI_CATEGORIES, defaultSystemWikiDir, defaultUserWikiDir, runWiki } from './wiki.js';

export const PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

const budgetPath = { type: 'string' };
const detail = { enum: ['full', 'summary', 'handoff', 'compact'] };
const maxBytes = { type: 'integer' };

export const TOOLS = Object.freeze([
  {
    name: 'ob_env',
    description: 'Check FFmpeg, hardware, wiki and optional tools.',
    inputSchema: { type: 'object', properties: { budgetPath } }
  },
  {
    name: 'ob_wiki',
    description: 'Markdown memory. System read-only. No secrets.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        action: { enum: ['index', 'search', 'read', 'write', 'forget', 'lint'] },
        category: { enum: [...WIKI_CATEGORIES] },
        slug: { type: 'string' },
        key: { type: 'string' },
        query: { type: 'string' },
        regex: { type: 'boolean' },
        tags: { type: 'array', items: { type: 'string' } },
        scope: { enum: ['all', 'user', 'global', 'project', 'system'] },
        projectDir: { type: 'string' },
        includeWorkspace: { type: 'boolean' },
        section: { type: 'string' },
        title: { type: 'string' },
        summary: { type: 'string' },
        body: { type: 'string' },
        mode: { enum: ['replace', 'append'] },
        maxResults: { type: 'integer' },
        maxChars: { type: 'integer' }
      },
      required: ['action']
    }
  },
  {
    name: 'ob_compile',
    description: 'Compile shots or review timeline. compact packs rows. summary saves report, handoff adds brief. Read handoffPath or budgetPath alone. Page reportPath by section/id/offset/limit.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        detail, maxBytes,
        brief: { type: 'string', maxLength: 480 },
        reportPath: { type: 'string' },
        handoffPath: { type: 'string' },
        section: { type: 'string' },
        id: { type: 'string' },
        offset: { type: 'integer' },
        limit: { type: 'integer' },
        shots: { type: 'array' },
        shotsPath: { type: 'string' },
        timelinePath: { type: 'string' },
        timeline: { type: 'object' },
        cast: { type: 'object' },
        castPath: { type: 'string' },
        scenes: { type: 'object' },
        scenesPath: { type: 'string' },
        targetModel: { enum: ['seedance', 'kling', 'veo', 'hailuo', 'vidu', 'generic'] },
        aspect: { enum: ['9:16', '16:9', '21:9', '1:1', '4:5', '3:4'] },
        style: { type: 'string' }
      }
    }
  },
  {
    name: 'ob_inspect',
    description: 'Batch QC, contact sheet, cached Whisper transcript. summary flags offsets.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        detail, maxBytes,
        brief: { type: 'string', maxLength: 480 },
        inputs: { type: 'array' },
        path: { type: 'string' },
        id: { type: 'string' },
        contactSheetOut: { type: 'string' },
        framesPerClip: { type: 'integer' },
        tileWidth: { type: 'integer' },
        transcribe: { enum: ['auto', 'true', 'false'] }
      }
    }
  },
  {
    name: 'ob_frame',
    description: 'Frames, audio, grids, seams, scenes. similar finds src@times[0] in compareSrc. sync: audio offset. beats: BPM/bars.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        detail: { enum: ['full', 'compact'] }, maxBytes,
        mode: { enum: ['tail', 'times', 'extract_audio', 'slice_grid', 'pair', 'seam', 'scenes', 'similar', 'sync', 'beats'] },
        src: { type: 'string' },
        out: { type: 'string' },
        outPaths: { type: 'array', items: { type: 'string' } },
        times: { type: 'array', items: { type: 'number' } },
        crop: { type: 'array', items: { type: 'number' } },
        range: { type: 'array', items: { type: 'number' } },
        grid: { type: 'object' },
        compareSrc: { type: 'string' },
        window: { type: 'array', items: { type: 'number' } },
        width: { type: 'integer' }
      },
      required: ['mode', 'src']
    }
  },
  {
    name: 'ob_fix',
    description: 'Repair a copy: autoTrim, cuts, splice, speed, zoom, color match.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        src: { type: 'string' },
        out: { type: 'string' },
        autoTrim: { type: 'boolean' },
        trim: { type: 'array', items: { type: 'number' } },
        cuts: { type: 'array' },
        splice: { type: 'array' },
        speed: { type: 'number' },
        zoomEnd: { type: 'number' },
        colorRef: { type: 'string' },
        hwAccel: { enum: ['auto', 'none', 'cpu'] }
      },
      required: ['out']
    }
  },
  {
    name: 'ob_synth',
    description: 'Local animation, HTML, TTS, score, SFX.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        mode: { enum: ['25d', 'html', 'animatic', 'tts', 'score', 'sfx'] },
        out: { type: 'string' },
        image: { type: 'string' },
        audio: { type: 'string' },
        motion: { enum: ['auto', 'zoom_in', 'zoom_out', 'pan_left', 'pan_right', 'breathe'] },
        duration: { type: 'number' },
        aspect: { enum: ['9:16', '16:9', '21:9', '1:1', '4:5'] },
        resolution: { enum: ['720p', '1080p'] },
        html: { type: 'string' },
        htmlPath: { type: 'string' },
        transparent: { type: 'boolean' },
        slides: { type: 'array' },
        text: { type: 'string' },
        voice: { type: 'string' },
        style: { enum: ['suspense', 'guofeng', 'cinematic', 'lofi', 'piano'] },
        bpm: { type: 'number' },
        sfxKind: { enum: ['heartbeat', 'whoosh', 'impact', 'chime', 'rain'] }
      },
      required: ['mode', 'out']
    }
  },
  {
    name: 'ob_render',
    description: 'Render + verify. 540p preview. Retry pending only. finish skips yields. pipeline: inspect,safe_fix,reinspect,render,verify. ops edits (compact: delta, [] reads rev, expect guards): cut split move set set_all slip retime copy remove insert settings beats from_shots undo redo. See ob-nano-timeline.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        timelinePath: { type: 'string' },
        timeline: { type: 'object' },
        detail, maxBytes,
        brief: { type: 'string', maxLength: 480 },
        pipeline: { type: 'array', items: { type: 'string' } },
        finish: { type: 'boolean' },
        dryRun: { type: 'boolean' },
        preview: { type: 'boolean' },
        ops: { type: 'array', items: { type: 'object' } },
        expect: { type: 'string' }
      }
    }
  }
]);

const HANDLERS = {
  ob_env: () => inspectEnv({ wikiDir: defaultUserWikiDir(), systemWikiDir: defaultSystemWikiDir() }),
  ob_wiki: args => runWiki(args),
  ob_compile: args => (args.timelinePath || args.timeline ? reviewCut(args) : compileStoryboard(args)),
  ob_inspect: args => inspectBatch(args),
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

function toolError(err) {
  return {
    error: {
      code: err instanceof NanoError ? err.code : 'INTERNAL_ERROR',
      message: String(err?.message || err),
      ...(err?.details ? { details: err.details } : {})
    }
  };
}

export async function callTool(name, args = {}) {
  if (!Object.hasOwn(HANDLERS, name)) {
    throw new NanoError('NOT_FOUND', `未知工具：${name}`, { tool: name });
  }
  args ??= {};
  if (['ob_compile', 'ob_inspect', 'ob_render', 'ob_frame'].includes(name)) checkCompact(args);
  const request = args;
  if (name === 'ob_inspect') args = expandShotInputs(args);
  const file = args.budgetPath === undefined ? process.env.OB_BUDGET_PATH : args.budgetPath;
  if (file === undefined) return execute(name, args);
  const query = name === 'ob_compile' && args.budgetPath !== undefined && Object.keys(args).length === 1;
  const budget = openBudget(file, Object.keys(HANDLERS), query);
  if (query) return budget;
  const requestBytes = Buffer.byteLength(JSON.stringify(request));
  const { budgetPath: _file, ...input } = args;
  const production = ['ob_compile', 'ob_inspect', 'ob_render'].includes(name) &&
    input.reportPath === undefined && input.handoffPath === undefined;
  const backed = production && (name === 'ob_inspect' || input.timelinePath || input.shotsPath);
  // Preserve legacy full replies for environment-only metering.
  if (backed && input.detail === undefined && args.budgetPath !== undefined) input.detail = 'summary';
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
    if (reasons.length) {
      if (candidate) reply = saveHandoff(candidate, getSummary ? getSummary() : reply);
      const budgetHint = { reasons, action: reply.handoffPath ? 'use_handoff' : 'handoff_at_boundary' };
      reply = { ...reply, budget: budgetHint };
      if (input.detail === 'compact') {
        if (!candidate && getSummary && Buffer.byteLength(JSON.stringify(reply)) > (input.maxBytes ?? DEFAULT_BYTES)) {
          reply = { ...getSummary(), truncated: true, budget: budgetHint };
        }
        reply = fitReply(reply, input.maxBytes);
      }
    }
  } catch (err) {
    budget.record(name, requestBytes, toolError(err), true);
    throw err;
  }
  const budgetError = budget.record(name, requestBytes, reply, reply.ok === false);
  if (budgetError) {
    const warning = { ...reply, budgetError };
    return input.detail === 'compact' ? fitReply(warning, input.maxBytes) : warning;
  }
  return reply;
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
  need(args.detail === undefined || detail.enum.includes(args.detail), 'detail 须为 full、summary、handoff 或 compact');
  const snapshot = args.detail === 'handoff' ? prepareHandoff(name, args) : null;
  if (snapshot) args = { ...args, detail: 'summary' };
  if (['summary', 'compact'].includes(args.detail) && name === 'ob_render' && args.ops !== undefined) {
    need(args.timelinePath, '摘要编辑须提供 timelinePath，内联编辑请使用 full');
  }
  const result = await fn(args);
  if (args.detail === 'compact') return compactResult(name, args, result, capture);
  const reply = reportResult(name, args, result);
  return snapshot ? saveHandoff(snapshot, reply) : reply;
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
    const m = /^ob-nano:\/\/skills\/([a-z0-9-]+)$/.exec(uri);
    const catalog = loadSkillCatalog();
    const entry = m ? catalog.find(x => x.dir === m[1]) : null;
    if (!entry) {
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `Unknown resource: ${uri}` } };
    }
    const file = path.join(REPO_ROOT, 'skills', entry.dir, 'SKILL.md');
    const text = fs.readFileSync(file, 'utf8');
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
