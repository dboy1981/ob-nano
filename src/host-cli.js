// Cross-agent-platform MCP setup generator, safe config merger (JSON & TOML), and runtime doctor.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectEnv } from './ffmpeg.js';
import { TOOLS } from './mcp-server.js';
import { NanoError, atomicWriteFile, need } from './security.js';
import { defaultSystemWikiDir, defaultUserWikiDir } from './wiki.js';

const BIN_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/ob-nano.js');

export const SUPPORTED_CLIENTS = Object.freeze([
  'claude-code', 'codex', 'cursor', 'antigravity', 'claude-desktop', 'opencode', 'generic'
]);

export function defaultConfigPath(client, { home = os.homedir(), platform = process.platform, env = process.env } = {}) {
  switch (client) {
    case 'claude-code': return path.join(home, '.claude.json');
    case 'codex': return path.join(env.CODEX_HOME || path.join(home, '.codex'), 'config.toml');
    case 'cursor': return path.join(home, '.cursor', 'mcp.json');
    case 'antigravity': return path.join(home, '.gemini', 'antigravity', 'mcp_config.json');
    case 'opencode': return path.join(home, '.config', 'opencode', 'opencode.json');
    case 'claude-desktop':
      if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
      if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
      return path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
    default:
      return null;
  }
}

export function buildHostConfig(client, { binPath = BIN_PATH, nodePath = 'node', wikiDir = null } = {}) {
  const c = String(client || 'generic').toLowerCase();
  need(SUPPORTED_CLIENTS.includes(c), `不支持的客户端：${client}（支持：${SUPPORTED_CLIENTS.join(', ')}）`);

  const envObj = wikiDir ? { OB_WIKI_DIR: wikiDir } : undefined;
  const entry = {
    command: nodePath,
    args: ['--no-warnings', binPath, 'mcp'],
    ...(envObj ? { env: envObj } : {})
  };

  if (c === 'codex') {
    const lines = [
      '[mcp_servers.ob-nano]',
      `command = ${JSON.stringify(entry.command)}`,
      `args = [${entry.args.map(a => JSON.stringify(a)).join(', ')}]`
    ];
    if (envObj) {
      lines.push('[mcp_servers.ob-nano.env]');
      for (const [k, v] of Object.entries(envObj)) lines.push(`${k} = ${JSON.stringify(v)}`);
    }
    return { client: c, format: 'toml', content: lines.join('\n') + '\n', entry };
  }

  if (c === 'opencode') {
    const obj = {
      mcp: {
        'ob-nano': {
          type: 'local',
          command: [entry.command, ...entry.args],
          ...(envObj ? { environment: envObj } : {}),
          enabled: true
        }
      }
    };
    return { client: c, format: 'json', content: JSON.stringify(obj, null, 2) + '\n', entry };
  }

  const obj = { mcpServers: { 'ob-nano': entry } };
  return { client: c, format: 'json', content: JSON.stringify(obj, null, 2) + '\n', entry };
}

export function mergeTomlMcpSection(existingText, tomlBlock) {
  const cleaned = String(existingText || '')
    .replace(/\r?\n?\[mcp_servers\.ob-nano(?:\.env)?\][\s\S]*?(?=\r?\n\[[^\]]+\]|$)/g, '')
    .trimEnd();
  return (cleaned ? cleaned + '\n\n' : '') + tomlBlock.trim() + '\n';
}

export function setupHostConfig(client, { targetPath = null, binPath = BIN_PATH, nodePath = 'node', wikiDir = null } = {}) {
  const c = String(client || '').toLowerCase();
  const cfg = buildHostConfig(c, { binPath, nodePath, wikiDir });
  const file = path.resolve(targetPath || defaultConfigPath(c) || '');
  need(file && file !== path.resolve(''), `客户端 ${c} 需要显式提供 --file 目标路径`);

  let backupPath = null;
  if (fs.existsSync(file)) {
    backupPath = `${file}.bak-${Date.now()}`;
    fs.copyFileSync(file, backupPath);
  }

  if (cfg.format === 'toml') {
    const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    atomicWriteFile(file, mergeTomlMcpSection(existing, cfg.content));
    return { ok: true, client: c, format: 'toml', path: file, backupPath };
  }

  let data = {};
  if (fs.existsSync(file)) {
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      throw new NanoError('INVALID', `现有配置文件不是合法 JSON：${file}（${err.message}）`);
    }
  }
  const incoming = JSON.parse(cfg.content);
  if (c === 'opencode') {
    data.mcp = { ...(data.mcp || {}), ...incoming.mcp };
  } else {
    data.mcpServers = { ...(data.mcpServers || {}), ...incoming.mcpServers };
  }
  atomicWriteFile(file, JSON.stringify(data, null, 2) + '\n');
  return { ok: true, client: c, format: 'json', path: file, backupPath };
}

export async function runHostDoctor() {
  const sysWiki = defaultSystemWikiDir();
  const userWiki = defaultUserWikiDir();
  const env = await inspectEnv({ wikiDir: userWiki, systemWikiDir: sysWiki });
  const schemaBytes = Buffer.byteLength(JSON.stringify(TOOLS), 'utf8');
  return {
    ok: env.ready,
    runtime: {
      node: env.node,
      platform: env.platform,
      arch: env.arch,
      zeroDependencies: true
    },
    mcp: {
      toolCount: TOOLS.length,
      tools: TOOLS.map(t => t.name),
      schemaBytes,
      approxSchemaTokens: Math.round(schemaBytes / 3.6)
    },
    media: {
      ffmpeg: env.ffmpeg,
      ffprobe: env.ffprobe,
      hwEncoder: env.hwEncoder,
      optional: env.optional
    },
    wiki: {
      systemDir: sysWiki,
      systemExists: fs.existsSync(sysWiki),
      userDir: userWiki,
      userExists: fs.existsSync(userWiki),
      isolated: path.resolve(sysWiki) !== path.resolve(userWiki)
    },
    supportedClients: [...SUPPORTED_CLIENTS, 'cindy', 'deepseek-harness']
  };
}
