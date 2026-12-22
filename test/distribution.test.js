import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateCindyPlugin } from '../distribution/cindy-manifest-check.mjs';
import { apply as applyDeepSeek } from '../plugins/deepseek/index.js';
import { TOOLS } from '../src/mcp-server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

test('Cindy 极薄插件清单、Schema 预算与 worker.cjs 端到端 MCP 转发验证', async t => {
  const pluginDir = path.join(ROOT, 'plugins/cindy');
  const check = validateCindyPlugin(pluginDir);
  assert.equal(check.ok, true, 'Cindy 插件静态校验失败：' + check.errors.join('; '));
  assert.equal(check.toolCount, TOOLS.length);
  assert.ok(check.toolsBytes < 6144);

  const workerPath = path.join(pluginDir, 'node/worker.cjs');
  const tmpWiki = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-cindy-wiki-'));
  const child = spawn(process.execPath, [workerPath], {
    cwd: pluginDir,
    env: { ...process.env, OB_WIKI_DIR: tmpWiki },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  t.after(() => {
    child.kill();
    fs.rmSync(tmpWiki, { recursive: true, force: true });
  });

  const replies = [];
  let buf = '';
  const waitReply = id => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Cindy worker timeout')), 10_000);
    const checkNow = () => {
      const hit = replies.find(r => r.id === id);
      if (hit) { clearTimeout(timer); resolve(hit); }
    };
    child.stdout.on('data', chunk => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) replies.push(JSON.parse(line));
      }
      checkNow();
    });
    checkNow();
  });

  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) + '\n');
  const init = await waitReply(1);
  assert.equal(init.result.serverInfo.name, 'ob-nano');

  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ob_wiki', arguments: { action: 'index' } } }) + '\n');
  const idx = await waitReply(2);
  assert.equal(idx.result.structuredContent.count, 0);
});

test('DeepSeek Harness 极薄插件注册标准 stdio MCP 入口', () => {
  const registered = [];
  applyDeepSeek({
    mcpManager: {
      register(id, config) { registered.push({ id, config }); }
    }
  });
  assert.equal(registered.length, 1);
  assert.equal(registered[0].id, 'ob-nano');
  assert.equal(registered[0].config.transport, 'stdio');
  assert.ok(registered[0].config.args.some(a => a.endsWith('bin/ob-nano.js')));
});

test('源码隐私与双端发行包（.cindy / .zip）完整性校验', t => {
  const tempStage = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-stage-'));
  t.after(() => fs.rmSync(tempStage, { recursive: true, force: true }));

  execFileSync('python3', ['.github/scripts/check-distribution.py', 'source'], { cwd: ROOT });
  execFileSync('python3', ['.github/scripts/check-distribution.py', 'packages'], {
    cwd: ROOT,
    env: { ...process.env, RUNNER_TEMP: tempStage }
  });

  assert.ok(fs.existsSync(path.join(tempStage, 'plugins', `ob-nano-${PKG.version}.cindy`)));
  assert.ok(fs.existsSync(path.join(tempStage, 'plugins', `dsh-plugin-ob-nano-${PKG.version}.zip`)));
});
