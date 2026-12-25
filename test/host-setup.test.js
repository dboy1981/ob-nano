// host setup: limiting file access to some folders, and keeping settings when it is run again.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { connectedClients, defaultConfigPath, parseRoots, readHostEnv, setupHostConfig, SUPPORTED_CLIENTS } from '../src/host-cli.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-setup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('host setup --roots：各客户端都写入目录限制，再次安装不丢限制和其他设置', t => {
  const dir = tempDir(t);
  const footage = ['素材 #1', "it's 100%"].map(name => path.join(dir, name));
  footage.forEach(f => fs.mkdirSync(f));
  const roots = parseRoots(footage.join(path.delimiter));
  assert.deepEqual(roots, footage);

  for (const client of SUPPORTED_CLIENTS) {
    const file = path.join(dir, `${client}.conf`);
    if (client === 'codex') fs.writeFileSync(file, '[model]\r\nname = "x"\r\n');
    assert.deepEqual(setupHostConfig(client, { targetPath: file, roots }).roots, footage, client);

    // A setting added by hand, then an update without --roots.
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, client === 'codex'
      ? text.replace('[mcp_servers.ob-nano.env]\n', "[mcp_servers.ob-nano.env]\nHF_ENDPOINT = 'https://hf.example'\n") + '\n[mcp_servers.other]\ncommand = "foo"\n'
      : text.replace('"OB_ROOTS"', '"HF_ENDPOINT": "https://hf.example", "OB_ROOTS"'));
    assert.deepEqual(setupHostConfig(client, { targetPath: file }).roots, footage, client);
    const after = fs.readFileSync(file, 'utf8');
    assert.deepEqual(readHostEnv(client, after), { HF_ENDPOINT: 'https://hf.example', OB_ROOTS: footage.join(path.delimiter) }, client);
    if (client === 'codex') assert.match(after, /\[model\][\s\S]*\[mcp_servers\.other\]\ncommand = "foo"/);
  }
});

test('host setup --roots：目录不存在或没写时报错，不改配置文件', t => {
  const dir = tempDir(t);
  const file = path.join(dir, 'mcp.json');
  for (const flags of [['--roots', path.join(dir, 'missing')], ['--roots']]) {
    const res = spawnSync(process.execPath, ['--no-warnings', BIN, 'host', 'setup', 'cursor', '--file', file, ...flags], { encoding: 'utf8' });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr + res.stdout, /--roots/);
    assert.equal(fs.existsSync(file), false);
  }
});

test('host doctor：列出已接入的客户端和各自的目录限制，坏配置不影响其他客户端', t => {
  const home = tempDir(t);
  const where = { home, env: {}, platform: 'linux' };
  assert.deepEqual(connectedClients(where), []);
  setupHostConfig('cursor', { targetPath: defaultConfigPath('cursor', where), roots: [home] });
  setupHostConfig('codex', { targetPath: defaultConfigPath('codex', where) });
  fs.writeFileSync(defaultConfigPath('claude-code', where), '{ broken');
  const found = Object.fromEntries(connectedClients(where).map(c => [c.client, c]));
  assert.deepEqual(Object.keys(found).sort(), ['claude-code', 'codex', 'cursor']);
  assert.deepEqual(found.cursor.roots, [home]);
  assert.equal(found.codex.roots, null);
  assert.ok(found['claude-code'].error);
});
