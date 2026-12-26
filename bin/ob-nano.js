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
  ob-nano schema [tool]                          Print MCP JSON schema for all tools or one tool
  ob-nano skills <list|read> [name] [--json]     List open Agent Skills or read one SKILL.md
  ob-nano call <tool> <args.json|-> [--finish] [--json]
                                                 Run one tool; - reads JSON from stdin (--json formats errors as JSON)
  ob-nano budget <budget.json>                   Read run counters and host-supplied usage
  ob-nano resume <handoff.json>                  Read a stage handoff and check freshness without executing it
  ob-nano env                                    Check FFmpeg, hardware encoder, optional tools
  ob-nano host config <client>                   Print MCP client config
  ob-nano host setup <client> [--file <path>] [--roots <dirs>]
                                                 Merge MCP config safely with backup; --roots limits file access to these folders
  ob-nano host doctor                            Verify runtime, tools, wiki & schema budget
  ob-nano wiki <index|search|read|write|forget|lint|productions> [--category ...] [--slug ...] [--query ...] [--scan <dir>] [--title ...] [--body ...] [--tags a,b] [--project <dir>] [--regex]
  ob-nano --version                              Print version`);
}

function loadSkillsCatalog() {
  const file = path.join(REPO_ROOT, 'skills', 'catalog.json');
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function readSkillEntry(name) {
  const key = String(name || '').trim();
  need(key, '用法：skills read <name>');
  const catalog = loadSkillsCatalog();
  const stripped = key.replace(/^ob-nano:\/\/skills\//, '');
  const entry = catalog.find(item => item.dir === stripped || item.name === stripped);
  if (!entry) {
    throw new NanoError('NOT_FOUND', `未找到 Skill：${key}（可用：${catalog.map(i => i.dir).join(', ')}）`, { skill: key });
  }
  const skillsRoot = path.resolve(REPO_ROOT, 'skills');
  const skillFile = path.resolve(skillsRoot, entry.dir, 'SKILL.md');
  const rel = path.relative(skillsRoot, skillFile);
  if (rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(skillFile)) {
    throw new NanoError('NOT_FOUND', `Skill 文件不存在：${entry.dir}`, { skill: entry.dir });
  }
  return {
    uri: `ob-nano://skills/${entry.dir}`,
    name: entry.name,
    dir: entry.dir,
    description: entry.description,
    text: fs.readFileSync(skillFile, 'utf8')
  };
}

function wantsJsonError(argv) {
  return argv.includes('--json') || String(process.env.OB_CLI_JSON_ERRORS || '').trim() === '1';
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
    const target = argv.slice(1).find(a => a !== '--json');
    if (target) console.log(describeTool(target));
    else {
      usage();
      console.log(`\nTools:\n${TOOLS.map(t => `  ${t.name.padEnd(11)} ${t.title}`).join('\n')}`);
    }
    return;
  }

  if (cmd === 'schema') {
    const args = argv.slice(1).filter(a => a !== '--json');
    need(args.length <= 1, '用法：schema [tool]');
    if (!args.length) {
      console.log(JSON.stringify(TOOLS, null, 2));
      return;
    }
    const tool = TOOLS.find(t => t.name === args[0]);
    if (!tool) {
      throw new NanoError('NOT_FOUND', `未知工具：${args[0]}（可用：${TOOLS.map(t => t.name).join(', ')}）`, { tool: args[0] });
    }
    console.log(JSON.stringify(tool, null, 2));
    return;
  }

  if (cmd === 'skills') {
    const jsonOut = argv.includes('--json');
    const args = argv.slice(1).filter(a => a !== '--json');
    const sub = args[0] || 'list';
    if (sub === 'list') {
      need(args.length <= 1, '用法：skills list');
      const catalog = loadSkillsCatalog().map(item => ({
        name: item.name,
        dir: item.dir,
        uri: `ob-nano://skills/${item.dir}`,
        description: item.description
      }));
      console.log(JSON.stringify(catalog, null, 2));
      return;
    }
    if (sub === 'read') {
      need(args.length === 2, '用法：skills read <name>');
      const skill = readSkillEntry(args[1]);
      if (jsonOut) console.log(JSON.stringify(skill, null, 2));
      else process.stdout.write(skill.text);
      return;
    }
    throw new NanoError('INVALID', `未知 skills 子命令：${sub}（可用：list, read）`, { subcommand: sub });
  }

  if (cmd === 'budget') {
    const args = argv.slice(1).filter(a => a !== '--json');
    need(args.length === 1, '用法：budget <budget.json>');
    console.log(JSON.stringify(await callTool('ob_compile', { budgetPath: args[0] })));
    return;
  }

  if (cmd === 'resume') {
    const args = argv.slice(1).filter(a => a !== '--json');
    need(args.length === 1, '用法：resume <handoff.json>');
    const data = await callTool('ob_compile', { handoffPath: args[0] });
    console.log(JSON.stringify(data));
    if (data.stale) process.exitCode = 2;
    return;
  }

  if (cmd === 'call') {
    const tool = argv[1];
    const file = argv[2];
    const extraFlags = argv.slice(3);
    if (file === '--help' || file === '-h') {
      console.log(describeTool(tool));
      return;
    }
    const finish = extraFlags.includes('--finish');
    const badFlags = extraFlags.filter(f => f !== '--finish' && f !== '--json');
    need(file && !badFlags.length && (!finish || tool === 'ob_render'), '用法：call <tool> <args.json|-> [--finish] [--json]（- 表示从标准输入读取）');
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
  if (wantsJsonError(process.argv.slice(2))) {
    const payload = {
      error: {
        code: err instanceof NanoError ? err.code : (err?.code || 'INTERNAL_ERROR'),
        message: String(err?.message || err),
        ...(err?.details ? { details: err.details } : {})
      }
    };
    process.stderr.write(`${JSON.stringify(payload)}\n`);
  } else {
    process.stderr.write(`[ob-nano] ${err?.code ? `${err.code}: ` : ''}${err?.message || err}\n`);
  }
  process.exitCode = 1;
});
