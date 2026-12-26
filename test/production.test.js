import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runFfmpeg } from '../src/ffmpeg.js';

const bin = path.resolve('bin/ob-nano.js');
const pipeline = ['inspect', 'safe_fix', 'reinspect', 'render', 'verify'];

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob nano 制作 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, OB_ROOTS: dir, OB_RENDER_SEGMENT_SEC: '0.6', OB_RENDER_BUDGET_SEC: '0' };
  const options = { cwd: dir, env, encoding: 'utf8', timeout: 90000 };
  const write = (name, value) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, JSON.stringify(value));
    return file;
  };
  // A fresh server for each invocation also proves no session state is needed.
  const rpc = (name, args, framed = false, failed = false) => {
    const json = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    const input = framed ? 'Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json : json + '\n';
    const raw = execFileSync(process.execPath, [bin, 'mcp'], { ...options, input });
    const { result } = JSON.parse(framed ? raw.split('\r\n\r\n')[1] : raw);
    assert.equal(Boolean(result.isError), failed, result.content[0].text.slice(0, 300));
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    return result.structuredContent;
  };
  return { dir, write, rpc, options };
}

test('60 镜头双帧 MCP：兼容完整回执，摘要、分页、跨进程回读与 CLI 一致', t => {
  const { dir, write, rpc, options } = project(t);
  const shots = Array.from({ length: 60 }, (_, i) => ({ id: 's' + i, duration: 4, action: '陈默翻开泛黄卷宗，抬头望向窗外', line: '这份记录被人改过。' }));
  const shotsPath = write('分镜.json', shots);
  const full = rpc('ob_compile', { shotsPath, detail: 'full' });
  const few = write('短分镜.json', shots.slice(0, 20));
  assert.deepEqual(rpc('ob_compile', { shotsPath: few }), rpc('ob_compile', { shotsPath: few, detail: 'full' }), '短分镜默认仍给全部');
  assert.ok(!fs.existsSync(path.join(dir, '.ob-cache')));
  const summary = rpc('ob_compile', { shotsPath, detail: 'summary' }, true);
  assert.equal(summary.shotCount, 60);
  const bytes = obj => Buffer.byteLength(JSON.stringify(obj));
  assert.ok(bytes(summary) < bytes(full) * 0.05);
  assert.deepEqual(JSON.parse(fs.readFileSync(summary.reportPath)), full);
  const query = { reportPath: summary.reportPath, section: 'compiled' };
  assert.deepEqual(rpc('ob_compile', { ...query, id: 's17' }).items, [full.compiled[17]]);
  const page = rpc('ob_compile', { ...query, offset: 58, limit: 4 }, true);
  assert.deepEqual(page.items, full.compiled.slice(58));
  assert.equal(page.more, false);
  const cli = execFileSync(process.execPath, [bin, 'call', 'ob_compile', write('args.json', query)], options);
  assert.deepEqual(JSON.parse(cli).items, [full.compiled[0]]);
  for (const bad of [{ limit: 25 }, { offset: -1 }, { section: '__proto__' }, { reportPath: shotsPath }]) {
    assert.equal(rpc('ob_compile', { ...query, ...bad }, false, true).error.code, 'INVALID');
  }
  fs.writeFileSync(summary.reportPath, '{"compiled":["changed"]}');
  assert.equal(rpc('ob_compile', query, false, true).error.code, 'INVALID');
  fs.unlinkSync(summary.reportPath);
  fs.symlinkSync(shotsPath, summary.reportPath);
  assert.equal(rpc('ob_compile', query, true, true).error.code, 'INVALID');
  assert.deepEqual(JSON.parse(fs.readFileSync(shotsPath)), shots);
});

test('报告拒绝凭据、越界路径与符号链接，不回显敏感文本', t => {
  const { dir, write, rpc } = project(t);
  const shotsPath = write('分镜.json', [{ action: 'sk-' + 'a'.repeat(36) }]);
  const summary = rpc('ob_compile', { shotsPath, detail: 'summary' });
  assert.equal(summary.reportError, 'SECRET_BLOCKED');
  assert.ok(!JSON.stringify(summary).includes('aaaa'));
  assert.ok(!fs.existsSync(path.join(dir, '.ob-cache')));
  const err = rpc('ob_compile', { reportPath: path.join(os.homedir(), 'outside-ob-test.json'), section: 'items' }, false, true);
  assert.equal(err.error.code, 'FORBIDDEN');
  fs.symlinkSync(dir, path.join(dir, '.ob-cache'), 'dir');
  const blocked = rpc('ob_compile', { shots: [{ action: 'test' }], detail: 'summary' });
  assert.equal(blocked.reportError, 'REPORT_UNAVAILABLE');
  assert.ok(!fs.existsSync(path.join(dir, 'reports')));
});

async function makeVideo(file, pattern) {
  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', pattern, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
}
const output = { path: '成片.mp4', resolution: '720p', fps: 24, hwAccel: 'none' };

test('批量质检、剪辑摘要和审核报告可按需读取；硬失败不渲染、不反复续调', async t => {
  const { dir, write, rpc } = project(t);
  const file = path.join(dir, '黑场.mp4');
  await makeVideo(file, 'color=black:size=160x120:rate=24:duration=1.5');
  const qc = rpc('ob_inspect', { inputs: [{ path: file, id: 'a' }, { path: file, id: 'b' }], detail: 'summary' });
  assert.equal(qc.summary.hard_fail, 2);
  assert.deepEqual(qc.flagged, [0, 1]);
  assert.equal(rpc('ob_compile', { reportPath: qc.reportPath, section: 'items', id: 'b' }).items[0].verdict, 'hard_fail');
  const timelinePath = write('timeline.json', { output, clips: [{ src: '黑场.mp4' }] });
  const args = { timelinePath, detail: 'summary' };
  const blocked = rpc('ob_render', { ...args, pipeline });
  assert.equal(blocked.reason, 'SOURCE_FAILED');
  assert.equal(blocked.pending, false);
  assert.ok(!fs.existsSync(path.join(dir, output.path)));
  assert.equal(rpc('ob_render', { ...args, pipeline: ['render'] }, false, true).error.code, 'INVALID');
  const review = rpc('ob_compile', args);
  assert.equal(review.mode, 'cut_review');
  assert.equal(typeof review.suggestedOps, 'number');
  assert.ok(!('script' in review));
  const read = rpc('ob_render', { ...args, ops: [] });
  const changed = rpc('ob_render', { ...args, ops: [{ op: 'split', at: 0.6 }], expect: read.rev });
  assert.equal(changed.clipCount, 2);
  assert.ok(!('clips' in changed));
  assert.equal(rpc('ob_compile', { reportPath: changed.reportPath, section: 'clips', offset: 1 }).items[0].n, 2);
  assert.equal(rpc('ob_render', { ...args, ops: [], expect: read.rev }, true, true).error.code, 'CONFLICT');
});

