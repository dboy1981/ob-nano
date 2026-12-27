import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildHostConfig, runHostDoctor, setupHostConfig } from '../src/host-cli.js';
import { TOOLS } from '../src/mcp-server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin/ob-nano.js');

function spawnMcp(envExtra = {}) {
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], {
    cwd: ROOT,
    env: { ...process.env, ...envExtra },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let stderr = '';
  child.stderr.on('data', d => { stderr += d.toString('utf8'); });
  return { child, getStderr: () => stderr };
}

function createNewlineClient(child) {
  let buf = '';
  const pending = new Map();
  child.stdout.on('data', chunk => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const resolver = pending.get(msg.id);
      if (resolver) {
        pending.delete(msg.id);
        resolver(msg);
      }
    }
  });
  let seq = 1;
  return {
    request(method, params = {}) {
      const id = seq++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${method}`)), 15_000);
        pending.set(id, msg => { clearTimeout(timer); resolve(msg); });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    },
    notify(method, params = {}) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    }
  };
}

function createContentLengthClient(child) {
  let buf = Buffer.alloc(0);
  const pending = new Map();
  child.stdout.on('data', chunk => {
    buf = Buffer.concat([buf, chunk]);
    while (true) {
      const sep = buf.indexOf('\r\n\r\n');
      if (sep < 0) break;
      const head = buf.subarray(0, sep).toString('ascii');
      const m = /content-length:\s*(\d+)/i.exec(head);
      if (!m) break;
      const len = Number(m[1]);
      if (buf.length < sep + 4 + len) break;
      const msg = JSON.parse(buf.subarray(sep + 4, sep + 4 + len).toString('utf8'));
      buf = buf.subarray(sep + 4 + len);
      const resolver = pending.get(msg.id);
      if (resolver) {
        pending.delete(msg.id);
        resolver(msg);
      }
    }
  });
  let seq = 1;
  return {
    request(method, params = {}) {
      const id = seq++;
      const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${method}`)), 15_000);
        pending.set(id, msg => { clearTimeout(timer); resolve(msg); });
        child.stdin.write(`Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n${payload}`);
      });
    }
  };
}

