import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { defaultSystemWikiDir, listPreferenceSummaries, runWiki } from '../src/wiki.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin/ob-nano.js');

test('ob_wiki: 系统只读 Wiki 与用户自用 Wiki 严格分离，支持覆盖与只读拦截', t => {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-user-wiki-'));
  t.after(() => fs.rmSync(userDir, { recursive: true, force: true }));
  const env = { OB_USER_WIKI_DIR: userDir };

  // 1) Read-only packaged system wiki is visible by default without polluting user dir
  const sysIdx = runWiki({ action: 'index', scope: 'system' }, { env });
  assert.ok(sysIdx.count >= 4);
  assert.ok(sysIdx.pages.every(p => p.scope === 'system' && p.readOnly === true));
  assert.ok(sysIdx.pages.some(p => p.key === 'skills/short-drama-sop'));

  const sysLint = runWiki({ action: 'lint', scope: 'system' }, { env });
  assert.equal(sysLint.readOnly, true);
  assert.equal(sysLint.indexRebuilt, false);
  assert.equal(sysLint.brokenLinks.length, 0);

  // 2) Refuses writing or forgetting packaged system wiki
  assert.throws(() => runWiki({
    action: 'write',
    scope: 'system',
    category: 'skills',
    slug: 'illegal-write',
    body: 'should fail'
  }, { env }), err => err.code === 'FORBIDDEN');

  assert.throws(() => runWiki({
    action: 'forget',
    scope: 'system',
    category: 'skills',
    slug: 'short-drama-sop'
  }, { env }), err => err.code === 'FORBIDDEN');

  // 3) Refuses misconfigured OB_WIKI_DIR pointing into packaged system-wiki/
  assert.throws(() => runWiki({
    action: 'write',
    scope: 'user',
    category: 'preferences',
    slug: 'bad-target',
    body: 'must never touch system-wiki'
  }, { env: { OB_WIKI_DIR: defaultSystemWikiDir() } }), err => err.code === 'FORBIDDEN');

  // 4) Writing same key in user layer cleanly overrides system layer on merged read
  runWiki({
    action: 'write',
    scope: 'user',
    category: 'skills',
    slug: 'short-drama-sop',
    title: '个人定制短剧流程',
    tags: ['custom'],
    body: '个人覆盖版流程内容。'
  }, { env });

  const mergedRead = runWiki({ action: 'read', key: 'skills/short-drama-sop' }, { env });
  assert.equal(mergedRead.scope, 'user');
  assert.equal(mergedRead.readOnly, false);
  assert.match(mergedRead.body, /个人覆盖版/);

  // Packaged system layer stays untouched
  const sysRead = runWiki({ action: 'read', scope: 'system', key: 'skills/short-drama-sop' }, { env });
  assert.equal(sysRead.scope, 'system');
  assert.match(sysRead.body, /5-Step Flow/);
});

test('ob_wiki: 用户自用层 write / INDEX.md / LOG.md / append / section read / forget 全闭环', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-wiki-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { OB_WIKI_DIR: dir };

  const w1 = runWiki({
    action: 'write',
    category: 'preferences',
    slug: 'short-drama-style',
    title: '短剧默认出片口径',
    tags: ['video', 'seedance'],
    summary: '默认 9:16、Seedance、沿用原声无额外配乐',
    body: '## 画面与模型\n默认 9:16 竖屏。\n\n## 声音\n沿用原声，不加额外配乐。'
  }, { env });
  assert.equal(w1.scope, 'user');
  assert.equal(w1.key, 'preferences/short-drama-style');
  assert.ok(fs.existsSync(path.join(dir, 'INDEX.md')));
  assert.ok(fs.existsSync(path.join(dir, 'LOG.md')));

  runWiki({
    action: 'write',
    category: 'preferences',
    slug: 'short-drama-style',
    mode: 'append',
    tags: ['subtitle'],
    body: '## 字幕\n使用 VAD 对齐软字幕。'
  }, { env });

  const idx = runWiki({ action: 'index', scope: 'user' }, { env });
  assert.equal(idx.count, 1);
  assert.deepEqual(idx.pages[0].tags.sort(), ['seedance', 'subtitle', 'video']);

  const sec = runWiki({ action: 'read', scope: 'user', key: 'preferences/short-drama-style', section: '声音' }, { env });
  assert.match(sec.body, /沿用原声/);
  assert.doesNotMatch(sec.body, /9:16/);

  const del = runWiki({ action: 'forget', category: 'preferences', slug: 'short-drama-style' }, { env });
  assert.equal(del.deleted, true);
  assert.equal(del.totalPages, 0);
  assert.equal(runWiki({ action: 'index', scope: 'user' }, { env }).count, 0);
});