test('CLI --finish 单进程完成分段渲染，自动裁切须复检，锁定镜头交由人工判断', async t => {
  const { dir, write, rpc, options } = project(t);
  const src = path.join(dir, '镜头.mp4');
  await makeVideo(src, 'testsrc2=size=160x120:rate=24:duration=2.4,tpad=start_duration=0.96:start_mode=clone');
  const original = fs.readFileSync(src);
  const clip = { src: '镜头.mp4' };
  const timelinePath = write('timeline.json', { output, clips: [clip] });
  const timeline = fs.readFileSync(timelinePath);
  const args = { timelinePath, pipeline, detail: 'handoff' };
  const locked = write('locked.json', { output, clips: [{ ...clip, locked: true }] });
  assert.equal(rpc('ob_render', { ...args, timelinePath: locked }).reason, 'REVIEW_TRIM');
  const first = rpc('ob_render', args);
  assert.equal(first.pending, true);
  const resume = ({ handoffPath }) => rpc('ob_compile', { handoffPath });
  assert.equal(resume(first).next, 'continue_render');
  assert.equal(resume(first).pipeline, true);
  assert.ok(!('checks' in first));
  const raw = execFileSync(process.execPath, [bin, 'call', 'ob_render', write('args.json', args), '--finish'], options);
  const final = JSON.parse(raw);
  assert.equal(final.done, true);
  assert.equal(final.verified, true);
  assert.deepEqual(resume(first).changes, ['output']);
  assert.equal(resume(final).next, 'check_delivery');
  fs.unlinkSync(final.outputPath);
  assert.deepEqual(resume(final).changes, ['output']);
  assert.equal(final.repaired, 1);
  assert.ok(final.segments.reused >= 1 && final.segments.renderedThisCall > 1);
  assert.equal(rpc('ob_compile', { reportPath: final.reportPath, section: 'checks' }).items[0].recheck, 'ok');
  assert.deepEqual(fs.readFileSync(timelinePath), timeline);
  assert.deepEqual(fs.readFileSync(src), original);
});

test('交接文件跨进程、双帧和 CLI 只读恢复，60 镜只携带摘要，变动后不沿用旧建议', t => {
  const { dir, write, rpc, options } = project(t);
  const shots = Array.from({ length: 60 }, (_, i) => ({ id: 's' + i, action: '不携带这段提示词' + i }));
  const shotsPath = write("分镜 #50% '样片'.json", shots);
  const castPath = write('角色.json', {});
  const brief = '制作竖版预告，结尾待确认';
  const args = { shotsPath, castPath, detail: 'handoff', brief };
  const result = rpc('ob_compile', args, true);
  assert.equal(result.shotCount, 60);
  assert.equal(rpc('ob_compile', args).handoffPath, result.handoffPath);
  const { handoffPath } = result;
  const restored = rpc('ob_compile', { handoffPath });
  assert.equal(restored.brief, brief);
  assert.equal(restored.stage, 'storyboard');
  assert.equal(restored.stale, false);
  assert.equal(restored.next, 'select_shots');
  assert.equal(restored.summary.reportPath, result.reportPath);
  assert.ok(Buffer.byteLength(JSON.stringify(restored)) < 2048);
  assert.ok(!fs.readFileSync(handoffPath, 'utf8').includes('不携带这段提示词'));
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, [bin, 'resume', handoffPath], options)), restored);
  assert.equal(rpc('ob_compile', { reportPath: restored.summary.reportPath, section: 'compiled', id: 's17' }).items[0].id, 's17');
  assert.ok(handoffPath.includes(path.join('.ob-cache', 'reports')));
  assert.equal(rpc('ob_compile', { handoffPath, shotsPath }, false, true).error.code, 'INVALID');
  write('角色.json', { a: 'new' });
  const stale = rpc('ob_compile', { handoffPath }, true);
  assert.deepEqual(stale.changes, ['castPath']);
  assert.equal(stale.next, 'refresh_inputs');
  assert.equal(stale.summary, undefined);
  assert.throws(() => execFileSync(process.execPath, [bin, 'resume', handoffPath], options), err => err.status === 2);
  write('角色.json', {});
  fs.unlinkSync(result.reportPath);
  assert.deepEqual(rpc('ob_compile', { handoffPath }).changes, ['report']);
  fs.writeFileSync(handoffPath, '{}');
  assert.equal(rpc('ob_compile', { handoffPath }, true, true).error.code, 'INVALID');
  assert.equal(fs.readdirSync(dir).filter(n => n.endsWith('.json')).length, 2);
});

test('交接拒绝凭据、混合指令、超长说明、非缓存路径与内联数据', t => {
  const { dir, rpc, write } = project(t);
  const shotsPath = write('shots.json', [{ action: 'walk' }]);
  const detail = 'handoff';
  const secret = 'sk-' + 'x'.repeat(32);
  for (const args of [{ shotsPath, detail, brief: secret }, { shotsPath, detail, brief: '长'.repeat(481) },
    { shotsPath, detail, shots: [] }, { handoffPath: shotsPath }]) {
    const failed = rpc('ob_compile', args, false, true);
    assert.equal(failed.error.code, 'INVALID');
    assert.ok(!JSON.stringify(failed).includes(secret));
  }
  assert.ok(!fs.existsSync(path.join(dir, '.ob-cache')));
  assert.equal(rpc('ob_compile', { handoffPath: path.join(os.homedir(), 'outside-ob-test.json') }, true, true).error.code, 'FORBIDDEN');
  const bad = write('sensitive.json', [{ action: secret }]);
  const blocked = rpc('ob_compile', { shotsPath: bad, detail });
  assert.equal(blocked.handoffError, 'SECRET_BLOCKED');
  assert.equal(blocked.handoffPath, undefined);
});

