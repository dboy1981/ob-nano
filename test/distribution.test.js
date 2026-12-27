import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TOOLS_BUDGET_BYTES, validateCindyPlugin } from '../distribution/cindy-manifest-check.mjs';
import { validateSystemWiki } from '../distribution/system-wiki-files.mjs';
import { apply as applyDeepSeek } from '../plugins/deepseek/index.js';
import { runFfmpeg } from '../src/ffmpeg.js';
import { SUPPORTED_CLIENTS } from '../src/host-cli.js';
import { TOOLS } from '../src/mcp-server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

test('Cindy 入口 timeoutMs 必须落在宿主允许范围内，否则静态校验失败', t => {
  const pluginDir = path.join(ROOT, 'plugins/cindy');
  const bad = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-cindy-timeout-'));
  t.after(() => fs.rmSync(bad, { recursive: true, force: true }));
  fs.copyFileSync(path.join(pluginDir, 'ghost.json'), path.join(bad, 'ghost.json'));
  const entry = JSON.parse(fs.readFileSync(path.join(pluginDir, 'ghost.json'), 'utf8')).entry;
  const src = fs.readFileSync(path.join(pluginDir, entry), 'utf8');
  assert.match(src, /timeoutMs\s*:\s*\d+/);
  fs.writeFileSync(path.join(bad, entry), src.replace(/timeoutMs\s*:\s*\d+/, 'timeoutMs: 300000'));
  const check = validateCindyPlugin(bad);
  assert.ok(check.errors.some(e => e.includes('timeoutMs=300000')), check.errors.join('; '));

  // Cindy also refuses manifests whose whenToUse exceeds 300 characters.
  const ghost = JSON.parse(fs.readFileSync(path.join(bad, 'ghost.json'), 'utf8'));
  fs.writeFileSync(path.join(bad, 'ghost.json'), JSON.stringify({ ...ghost, whenToUse: 'x'.repeat(301) }));
  assert.ok(validateCindyPlugin(bad).errors.some(e => e.includes('whenToUse')));

  // One empty or over-long tool description makes the whole plugin impossible to install.
  for (const description of ['', 'x'.repeat(1025)]) {
    const tools = ghost.tools.map((tool, i) => (i ? tool : { ...tool, description }));
    fs.writeFileSync(path.join(bad, 'ghost.json'), JSON.stringify({ ...ghost, tools }));
    assert.ok(validateCindyPlugin(bad).errors.some(e => e.includes(`工具 ${ghost.tools[0].name} 的 description`)));
  }
});