test('ob_wiki: 分层覆盖（project > user > system）、grep/正则/工作区同步检索与 lint 断链巡检', t => {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-wiki-u-'));
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-wiki-p-'));
  t.after(() => {
    fs.rmSync(userDir, { recursive: true, force: true });
    fs.rmSync(projectDir, { recursive: true, force: true });
  });
  const env = { OB_WIKI_DIR: userDir };

  runWiki({
    action: 'write',
    scope: 'user',
    category: 'preferences',
    slug: 'audio',
    title: '全局音频偏好',
    tags: ['audio'],
    body: '默认配乐音量 0.14，开人声压低。'
  }, { env });

  runWiki({
    action: 'write',
    scope: 'project',
    projectDir,
    category: 'preferences',
    slug: 'audio',
    title: '示例剧音频口径',
    tags: ['audio', 'demo'],
    body: '本项目严格沿用原声，不加额外配乐。参考 [[entities/hero-a]] 与 [[entities/missing-char]]。'
  }, { env });

  runWiki({
    action: 'write',
    scope: 'project',
    projectDir,
    category: 'entities',
    slug: 'hero-a',
    title: '主角A角色卡',
    tags: ['character'],
    body: '短黑发深蓝风衣，左袖银色袖扣。'
  }, { env });

  fs.writeFileSync(path.join(projectDir, 'story.md'), '# 第 1 集\n雨夜天台玻璃碎裂，神秘档案线索暴露。\n', 'utf8');

  const merged = runWiki({ action: 'read', key: 'preferences/audio', projectDir }, { env });
  assert.equal(merged.scope, 'project');
  assert.match(merged.body, /严格沿用原声/);

  const hitWs = runWiki({
    action: 'search',
    query: '档案 天台',
    projectDir,
    includeWorkspace: true
  }, { env });
  assert.ok(hitWs.results.some(r => r.source === 'workspace' && r.path === 'story.md'));

  const hitRe = runWiki({ action: 'search', query: '短黑发.*风衣', regex: true, projectDir }, { env });
  assert.equal(hitRe.results[0].key, 'entities/hero-a');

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

  const out = execFileSync(process.execPath, [
    '--no-warnings', BIN, 'wiki', 'write',
    '--category', 'skills',
    '--slug', 'hook-rule',
    '--title', '前三秒钩子',
    '--tags', 'hook,drama',
    '--body', '开场第 1 秒直接给冲突动作。'
  ], { env: { ...process.env, OB_WIKI_DIR: dir }, encoding: 'utf8' });
  const parsed = JSON.parse(out);
  assert.equal(parsed.scope, 'user');
  assert.equal(parsed.key, 'skills/hook-rule');
});

test('ob_wiki: 临时笔记 expires 过期隔离、重复标题 lint 巡检与清除过期时间', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-wiki-exp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { OB_WIKI_DIR: dir };
  const beforeExpiry = Date.parse('2026-05-01T12:00:00Z');
  const afterExpiry = Date.parse('2026-06-15T12:00:00Z');

  assert.throws(() => runWiki({
    action: 'write',
    category: 'skills',
    slug: 'bad-date',
    expires: '2026-02-30',
    body: 'invalid calendar date'
  }, { env }), err => err.code === 'INVALID');

  const w = runWiki({
    action: 'write',
    category: 'preferences',
    slug: 'temp-workaround',
    title: '临时绕行',
    expires: '2026-06-01',
    body: '模型当前版本尾帧偏暗，临时多留 0.3 秒。'
  }, { env, nowMs: beforeExpiry });
  assert.equal(w.expires, '2026-06-01');

  // Before expiry: visible in search and preference summaries
  assert.equal(runWiki({ action: 'search', scope: 'user', query: '尾帧偏暗' }, { env, nowMs: beforeExpiry }).totalMatches, 1);
  assert.equal(listPreferenceSummaries(dir, { nowMs: beforeExpiry }).length, 1);

  // After expiry: hidden from default search and preference summaries, visible with includeExpired / read / lint
  const hidden = runWiki({ action: 'search', scope: 'user', query: '尾帧偏暗' }, { env, nowMs: afterExpiry });
  assert.equal(hidden.totalMatches, 0);
  assert.equal(hidden.skippedExpired, 1);
  assert.equal(listPreferenceSummaries(dir, { nowMs: afterExpiry }).length, 0);

  const shown = runWiki({ action: 'search', scope: 'user', query: '尾帧偏暗', includeExpired: true }, { env, nowMs: afterExpiry });
  assert.equal(shown.totalMatches, 1);
  assert.equal(shown.results[0].expired, true);

  const readExp = runWiki({ action: 'read', scope: 'user', key: 'preferences/temp-workaround' }, { env, nowMs: afterExpiry });
  assert.equal(readExp.expired, true);

  // Duplicate title in same category detected by lint
  runWiki({
    action: 'write',
    category: 'preferences',
    slug: 'temp-workaround-2',
    title: '临时绕行',
    body: '另一份同名偏好。'
  }, { env, nowMs: afterExpiry });

  const lint = runWiki({ action: 'lint', scope: 'user' }, { env, nowMs: afterExpiry });
  assert.equal(lint.expired.length, 1);
  assert.equal(lint.expired[0].key, 'preferences/temp-workaround');
  assert.equal(lint.duplicateTitles.length, 1);
  assert.deepEqual(lint.duplicateTitles[0].keys.sort(), ['preferences/temp-workaround', 'preferences/temp-workaround-2']);

  // Clearing expires makes the note active again
  const cleared = runWiki({
    action: 'write',
    category: 'preferences',
    slug: 'temp-workaround',
    mode: 'append',
    expires: '',
    body: '已升级为长期规则。'
  }, { env, nowMs: afterExpiry });
  assert.equal(cleared.expires, undefined);
  assert.equal(runWiki({ action: 'search', scope: 'user', query: '尾帧偏暗' }, { env, nowMs: afterExpiry }).totalMatches, 1);
});
