// Opt-in local snapshots. Reads are limited to named arrays in content-addressed reports.
import fs from 'node:fs';
import path from 'node:path';
import { hashKey, writeJsonCache } from './cache.js';
import { detectSecrets, need, readJsonFile, resolveSafePath, samePath } from './security.js';

const SECTIONS = new Set(['compiled', 'waves', 'errors', 'warnings', 'items', 'issues', 'script',
  'framing', 'visualIssues', 'deliveryChecks', 'suggestedOps', 'transcriptsMissing', 'clips', 'qcWarnings', 'checks', 'delta', 'scenes', 'cuts', 'matches', 'frames', 'panels']);
const MAX_BYTES = 32 * 1024 * 1024;

function reportDir(base, create) {
  let dir = resolveSafePath(base, { mustExist: true });
  need(!fs.realpathSync(dir).split(path.sep).some(part => part.toLowerCase() === 'system-wiki'), '系统 Wiki 禁止写入报告');
  for (const part of ['.ob-cache', 'reports']) {
    dir = resolveSafePath(path.join(dir, part));
    if (create && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    need(fs.lstatSync(dir).isDirectory(), '报告目录不允许符号链接');
  }
  return dir;
}

// Only typed, bounded JSON snapshots below the project cache may be opened.
export function readSnapshot(reportPath, handoff = false) {
  const file = resolveSafePath(reportPath, { mustExist: true });
  const name = path.basename(file);
  const pattern = handoff ? /^handoff-[a-f0-9]{32}\.json$/ : /^ob_(compile|inspect|render|frame)-[a-f0-9]{32}\.json$/;
  need(pattern.test(name), '无效的报告文件名');
  const base = path.dirname(path.dirname(path.dirname(file)));
  need(samePath(path.dirname(file), reportDir(base, false)), '只允许读取 .ob-cache/reports 下的报告');
  const st = fs.lstatSync(file);
  need(st.isFile() && st.size <= (handoff ? 65536 : MAX_BYTES), '无效或过大的报告');
  let data;
  try { data = readJsonFile(file); }
  catch { need(false, '无法解析报告'); }
  need(name.endsWith('-' + hashKey(data, 32) + '.json'), '报告校验失败');
  return data;
}

export function saveSnapshot(base, prefix, data) {
  const dir = reportDir(base, true);
  const file = path.join(dir, prefix + '-' + hashKey(data, 32) + '.json');
  if (fs.existsSync(file)) {
    const stat = fs.lstatSync(file);
    need(stat.isFile() && stat.size <= MAX_BYTES && fs.readFileSync(file, 'utf8') === JSON.stringify(data) + '\n', '报告冲突');
  } else writeJsonCache(file, data);
  return file;
}

export function readReport({ reportPath, section, id, offset = 0, limit = 1 }) {
  need(SECTIONS.has(section), '请指定有效的报告 section');
  need(Number.isSafeInteger(offset) && offset >= 0 && Number.isInteger(limit) && limit > 0 && limit <= 24,
    'offset 须为非负整数，limit 须为 1–24');
  const data = readSnapshot(reportPath);
  need(Array.isArray(data?.[section]), '报告中无此列表');
  const rows = id === undefined ? data[section] : data[section].filter(row => row?.id === id || (section === 'script' && String(row?.id) === id));
  const items = rows.slice(offset, offset + limit);
  return { section, total: rows.length, offset, items, more: offset + items.length < rows.length };
}

// Lists of a result that can be paged, with their lengths: "errors 2, compiled 60".
export const listSections = data => Object.keys(data).filter(key => SECTIONS.has(key) && Array.isArray(data[key]) && data[key].length)
  .map(key => `${key} ${data[key].length}`).join(', ');

function summarize(data, tool) {
  if (tool === 'ob_frame') {
    const { mode, ok, sheetPath, out, cutCount, duration, searched } = data;
    const summary = { mode, ok, sheetPath, out, cutCount, duration, searched };
    for (const key of ['scenes', 'cuts', 'matches', 'frames', 'panels']) {
      if (Array.isArray(data[key])) summary[key] = data[key].length;
    }
    return summary;
  }
  if (data.compiled) {
    const { ok, shotCount, tierSummary, targetModel, aspect, errors, warnings, waves } = data;
    const readyForWaveHandoff = ok && errors.length === 0 &&
      !warnings.some(w => w.code === 'MISSING_FILE') &&
      (tierSummary?.i2v || 0) >= 2;
    let wavePlan;
    if (readyForWaveHandoff && Array.isArray(waves) && waves.length > 0 && shotCount <= 36) {
      const tierById = new Map(data.compiled.map(s => [s.id, s.tier]));
      const candidate = waves.map((w, idx) => {
        const ids = Array.isArray(w) ? w : (Array.isArray(w?.shotIds) ? w.shotIds : []);
        const i2v = ids.filter(id => tierById.get(id) === 'i2v');
        const local = ids.filter(id => tierById.get(id) !== 'i2v');
        return { wave: idx + 1, ...(i2v.length ? { i2v } : {}), ...(local.length ? { local } : {}) };
      });
      if (Buffer.byteLength(JSON.stringify(candidate)) <= 600) wavePlan = candidate;
    }
    return {
      ok, shotCount, tierSummary, targetModel, aspect,
      errors: errors.length, warnings: warnings.length, waveCount: waves.length,
      ...(readyForWaveHandoff ? { nextHint: 'ready_for_wave_handoff' } : {}),
      ...(wavePlan ? { wavePlan } : {})
    };
  }
  if (data.mode === 'cut_review') {
    const { mode, score, duration, clipCount, counts, suggestedOps, transcriptsMissing } = data;
    const { rev, scriptRev, speechCutSeconds, needsChoice, maxSeconds } = data;
    return { mode, score, duration, clipCount, counts, rev, scriptRev, speechCutSeconds, needsChoice, maxSeconds, suggestedOps: suggestedOps.length, transcriptsMissing: transcriptsMissing?.length || 0 };
  }
  if (data.mode === 'script_cut') {
    const { script, suggestedOps, next, ...rest } = data;
    return { ...rest, lines: script.length, retaken: script.filter(l => l.takes > 1).length, suggestedOps: suggestedOps.length };
  }
  if (data.items) {
    const { contactSheet, summary, items, lineCheck, faceCheck, missing, picked } = data;
    const flagged = items.flatMap((item, offset) => item.verdict !== 'ok' || item.issues?.length ? [offset] : []);
    return { contactSheet, summary, ...(lineCheck && { lineCheck }), ...(faceCheck && { faceCheck }), ...(missing && { missing }), ...(picked && { picked }), flagged };
  }
  const { clips, timeline, checks, deliveryChecks, framing, visualIssues, warnings, qcWarnings, delta, suggestedOps, next, renderPlan, manifest, ...rest } = data;
  const blockedClips = (checks || []).filter(check => check.blocked).map(check => check.clip);
  return { ...rest, ...(renderPlan && { windowCount: renderPlan.windowCount }),
    ...(manifest && { manifest: { outputDigest: manifest.outputDigest, timelineRev: manifest.timelineRev, unresolvedMarkers: manifest.unresolvedMarkers, ...(manifest.fidelity ? { fidelity: manifest.fidelity } : {}) } }),
    ...(visualIssues && { visualIssues: visualIssues.length }), ...(framing && { framing: framing.length }), ...(delta && { deltaCount: delta.length }), ...(checks && { checked: checks.length,
    flaggedChecks: checks.filter(check => check.issues.length > 0).length }), ...(blockedClips.length > 1 && { blockedClips }),
    ...(suggestedOps && { suggestedOps: suggestedOps.length }),
    ...(warnings && { warnings: warnings.length }), ...(qcWarnings && { qcWarnings: qcWarnings.length }) };
}

export function reportResult(tool, args, data) {
  if (args.detail !== 'summary' || data.pending) return data;
  const summary = summarize(data, tool);
  const src = tool === 'ob_frame' ? args.src
    : tool === 'ob_inspect' ? (args.inputs?.[0]?.path || args.path)
    : tool === 'ob_compile' ? (args.timelinePath || args.shotsPath)
    : (args.timelinePath || data.outputPath);
  const text = JSON.stringify(data);
  // A failed cache write must not invite a retry of a committed edit or completed render.
  if (detectSecrets(text)) return { ...summary, reportError: 'SECRET_BLOCKED' };
  if (Buffer.byteLength(text) + 1 > MAX_BYTES) return { ...summary, reportError: 'REPORT_TOO_LARGE' };
  try {
    const base = src ? path.dirname(resolveSafePath(src)) : process.cwd();
    return { ...summary, reportPath: saveSnapshot(base, tool, data) };
  } catch {
    return { ...summary, reportError: 'REPORT_UNAVAILABLE' };
  }
}