test('质检与已提交剪辑可跨会话恢复，读取不重放操作，原片或时间线变化会使交接失效', async t => {
  const { dir, rpc, write } = project(t);
  const src = path.join(dir, '黑场.mp4');
  await makeVideo(src, 'color=black:size=160x120:rate=24:duration=1.5');
  const detail = 'handoff';
  const resume = ({ handoffPath }) => rpc('ob_compile', { handoffPath }, true);
  const qc = rpc('ob_inspect', { path: src, detail });
  assert.equal(resume(qc).firstFlaggedPath, src);
  assert.equal(resume(qc).next, 'review_flagged_items');
  const timelinePath = write('时间线.json', { output, clips: [{ src }] });
  const blocked = rpc('ob_render', { timelinePath, pipeline, detail });
  assert.equal(resume(blocked).next, 'review_blocked_clip');
  assert.ok(!fs.existsSync(path.join(dir, output.path)));
  const review = rpc('ob_compile', { timelinePath, detail });
  const before = resume(review);
  const ops = [{ op: 'split', at: 0.5 }];
  const args = { timelinePath, detail, expect: before.rev, ops };
  assert.equal(rpc('ob_render', { ...args, brief: 'sk-' + 'x'.repeat(32) }, false, true).error.code, 'INVALID');
  assert.equal(resume(review).stale, false);
  const edited = rpc('ob_render', args);
  const disk = fs.readFileSync(timelinePath, 'utf8');
  const after = resume(edited);
  assert.equal(after.rev, edited.rev);
  assert.equal(after.summary.clipCount, 2);
  assert.equal(after.stage, 'edit');
  assert.deepEqual(resume(edited), after);
  assert.ok(!fs.readFileSync(edited.handoffPath, 'utf8').includes('"ops"'));
  assert.equal(fs.readFileSync(timelinePath, 'utf8'), disk);
  assert.ok(resume(review).changes.includes('timelinePath'));
  assert.equal(resume(review).rev, undefined);
  fs.appendFileSync(src, 'changed');
  assert.deepEqual(resume(edited).changes, ['media']);
  assert.deepEqual(resume(qc).changes, ['media']);
});

test('预算跨进程累计实测字节，达线当次生成交接，查询和恢复不污染计数', t => {
  const { dir, write, rpc, options } = project(t);
  const shotsPath = write("分镜 #50% '样片'.json", [{ id: 's11', action: '只保存在分镜报告中的文字' }]);
  const budgetPath = write('预算.json', { run: 'episode-1', maxCalls: 2 });
  const query = () => rpc('ob_compile', { budgetPath });
  const initial = query();
  assert.equal(initial.calls, 0);
  assert.equal(initial.usage, null);
  assert.ok(!fs.existsSync(path.join(dir, '.ob-cache')));
  const args = { budgetPath, shotsPath, brief: '剪辑目标不应进入用量记录' };
  const first = rpc('ob_compile', args);
  assert.ok(first.reportPath && !first.handoffPath && !first.compiled && !first.budget);
  const second = rpc('ob_compile', args, true);
  assert.equal(second.budget.action, 'use_handoff');
  assert.deepEqual(second.budget.reasons, ['calls']);
  assert.equal(rpc('ob_compile', { handoffPath: second.handoffPath }).brief, args.brief);
  const stats = query();
  const bytes = obj => Buffer.byteLength(JSON.stringify(obj));
  assert.equal(stats.calls, 2);
  assert.equal(stats.requestBytes, 2 * bytes(args));
  assert.equal(stats.replyBytes, bytes(first) + bytes(second));
  assert.equal(stats.toolBytes, stats.requestBytes + stats.replyBytes);
  assert.deepEqual(stats, JSON.parse(execFileSync(process.execPath, [bin, 'budget', budgetPath], options)));
  const root = path.join(dir, '.ob-cache', 'usage');
  const bucket = path.join(root, fs.readdirSync(root)[0]);
  for (const file of fs.readdirSync(bucket)) {
    const record = JSON.parse(fs.readFileSync(path.join(bucket, file)));
    assert.deepEqual(Object.keys(record).sort(), ['failed', 'replyBytes', 'requestBytes', 'tool']);
  }
  write('预算.json', { run: 'episode-2', maxToolBytes: 1 });
  assert.equal(query().calls, 0);
  const third = rpc('ob_compile', { ...args, detail: 'full' });
  assert.ok(third.compiled && !third.handoffPath);
  assert.deepEqual(third.budget.reasons, ['toolBytes']);
  assert.equal(third.budget.action, 'handoff_at_boundary');
  const failed = rpc('ob_frame', { budgetPath, mode: 'tail' }, false, true);
  assert.equal(query().byTool.ob_frame.replyBytes, bytes(failed));
  assert.equal(query().failed, 1);
});

test('用量按逐次宿主记录汇总，缓存不重复计算，不把累计输入当作当前上下文', t => {
  const { write, rpc } = project(t);
  const usage = [
    { id: 'a', input_tokens: 150, output_tokens: 3, input_tokens_details: { cached_tokens: 90, cache_write_tokens: 10 } },
    { id: 'b', input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 70, cache_creation_input_tokens: 20 },
    { id: 'c', prompt_tokens: 200, completion_tokens: 5, prompt_cache_hit_tokens: 140, prompt_cache_miss_tokens: 60 }
  ];
  const config = { run: '测量', maxContextTokens: 300, maxInputTokens: 450, usage };
  const budgetPath = write('budget.json', config);
  const shotsPath = write('shots.json', [{ action: '走路' }]);
  const query = () => rpc('ob_compile', { budgetPath });
  assert.deepEqual(query().usage, { requests: 3, inputTokens: 450, outputTokens: 12, cacheReadTokens: 300, cacheWriteTokens: null });
  assert.deepEqual(query().missing, ['contextTokens']);
  assert.deepEqual(query().reasons, ['inputTokens']);
  const reply = rpc('ob_compile', { budgetPath, shotsPath });
  assert.deepEqual(reply.budget.reasons, ['inputTokens']);
  assert.ok(reply.handoffPath);
  write('budget.json', { ...config, contextTokens: 300 });
  assert.deepEqual(query().reasons, ['inputTokens', 'contextTokens']);
  assert.equal(query().usage.requests, 3);
  assert.equal(query().calls, 1);
  write('budget.json', { run: 'next', usage: [{ inputTokens: 0, outputTokens: 0 }] });
  assert.deepEqual(query().usage, { requests: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null });
  for (const bad of [[usage[0], usage[0]], [{ inputTokens: -1, outputTokens: 0 }],
    [{ ...usage[2], prompt_cache_hit_tokens: 199 }], [{ ...usage[0], input_tokens: 80 }], [{ input_tokens: 10, cache_read_input_tokens: 20 }]]) {
    write('budget.json', { run: 'next', usage: bad });
    assert.equal(rpc('ob_compile', { budgetPath }, true, true).error.code, 'INVALID');
  }
});