test('Cindy 极薄插件清单、Schema 预算与 worker.cjs 端到端 MCP 转发验证（含 system-wiki 隔离）', async t => {
  const pluginDir = path.join(ROOT, 'plugins/cindy');
  const check = validateCindyPlugin(pluginDir);
  assert.equal(check.ok, true, 'Cindy 插件静态校验失败：' + check.errors.join('; '));
  assert.equal(check.toolCount, TOOLS.length);
  assert.ok(check.toolsBytes <= TOOLS_BUDGET_BYTES);
  // Recall must cover the spoken aliases and steer them away from the full OpenBacklot plugin.
  const { whenToUse } = JSON.parse(fs.readFileSync(path.join(pluginDir, 'ghost.json'), 'utf8'));
  for (const alias of ['OB-Nano', 'obnano', 'ob nano', 'OpenBacklot Nano', '轻量片场']) {
    assert.ok(whenToUse.includes(alias), `whenToUse 缺少别名 ${alias}`);
  }
  assert.match(whenToUse, /not the full OpenBacklot/);

  const workerPath = path.join(pluginDir, 'node/worker.cjs');
  const tmpWiki = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-cindy-wiki-'));
  const child = spawn(process.execPath, [workerPath], {
    cwd: pluginDir,
    env: { ...process.env, OB_USER_WIKI_DIR: tmpWiki },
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

  // User scope starts completely empty (0 test data) while bundled system scope has curated read-only pages.
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ob_wiki', arguments: { action: 'index', scope: 'user' } } }) + '\n');
  const userIdx = await waitReply(2);
  assert.equal(userIdx.result.structuredContent.count, 0);

  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ob_wiki', arguments: { action: 'index', scope: 'system' } } }) + '\n');
  const sysIdx = await waitReply(3);
  assert.ok(sysIdx.result.structuredContent.count >= 4);
  assert.ok(sysIdx.result.structuredContent.pages.every(p => p.scope === 'system' && p.readOnly === true));
  const shotsPath = path.join(tmpWiki, 'shots.json');
  fs.writeFileSync(shotsPath, JSON.stringify([{ action: 'walk' }]));
  const budgetPath = path.join(tmpWiki, 'budget.json');
  fs.writeFileSync(budgetPath, JSON.stringify({ run: 'plugin-test', maxCalls: 1 }));
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'ob_compile', arguments: { shotsPath, budgetPath, brief: 'Review motion' } } }) + '\n');
  const { result } = await waitReply(4);
  assert.equal(result.structuredContent.shotCount, 1);
  assert.ok(fs.existsSync(result.structuredContent.reportPath));
  assert.ok(!result.structuredContent.compiled);
  assert.equal(result.structuredContent.budget.action, 'use_handoff');
  const { handoffPath } = result.structuredContent;
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'ghost.json'), 'utf8'));
  assert.deepEqual(manifest.tools.map(t => t.parameters), TOOLS.map(t => t.inputSchema));
  // A separate DeepSeek stdio process reads the Cindy worker's handoff without the original chat.
  let server;
  applyDeepSeek({ mcpManager: { register(_id, config) { server = config; } } });
  const input = JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call',
    params: { name: 'ob_compile', arguments: { handoffPath } } }) + '\n';
  const raw = execFileSync(server.command, server.args, { input, encoding: 'utf8' });
  const restored = JSON.parse(raw).result.structuredContent;
  assert.equal(restored.stale, false);
  assert.equal(restored.brief, 'Review motion');
  assert.equal(restored.summary.shotCount, 1);
  const query = JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/call',
    params: { name: 'ob_compile', arguments: { budgetPath } } }) + '\n';
  const stats = JSON.parse(execFileSync(server.command, server.args, { input: query, encoding: 'utf8' }));
  assert.equal(stats.result.structuredContent.byTool.ob_compile.calls, 1);

  const compact = JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call',
    params: { name: 'ob_compile', arguments: { detail: 'compact',
      shots: Array.from({ length: 12 }, (_, i) => ({ id: 's' + i, action: 'walk' })) } } }) + '\n';
  child.stdin.write(compact);
  const cindy = (await waitReply(7)).result.structuredContent;
  const deepseek = JSON.parse(execFileSync(server.command, server.args, { input: compact, encoding: 'utf8' }));
  assert.equal(cindy.compiled.rows.length, 12);
  assert.deepEqual(cindy, deepseek.result.structuredContent);

  const director = JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'ob_wiki',
    arguments: { action: 'read', key: 'ob-nano://skills/ob-nano-visual-director', section: '审片与返修' } } }) + '\n';
  child.stdin.write(director);
  const guide = (await waitReply(9)).result.structuredContent;
  assert.ok(guide.readOnly && guide.body.includes('LOW_CHANGE'));
  assert.deepEqual(guide, JSON.parse(execFileSync(server.command, server.args, { input: director, encoding: 'utf8' })).result.structuredContent);

  const product = JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/call',
    params: { name: 'ob_compile', arguments: { shots: [{ image: 'front.png', product: { preset: 'crane' },
      lastVisual: '全貌', duration: 3 }] } } }) + '\n';
  child.stdin.write(product);
  const shot = (await waitReply(10)).result.structuredContent;
  assert.equal(shot.compiled[0].synth.mode, 'product');
  assert.deepEqual(shot, JSON.parse(execFileSync(server.command, server.args, { input: product, encoding: 'utf8' })).result.structuredContent);

  // The installed worker and DeepSeek's registered stdio entry both run the shared audio editor.
  const src = path.join(tmpWiki, 'tone.wav');
  const out = path.join(tmpWiki, 'joined.mp3');
  await runFfmpeg(['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', src]);
  const edit = JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/call',
    params: { name: 'ob_fix', arguments: { src, out, trim: [0.1, 0.9], audio: { fadeOut: 0.2 } } } }) + '\n';
  child.stdin.write(edit);
  const edited = (await waitReply(8)).result.structuredContent;
  assert.equal(edited.verified, true);
  fs.rmSync(out);
  const other = JSON.parse(execFileSync(server.command, server.args, { input: edit, encoding: 'utf8' }));
  assert.deepEqual(other.result.structuredContent, edited);
  assert.ok(fs.statSync(out).size > 0);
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
  assert.ok(registered[0].config.args.some(a => a.split(path.sep).join('/').endsWith('bin/ob-nano.js')));
  const { command, args } = registered[0].config;
  const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n';
  const reply = JSON.parse(execFileSync(command, args, { input, encoding: 'utf8' }));
  assert.deepEqual(reply.result.tools, TOOLS);
});

