// Stateless MCP JSON-RPC 2.0 server for OB-Nano (8 atomic tools + open Agent Skills MCP Resources).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileStoryboard } from './compile.js';
import { inspectEnv } from './ffmpeg.js';
import { fixClip } from './fix.js';
import { extractFrame } from './frame.js';
import { inspectBatch } from './inspect.js';
import { renderTimeline } from './render.js';
import { reviewCut } from './cut-review.js';
import { NanoError } from './security.js';
import { synthesizeLocal } from './synth.js';
import { WIKI_CATEGORIES, defaultSystemWikiDir, defaultUserWikiDir, runWiki } from './wiki.js';

export const PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

export const TOOLS = Object.freeze([
  {
    name: 'ob_env',
    description: 'Probe local FFmpeg/ffprobe, hardware encoder, wikiDir, and optional whisper/chrome/TTS capabilities.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'ob_wiki',
    description: 'Lightweight local grep + LLM wiki memory: read-only packaged system-wiki + writable user (~/.ob-nano/wiki) & project (.ob-wiki) layers. Plain Markdown, blocks secrets.',
    inputSchema: {
      type: 'object',
      properties: {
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
    description: 'Pure-function storyboard lint, multi-model prompt compiler (seedance/kling/veo/vidu/hailuo), cost tiering, DAG wave scheduler. timelinePath/timeline instead: cut review (score; cuts in words/sentences, pauses, fillers, stutters, retakes, flash frames, repeats; uses cached ob_inspect transcripts) + script + suggestedOps for ob_render.',
    inputSchema: {
      type: 'object',
      properties: {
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
    description: 'Batch L1 deterministic video/image/audio QC (decode/black/flicker/freeze/LUFS) -> ok/auto_trim/hard_fail + 1-image contact sheet. Optional whisper.cpp transcript with sentence timestamps (words in transcriptPath, cached).',
    inputSchema: {
      type: 'object',
      properties: {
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
    description: 'Extract: tail frame, timed/cropped frames, 24kHz voice, grid slice, A/B pair, cut seam. Analyze: scenes (shot cuts), similar (src@times[0] in compareSrc file/dir), sync (compareSrc audio offset).',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { enum: ['tail', 'times', 'extract_audio', 'slice_grid', 'pair', 'seam', 'scenes', 'similar', 'sync'] },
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
    description: 'Zero-cost local FFmpeg micro-surgery (speech-safe autoTrim, trim, cuts, cross-take splice with audioMaster, speed, zoomEnd, colorRef). Never overwrites src.',
    inputSchema: {
      type: 'object',
      properties: {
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
    description: 'Zero-API local synthesis: 2.5D motion clip, Chrome HTML card, animatic, offline TTS, procedural score, or SFX.',
    inputSchema: {
      type: 'object',
      properties: {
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
    description: 'Render timeline.json in cached, resumable segments (done:false = call again with same args). preview=true: fast 540p. Transitions, fit, motion, speed ramps, texts, grade/LUT, J/L-cut, -16 LUFS + ducking, SRT/ASS, NLE export (fields: skill ob-nano-timeline). ops (no render): [] reads clips+rev; edits by output seconds / clip n (1-based): cut{start,end} split{at} move{clip,to} set{clip,...fields|start,end} set_all slip{clip,delta} retime{factor} copy remove insert{clip,to} settings undo redo. expect=rev guards concurrent edits.',
    inputSchema: {
      type: 'object',
      properties: {
        timelinePath: { type: 'string' },
        timeline: { type: 'object' },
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
  ob_render: args => renderTimeline(args)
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

export async function callTool(name, args = {}) {
  const fn = HANDLERS[name];
  if (!fn) {
    throw new NanoError('NOT_FOUND', `未知工具：${name}`, { tool: name });
  }
  return await fn(args || {});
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
        instructions: 'OB-Nano is a stateless, zero-database MCP video engine + lightweight local grep/LLM wiki memory. Call ob_wiki(action="index") to recall preferences/configs/production logs, then use ob_compile -> ob_inspect -> ob_frame/ob_fix/ob_synth -> ob_render.'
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
      const errorObj = {
        error: {
          code: err instanceof NanoError ? err.code : 'INTERNAL_ERROR',
          message: String(err?.message || err),
          ...(err?.details ? { details: err.details } : {})
        }
      };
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