test('预算路径校验在修改前，达到阈值的剪辑只提交一次，不记录外部路径或凭据', async t => {
  const { dir, write, rpc } = project(t);
  const src = path.join(dir, '素材.mp4');
  await makeVideo(src, 'testsrc2=size=160x120:rate=24:duration=1.5');
  const timelinePath = write('时间线.json', { output, clips: [{ src }] });
  const original = fs.readFileSync(timelinePath);
  const budgetPath = write('budget.json', { run: 'episode', maxCalls: 0 });
  const edit = { timelinePath, budgetPath, ops: [{ op: 'split', at: 0.6 }] };
  assert.equal(rpc('ob_render', edit, true, true).error.code, 'INVALID');
  assert.deepEqual(fs.readFileSync(timelinePath), original);
  write('budget.json', { run: 'episode', maxCalls: 1 });
  const changed = rpc('ob_render', edit);
  assert.equal(changed.clipCount, 2);
  assert.equal(changed.budget.action, 'use_handoff');
  const after = fs.readFileSync(timelinePath);
  const restored = rpc('ob_compile', { handoffPath: changed.handoffPath });
  assert.equal(restored.rev, changed.rev);
  assert.deepEqual(fs.readFileSync(timelinePath), after);
  assert.equal(rpc('ob_compile', { budgetPath }).byTool.ob_render.calls, 1);
  const outside = path.join(os.homedir(), 'outside-ob-budget.json');
  assert.equal(rpc('ob_compile', { budgetPath: outside }, false, true).error.code, 'FORBIDDEN');
  const wiki = path.join(dir, 'system-wiki');
  fs.mkdirSync(wiki);
  const invalid = write(path.join('system-wiki', 'budget.json'), { run: 'x' });
  assert.equal(rpc('ob_compile', { budgetPath: invalid, shotsPath: timelinePath }, true, true).error.code, 'INVALID');
  assert.deepEqual(fs.readdirSync(wiki), ['budget.json']);
});

test('环境变量计量保留默认完整回执，拒绝符号链接目录，不在 Wiki 里落盘', t => {
  const { dir, write, rpc, options } = project(t);
  const budgetPath = write('budget.json', { run: 'env' });
  options.env.OB_BUDGET_PATH = budgetPath;
  const shotsPath = write('shots.json', [{ action: 'walk' }]);
  assert.ok(rpc('ob_compile', { shotsPath }).compiled);
  assert.equal(rpc('ob_compile', { budgetPath }).calls, 1);
  fs.renameSync(path.join(dir, '.ob-cache'), path.join(dir, 'saved'));
  fs.symlinkSync(path.join(dir, 'saved'), path.join(dir, '.ob-cache'), 'junction');
  assert.equal(rpc('ob_compile', { shotsPath }, false, true).error.code, 'INVALID');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'saved')), ['usage']);
});

// Decode independently of the producer so no compact table can silently drop a cell.
function unpack(table) {
  if (Array.isArray(table)) return table;
  return table.rows.map((row, index) => {
    assert.equal(row.length, table.cols.length);
    const item = { ...table.defaults, ...table.extras?.[index] };
    table.cols.forEach((key, column) => {
      const value = row[column];
      item[key] = table.dict?.[key] ? table.dict[key][value] : value;
    });
    return item;
  });
}

test('compact 列式分镜可还原，重复引用去重，CLI 与标准双帧回执完全一致', t => {
  const { dir, rpc, write, options } = project(t);
  const shots = Array.from({ length: 60 }, (_, i) => ({
    id: 's' + i, duration: 4, action: '从窗边走过', characters: [i % 2 ? '甲' : '乙'], line: '请进。'
  }));
  const cast = { 甲: { look: '长发', ref: 'assets/长发角色 #1.png', voice: '声线.wav' },
    乙: { look: '短发', ref: 'assets/短发角色 #2.png' } };
  fs.mkdirSync(path.join(dir, 'assets'));
  for (const file of [cast.甲.ref, cast.甲.voice, cast.乙.ref]) write(file, 'x');
  const args = { shotsPath: write('分镜.json', shots), castPath: write('角色.json', cast) };
  const full = rpc('ob_compile', { ...args, detail: 'full' });
  const request = { ...args, detail: 'compact' };
  const result = rpc('ob_compile', request, true);
  assert.ok(result.compiled.dict.refs.length === 2);
  assert.equal(result.compiled.defaults.duration, 4);
  assert.ok(!('errors' in result) && !('warnings' in result));
  assert.deepEqual(unpack(result.compiled), full.compiled);
  assert.deepEqual(result.waves, full.waves);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < Buffer.byteLength(JSON.stringify(full)) * 0.25);
  const cli = execFileSync(process.execPath, [bin, 'call', 'ob_compile', write('args.json', request)], options);
  assert.deepEqual(JSON.parse(cli), result);
  const auto = rpc('ob_compile', args);
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, [bin, 'call', 'ob_compile', write('auto.json', args)], options)), auto, '自动摘要在命令行与 MCP 一致');
  assert.ok(auto.next && !auto.compiled);
  const tiny = rpc('ob_compile', { shots: [shots[0]], cast, detail: 'compact' });
  assert.ok(Array.isArray(tiny.compiled));
});

test('compact 以 UTF-8 字节限额回退原始报告，分页不丢行，超大单项不会死循环', t => {
  const { rpc, write } = project(t);
  const shots = Array.from({ length: 25 }, (_, i) => ({ id: 's' + i, action: '第' + i + '镜走向窗外' }));
  shots.push({ id: 'long', action: '大段中文提示'.repeat(300) });
  const shotsPath = write('分镜.json', shots);
  const full = rpc('ob_compile', { shotsPath });
  const small = { detail: 'compact', maxBytes: 1024 };
  const result = rpc('ob_compile', { shotsPath, ...small });
  assert.equal(result.truncated, true);
  assert.equal(result.shotCount, 26);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 1024);
  assert.deepEqual(JSON.parse(fs.readFileSync(result.reportPath)), full);
  const query = { reportPath: result.reportPath, section: 'compiled', ...small };
  const rows = [];
  for (let i = 0; i < 26; i++) {
    const page = rpc('ob_compile', { ...query, offset: rows.length, limit: 24 }, true);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 1024);
    if (page.omitted) {
      assert.ok(page.neededBytes > 1024);
      assert.equal(page.offset, 25);
      break;
    }
    assert.ok(page.more);
    rows.push(...unpack(page.items));
  }
  assert.deepEqual(rows, full.compiled.slice(0, 25));
  const last = rpc('ob_compile', { ...query, id: 'long', maxBytes: 65536 });
  assert.deepEqual(unpack(last.items), [full.compiled[25]]);
  assert.equal(last.more, false);
  const hidden = rpc('ob_compile', { shots: [{ action: 'sk-' + 'a'.repeat(36) }], ...small });
  assert.equal(hidden.reportError, 'SECRET_BLOCKED');
  assert.ok(!JSON.stringify(hidden).includes('aaaa'));
});