test('Cindy 设置页颜色跟随宿主主题：深色主题下不得出现写死的字色或底色', () => {
  const html = fs.readFileSync(path.join(ROOT, 'plugins/cindy/settings.html'), 'utf8');
  assert.match(html, /body\s*\{[^}]*color:\s*var\(--text-primary,/);
  // Literal colors are only allowed as var() fallbacks.
  const rest = html.replace(/var\(--[\w-]+,\s*#[0-9a-f]{3,8}\)/gi, '');
  assert.deepEqual(rest.match(/#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(/gi) ?? [], []);
});

test('品牌标志：README 引用的 SVG 存在，插件图标为 512×512 PNG', () => {
  const svg = fs.readFileSync(path.join(ROOT, 'assets/logo.svg'), 'utf8');
  assert.match(svg, /^<svg [^>]*viewBox="0 0 512 512"/);
  for (const readme of ['README.md', 'README.zh-CN.md']) {
    assert.ok(fs.readFileSync(path.join(ROOT, readme), 'utf8').includes('src="assets/logo.svg"'), `${readme} 未引用标志`);
  }
  const png = fs.readFileSync(path.join(ROOT, 'plugins/cindy/assets/icon.png'));
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  assert.equal(png.readUInt32BE(16), 512);
  assert.equal(png.readUInt32BE(20), 512);
});

test('README 头部：图片、标签与导航锚点都指向真实存在的内容', () => {
  // GitHub 的标题锚点规则：转小写、去掉标点、空格换成连字符。
  const slug = title => title.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
  for (const readme of ['README.md', 'README.zh-CN.md']) {
    const text = fs.readFileSync(path.join(ROOT, readme), 'utf8');
    const anchors = new Set([...text.replace(/^```[\s\S]*?^```/gm, '').matchAll(/^#{2,6} (.+?)\r?$/gm)].map(m => slug(m[1])));
    const targets = [...text.matchAll(/(?:src|href)="([^"]+)"|\]\(([^)\s]+)\)/g)].map(m => m[1] ?? m[2]);
    assert.ok(targets.some(target => target.startsWith('.github/readme/hero-')), `${readme} 缺少横幅`);
    for (const target of targets) {
      if (/^https?:/.test(target)) continue;
      if (target.startsWith('#')) assert.ok(anchors.has(target.slice(1)), `${readme} 锚点失效：${target}`);
      else assert.ok(fs.existsSync(path.join(ROOT, target)), `${readme} 引用的文件不存在：${target}`);
    }
  }
});

test('公开 Skills：catalog 与 SKILL.md frontmatter 一致，安装 Skill 覆盖全部 host 客户端', () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'skills/catalog.json'), 'utf8'));
  for (const entry of catalog) {
    const text = fs.readFileSync(path.join(ROOT, 'skills', entry.dir, 'SKILL.md'), 'utf8');
    const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
    assert.ok(front, `${entry.dir}/SKILL.md 缺少 frontmatter`);
    assert.equal(/^name:\s*(.+)$/m.exec(front[1])?.[1].trim(), entry.name, `${entry.dir} 的 name 与 catalog 不一致`);
    assert.equal(entry.name, entry.dir);
    assert.match(front[1], /^description:\s*\S/m);
  }

  assert.ok(catalog.some(e => e.dir === 'ob-nano-setup'), 'catalog 必须包含安装 Skill ob-nano-setup');
  const setupText = fs.readFileSync(path.join(ROOT, 'skills/ob-nano-setup/SKILL.md'), 'utf8');
  for (const client of SUPPORTED_CLIENTS) {
    assert.ok(setupText.includes(`host setup ${client}`), `安装 Skill 未覆盖客户端 ${client}`);
  }
  for (const tool of TOOLS) assert.ok(setupText.includes(`\`${tool.name}\``), `安装 Skill 未列出工具 ${tool.name}`);
  assert.ok(setupText.includes('https://github.com/dboy1981/ob-nano.git'));
});

test('System LLM Wiki 防泄密闸门：拦截测试数据、用户偏好、制作记录、LOG.md 与本机路径', t => {
  // Real repo system-wiki must be 100% clean.
  const realCheck = validateSystemWiki(ROOT);
  assert.equal(realCheck.ok, true, realCheck.errors.join('; '));

  // Synthetic contaminated repo must be rejected by validator.
  const dirtyRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-dirty-syswiki-'));
  t.after(() => fs.rmSync(dirtyRepo, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dirtyRepo, 'system-wiki/preferences'), { recursive: true });
  fs.mkdirSync(path.join(dirtyRepo, 'system-wiki/skills'), { recursive: true });
  fs.writeFileSync(path.join(dirtyRepo, 'system-wiki/INDEX.md'), '# stale\n');
  fs.writeFileSync(path.join(dirtyRepo, 'system-wiki/LOG.md'), '- leaked log\n');
  fs.writeFileSync(path.join(dirtyRepo, 'system-wiki/preferences/my-pref.md'), 'private pref\n');
  fs.writeFileSync(
    path.join(dirtyRepo, 'system-wiki/skills/leaked.md'),
    '---\ntitle: Leaked\ncategory: skills\ntags: [x]\nsummary: test\nupdated: 2026-12-22\n---\n\nSee /Users/alice/secret and /tmp/test-fixture\n'
  );

  const dirtyCheck = validateSystemWiki(dirtyRepo);
  assert.equal(dirtyCheck.ok, false);
  assert.ok(dirtyCheck.errors.some(e => e.includes('preferences')));
  assert.ok(dirtyCheck.errors.some(e => e.includes('LOG.md')));
  assert.ok(dirtyCheck.errors.some(e => e.includes('personal_mac_path')));
  assert.ok(dirtyCheck.errors.some(e => e.includes('temp_or_test_path')));
});

test('源码隐私与双端发行包（.cindy / .zip）完整性校验（含 system-wiki 零污染核验）', t => {
  const tempStage = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-stage-'));
  t.after(() => fs.rmSync(tempStage, { recursive: true, force: true }));

  // Windows installs Python as `python`; PYTHON overrides both.
  const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const env = { ...process.env, PYTHONUTF8: '1' };
  execFileSync(python, ['.github/scripts/check-distribution.py', 'source'], { cwd: ROOT, env });
  execFileSync(python, ['.github/scripts/check-distribution.py', 'packages'], {
    cwd: ROOT,
    env: { ...env, RUNNER_TEMP: tempStage }
  });

  assert.ok(fs.existsSync(path.join(tempStage, 'plugins', `ob-nano-${PKG.version}.cindy`)));
  assert.ok(fs.existsSync(path.join(tempStage, 'plugins', `dsh-plugin-ob-nano-${PKG.version}.zip`)));
});