test('标准 MCP 客户端（newline 帧）：initialize / tools/list / resources / tools/call 全协议闭环', async t => {
  const tmpWiki = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-mcp-wiki-'));
  const { child, getStderr } = spawnMcp({ OB_WIKI_DIR: tmpWiki });
  t.after(() => {
    child.kill();
    fs.rmSync(tmpWiki, { recursive: true, force: true });
  });

  const rpc = createNewlineClient(child);
  const init = await rpc.request('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'test-client', version: '1.0' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'ob-nano');

  rpc.notify('notifications/initialized', {});
  const ping = await rpc.request('ping');
  assert.deepEqual(ping.result, {});

  const list = await rpc.request('tools/list');
  assert.equal(list.result.tools.length, 8);
  const schemaBytes = Buffer.byteLength(JSON.stringify(list.result.tools), 'utf8');
  assert.ok(schemaBytes < 28000, `工具定义体积超出预算，当前 ${schemaBytes} B`);

  const resList = await rpc.request('resources/list');
  assert.ok(resList.result.resources.some(r => r.uri === 'ob-nano://skills/ob-nano'));
  assert.ok(resList.result.resources.some(r => r.uri === 'ob-nano://skills/ob-nano-setup'));
  const product = 'ob-nano://skills/ob-nano-product-cinematography';
  assert.ok(resList.result.resources.some(r => r.uri === product));
  assert.match((await rpc.request('resources/read', {uri:product})).result.contents[0].text, /turntable/);
  const director = 'ob-nano://skills/ob-nano-visual-director';
  assert.ok(resList.result.resources.some(r => r.uri === director));
  const viaWiki = args => rpc.request('tools/call', { name: 'ob_wiki', arguments: { action: 'read', key: director, ...args } });
  const resource = await rpc.request('resources/read', { uri: director });
  assert.equal((await viaWiki({ maxChars: 16000 })).result.structuredContent.body, resource.result.contents[0].text);
  assert.equal((await viaWiki({ maxChars: 200 })).result.structuredContent.truncated, true);
  assert.ok((await viaWiki({ key: director + '/../private' })).result.isError);
  assert.ok((await viaWiki({ action: 'forget' })).result.isError);
  for (const name of ['ob-nano', 'ob-nano-playbooks', 'ob-nano-prompt-craft']) {
    const skill = await rpc.request('resources/read', { uri: `ob-nano://skills/${name}` });
    assert.ok(skill.result.contents[0].text.includes(director));
  }
  const resRead = await rpc.request('resources/read', { uri: 'ob-nano://skills/ob-nano-wiki' });
  assert.match(resRead.result.contents[0].text, /ob_wiki/);

  const core = await rpc.request('resources/read', { uri: 'ob-nano://skills/ob-nano' });
  assert.match(core.result.contents[0].text, /handoffPath/);
  assert.match(core.result.contents[0].text, /budgetPath/);
  assert.match(core.result.contents[0].text, /compact/);
  assert.match(core.result.contents[0].text, /isolated subagents/i);
  const shortDrama = await rpc.request('resources/read', { uri: 'ob-nano://skills/ob-nano-short-drama' });
  assert.match(shortDrama.result.contents[0].text, /fresh-context subagent/i);
  assert.match(shortDrama.result.contents[0].text, /Keep in the main conversation/i);
  assert.match(shortDrama.result.contents[0].text, /Cross-platform fallback/i);
  assert.deepEqual(list.result.tools.filter(t => t.inputSchema.properties.detail?.enum.includes('compact')).map(t => t.name),
    ['ob_compile', 'ob_inspect', 'ob_frame', 'ob_render']);
  assert.ok(list.result.tools.every(tool => tool.inputSchema.properties.budgetPath.type === 'string'));

  const envCall = await rpc.request('tools/call', { name: 'ob_env', arguments: {} });
  assert.ok(!envCall.result.isError);
  assert.equal(envCall.result.structuredContent.wikiDir, tmpWiki);
  assert.equal(typeof envCall.result.structuredContent.optional.subtitleFont, 'string');
  assert.ok(envCall.result.structuredContent.optional.subtitleFont.length > 0);

  const badCall = await rpc.request('tools/call', { name: 'no_such_tool', arguments: {} });
  assert.equal(badCall.result.isError, true);
  assert.equal(badCall.result.structuredContent.error.code, 'NOT_FOUND');
  assert.equal(getStderr(), '');
});

test('标准 MCP 客户端（Content-Length 帧）与协议版本回退兼容', async t => {
  const { child } = spawnMcp({ OB_SUBTITLE_FONT: 'Source Han Sans SC' });
  t.after(() => child.kill());

  const rpc = createContentLengthClient(child);
  const init = await rpc.request('initialize', { protocolVersion: '2025-03-26' });
  assert.equal(init.result.protocolVersion, '2025-03-26');
  const list = await rpc.request('tools/list');
  assert.equal(list.result.tools.length, TOOLS.length);
  const env = await rpc.request('tools/call', { name: 'ob_env', arguments: {} });
  assert.equal(env.result.structuredContent.optional.subtitleFont, 'Source Han Sans SC');
});

test('跨平台 host config / setup（JSON 与 Codex TOML 安全合并与备份）/ doctor', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-host-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const claudeCfg = buildHostConfig('claude-code');
  assert.equal(claudeCfg.format, 'json');
  assert.match(claudeCfg.content, /"ob-nano"/);

  const codexCfg = buildHostConfig('codex');
  assert.equal(codexCfg.format, 'toml');
  assert.match(codexCfg.content, /\[mcp_servers\.ob-nano\]/);

  // JSON safe merge preserves existing entries and creates backup
  const jsonFile = path.join(tmp, 'mcp.json');
  fs.writeFileSync(jsonFile, JSON.stringify({ mcpServers: { other: { command: 'echo' } } }, null, 2));
  const jsonRes = setupHostConfig('cursor', { targetPath: jsonFile });
  assert.equal(jsonRes.ok, true);
  assert.ok(fs.existsSync(jsonRes.backupPath));
  const mergedJson = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
  assert.ok(mergedJson.mcpServers.other);
  assert.ok(mergedJson.mcpServers['ob-nano']);

  // TOML safe merge preserves other sections and idempotently replaces ob-nano
  const tomlFile = path.join(tmp, 'config.toml');
  fs.writeFileSync(tomlFile, '[model]\nname = "gpt"\n\n[mcp_servers.existing]\ncommand = "foo"\n');
  const tomlRes = setupHostConfig('codex', { targetPath: tomlFile });
  assert.equal(tomlRes.ok, true);
  const mergedToml = fs.readFileSync(tomlFile, 'utf8');
  assert.match(mergedToml, /\[mcp_servers\.existing\]/);
  assert.match(mergedToml, /\[mcp_servers\.ob-nano\]/);

  const doc = await runHostDoctor();
  assert.equal(doc.mcp.toolCount, 8);
  assert.equal(doc.runtime.zeroDependencies, true);
  assert.ok(doc.supportedClients.includes('claude-code'));
  assert.ok(doc.supportedClients.includes('codex'));
  assert.ok(doc.supportedClients.includes('cindy'));
});

test('标准 MCP stdio：ob_compile 返回说话人、参考图对应关系与缺少 speaker、action 的告警', async t => {
  const { child } = spawnMcp();
  t.after(() => child.kill());
  const client = createNewlineClient(child);
  await client.request('initialize', { protocolVersion: '2025-06-18' });
  const shot = { duration: 5, characters: ['林晚', '顾沉'], action: '两人对峙', line: '签了它。' };
  const { result } = await client.request('tools/call', {
    name: 'ob_compile',
    arguments: {
      targetModel: 'seedance',
      cast: { '林晚': { look: '长发', ref: 'lin.png' }, '顾沉': { look: '短发', ref: 'gu.png' } },
      shots: [{ ...shot, id: 's1', speaker: '顾沉' }, { ...shot, id: 's2' }, { id: 's3', characters: ['林晚'], visual: '林晚翻过箱子' }]
    }
  });
  const { compiled, warnings } = result.structuredContent;
  assert.match(compiled[0].videoPrompt, /@图1 是林晚，@图2 是顾沉/);
  assert.match(compiled[0].videoPrompt, /顾沉口型自然清晰说出：\{签了它。\}，林晚不说话/);
  assert.deepEqual(warnings.map(w => [w.id, w.code]), [['s2', 'SPEAKER_AMBIGUOUS'], ['s3', 'MISSING_ACTION']]);
});
