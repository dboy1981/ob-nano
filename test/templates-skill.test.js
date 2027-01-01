// The ob-nano-templates skill over standard MCP stdio: its JSON examples must run as written,
// and the use / skip / change / pause / delete lifecycle must work with ob_wiki alone.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');

function connectMcp(t, env) {
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'ignore']
  });
  t.after(() => { child.stdin.end(); child.kill(); });
  const pending = new Map();
  let buf = '';
  let seq = 1;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buf += chunk;
    for (let nl; (nl = buf.indexOf('\n')) >= 0;) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    }
  });
  return (method, params = {}) => new Promise((resolve, reject) => {
    const id = seq++;
    const timer = setTimeout(() => reject(new Error(`MCP timeout: ${method}`)), 20_000);
    pending.set(id, msg => {
      clearTimeout(timer);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

test('标准 MCP stdio：视频模板 Skill 的示例可直接执行，查找、修改、停用、恢复、删除全流程可用', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 模板 # % ' "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const userWiki = path.join(dir, 'wiki');
  const request = connectMcp(t, { OB_USER_WIKI_DIR: userWiki, OB_ROOTS: dir });
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  const wiki = async args => {
    const result = await request('tools/call', { name: 'ob_wiki', arguments: args });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };

  const skill = (await request('resources/read', { uri: 'ob-nano://skills/ob-nano-templates' })).contents[0].text;
  const core = (await request('resources/read', { uri: 'ob-nano://skills/ob-nano' })).contents[0].text;
  assert.match(core, /ob-nano:\/\/skills\/ob-nano-templates/);
  assert.match(skill, /Never use a template silently/);
  for (const phrase of ['这次不用', '修改模板', '先停用', '删除模板', '有哪些模板']) assert.ok(skill.includes(phrase), phrase);

  const examples = [...skill.matchAll(/```json\r?\n([\s\S]*?)```/g)].map(m => JSON.parse(m[1]));
  const find = examples.find(e => e.action === 'search');
  const save = examples.find(e => e.action === 'write');
  const remove = examples.find(e => e.action === 'forget');
  assert.ok(find && save && remove);
  const key = `${save.category}/${save.slug}`;
  const matches = async () => (await wiki(find)).results.map(r => r.key);

  assert.deepEqual(await matches(), []);
  // A page that merely mentions templates is not one.
  await wiki({ action: 'write', scope: 'user', category: 'skills', slug: 'notes', title: 'template 笔记', tags: ['notes'], body: 'template' });
  await wiki(save);
  assert.deepEqual(await matches(), [key]);
  const file = path.join(userWiki, save.category, `${save.slug}.md`);
  assert.ok(fs.existsSync(file));
  const body = (await wiki({ action: 'read', key })).body;
  for (const heading of ['适用', '每次要换', '固定做法', '步骤', '检查', '附件', '版本']) {
    assert.match(body, new RegExp(`^## ${heading}$`, 'm'));
  }

  // Permanent change replaces the page instead of adding a second one.
  await wiki({ ...save, body: save.body.replace('y: 0.78', 'y: 0.74') + '\n- v2：字幕调高' });
  assert.deepEqual(await matches(), [key]);
  const changed = (await wiki({ action: 'read', key })).body;
  assert.ok(changed.includes('y: 0.74') && !changed.includes('y: 0.78') && changed.includes('v2'));

  // Paused templates stay listed under their own tag only.
  const off = save.tags.map(tag => tag === 'template' ? 'template-off' : tag);
  await wiki({ ...save, body: changed, tags: off });
  assert.deepEqual(await matches(), []);
  assert.deepEqual((await wiki({ ...find, tags: ['template-off'] })).results.map(r => r.key), [key]);
  await wiki({ ...save, body: changed });
  assert.deepEqual(await matches(), [key]);

  await wiki(remove);
  assert.deepEqual(await matches(), []);
  assert.equal(fs.existsSync(file), false);
});
