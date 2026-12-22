import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runWiki } from '../src/wiki.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin/ob-nano.js');

test('ob_wiki: write / INDEX.md / LOG.md / append / section read / forget 全闭环', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-wiki-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { OB_WIKI_DIR: dir };

  const w1 = runWiki({
    action: 'write',
    category: 'preferences',
    slug: 'short-drama-style',
    title: '短剧默认出片口径',
    tags: ['video', 'seedance'],
    summary: '默认 9:16、Seedance 2.5、沿用原声无额外配乐',
    body: '## 画面与模型\n默认 Seedance 2.5，9:16 竖屏。\n\n## 声音\n沿用原声，不加额外配乐。'
  }, { env });
  assert.equal(w1.key, 'preferences/short-drama-style');
  assert.ok(fs.existsSync(path.join(dir, 'INDEX.md')));
  assert.ok(fs.existsSync(path.join(dir, 'LOG.md')));

  // Append merges tags and appends body
  runWiki({
    action: 'write',
    category: 'preferences',
    slug: 'short-drama-style',
    mode: 'append',
    tags: ['subtitle'],
    body: '## 字幕\n使用 VAD 对齐软字幕。'
  }, { env });

  const idx = runWiki({ action: 'index' }, { env });
  assert.equal(idx.count, 1);
  assert.deepEqual(idx.pages[0].tags.sort(), ['seedance', 'subtitle', 'video']);

  // Section-targeted read saves context tokens
  const sec = runWiki({ action: 'read', key: 'preferences/short-drama-style', section: '声音' }, { env });
  assert.match(sec.body, /沿用原声/);
  assert.doesNotMatch(sec.body, /Seedance 2\.5/);

  // Forget deletes page and updates INDEX.md
  const del = runWiki({ action: 'forget', category: 'preferences', slug: 'short-drama-style' }, { env });
  assert.equal(del.deleted, true);
  assert.equal(del.totalPages, 0);
  assert.equal(runWiki({ action: 'index' }, { env }).count, 0);
});

test('ob_wiki: 分层覆盖（project > global）、grep/正则/工作区同步检索与 lint 断链巡检', t => {
  const globalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-wiki-g-'));
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-wiki-p-'));
  t.after(() => {
    fs.rmSync(globalDir, { recursive: true, force: true });
    fs.rmSync(projectDir, { recursive: true, force: true });
  });
  const env = { OB_WIKI_DIR: globalDir };

  // Global preference
  runWiki({
    action: 'write',
    category: 'preferences',
    slug: 'audio',
    title: '全局音频偏好',
    tags: ['audio'],
    body: '默认配乐音量 0.14，开人声压低。'
  }, { env });

  // Project override for same slug + entity with wikilink to missing page
  runWiki({
    action: 'write',
    scope: 'project',
    projectDir,
    category: 'preferences',
    slug: 'audio',
    title: '黑鸦高校音频口径',
    tags: ['audio', 'heiya'],
    body: '本项目严格沿用原声，不加额外配乐。参考 [[entities/linche]] 与 [[entities/missing-char]]。'
  }, { env });

  runWiki({
    action: 'write',
    scope: 'project',
    projectDir,
    category: 'entities',
    slug: 'linche',
    title: '林澈角色卡',
    tags: ['character'],
    body: '黑发深蓝校服外套，左耳细银钉。'
  }, { env });

  // Plain workspace file for includeWorkspace grep
  fs.writeFileSync(path.join(projectDir, 'story.md'), '# 第 6 集\n医务室玻璃碎裂，针剂线索暴露。\n', 'utf8');

  // Merged read should prefer project scope
  const merged = runWiki({ action: 'read', key: 'preferences/audio', projectDir }, { env });
  assert.equal(merged.scope, 'project');
  assert.match(merged.body, /严格沿用原声/);

  // Multi-term + workspace grep
  const hitWs = runWiki({
    action: 'search',
    query: '针剂 医务室',
    projectDir,
    includeWorkspace: true
  }, { env });
  assert.ok(hitWs.results.some(r => r.source === 'workspace' && r.path === 'story.md'));

  // Regex search
  const hitRe = runWiki({ action: 'search', query: '黑发.*校服', regex: true, projectDir }, { env });
  assert.equal(hitRe.results[0].key, 'entities/linche');

  // Lint catches broken link [[entities/missing-char]]
  const lint = runWiki({ action: 'lint', scope: 'project', projectDir }, { env });
  assert.equal(lint.indexRebuilt, true);
  assert.ok(lint.brokenLinks.some(b => b.target === 'entities/missing-char'));
});

test('ob_wiki: 密钥防泄密拦截、路径穿越防御与 CLI 直接调用', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-wiki-sec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { OB_WIKI_DIR: dir };

  assert.throws(() => runWiki({
    action: 'write',
    category: 'config',
    slug: 'keys',
    body: 'api_key = sk-proj-abcdefghijklmnopqrstuvwxyz123456'
  }, { env }), err => err.code === 'SECRET_BLOCKED');

  assert.throws(() => runWiki({
    action: 'write',
    category: 'config',
    slug: '../escape',
    body: 'nope'
  }, { env }), err => err.code === 'INVALID');

  // Direct CLI invocation
  const out = execFileSync(process.execPath, [
    '--no-warnings', BIN, 'wiki', 'write',
    '--category', 'skills',
    '--slug', 'hook-rule',
    '--title', '前三秒钩子',
    '--tags', 'hook,drama',
    '--body', '开场第 1 秒直接给冲突动作。'
  ], { env: { ...process.env, OB_WIKI_DIR: dir }, encoding: 'utf8' });
  const parsed = JSON.parse(out);
  assert.equal(parsed.key, 'skills/hook-rule');
});