test('compact 只返回本次时间线的真实变化，支持删除字段、分割、撤销、重做及版本冲突', async t => {
  const { rpc, dir, write } = project(t);
  const src = path.join(dir, '镜头.mp4');
  await makeVideo(src, 'testsrc2=size=160x120:rate=24:duration=1.5');
  const clips = Array.from({ length: 65 }, (_, i) => ({ id: 'c' + i, src, note: '原始备注' }));
  const timelinePath = write('时间线.json', { output, clips });
  const args = { timelinePath, detail: 'compact' };
  const read = rpc('ob_render', { ...args, ops: [], maxBytes: 65536 });
  assert.equal(unpack(read.clips).length, 65);
  const ops = [{ op: 'set', clip: 17, speed: 1.2, note: null }];
  const original = fs.readFileSync(timelinePath);
  assert.equal(rpc('ob_render', { ...args, ops, maxBytes: 100 }, true, true).error.code, 'INVALID');
  assert.deepEqual(fs.readFileSync(timelinePath), original);
  const edited = rpc('ob_render', { ...args, ops, expect: read.rev }, true);
  assert.deepEqual(edited.delta, [{ clip: 17, set: { speed: 1.2 }, unset: ['note'] }]);
  assert.equal(edited.previousRev, read.rev);
  assert.ok(!('clips' in edited));
  assert.equal(rpc('ob_render', { ...args, ops, expect: read.rev }, false, true).error.code, 'CONFLICT');
  const settings = rpc('ob_render', { ...args, ops: [{ op: 'settings', look: { grade: 'warm' } }] });
  assert.deepEqual(settings.delta, [{ settings: { set: { look: { grade: 'warm' } } } }]);
  const split = rpc('ob_render', { ...args, ops: [{ op: 'split', at: 0.5 }] });
  assert.equal(split.delta[0].from, 1);
  assert.equal(split.delta[0].remove, 1);
  assert.equal(split.delta[0].insert.length, 2);
  const undo = rpc('ob_render', { ...args, ops: [{ op: 'undo' }] });
  assert.equal(undo.rev, settings.rev);
  assert.equal(undo.delta[0].remove, 2);
  assert.equal(undo.delta[0].insert.length, 1);
  const redo = rpc('ob_render', { ...args, ops: [{ op: 'redo' }] });
  assert.deepEqual(redo.delta, split.delta);
  const changed = rpc('ob_render', { ...args, maxBytes: 1024, ops: [{ op: 'set', clip: 66, note: '新备注'.repeat(700) }] });
  assert.equal(changed.truncated, true);
  assert.equal(changed.deltaCount, 1);
  assert.ok(!('delta' in changed));
  const delta = rpc('ob_compile', { reportPath: changed.reportPath, section: 'delta' });
  assert.equal(delta.items[0].clip, 66);
  assert.equal(delta.items[0].set.note, '新备注'.repeat(700));
});

test('compact 质检只列异常，帧分析可以超限分页，预算达线生成正常的交接', async t => {
  const { rpc, dir, write } = project(t);
  const good = path.join(dir, '正常.mp4'), bad = path.join(dir, '黑场.mp4');
  await makeVideo(good, 'testsrc2=size=160x120:rate=24:duration=1.5');
  await makeVideo(bad, 'color=black:size=160x120:rate=24:duration=1.5');
  const inputs = [{ path: good, id: 'a' }, { path: bad, id: 'b' }];
  const qc = rpc('ob_inspect', { inputs, detail: 'compact' });
  assert.equal(qc.summary.ok, 1);
  assert.equal(qc.summary.hard_fail, 1);
  assert.equal(unpack(qc.items)[0].id, 'b');
  assert.equal(unpack(qc.items)[0].offset, 1);
  assert.equal(rpc('ob_compile', { reportPath: qc.reportPath, section: 'items', id: 'a' }).items[0].verdict, 'ok');
  const budgetPath = write('budget.json', { run: 'compact', maxCalls: 1 });
  const handoff = rpc('ob_inspect', { inputs, detail: 'compact', budgetPath });
  assert.equal(handoff.budget.action, 'use_handoff');
  const resume = rpc('ob_compile', { handoffPath: handoff.handoffPath });
  assert.equal(resume.next, 'review_flagged_items');
  assert.equal(resume.firstFlaggedPath, bad);
  const times = Array.from({ length: 12 }, (_, i) => i * 0.1);
  const outPaths = times.map((_, i) => path.join(dir, 'frame-' + i + '-'.repeat(76) + '.png'));
  const frames = rpc('ob_frame', { mode: 'times', src: good, times, outPaths, detail: 'compact', maxBytes: 1024 });
  assert.ok(frames.truncated);
  assert.equal(frames.frames, 12);
  const page = rpc('ob_compile', { reportPath: frames.reportPath, section: 'frames', offset: 4 });
  assert.equal(page.items[0].path, outPaths[4]);
});

