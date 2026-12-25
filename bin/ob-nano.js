#!/usr/bin/env node
// Universal cross-agent-platform entrypoint for OpenBacklot Nano (OB-Nano).
// Modes:
//   ob-nano [mcp]                     Start stateless JSON-RPC 2.0 MCP server on stdio
//   ob-nano env                       Print local FFmpeg / hardware encoder / wiki diagnostics
//   ob-nano host config <client>      Print MCP config snippet (claude-code|codex|cursor|antigravity|claude-desktop|opencode|generic)
//   ob-nano host setup <client>       Safely merge MCP config (creates backup first)
//   ob-nano host doctor               Run cross-platform runtime & schema health check
//   ob-nano wiki <action> [flags]     Direct CLI access to local grep + LLM wiki memory
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCancellable, stopOnSignals } from '../src/cancel.js';
import { inspectEnv } from '../src/ffmpeg.js';
import { buildHostConfig, parseRoots, runHostDoctor, setupHostConfig } from '../src/host-cli.js';
import { NanoError, need, readJsonFile, resolveSafePath, stripBom } from '../src/security.js';
import { callTool, handleRpcMessage } from '../src/mcp-server.js';
import { attachStdioTransport } from '../src/stdio.js';
import { TOOLS } from '../src/tool-defs.js';
import { defaultSystemWikiDir, defaultUserWikiDir, runWiki } from '../src/wiki.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

function parseFlags(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        flags[a.slice(2)] = argv[++i];
      } else {
        flags[a.slice(2)] = true;
      }
    } else {
      pos.push(a);
    }
  }
  return { pos, flags };
}

// `call <tool> -`: arguments from a pipe or here-document, so no temporary file is needed.
async function readJsonStdin() {
  need(!process.stdin.isTTY, '「-」表示从标准输入读取 JSON，请用管道或重定向传入');
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  try {
    return JSON.parse(stripBom(Buffer.concat(chunks).toString('utf8')));
  } catch (err) {
    throw new NanoError('INVALID', `标准输入不是合法 JSON：${err.message}`);
  }
}

function usage() {
  console.log(`ob-nano v${PKG.version} — Stateless MCP Video Engine + Local Grep/LLM Wiki

Usage:
  ob-nano [mcp]                                  Run stateless MCP stdio server
  ob-nano help [tool]                            List the tools, or explain one tool and its parameters
  ob-nano call <tool> <args.json|-> [--finish]    Run one tool; - reads the JSON from stdin (finish: foreground render without segment yields)
  ob-nano budget <budget.json>                   Read run counters and host-supplied usage
  ob-nano resume <handoff.json>                   Read a stage handoff and check freshness without executing it
  ob-nano env                                    Check FFmpeg, hardware encoder, optional tools
  ob-nano host config <client>                   Print MCP client config
  ob-nano host setup <client> [--file <path>] [--roots <dirs>]
                                                 Merge MCP config safely with backup; --roots limits file access to these folders
  ob-nano host doctor                            Verify runtime, tools, wiki & schema budget
  ob-nano wiki <index|search|read|write|forget|lint|productions> [--category ...] [--slug ...] [--query ...] [--scan <dir>] [--title ...] [--body ...] [--tags a,b] [--project <dir>] [--regex]
  ob-nano --version                              Print version`);
}

