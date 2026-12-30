// Explicit, immutable stage handoffs. No conversation access, executable instructions or job queue.
import fs from 'node:fs';
import path from 'node:path';
import { contentDigest, hashKey } from './cache.js';
import { readSnapshot, saveSnapshot } from './reports.js';
import { detectSecrets, need, readTextFile, resolveSafePath } from './security.js';
import { revisionOf } from './timeline-edit.js';

const MAX_JSON = 32 * 1024 * 1024;
const MAX_REPLY = 8192;
const STAGES = new Set(['storyboard', 'inspection', 'review', 'edit', 'plan', 'preview', 'render']);
const FILE_KEYS = ['shotsPath', 'castPath', 'scenesPath', 'timelinePath'];
const SUMMARY_PATH_KEYS = ['reportPath', 'contactSheet', 'outputPath', 'srtPath', 'nlePath'];

function toRelPosix(base, target) {
  if (!base || !target) return null;
  const rel = path.relative(path.resolve(base), path.resolve(target));
  if (!rel) return '.';
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

function fromRelPosix(base, rel) {
  if (typeof rel !== 'string' || !rel) return null;
  if (rel === '.') return resolveSafePath(base);
  const parts = rel.split('/');
  need(parts.every(p => p && p !== '.' && p !== '..' && !p.includes('\\')), '无效的交接相对路径');
  return resolveSafePath(path.join(base, ...parts));
}

function stamp(file, cwd) {
  const location = resolveSafePath(file, { cwd, mustExist: true });
  const stat = fs.statSync(location);
  need(stat.isFile(), '交接素材须为普通文件');
  return contentDigest(location);
}

function version(files) {
  if (files.media) {
    need(Array.isArray(files.media) && files.media.length > 0 && files.media.length <= 24, '无效的质检交接');
    return { media: hashKey(files.media.map(file => stamp(file))) };
  }
  const versions = {};
  for (const key of ['shotsPath', 'castPath', 'scenesPath', 'timelinePath']) {
    if (!files[key]) continue;
    const file = resolveSafePath(files[key], { mustExist: true });
    const st = fs.statSync(file);
    need(st.isFile() && st.size <= MAX_JSON, '交接输入须为不超过 32 MiB 的普通文件');
    const text = readTextFile(file);
    versions[key] = revisionOf(text);
    if (key === 'timelinePath') {
      let tl;
      try { tl = JSON.parse(text); }
      catch { need(false, '交接时间线 JSON 无效'); }
      need(Array.isArray(tl?.clips), '交接时间线缺少 clips');
      const assets = [tl.look?.lut, tl.audio?.bgm?.src, ...(tl.sfx || []).map(s => s.src), ...(tl.overlays || []).map(o => o.src)];
      for (const clip of tl.clips) {
        assets.push(clip.src, clip.audio?.dubSrc, clip.look?.lut, ...(clip.overlays || []).map(o => o.src));
      }
      versions.media = hashKey(assets.filter(Boolean).map(src => stamp(src, path.dirname(file))));
    }
  }
  return versions;
}

// Validate before any edit/render. Persist only selected paths, never raw args, dialogue or edit ops.
export function prepareHandoff(tool, args) {
  const brief = args.brief ?? '';
  need(typeof brief === 'string' && brief.length <= 480 && !detectSecrets(brief), 'brief 须为不含凭据的短文本（最多 480 字符）');
  const files = {};
  let stage;
  if (tool === 'ob_inspect') {
    stage = 'inspection';
    const items = args.inputs ?? [{ path: args.path }];
    need(Array.isArray(items) && items.length > 0 && items.length <= 24, '请提供 1–24 项素材');
    files.media = items.map(item => resolveSafePath(item?.path, { mustExist: true }));
  } else if (tool === 'ob_render' || args.timelinePath || args.timeline) {
    need(!args.timeline && args.timelinePath, '交接需要 timelinePath，不能内联时间线');
    files.timelinePath = resolveSafePath(args.timelinePath, { mustExist: true });
    stage = tool === 'ob_compile' ? 'review' : args.ops !== undefined ? 'edit' : args.dryRun ? 'plan' : args.preview ? 'preview' : 'render';
  } else {
    need(args.shotsPath && !args.shots && !args.cast && !args.scenes, '交接需要 shotsPath，角色和场景也请使用文件路径');
    stage = 'storyboard';
    for (const key of ['shotsPath', 'castPath', 'scenesPath']) {
      if (args[key]) files[key] = resolveSafePath(args[key], { mustExist: true });
    }
  }
  need(!detectSecrets(JSON.stringify(files)), '输入路径包含疑似凭据');
  return { format: 1, stage, brief, files, versions: version(files),
    ...(args.pipeline && tool === 'ob_render' ? { pipeline: true } : {}) };
}

function outputStamp(entry) {
  const location = resolveSafePath(entry, { mustExist: true });
  const stat = fs.statSync(location);
  if (stat.isFile()) return contentDigest(location);
  need(stat.isDirectory(), '交接产物须为普通文件或目录');
  const names = fs.readdirSync(location).sort();
  return names.map(name => {
    const p = path.join(location, name);
    const st = fs.statSync(p);
    return st.isFile() ? [name, contentDigest(p)] : [name, 'dir'];
  });
}

function outputStamps(summary) {
  const outputs = [summary.contactSheet];
  if (summary.done) outputs.push(summary.outputPath, summary.srtPath, summary.nlePath);
  if (summary.pending && summary.outputPath) {
    const out = resolveSafePath(summary.outputPath);
    if (fs.existsSync(out)) outputs.push(out);
  }
  return outputs.filter(Boolean).map(file => outputStamp(file));
}

function collectRelPaths(base, files, summary) {
  const relFiles = {};
  for (const key of FILE_KEYS) {
    const rel = toRelPosix(base, files[key]);
    if (rel) relFiles[key] = rel;
  }
  if (Array.isArray(files.media)) {
    const relMedia = files.media.map(file => toRelPosix(base, file));
    if (relMedia.some(Boolean)) relFiles.media = relMedia;
  }
  const relSummary = {};
  for (const key of SUMMARY_PATH_KEYS) {
    if (typeof summary[key] !== 'string') continue;
    const rel = toRelPosix(base, summary[key]);
    if (rel) relSummary[key] = rel;
  }
  return {
    ...(Object.keys(relFiles).length ? { relFiles } : {}),
    ...(Object.keys(relSummary).length ? { relSummary } : {})
  };
}

function resolveRelocated(handoffBase, files, summary, relFiles, relSummary) {
  const resolvedFiles = {};
  for (const key of FILE_KEYS) {
    if (!files[key]) continue;
    resolvedFiles[key] = relFiles?.[key] ? fromRelPosix(handoffBase, relFiles[key]) : files[key];
  }
  if (Array.isArray(files.media)) {
    resolvedFiles.media = files.media.map((file, i) => (
      relFiles?.media?.[i] ? fromRelPosix(handoffBase, relFiles.media[i]) : file
    ));
  }
  const resolvedSummary = { ...summary };
  for (const key of SUMMARY_PATH_KEYS) {
    if (typeof resolvedSummary[key] === 'string' && relSummary?.[key]) {
      resolvedSummary[key] = fromRelPosix(handoffBase, relSummary[key]);
    }
  }
  return { files: resolvedFiles, summary: resolvedSummary };
}

export function saveHandoff(snapshot, summary) {
  if (summary.reportError) return { ...summary, handoffError: summary.reportError };
  try {
    const { files, stage } = snapshot;
    const versions = version(files);
    // An edit intentionally replaces the timeline. Compare with the committed revision.
    if (stage === 'edit' ? versions.timelinePath !== summary.rev : hashKey(versions) !== hashKey(snapshot.versions)) {
      return { ...summary, handoffError: 'INPUT_CHANGED' };
    }
    const base = path.dirname(files.timelinePath || files.shotsPath || files.media[0]);
    const data = {
      ...snapshot,
      versions,
      summary,
      outputs: outputStamps(summary),
      ...collectRelPaths(base, files, summary)
    };
    const text = JSON.stringify(data);
    if (detectSecrets(text)) return { ...summary, handoffError: 'SECRET_BLOCKED' };
    if (Buffer.byteLength(text) >= 65536) return { ...summary, handoffError: 'HANDOFF_TOO_LARGE' };
    return { ...summary, handoffPath: saveSnapshot(base, 'handoff', data) };
  } catch {
    // A committed edit must never become a retryable tool failure for lack of a cache.
    return { ...summary, handoffError: 'HANDOFF_UNAVAILABLE' };
  }
}

function nextStep(stage, summary) {
  if (summary.needsChoice) return 'review_cut';
  if (summary.phase === 'review') return 'review_blocked_clip';
  if (summary.pending) return stage === 'inspection' ? 'continue_inspection' : 'continue_render';
  if (summary.ok === false) return 'review_errors';
  if (summary.qcWarnings || summary.warnings) return 'review_warnings';
  if (stage === 'inspection') {
    if (summary.flagged.length) return 'review_flagged_items';
    return summary.contactSheet ? 'review_contact_sheet' : 'check_inspection';
  }
  if (stage === 'storyboard') return 'select_shots';
  if (stage === 'review') return 'review_cut';
  if (stage === 'edit' || stage === 'plan') return 'check_timeline';
  return stage === 'preview' ? 'review_preview' : 'check_delivery';
}

export function readHandoff(handoffPath) {
  const safeHandoff = resolveSafePath(handoffPath, { mustExist: true });
  const data = readSnapshot(safeHandoff, true);
  need(data?.format === 1 && STAGES.has(data.stage) && !detectSecrets(JSON.stringify(data)), '无效的交接文件');
  const { stage, brief, versions } = data;
  need(data.files && versions && data.summary && typeof brief === 'string' && brief.length <= 480, '交接信息不完整');
  const handoffBase = path.dirname(path.dirname(path.dirname(safeHandoff)));
  const { files, summary } = resolveRelocated(handoffBase, data.files, data.summary, data.relFiles, data.relSummary);
  const changes = [];
  try {
    const now = version(files);
    for (const key of Object.keys(now)) if (now[key] !== versions[key]) changes.push(key);
  } catch { changes.push('input_unavailable'); }
  try {
    if (summary.reportPath) readSnapshot(summary.reportPath);
  } catch { changes.push('report'); }
  try {
    if (hashKey(outputStamps(summary)) !== hashKey(data.outputs)) changes.push('output');
  } catch { changes.push('output'); }
  // The reply is a read-only hint. Never replay an edit, even if the revision still matches.
  const { media } = files;
  const paths = {};
  for (const key of FILE_KEYS) {
    if (files[key]) paths[key] = resolveSafePath(files[key]);
  }
  const reply = { stage, brief, ...paths, ...(media && { inputCount: media.length }),
    stale: changes.length > 0, changes, next: changes.length ? 'refresh_inputs' : nextStep(stage, summary) };
  if (!changes.length) {
    reply.summary = summary;
    if (versions.timelinePath) reply.rev = versions.timelinePath;
    if (data.pipeline) reply.pipeline = true;
    if (media && summary.flagged?.length) reply.firstFlaggedPath = media[summary.flagged[0]];
  }
  need(Buffer.byteLength(JSON.stringify(reply)) <= MAX_REPLY, '交接回执超过 8 KiB');
  return reply;
}
