import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  inferProjectLayout,
  makeProductionSlug,
  parseProductionBody,
  renderProductionBody,
  sameNormalizedPath,
  shouldAutoLog
} from '../src/productions.js';
import { defaultSystemWikiDir, recordProductionEvent, recordProductionFromTool, runWiki } from '../src/wiki.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin/ob-nano.js');

function spawnMcp(envExtra = {}) {
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], {
    cwd: ROOT,
    env: { ...process.env, ...envExtra },
    stdio: ['pipe', 'pipe', 'pipe']
  });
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
      const resolve = pending.get(msg.id);
      if (resolve) {
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });
  let seq = 1;
  return {
    child,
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

test('productions: 跨平台路径推断、大小写归并、UNC 与 Windows TEMP 守卫', () => {
  const winEp1 = inferProjectLayout('C:\\Dramas\\My Drama\\ep01\\shots.json', { platform: 'win32' });
  assert.equal(winEp1.projectDir, 'C:\\Dramas\\My Drama');
  assert.equal(winEp1.episode, 'ep01');

  const winCnEp = inferProjectLayout('C:\\DRAMAS\\my drama\\第2集\\timeline.json', { platform: 'win32' });
  assert.equal(winCnEp.episode, 'ep02');
  assert.equal(sameNormalizedPath(winEp1.projectDir, winCnEp.projectDir, { platform: 'win32' }), true);

  const winHandoff = inferProjectLayout('\\\\server\\share\\Drama\\S01E03\\.ob-cache\\handoff\\abc.json', { platform: 'win32' });
  assert.equal(winHandoff.projectDir, '\\\\server\\share\\Drama');
  assert.equal(winHandoff.episode, 's01e03');

  const cnSlug = makeProductionSlug('C:\\Dramas\\示例剧名', '示例剧名', { platform: 'win32' });
  assert.match(cnSlug, /^proj-[0-9a-f]{8}$/);

  const winEnv = { TEMP: 'C:\\Users\\Alice\\AppData\\Local\\Temp' };
  assert.equal(
    shouldAutoLog('c:\\users\\alice\\appdata\\local\\temp\\scratch-1', {
      platform: 'win32',
      tmpDir: 'C:\\Users\\Alice\\AppData\\Local\\Temp',
      env: winEnv
    }),
    false
  );
  assert.equal(
    shouldAutoLog('D:\\Work\\DramaA', {
      platform: 'win32',
      tmpDir: 'C:\\Users\\Alice\\AppData\\Local\\Temp',
      env: winEnv
    }),
    true
  );
  assert.equal(
    shouldAutoLog('D:\\Work\\DramaA', {
      platform: 'win32',
      tmpDir: 'C:\\Users\\Alice\\AppData\\Local\\Temp',
      env: { ...winEnv, OB_AUTO_LOG: '0' }
    }),
    false
  );
  assert.equal(
    shouldAutoLog('C:\\Users\\Alice\\AppData\\Local\\Temp\\test-opt-in', {
      platform: 'win32',
      tmpDir: 'C:\\Users\\Alice\\AppData\\Local\\Temp',
      env: { ...winEnv, OB_AUTO_LOG: '1' }
    }),
    true
  );
});

test('productions: Markdown 解析与往返保留手动备注与自定义章节', () => {
  const projectDir = 'C:\\Dramas\\Sample';
  const original = [
    '## 项目概览',
    `- projectDir: ${projectDir}`,
    '- storyPath: story.md',
    '- characters: 角色甲, 角色乙',
    '',
    '## 分集记录',
    '### ep01',
    '- status: rendered',
    '- shots: 8',
    '- outputPath: ep01/ep01_final.mp4',
    '- duration: 32.5s',
    '',
    '## 制作备注',
    '镜头衔接保持暖色调。',
    '',
    '## 导演复盘',
    '第二集需要补景别变化。'
  ].join('\n');

  const parsed = parseProductionBody(original, null, { platform: 'win32' });
  assert.equal(parsed.projectDir, projectDir);
  assert.equal(parsed.storyPath, 'C:\\Dramas\\Sample\\story.md');
  assert.deepEqual(parsed.characters, ['角色甲', '角色乙']);
  assert.equal(parsed.episodes.length, 1);
  assert.equal(parsed.episodes[0].duration, 32.5);
  assert.match(parsed.notes, /镜头衔接保持暖色调/);
  assert.match(parsed.notes, /## 导演复盘/);

  const rerendered = renderProductionBody(parsed, { platform: 'win32' });
  assert.match(rerendered, /## 制作备注\n镜头衔接保持暖色调/);
  assert.match(rerendered, /## 导演复盘\n第二集需要补景别变化/);
});

test('productions: 临时目录默认跳过、OB_AUTO_LOG=1 跨集归并、保留手动备注与安全边界', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-prod-'));
  const userWiki = path.join(root, 'user-wiki');
  const dramaDir = path.join(root, '示例剧-归档测试');
  const ep1Dir = path.join(dramaDir, 'ep01');
  const ep2Dir = path.join(dramaDir, 'ep02');
  fs.mkdirSync(ep1Dir, { recursive: true });
  fs.mkdirSync(ep2Dir, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dramaDir, 'story.md'), '# 示例剧：夜雨重逢\n\n两集悬疑短剧。\n', 'utf8');
  fs.writeFileSync(path.join(dramaDir, 'cast.json'), JSON.stringify({
    主角甲: { look: '短黑发风衣' },
    主角乙: { look: '长发灰大衣' }
  }), 'utf8');
  const ep1Shots = path.join(ep1Dir, 'shots.json');
  const ep2Shots = path.join(ep2Dir, 'shots.json');
  fs.writeFileSync(ep1Shots, JSON.stringify([{ id: 's01', duration: 4, visual: '雨夜街角', characters: ['主角甲'] }]), 'utf8');
  fs.writeFileSync(ep2Shots, JSON.stringify([{ id: 's01', duration: 5, visual: '天台对峙', characters: ['主角甲', '主角乙'] }]), 'utf8');

  // Default env skips os.tmpdir() automatically so tests never pollute user wiki
  const skipped = recordProductionEvent(
    { filePath: ep1Shots, status: 'compiled', shots: 1 },
    { env: { OB_USER_WIKI_DIR: userWiki } }
  );
  assert.equal(skipped.logged, false);
  assert.equal(skipped.skipped, true);

  // Refuses writing into packaged system-wiki even with OB_AUTO_LOG=1
  const blockedSys = recordProductionEvent(
    { filePath: ep1Shots, status: 'compiled', shots: 1 },
    { env: { OB_USER_WIKI_DIR: defaultSystemWikiDir(), OB_AUTO_LOG: '1' } }
  );
  assert.equal(blockedSys.logged, false);

  const env = { OB_USER_WIKI_DIR: userWiki, OB_AUTO_LOG: '1' };

  // Episode 1 compile auto-log
  const r1 = recordProductionEvent(
    { filePath: ep1Shots, status: 'compiled', shots: 1, targetModel: 'seedance', shotsPath: ep1Shots },
    { env }
  );
  assert.equal(r1.logged, true);
  assert.equal(r1.episode, 'ep01');
  const slug = r1.key.split('/')[1];

  // User appends manual notes via ob_wiki(write, mode=append)
  runWiki({
    action: 'write',
    scope: 'user',
    category: 'productions',
    slug,
    mode: 'append',
    body: '## 制作备注\n第一集雨夜光比偏暗，第二集保持一致。'
  }, { env });

  // Episode 1 render completion updates same page and preserves manual notes
  const ep1Out = path.join(ep1Dir, 'ep01_final.mp4');
  fs.writeFileSync(ep1Out, 'fake-mp4', 'utf8');
  const r1Render = recordProductionFromTool(
    'ob_render',
    { timelinePath: path.join(ep1Dir, 'timeline.json') },
    { done: true, ok: true, preview: false, outputPath: ep1Out, duration: 42.5, res: '1080x1920' },
    { handoffPath: path.join(ep1Dir, '.ob-cache', 'handoff', 'h1.json') },
    { env }
  );
  assert.equal(r1Render.logged, true);
  assert.equal(r1Render.key, r1.key);

  // Episode 2 compile merges into the exact same drama page
  const r2 = recordProductionEvent(
    { filePath: ep2Shots, status: 'compiled', shots: 1, targetModel: 'seedance', shotsPath: ep2Shots },
    { env }
  );
  assert.equal(r2.logged, true);
  assert.equal(r2.key, r1.key);
  assert.equal(r2.episode, 'ep02');

  const page = runWiki({ action: 'read', scope: 'user', key: r1.key }, { env });
  assert.match(page.body, /第一集雨夜光比偏暗/);
  assert.match(page.body, /### ep01/);
  assert.match(page.body, /### ep02/);

  // Query via ob_wiki(action="productions")
  const found = runWiki({ action: 'productions', query: '夜雨重逢' }, { env });
  assert.equal(found.count, 1);
  assert.equal(found.productions[0].title, '示例剧：夜雨重逢');
  assert.equal(found.productions[0].exists, true);
  assert.equal(found.productions[0].latestEpisode, 'ep02');
  assert.deepEqual(found.productions[0].characters.sort(), ['主角乙', '主角甲']);
  assert.equal(found.productions[0].episodes.length, 2);
  assert.equal(found.productions[0].episodes[0].status, 'rendered');
  assert.equal(found.productions[0].episodes[0].duration, 42.5);
  assert.equal(found.productions[0].episodes[1].status, 'compiled');

  // Secrets in title/notes are blocked from auto-log
  const secRes = recordProductionEvent(
    { filePath: ep1Shots, title: 'sk-1234567890abcdefghijklmnop', status: 'compiled' },
    { env }
  );
  assert.equal(secRes.logged, false);
  assert.equal(secRes.reason, 'SECRET_BLOCKED');

  // Deleting project folder is reflected cleanly by exists: false
  fs.rmSync(dramaDir, { recursive: true, force: true });
  const afterDelete = runWiki({ action: 'productions', query: '夜雨重逢' }, { env });
  assert.equal(afterDelete.count, 1);
  assert.equal(afterDelete.productions[0].exists, false);
});

test('productions: scanDirs / OB_PROJECTS_DIR 发现存量未登记项目并去重，同时遵守 OB_ROOTS', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-scan-'));
  const userWiki = path.join(root, 'user-wiki');
  const projectsRoot = path.join(root, 'dramas');
  const legacyDir = path.join(projectsRoot, '老项目-未写wiki');
  const loggedDir = path.join(projectsRoot, '已登记项目');
  fs.mkdirSync(path.join(legacyDir, 'ep01'), { recursive: true });
  fs.mkdirSync(path.join(loggedDir, 'ep01'), { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(path.join(legacyDir, 'story.md'), '# 存量老剧\n', 'utf8');
  fs.writeFileSync(path.join(legacyDir, 'ep01', 'shots.json'), JSON.stringify([{ id: 's01', duration: 3, visual: '开场' }]), 'utf8');
  fs.writeFileSync(path.join(loggedDir, 'story.md'), '# 已登记剧\n', 'utf8');
  const loggedShots = path.join(loggedDir, 'ep01', 'shots.json');
  fs.writeFileSync(loggedShots, JSON.stringify([{ id: 's01', duration: 3, visual: '开场' }]), 'utf8');

  const env = { OB_USER_WIKI_DIR: userWiki, OB_AUTO_LOG: '1', OB_PROJECTS_DIR: projectsRoot };
  recordProductionEvent({ filePath: loggedShots, status: 'compiled', shots: 1, shotsPath: loggedShots }, { env });

  const listed = runWiki({ action: 'productions' }, { env });
  assert.equal(listed.count, 2);
  const byTitle = new Map(listed.productions.map(p => [p.title, p]));
  assert.equal(byTitle.get('已登记剧')?.source, 'wiki');
  assert.equal(byTitle.get('存量老剧')?.source, 'scanned');
  assert.equal(byTitle.get('存量老剧')?.episodes[0]?.episode, 'ep01');

  // OB_ROOTS sandbox blocks scanning outside allowed roots (and outside os.tmpdir())
  const outsideDir = path.join(os.homedir(), '__ob_nano_outside_roots_test__');
  assert.throws(() => runWiki(
    { action: 'productions', scanDirs: [outsideDir] },
    { env: { OB_USER_WIKI_DIR: userWiki, OB_ROOTS: userWiki } }
  ), err => err.code === 'FORBIDDEN');
});

test('标准 MCP stdio 与 CLI 闭环：ob_compile 自动落档后可直接 ob_wiki(productions) 查回', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-mcp-prod-'));
  const userWiki = path.join(root, 'user-wiki');
  const dramaDir = path.join(root, '剧集测试');
  const ep1Dir = path.join(dramaDir, 'ep01');
  fs.mkdirSync(ep1Dir, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dramaDir, 'story.md'), '# 跨会话续拍测试剧\n', 'utf8');
  const castPath = path.join(dramaDir, 'cast.json');
  fs.writeFileSync(castPath, JSON.stringify({ 阿明: { look: '短发夹克' } }), 'utf8');
  const shotsPath = path.join(ep1Dir, 'shots.json');
  fs.writeFileSync(shotsPath, JSON.stringify([
    { id: 's01', duration: 4, visual: '街角空镜', characters: [] },
    { id: 's02', duration: 4, visual: '阿明回头', characters: ['阿明'], line: '开始了。', speaker: '阿明' }
  ]), 'utf8');

  const mcp = spawnMcp({ OB_USER_WIKI_DIR: userWiki, OB_AUTO_LOG: '1' });
  t.after(() => mcp.child.kill());

  await mcp.request('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'prod-test', version: '1.0' } });
  mcp.notify('notifications/initialized', {});

  const compiled = await mcp.request('tools/call', {
    name: 'ob_compile',
    arguments: { shotsPath, castPath, targetModel: 'seedance', detail: 'handoff', brief: '第一集分镜已编译' }
  });
  assert.ok(!compiled.result.isError);
  const handoffPath = compiled.result.structuredContent.handoffPath;
  assert.ok(handoffPath);

  const queried = await mcp.request('tools/call', {
    name: 'ob_wiki',
    arguments: { action: 'productions', query: '跨会话续拍' }
  });
  assert.ok(!queried.result.isError);
  const prod = queried.result.structuredContent.productions[0];
  assert.equal(prod.title, '跨会话续拍测试剧');
  assert.equal(prod.exists, true);
  assert.equal(prod.episodes[0].episode, 'ep01');
  assert.equal(prod.episodes[0].handoffPath, handoffPath);

  // CLI parity: `ob-nano wiki productions`
  const cliOut = execFileSync(process.execPath, [BIN, 'wiki', 'productions', '--query', '跨会话续拍'], {
    env: { ...process.env, OB_USER_WIKI_DIR: userWiki },
    encoding: 'utf8'
  });
  const parsedCli = JSON.parse(cliOut);
  assert.equal(parsedCli.action, 'productions');
  assert.equal(parsedCli.count, 1);
  assert.equal(parsedCli.productions[0].title, '跨会话续拍测试剧');
});