// What an MCP client learns from tools/list, for agents that only have the command line.
function describeTool(name) {
  const tool = TOOLS.find(t => t.name === name);
  need(tool, `未知工具：${name}（可用：${TOOLS.map(t => t.name).join(', ')}）`);
  const { properties, required = [] } = tool.inputSchema;
  const lines = Object.entries(properties).map(([key, p]) => {
    const type = p.enum ? p.enum.join(' | ') : p.type === 'array' && p.items?.type ? `${p.items.type}[]` : p.type || 'any';
    return `  ${key}${required.includes(key) ? ' (required)' : ''}: ${type}${p.description ? ` — ${p.description}` : ''}`;
  });
  return `${tool.name} — ${tool.title}\n${tool.description}\n\nJSON arguments:\n${lines.join('\n')}`;
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];

  if (!cmd || cmd === 'mcp') {
    attachStdioTransport({ input: process.stdin, output: process.stdout, onMessage: handleRpcMessage });
    return;
  }

  if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
    console.log(PKG.version);
    return;
  }

  if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
    if (argv[1]) console.log(describeTool(argv[1]));
    else {
      usage();
      console.log(`\nTools:\n${TOOLS.map(t => `  ${t.name.padEnd(11)} ${t.title}`).join('\n')}`);
    }
    return;
  }

  if (cmd === 'budget') {
    need(argv.length === 2, '用法：budget <budget.json>');
    console.log(JSON.stringify(await callTool('ob_compile', { budgetPath: argv[1] })));
    return;
  }

  if (cmd === 'resume') {
    need(argv.length === 2, '用法：resume <handoff.json>');
    const data = await callTool('ob_compile', { handoffPath: argv[1] });
    console.log(JSON.stringify(data));
    if (data.stale) process.exitCode = 2;
    return;
  }

  if (cmd === 'call') {
    const [, tool, file, flag] = argv;
    const finish = flag === '--finish';
    if (file === '--help' || file === '-h') {
      console.log(describeTool(tool));
      return;
    }
    need(file && argv.length <= 4 && (flag === undefined || (finish && tool === 'ob_render')), '用法：call <tool> <args.json|-> [--finish]（- 表示从标准输入读取）');
    const args = file === '-' ? await readJsonStdin() : readJsonFile(resolveSafePath(file, { mustExist: true }));
    need(args && typeof args === 'object' && !Array.isArray(args), '工具参数须为 JSON 对象');
    if (finish) args.finish = true;
    const controller = new AbortController();
    const running = runCancellable(controller.signal, () => callTool(tool, args));
    stopOnSignals(() => {
      controller.abort();
      return running.catch(() => {});
    });
    const data = await running;
    console.log(JSON.stringify(data));
    if (data.ok === false) process.exitCode = 1;
    return;
  }

  if (cmd === 'env') {
    const info = await inspectEnv({ wikiDir: defaultUserWikiDir(), systemWikiDir: defaultSystemWikiDir() });
    console.log(JSON.stringify(info, null, 2));
    if (!info.ready) process.exitCode = 1;
    return;
  }

  if (cmd === 'host') {
    const sub = argv[1];
    const { pos, flags } = parseFlags(argv.slice(2));
    if (sub === 'config') {
      const cfg = buildHostConfig(pos[0] || 'generic', { wikiDir: flags['wiki-dir'] || null, roots: parseRoots(flags.roots) });
      process.stdout.write(cfg.content);
      return;
    }
    if (sub === 'setup') {
      const res = setupHostConfig(pos[0], { targetPath: flags.file || null, wikiDir: flags['wiki-dir'] || null, roots: parseRoots(flags.roots) });
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    if (sub === 'doctor') {
      const res = await runHostDoctor();
      console.log(JSON.stringify(res, null, 2));
      if (!res.ok) process.exitCode = 1;
      return;
    }
    usage();
    process.exitCode = 1;
    return;
  }

  if (cmd === 'wiki') {
    const action = argv[1] || 'index';
    const { pos, flags } = parseFlags(argv.slice(2));
    const tags = typeof flags.tags === 'string' ? flags.tags.split(',').map(s => s.trim()).filter(Boolean) : undefined;
    const scanDirs = typeof flags.scan === 'string'
      ? flags.scan.split(path.delimiter).map(s => s.trim()).filter(Boolean)
      : undefined;
    const res = runWiki({
      action,
      category: flags.category,
      slug: flags.slug,
      key: flags.key || (action === 'read' ? pos[0] : undefined),
      query: flags.query || ((action === 'search' || action === 'productions') ? pos.join(' ') : undefined),
      regex: Boolean(flags.regex),
      tags,
      scope: flags.scope,
      projectDir: flags.project || flags['project-dir'],
      scanDirs,
      includeWorkspace: Boolean(flags['include-workspace']),
      section: flags.section,
      title: flags.title,
      summary: flags.summary,
      body: flags.body,
      mode: flags.mode,
      maxResults: flags['max-results'] ? Number(flags['max-results']) : undefined,
      maxChars: flags['max-chars'] ? Number(flags['max-chars']) : undefined
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  usage();
  process.exitCode = 1;
}

main().catch(err => {
  process.stderr.write(`[ob-nano] ${err?.code ? `${err.code}: ` : ''}${err?.message || err}\n`);
  process.exitCode = 1;
});
