// ob-nano-screenwriting skill: small, on demand, and its JSON examples compile cleanly over standard stdio MCP.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');
const URI = 'ob-nano://skills/ob-nano-screenwriting';

function connect(t) {
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], { cwd: ROOT, stdio: ['pipe', 'pipe', 'ignore'] });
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
  return (method, params) => new Promise((resolve, reject) => {
    const id = seq++;
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 30_000);
    pending.set(id, msg => { clearTimeout(timer); resolve(msg.result); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

test('编剧 Skill（标准 MCP stdio）：按需读取、不超过 6 KB，示例人设与分镜零告警编译并能切换服装', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 编剧 #% o'k "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const request = connect(t);
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });

  const { resources } = await request('resources/list', {});
  assert.ok(resources.some(r => r.uri === URI));
  const { contents } = await request('resources/read', { uri: URI });
  const text = contents[0].text.replace(/\r\n/g, '\n');
  assert.ok(Buffer.byteLength(text) <= 6144, `Skill 体积 ${Buffer.byteLength(text)} B`);

  const [cast, storyboard] = [...text.matchAll(/```json\n([\s\S]*?)\n```/g)].map(m => JSON.parse(m[1]));
  const castPath = path.join(dir, 'cast.json');
  const shotsPath = path.join(dir, 'shots.json');
  fs.writeFileSync(castPath, JSON.stringify(cast));
  // Portraits and voices exist by the time video is made; without them ob_compile reports MISSING_FILE.
  fs.mkdirSync(path.join(dir, 'assets'));
  for (const [file] of contents[0].text.matchAll(/assets\/[\w-]+\.(?:png|wav)/g)) fs.writeFileSync(path.join(dir, file), 'x');
  const compile = async shots => {
    fs.writeFileSync(shotsPath, JSON.stringify({ ...storyboard, shots }));
    const res = await request('tools/call', { name: 'ob_compile', arguments: { shotsPath, castPath, detail: 'full' } });
    assert.ok(!res.isError, JSON.stringify(res));
    return res.structuredContent;
  };

  const sample = await compile(storyboard.shots);
  assert.equal(sample.ok, true);
  assert.deepEqual(sample.warnings, []);
  assert.deepEqual(sample.compiled[0].refs, ['assets/lin-office.png', 'assets/gu.png', 'assets/office.png']);
  for (const { story } of Object.values(cast.characters)) {
    for (const note of Object.values(story)) assert.ok(!JSON.stringify(sample.compiled).includes(note), note);
  }

  const wear = outfit => storyboard.shots.map(s => ({ ...s, wear: { '林晚': outfit } }));
  const gala = await compile(wear('晚宴'));
  assert.equal(gala.compiled[1].refs[0], 'assets/lin-gala.png');
  assert.match(gala.compiled[1].videoPrompt, /林晚穿墨绿缎面长裙/);
  const wrong = await compile(wear('泳装'));
  assert.deepEqual(wrong.warnings.filter(w => w.code === 'OUTFIT_UNKNOWN').map(w => w.id), ['s01', 's02']);
});