test('标准 MCP 与 CLI：出片前合并提醒缺少的参考图和音色，写剧本阶段不报错', t => {
  const { dir, write, rpc } = project(t);
  for (const sub of ['设定 #1', 'ep01', 'elsewhere']) fs.mkdirSync(path.join(dir, sub));
  const castPath = write(path.join('设定 #1', 'cast.json'), {
    characters: {
      林晚: { look: '黑长直发', ref: 'assets/lin.png', voice: 'assets/lin.wav' },
      顾沉: { look: '短发', ref: 'https://example.com/gu.png', refs: ['asset_123'], voice: 'assets/gu.wav' },
      路人: { look: '灰外套', ref: 'assets/unused.png' }
    },
    scenes: { 办公室: { desc: '冷白顶灯', ref: 'assets/office.png' } }
  });
  const shotsPath = write(path.join('ep01', 'shots.json'), [
    { id: 's1', characters: ['林晚'], scene: '办公室', action: '抬头', line: '签了它。' },
    { id: 's2', characters: ['林晚', '顾沉'], speaker: '顾沉', scene: '办公室', action: '转身', line: '不。' }]);
  const missing = res => res.warnings.filter(w => w.code === 'MISSING_FILE');

  const first = rpc('ob_compile', { shotsPath, castPath });
  assert.equal(first.ok, true);
  const [warning, ...more] = missing(first);
  assert.deepEqual(more, [], '合并成一条');
  assert.equal(warning.id, 's1');
  assert.match(warning.msg, /找不到 4 个参考文件/);
  for (const name of ['lin.png', 'lin.wav', 'gu.wav', 'office.png']) assert.ok(warning.msg.includes(`assets/${name}`), name);
  for (const name of ['example.com', 'asset_123', 'unused.png']) assert.ok(!warning.msg.includes(name), name);

  const assets = path.join(dir, '设定 #1', 'assets');
  fs.mkdirSync(assets);
  for (const name of ['lin.png', 'lin.wav', 'office.png']) fs.writeFileSync(path.join(assets, name), 'x');
  assert.match(missing(rpc('ob_compile', { shotsPath, castPath }))[0].msg, /找不到 1 个参考文件：「顾沉」音色 assets\/gu\.wav。/);
  // The server may run outside OB_ROOTS; the folder of cast.json still decides.
  const env = { ...process.env, OB_ROOTS: [path.join(dir, '设定 #1'), path.join(dir, 'ep01')].join(path.delimiter) };
  const cli = JSON.parse(execFileSync(process.execPath, [bin, 'call', 'ob_compile', '-'], {
    cwd: path.join(dir, 'elsewhere'), env, encoding: 'utf8', input: JSON.stringify({ shotsPath, castPath }) }));
  assert.equal(missing(cli).length, 1);
  fs.writeFileSync(path.join(assets, 'gu.wav'), 'x');
  assert.deepEqual(missing(rpc('ob_compile', { shotsPath, castPath })), []);
  // Inline cast has no folder to look in.
  assert.deepEqual(missing(rpc('ob_compile', { shotsPath, cast: { 林晚: { look: 'x', ref: 'nope.png', voice: 'nope.wav' } } })), []);
});

test('标准 MCP：slice_grid 按期望画幅提醒，照常保存，不填不提醒', async t => {
  const { dir, rpc } = project(t);
  const image = async (name, size) => {
    const file = path.join(dir, name);
    await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=gray:size=${size}:d=1`, '-frames:v', '1', file]);
    return file;
  };
  const slice = (src, aspect, failed = false) => rpc('ob_frame', { mode: 'slice_grid', src, grid: { cols: 2, rows: 2, ...(aspect ? { aspect } : {}) }, out: path.join(dir, 'p.png') }, false, failed);
  const threeFour = await image('宫格 3x4.png', '1086x1448');
  const bad = slice(threeFour, '9:16');
  assert.equal(bad.panels.length, 4);
  assert.ok(bad.panels.every(p => fs.existsSync(p.path)));
  assert.match(bad.warnings[0], /543x724.*9:16/);
  assert.equal(slice(threeFour, '3:4').warnings, undefined);
  assert.equal(slice(threeFour).warnings, undefined);
  assert.equal(slice(await image('tall.png', '941x1672'), '9:16').warnings, undefined, '取整误差不提醒');
  for (const aspect of ['9x16', '0:16', 'tall']) assert.equal(slice(threeFour, aspect, true).error.code, 'INVALID');
});

test('CLI：call - 从标准输入读参数，与文件方式结果一致，错误输入给出说明', t => {
  const { write, options } = project(t);
  const args = { shots: [{ id: 's1', action: '抬头', line: '签了它。' }] };
  const run = (argv, input) => spawnSync(process.execPath, [bin, 'call', ...argv], { ...options, input });
  const viaFile = run(['ob_compile', write('参数.json', args)]);
  assert.equal(viaFile.status, 0, viaFile.stderr);
  // PowerShell may add a byte-order mark and CRLF.
  for (const text of [JSON.stringify(args), `\uFEFF${JSON.stringify(args, null, 2).replace(/\n/g, '\r\n')}\r\n`]) {
    const piped = run(['ob_compile', '-'], text);
    assert.equal(piped.status, 0, piped.stderr);
    assert.equal(piped.stdout, viaFile.stdout);
  }
  for (const [text, reason] of [['', /不是合法 JSON/], ['{oops', /不是合法 JSON/], ['[]', /JSON 对象/]]) {
    const failed = run(['ob_compile', '-'], text);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, reason);
  }
  assert.match(run(['ob_compile', '-', '--finish'], '{}').stderr, /用法/);
  assert.doesNotMatch(run(['ob_render', '-', '--finish'], '{"timelinePath":"none.json"}').stderr, /用法/);
});

test('标准 MCP：自动发现项目 .ob-budget.json、默认摘要、波次交接提示与 OB_AUTO_SUMMARY_BYTES', async t => {
  const { dir, write, rpc, options } = project(t);
  const { discoverBudgetPath } = await import('../src/budget.js');
  const epDir = path.join(dir, 'ep01');
  const assetsDir = path.join(dir, 'assets');
  fs.mkdirSync(epDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(path.join(assetsDir, 'hero.png'), 'x');
  fs.writeFileSync(path.join(assetsDir, 'hero.wav'), 'x');
  const castPath = write('cast.json', {
    characters: { 主角: { look: '蓝风衣', ref: 'assets/hero.png', voice: 'assets/hero.wav' } }
  });
  const shotsPath = write(path.join('ep01', 'shots.json'), [
    { id: 's1', duration: 4, characters: ['主角'], action: '推门进入', line: '我来了。' },
    { id: 's2', duration: 4, characters: ['主角'], action: '转身对视', line: '东西呢？' }
  ]);

  // 1) Auto-discover .ob-budget.json from nested ep01/ without passing budgetPath or detail
  const autoBudget = write('.ob-budget.json', { run: 'auto-ep01', maxCalls: 2, maxToolBytes: 32768 });
  const first = rpc('ob_compile', { shotsPath, castPath });
  assert.equal(first.shotCount, 2);
  assert.ok(first.reportPath, '自动发现预算时默认返回 summary + reportPath');
  assert.equal(first.compiled, undefined, '未显式传 full 时不返回全量 compiled');
  assert.equal(first.nextHint, 'ready_for_wave_handoff');
  assert.deepEqual(first.wavePlan, [{ wave: 1, i2v: ['s1', 's2'] }]);
  assert.equal(first.budget, undefined);

  // Explicit detail:"full" still works even when .ob-budget.json is active, and still counts toward budget
  const second = rpc('ob_compile', { shotsPath, castPath, detail: 'full' });
  assert.equal(second.compiled.length, 2);
  assert.equal(second.budget.action, 'handoff_at_boundary');
  assert.equal(second.budget.budgetPath, autoBudget);

  // Next summary call hits threshold and automatically writes handoffPath + use_handoff
  const third = rpc('ob_compile', { shotsPath, castPath });
  assert.equal(third.budget.action, 'use_handoff');
  assert.equal(third.budget.budgetPath, autoBudget);
  assert.ok(third.handoffPath && fs.existsSync(third.handoffPath));

  // Verify counters recorded under project root .ob-cache/usage
  const totals = rpc('ob_compile', { budgetPath: autoBudget });
  assert.equal(totals.calls, 3);

  // Resuming from handoffPath preserves wavePlan; mixed local + i2v waves split cleanly
  const resumedWave = rpc('ob_compile', { handoffPath: third.handoffPath });
  assert.deepEqual(resumedWave.summary.wavePlan, [{ wave: 1, i2v: ['s1', 's2'] }]);
  const mixedPath = write(path.join('ep01', 'mixed.json'), [
    { id: 's01', duration: 4, tier: 'static_25d', visual: '桌面静物特写' },
    { id: 's02', duration: 5, characters: ['主角'], action: '推门进入', line: '我来了。' },
    { id: 's03', duration: 5, characters: ['主角'], action: '转身回望', line: '别动。', dependsOn: ['s02'] }
  ]);
  const mixed = rpc('ob_compile', { shotsPath: mixedPath, castPath, detail: 'handoff' });
  assert.equal(mixed.nextHint, 'ready_for_wave_handoff');
  assert.deepEqual(mixed.wavePlan, [
    { wave: 1, i2v: ['s02'], local: ['s01'] },
    { wave: 2, i2v: ['s03'] }
  ]);

  // 2) OB_AUTO_BUDGET=0 disables auto discovery
  assert.equal(discoverBudgetPath({ shotsPath }, { roots: [dir], env: { OB_AUTO_BUDGET: '0' } }), null);

  // 3) OB_ROOTS boundary prevents ascending outside allowed root; wiki paths & Windows separators stay safe
  assert.equal(discoverBudgetPath({ shotsPath }, { roots: [epDir], env: {} }), null);
  assert.equal(discoverBudgetPath({ shotsPath: 'C:\\drama\\system-wiki\\shots.json' }, { roots: null, env: {}, pathApi: path.win32 }), null);

  // 4) Symlink .ob-budget.json is ignored; corrupt .ob-budget.json does not block execution
  fs.unlinkSync(autoBudget);
  const decoy = write('decoy.json', { run: 'decoy', maxCalls: 1 });
  fs.symlinkSync(decoy, autoBudget);
  assert.equal(discoverBudgetPath({ shotsPath }, { roots: [dir], env: {} }), null);
  fs.unlinkSync(autoBudget);

  fs.writeFileSync(autoBudget, '{corrupt json');
  const degraded = rpc('ob_compile', { shotsPath, castPath });
  assert.equal(degraded.budgetError, 'INVALID_AUTO_BUDGET');
  assert.equal(degraded.compiled.length, 2, '损坏的自动预算不阻断主流程');
  fs.unlinkSync(autoBudget);

  // 5) OB_AUTO_SUMMARY_BYTES spills oversized default reply to summary without a budget file
  options.env.OB_AUTO_SUMMARY_BYTES = '512';
  const spilled = rpc('ob_compile', { shotsPath, castPath });
  assert.ok(spilled.reportPath, '超过 OB_AUTO_SUMMARY_BYTES 自动降级 summary');
  assert.equal(spilled.compiled, undefined);
  assert.equal(spilled.nextHint, 'ready_for_wave_handoff');
  const explicitFull = rpc('ob_compile', { shotsPath, castPath, detail: 'full' });
  assert.equal(explicitFull.compiled.length, 2, '显式 detail:full 仍保留全量');
  delete options.env.OB_AUTO_SUMMARY_BYTES;

  // 6) Without any setting only a long storyboard does this, and says where the rows are
  const many = Array.from({ length: 60 }, (_, i) => ({ id: `n${i + 1}`, duration: 4, action: `林夏慢慢走向靠窗的座位，停顿片刻，第 ${i + 1} 次回头`, characters: ['林夏'], ...(i === 40 && { dependsOn: ['n99'] }) }));
  const longPath = write('long.json', { shots: many });
  const long = rpc('ob_compile', { shotsPath: longPath });
  assert.equal(long.compiled, undefined);
  assert.deepEqual([long.shotCount, long.errors], [60, 1]);
  assert.match(long.next, /errors 1, .*compiled 60/);
  assert.ok(Buffer.byteLength(JSON.stringify(long)) < 1500);
  assert.equal(rpc('ob_compile', { reportPath: long.reportPath, section: 'errors' }).items[0].id, 'n41');
  assert.equal(rpc('ob_compile', { reportPath: long.reportPath, section: 'compiled', offset: 48, limit: 24 }).items.length, 12);
  assert.equal(rpc('ob_compile', { shotsPath: longPath, detail: 'full' }).compiled.length, 60);
  assert.equal(rpc('ob_compile', { shots: many }).compiled.length, 60, '直接传入的分镜没有可放报告的项目文件夹，保留全量');
  options.env.OB_AUTO_SUMMARY_BYTES = '0';
  assert.equal(rpc('ob_compile', { shotsPath: longPath }).compiled.length, 60, '0 关闭自动摘要');
  delete options.env.OB_AUTO_SUMMARY_BYTES;
  // No report can be saved: the rows must not be lost.
  fs.rmSync(path.join(dir, '.ob-cache'), { recursive: true, force: true });
  fs.rmSync(path.join(path.dirname(longPath), '.ob-cache'), { recursive: true, force: true });
  fs.writeFileSync(path.join(path.dirname(longPath), '.ob-cache'), 'not a folder');
  assert.equal(rpc('ob_compile', { shotsPath: longPath }).compiled.length, 60);
});

test('标准 MCP 与 CLI：角色、说话人、服装与场景拼写相近时给出候选提示，不误报自由场景', t => {
  const { write, rpc, options } = project(t);
  const castPath = write('cast.json', {
    characters: {
      林夏: { look: '黑色短发，米色风衣', ref: 'lin.png', outfits: { 职场: { look: '白衬衫' } } },
      周野: { look: '深灰夹克', ref: 'zhou.png' }
    },
    scenes: {
      咖啡馆: { desc: '靠窗卡座暖光', ref: 'cafe.png' }
    }
  });
  write('lin.png', 'x');
  write('zhou.png', 'x');
  write('cafe.png', 'x');
  const shotsPath = write('shots.json', [
    { id: 's01', duration: 4, characters: ['林厦'], scene: '咖啡管', action: '推门进来' },
    { id: 's02', duration: 4, characters: ['林夏'], speaker: '林厦', wear: { 林夏: '职常' }, scene: '雨夜街头', action: '回头', line: '别走。' }
  ]);
  const req = { shotsPath, castPath, detail: 'full' };
  const mcpRes = rpc('ob_compile', req);
  const cliRes = JSON.parse(execFileSync(process.execPath, [bin, 'call', 'ob_compile', write('req.json', req)], options));
  assert.deepEqual(cliRes, mcpRes);

  const by = (id, code) => mcpRes.warnings.find(w => w.id === id && w.code === code);
  assert.match(by('s01', 'MISSING_CAST_REF').msg, /是不是「林夏」？.*不会带入外貌与参考图/);
  assert.match(by('s01', 'MISSING_SCENE_REF').msg, /是不是「咖啡馆」？/);
  assert.match(by('s02', 'SPEAKER_NOT_IN_SHOT').msg, /是不是「林夏」？/);
  assert.match(by('s02', 'OUTFIT_UNKNOWN').msg, /是不是「职场」？可选：职场/);
  assert.equal(by('s02', 'MISSING_SCENE_REF'), undefined, '非相近自由场景名不误报');
});

test('CLI 零 Schema 自发现：schema、skills list/read 与 MCP 等价，--json 与 OB_CLI_JSON_ERRORS 输出结构化错误', t => {
  const { options } = project(t);
  const runCli = (args, { input, env } = {}) => spawnSync(process.execPath, [bin, ...args], {
    ...options,
    env: { ...options.env, ...env },
    ...(input !== undefined ? { input } : {})
  });

  // schema [tool] matches MCP TOOLS definition
  const allSchema = JSON.parse(runCli(['schema']).stdout);
  assert.equal(allSchema.length, 8);
  const oneSchema = JSON.parse(runCli(['schema', 'ob_compile']).stdout);
  assert.equal(oneSchema.name, 'ob_compile');
  assert.deepEqual(oneSchema, allSchema.find(x => x.name === 'ob_compile'));

  // skills list & read match catalog and SKILL.md
  const skills = JSON.parse(runCli(['skills', 'list']).stdout);
  assert.ok(skills.length >= 4);
  assert.ok(skills.some(s => s.dir === 'ob-nano' && s.uri === 'ob-nano://skills/ob-nano'));
  const rawSkill = runCli(['skills', 'read', 'ob-nano']);
  assert.equal(rawSkill.status, 0);
  assert.match(rawSkill.stdout, /ob_compile/);
  const jsonSkill = JSON.parse(runCli(['skills', 'read', 'ob-nano://skills/ob-nano', '--json']).stdout);
  assert.equal(jsonSkill.uri, 'ob-nano://skills/ob-nano');
  assert.equal(jsonSkill.text, rawSkill.stdout);

  // --json and OB_CLI_JSON_ERRORS=1 return MCP-compatible error JSON on stderr
  const badTool = runCli(['schema', 'no_such_tool', '--json']);
  assert.equal(badTool.status, 1);
  assert.equal(JSON.parse(badTool.stderr).error.code, 'NOT_FOUND');

  const badSkill = runCli(['skills', 'read', '../package.json', '--json']);
  assert.equal(badSkill.status, 1);
  assert.equal(JSON.parse(badSkill.stderr).error.code, 'NOT_FOUND');

  const badCall = runCli(['call', 'ob_compile', '-', '--json'], { input: '{bad' });
  assert.equal(badCall.status, 1);
  assert.equal(JSON.parse(badCall.stderr).error.code, 'INVALID');

  const envJsonErr = runCli(['call', 'ob_compile', '-'], { input: '[]', env: { OB_CLI_JSON_ERRORS: '1' } });
  assert.equal(envJsonErr.status, 1);
  assert.equal(JSON.parse(envJsonErr.stderr).error.code, 'INVALID');
});

test('标准 MCP stdio：预算触线回执带出 calls 与 failed，绝对锚点目录解析相对输出路径', t => {
  const { dir, write, options } = project(t);
  const unrelatedCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-other-cwd-'));
  t.after(() => fs.rmSync(unrelatedCwd, { recursive: true, force: true }));
  const epDir = path.join(dir, 'ep03');
  fs.mkdirSync(epDir, { recursive: true });
  const budgetPath = write(path.join('ep03', '.ob-budget.json'), { run: 'anchor-test', maxCalls: 2 });
  const rpcFromOtherCwd = (name, args, failed = false) => {
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n';
    const raw = execFileSync(process.execPath, [bin, 'mcp'], { ...options, cwd: unrelatedCwd, input });
    const { result } = JSON.parse(raw);
    assert.equal(Boolean(result.isError), failed, result.content[0].text.slice(0, 300));
    return JSON.parse(result.content[0].text);
  };

  // 1) Record 1 failed call first, then hit maxCalls=2 and verify budget hint reports both calls and failed.
  rpcFromOtherCwd('ob_frame', { budgetPath, mode: 'tail' }, true);
  // 2) Call ob_synth from an unrelated process cwd using absolute budgetPath + relative out path.
  const synth = rpcFromOtherCwd('ob_synth', { mode: 'sfx', sfxKind: 'impact', duration: 0.4, out: 'hit.wav', budgetPath });
  const expectedOut = path.join(epDir, 'hit.wav');
  assert.equal(synth.out, expectedOut);
  assert.ok(fs.existsSync(expectedOut), '相对 out 应解析到 budgetPath 所在项目目录而非进程 cwd');
  assert.ok(!fs.existsSync(path.join(unrelatedCwd, 'hit.wav')));
  assert.equal(synth.budget.calls, 2);
  assert.equal(synth.budget.failed, 1);
  assert.deepEqual(synth.budget.reasons, ['calls']);
});
