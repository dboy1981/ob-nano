// Stateless, zero-database production record inference, Markdown formatting, and project-folder discovery.
// Pure helpers with injectable platform/env for macOS / Windows / Linux offline tests.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configuredRoots, detectSecrets, isWithin, readJsonFile, readTextFile, resolveSafePath } from './security.js';

const EPISODE_DIR_RE = /^(?:(?:ep|episode|e)[-_]?(\d{1,4})|s(\d{1,2})e(\d{1,3})|第\s*(\d{1,4})\s*集)$/i;
const EPISODE_FILE_RE = /^(?:(?:ep|episode)[-_]?(\d{1,4})|s(\d{1,2})e(\d{1,3}))(?:[._-]|$)/i;
const SKIP_SCAN_DIRS = new Set([
  '.git', '.ob-cache', '.ob-wiki', 'node_modules', 'dist', '.next', '__pycache__',
  'system-wiki', 'takes', 'fixed', 'frames', 'qc', 'assets', 'audio', 'sfx'
]);
const STATUS_LABELS = Object.freeze({
  rendered: '已成片',
  previewed: '已出预览',
  drafted: '已出剪辑草稿',
  reviewed: '已审片',
  edited: '已编辑时间线',
  compiled: '已编译分镜',
  discovered: '已发现项目'
});
const MAX_SCANNED_PROJECTS = 60;
const MAX_CHARACTERS = 20;

function pathApi(platform = process.platform) {
  if (platform === process.platform) return path;
  return platform === 'win32' ? path.win32 : path.posix;
}

function realOrResolvedLocal(target) {
  let current = path.resolve(target);
  const suffix = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...suffix);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      suffix.unshift(path.basename(current));
      current = parent;
    }
  }
}

export function normalizePathKey(target, { platform = process.platform } = {}) {
  const api = pathApi(platform);
  const resolved = platform === process.platform
    ? realOrResolvedLocal(target)
    : api.resolve(String(target || ''));
  let clean = resolved;
  const root = api.parse(clean).root;
  while (clean.length > root.length && (clean.endsWith('/') || clean.endsWith('\\'))) {
    clean = clean.slice(0, -1);
  }
  return platform === 'win32' || platform === 'darwin'
    ? clean.normalize('NFC').toLowerCase()
    : clean.normalize('NFC');
}

export function sameNormalizedPath(a, b, { platform = process.platform } = {}) {
  if (!a || !b) return false;
  return normalizePathKey(a, { platform }) === normalizePathKey(b, { platform });
}

export function isInsideDir(candidate, root, { platform = process.platform } = {}) {
  if (!candidate || !root) return false;
  const api = pathApi(platform);
  const c = normalizePathKey(candidate, { platform });
  const r = normalizePathKey(root, { platform });
  const rel = api.relative(r, c);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${api.sep}`) && !api.isAbsolute(rel));
}

export function normalizeEpisodeId(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'main';
  const dm = EPISODE_DIR_RE.exec(s);
  if (dm) {
    if (dm[1]) return `ep${dm[1].padStart(2, '0')}`;
    if (dm[2] && dm[3]) return `s${dm[2].padStart(2, '0')}e${dm[3].padStart(2, '0')}`;
    if (dm[4]) return `ep${dm[4].padStart(2, '0')}`;
  }
  const fm = EPISODE_FILE_RE.exec(s);
  if (fm) {
    if (fm[1]) return `ep${fm[1].padStart(2, '0')}`;
    if (fm[2] && fm[3]) return `s${fm[2].padStart(2, '0')}e${fm[3].padStart(2, '0')}`;
  }
  return s.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'main';
}

function episodeSortKey(ep) {
  const m = /^ep(\d+)$/i.exec(ep);
  if (m) return [1, Number(m[1]), ep];
  const sm = /^s(\d+)e(\d+)$/i.exec(ep);
  if (sm) return [2, Number(sm[1]) * 10000 + Number(sm[2]), ep];
  if (ep === 'main') return [0, 0, ep];
  return [3, 0, ep];
}

export function compareEpisodes(a, b) {
  const ka = episodeSortKey(a);
  const kb = episodeSortKey(b);
  return (ka[0] - kb[0]) || (ka[1] - kb[1]) || ka[2].localeCompare(kb[2]);
}

// Given any project file (shots.json, timeline.json, output.mp4, handoff.json), infer projectDir + episode.
export function inferProjectLayout(filePath, { platform = process.platform } = {}) {
  const api = pathApi(platform);
  const resolved = api.resolve(String(filePath || ''));
  let dir = api.dirname(resolved);
  const baseName = api.basename(resolved);

  // Unwind files stored inside <episodeDir>/.ob-cache/<kind>/<file>
  const parts = dir.split(api.sep);
  const cacheIdx = parts.lastIndexOf('.ob-cache');
  if (cacheIdx > 0) {
    dir = parts.slice(0, cacheIdx).join(api.sep) || api.parse(resolved).root;
  }

  const leaf = api.basename(dir);
  if (EPISODE_DIR_RE.test(leaf)) {
    const parent = api.dirname(dir);
    return {
      projectDir: parent !== dir ? parent : dir,
      episodeDir: dir,
      episode: normalizeEpisodeId(leaf)
    };
  }

  const fileEp = EPISODE_FILE_RE.test(baseName) ? normalizeEpisodeId(baseName) : 'main';
  return {
    projectDir: dir,
    episodeDir: dir,
    episode: fileEp
  };
}

export function makeProductionSlug(projectDir, title = '', { platform = process.platform } = {}) {
  const api = pathApi(platform);
  const raw = String(title || api.basename(String(projectDir || '')) || 'project').trim();
  const ascii = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  const key = normalizePathKey(projectDir, { platform });
  const hash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 8);
  return ascii ? `${ascii}-${hash}`.slice(0, 64) : `proj-${hash}`;
}

export function shouldAutoLog(projectDir, {
  env = process.env,
  platform = process.platform,
  tmpDir = os.tmpdir(),
  userWikiDir = null,
  systemWikiDir = null
} = {}) {
  if (!projectDir) return false;
  const flag = String(env.OB_AUTO_LOG ?? '').trim().toLowerCase();
  if (['0', 'false', 'off', 'no'].includes(flag)) return false;

  if (systemWikiDir && isInsideDir(projectDir, systemWikiDir, { platform })) return false;
  if (userWikiDir && isInsideDir(projectDir, userWikiDir, { platform })) return false;
  if (userWikiDir && systemWikiDir && isInsideDir(userWikiDir, systemWikiDir, { platform })) return false;

  // Skip system tmpdir by default so automated tests and scratch files never pollute the user's personal wiki.
  // Tests can opt in explicitly with OB_AUTO_LOG=1 alongside an isolated OB_USER_WIKI_DIR.
  const forceOn = ['1', 'true', 'on', 'yes'].includes(flag);
  const candidateTmps = [tmpDir];
  if (platform === 'win32') {
    if (env.TEMP) candidateTmps.push(env.TEMP);
    if (env.TMP) candidateTmps.push(env.TMP);
  } else if (env.TMPDIR) {
    candidateTmps.push(env.TMPDIR);
  }
  if (!forceOn && candidateTmps.some(t => t && isInsideDir(projectDir, t, { platform }))) {
    return false;
  }
  return true;
}

function toDisplayRel(projectDir, targetPath, { platform = process.platform } = {}) {
  if (!targetPath) return null;
  const api = pathApi(platform);
  const abs = api.isAbsolute(targetPath) ? api.resolve(targetPath) : api.resolve(projectDir, targetPath);
  if (isInsideDir(abs, projectDir, { platform })) {
    const rel = api.relative(api.resolve(projectDir), abs);
    return rel ? rel.split(api.sep).join('/') : '.';
  }
  return abs;
}

function fromDisplayRel(projectDir, stored, { platform = process.platform } = {}) {
  if (!stored) return null;
  const s = String(stored).trim();
  if (!s) return null;
  const api = pathApi(platform);
  if (api.isAbsolute(s) || !projectDir) return api.resolve(s);
  return api.resolve(projectDir, ...s.split('/'));
}

function extractTitleFromStory(storyPath) {
  try {
    const text = readTextFile(storyPath);
    const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
    for (const rawLine of body.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const hm = /^#{1,3}\s+(.+?)\s*$/.exec(line);
      if (hm) return hm[1].replace(/[#*`]/g, '').trim().slice(0, 80);
      return line.replace(/[#*`]/g, '').trim().slice(0, 80);
    }
  } catch {}
  return null;
}

function readCastSummary(castPath) {
  try {
    const data = readJsonFile(castPath);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { title: null, characters: [] };
    const title = [data.title, data.project, data.series, data.drama].find(v => typeof v === 'string' && v.trim()) || null;
    const dict = (data.characters && typeof data.characters === 'object' && !Array.isArray(data.characters))
      ? data.characters
      : data;
    const characters = [];
    for (const [k, v] of Object.entries(dict)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && (v.look || v.ref || v.voice || v.outfits || v.desc || v.description)) {
        characters.push(k);
      }
    }
    return { title: title ? title.trim().slice(0, 80) : null, characters: characters.slice(0, MAX_CHARACTERS) };
  } catch {
    return { title: null, characters: [] };
  }
}

const OPAQUE_NAME_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/i;
const GENERIC_OUTPUT_STEM_RE = /^(?:out|output|final|video|render|film|cut|main|timeline|draft|ep\d+)$/i;

export function isOpaqueProjectName(name) {
  const s = String(name || '').trim();
  return !s || OPAQUE_NAME_RE.test(s);
}

export function inferOutputTitle(outputPath) {
  if (!outputPath || typeof outputPath !== 'string') return null;
  let stem = path.basename(outputPath, path.extname(outputPath)).trim();
  stem = stem.replace(/\.preview$/i, '').trim();
  if (!stem || isOpaqueProjectName(stem) || GENERIC_OUTPUT_STEM_RE.test(stem)) return null;
  return stem.slice(0, 80);
}

export function inferProjectTitle(projectDir, explicitTitle = '', { outputPath = null } = {}) {
  const explicit = String(explicitTitle || '').trim();
  if (explicit && !isOpaqueProjectName(explicit)) return explicit.slice(0, 80);
  const storyFile = path.join(projectDir, 'story.md');
  if (fs.existsSync(storyFile)) {
    const fromStory = extractTitleFromStory(storyFile);
    if (fromStory) return fromStory;
  }
  const castFile = path.join(projectDir, 'cast.json');
  if (fs.existsSync(castFile)) {
    const { title } = readCastSummary(castFile);
    if (title) return title;
  }
  const base = path.basename(projectDir);
  if (isOpaqueProjectName(base)) {
    const fromOut = inferOutputTitle(outputPath);
    if (fromOut) return fromOut;
  }
  return explicit || base || 'untitled';
}

function canProbeDir(dir, env = process.env) {
  const roots = configuredRoots(env);
  if (!roots) return true;
  const allowed = [...roots, os.tmpdir()].map(realOrResolvedLocal);
  const actual = realOrResolvedLocal(dir);
  return allowed.some(r => isWithin(actual, r));
}

function newestFileIn(dir, filterFn) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  let best = null;
  for (const e of entries) {
    if (!e.isFile() || !filterFn(e.name)) continue;
    const full = path.join(dir, e.name);
    try {
      const st = fs.statSync(full);
      if (!best || st.mtimeMs > best.mtimeMs) best = { path: full, mtimeMs: st.mtimeMs };
    } catch {}
  }
  return best;
}

function inspectEpisodeDir(epDir, epId) {
  const shotsFile = path.join(epDir, 'shots.json');
  const timelineFile = path.join(epDir, 'timeline.json');
  const hasShots = fs.existsSync(shotsFile);
  const hasTimeline = fs.existsSync(timelineFile);
  const finalVideo = newestFileIn(epDir, name => /\.mp4$/i.test(name) && !/\.preview\.mp4$/i.test(name));
  const previewVideo = newestFileIn(epDir, name => /\.preview\.mp4$/i.test(name));
  const srtFile = newestFileIn(epDir, name => /\.srt$/i.test(name));
  const handoffDir = path.join(epDir, '.ob-cache', 'handoff');
  const latestHandoff = fs.existsSync(handoffDir)
    ? newestFileIn(handoffDir, name => /\.json$/i.test(name))
    : null;

  if (!hasShots && !hasTimeline && !finalVideo && !previewVideo && !latestHandoff) return null;

  let mtimeMs = 0;
  for (const candidate of [hasShots ? shotsFile : null, hasTimeline ? timelineFile : null, finalVideo?.path, previewVideo?.path, latestHandoff?.path]) {
    if (!candidate) continue;
    try { mtimeMs = Math.max(mtimeMs, fs.statSync(candidate).mtimeMs); } catch {}
  }

  let shotCount = null;
  if (hasShots) {
    try {
      const data = readJsonFile(shotsFile);
      const arr = Array.isArray(data) ? data : (Array.isArray(data?.shots) ? data.shots : null);
      if (arr) shotCount = arr.length;
    } catch {}
  }

  const status = finalVideo ? 'rendered'
    : previewVideo ? 'previewed'
    : hasTimeline ? 'edited'
    : hasShots ? 'compiled'
    : 'discovered';

  return {
    episode: epId,
    status,
    ...(shotCount != null ? { shots: shotCount } : {}),
    ...(hasShots ? { shotsPath: shotsFile } : {}),
    ...(hasTimeline ? { timelinePath: timelineFile } : {}),
    ...(finalVideo ? { outputPath: finalVideo.path } : (previewVideo ? { outputPath: previewVideo.path } : {})),
    ...(srtFile ? { srtPath: srtFile.path } : {}),
    ...(latestHandoff ? { handoffPath: latestHandoff.path } : {}),
    ...(mtimeMs ? { updatedAt: new Date(mtimeMs).toISOString() } : {})
  };
}

export function inspectProjectDir(projectDir, { env = process.env } = {}) {
  const absDir = path.resolve(projectDir);
  if (!canProbeDir(absDir, env)) {
    return { projectDir: absDir, exists: null };
  }
  if (!fs.existsSync(absDir)) {
    return { projectDir: absDir, exists: false };
  }
  let stat;
  try { stat = fs.statSync(absDir); } catch { return { projectDir: absDir, exists: false }; }
  if (!stat.isDirectory()) return { projectDir: absDir, exists: false };

  const storyPath = fs.existsSync(path.join(absDir, 'story.md')) ? path.join(absDir, 'story.md') : null;
  const castPath = fs.existsSync(path.join(absDir, 'cast.json')) ? path.join(absDir, 'cast.json') : null;
  const hasProjectWiki = fs.existsSync(path.join(absDir, '.ob-wiki'));
  const castInfo = castPath ? readCastSummary(castPath) : { title: null, characters: [] };

  const episodes = [];
  const flatEp = inspectEpisodeDir(absDir, 'main');
  if (flatEp) episodes.push(flatEp);

  let entries = [];
  try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch {}
  for (const e of entries) {
    if (!e.isDirectory() || !EPISODE_DIR_RE.test(e.name)) continue;
    const ep = inspectEpisodeDir(path.join(absDir, e.name), normalizeEpisodeId(e.name));
    if (ep) episodes.push(ep);
  }
  episodes.sort((a, b) => compareEpisodes(a.episode, b.episode));

  let latestMs = stat.mtimeMs;
  for (const ep of episodes) {
    const t = Date.parse(ep.updatedAt || '');
    if (Number.isFinite(t)) latestMs = Math.max(latestMs, t);
  }
  const latestEp = episodes.length ? episodes[episodes.length - 1] : null;
  return {
    projectDir: absDir,
    exists: true,
    title: inferProjectTitle(absDir),
    storyPath,
    castPath,
    hasProjectWiki,
    characters: castInfo.characters,
    episodes,
    latestEpisode: latestEp?.episode || null,
    status: latestEp?.status || 'discovered',
    updatedAt: new Date(latestMs).toISOString(),
    updated: new Date(latestMs).toISOString().slice(0, 10)
  };
}

function hasProjectMarkers(dir) {
  for (const name of ['.ob-wiki', 'story.md', 'cast.json', 'shots.json', 'timeline.json']) {
    if (fs.existsSync(path.join(dir, name))) return true;
  }
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
  for (const e of entries) {
    if (!e.isDirectory() || !EPISODE_DIR_RE.test(e.name)) continue;
    const sub = path.join(dir, e.name);
    if (fs.existsSync(path.join(sub, 'shots.json')) || fs.existsSync(path.join(sub, 'timeline.json'))) {
      return true;
    }
  }
  return false;
}

export function scanProjectDirs(rawScanDirs = [], { env = process.env, extraAllowedRoots = [] } = {}) {
  const fromEnv = String(env.OB_PROJECTS_DIR || '')
    .split(path.delimiter)
    .map(s => s.trim())
    .filter(Boolean);
  const combined = [...(Array.isArray(rawScanDirs) ? rawScanDirs : []), ...fromEnv];
  const scannedDirs = [];
  const found = [];
  const seen = new Set();

  const walk = (dir, depth) => {
    if (found.length >= MAX_SCANNED_PROJECTS || depth > 2) return;
    if (hasProjectMarkers(dir)) {
      const key = normalizePathKey(dir);
      if (!seen.has(key)) {
        seen.add(key);
        const info = inspectProjectDir(dir, { env });
        if (info.exists) found.push(info);
      }
      return;
    }
    if (depth === 2) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (found.length >= MAX_SCANNED_PROJECTS) break;
      if (!e.isDirectory() || SKIP_SCAN_DIRS.has(e.name) || e.name.startsWith('.')) continue;
      walk(path.join(dir, e.name), depth + 1);
    }
  };

  for (const raw of combined) {
    const safe = resolveSafePath(raw, { mustExist: false, roots: configuredRoots(env), extraAllowedRoots });
    if (!fs.existsSync(safe)) continue;
    let st;
    try { st = fs.statSync(safe); } catch { continue; }
    if (!st.isDirectory()) continue;
    scannedDirs.push(safe);
    walk(safe, 0);
  }
  return { scannedDirs, projects: found };
}

// Parse managed sections (## 项目概览 & ## 分集记录) while preserving user notes verbatim.
export function parseProductionBody(body, projectDir = null, { platform = process.platform } = {}) {
  const lines = String(body || '').split(/\r?\n/);
  const overview = {};
  const episodes = new Map();
  const noteLines = [];
  let section = 'other';
  let currentEp = null;

  for (const line of lines) {
    const h2 = /^##\s+(.+?)\s*$/.exec(line);
    if (h2) {
      const heading = h2[1].trim();
      currentEp = null;
      if (heading === '项目概览' || heading.toLowerCase() === 'project overview') {
        section = 'overview';
        continue;
      }
      if (heading === '分集记录' || heading.toLowerCase() === 'episodes') {
        section = 'episodes';
        continue;
      }
      if (heading === '制作备注' || heading.toLowerCase() === 'notes') {
        section = 'notes';
        continue;
      }
      section = 'custom';
      noteLines.push(line);
      continue;
    }

    if (section === 'overview') {
      const kv = /^-\s*([a-zA-Z0-9_]+):\s*(.+)$/.exec(line.trim());
      if (kv) overview[kv[1]] = kv[2].trim();
      continue;
    }

    if (section === 'episodes') {
      const h3 = /^###\s+(.+?)\s*$/.exec(line);
      if (h3) {
        currentEp = normalizeEpisodeId(h3[1].trim());
        if (!episodes.has(currentEp)) episodes.set(currentEp, { episode: currentEp });
        continue;
      }
      if (currentEp) {
        const kv = /^-\s*([a-zA-Z0-9_]+):\s*(.+)$/.exec(line.trim());
        if (kv) {
          const entry = episodes.get(currentEp);
          const k = kv[1];
          const v = kv[2].trim();
          if (k === 'shots') entry.shots = Number(v) || v;
          else if (k === 'duration') entry.duration = Number(v.replace(/s$/i, '')) || v;
          else entry[k] = v;
        }
      }
      continue;
    }

    noteLines.push(line);
  }

  const effectiveDir = projectDir || overview.projectDir || null;
  const resolvedEpisodes = [];
  for (const ep of episodes.values()) {
    const item = { ...ep };
    for (const field of ['shotsPath', 'timelinePath', 'outputPath', 'srtPath', 'nlePath', 'handoffPath']) {
      if (item[field]) item[field] = fromDisplayRel(effectiveDir, item[field], { platform });
    }
    resolvedEpisodes.push(item);
  }
  resolvedEpisodes.sort((a, b) => compareEpisodes(a.episode, b.episode));

  const chars = overview.characters
    ? overview.characters.split(/[,，、]/).map(s => s.trim()).filter(Boolean)
    : [];

  return {
    projectDir: effectiveDir,
    storyPath: fromDisplayRel(effectiveDir, overview.storyPath, { platform }),
    castPath: fromDisplayRel(effectiveDir, overview.castPath, { platform }),
    targetModel: overview.targetModel || null,
    aspect: overview.aspect || null,
    characters: chars,
    episodes: resolvedEpisodes,
    notes: noteLines.join('\n').trim()
  };
}

export function renderProductionBody(record, { platform = process.platform } = {}) {
  const dir = record.projectDir;
  const lines = ['## 项目概览'];
  if (dir) lines.push(`- projectDir: ${dir}`);
  if (record.storyPath) lines.push(`- storyPath: ${toDisplayRel(dir, record.storyPath, { platform })}`);
  if (record.castPath) lines.push(`- castPath: ${toDisplayRel(dir, record.castPath, { platform })}`);
  if (record.characters?.length) lines.push(`- characters: ${record.characters.slice(0, MAX_CHARACTERS).join(', ')}`);
  if (record.targetModel) lines.push(`- targetModel: ${record.targetModel}`);
  if (record.aspect) lines.push(`- aspect: ${record.aspect}`);

  const eps = [...(record.episodes || [])].sort((a, b) => compareEpisodes(a.episode, b.episode));
  if (eps.length) {
    lines.push('', '## 分集记录');
    for (const ep of eps) {
      lines.push(`### ${ep.episode}`);
      if (ep.status) lines.push(`- status: ${ep.status}`);
      if (ep.updatedAt) lines.push(`- updatedAt: ${ep.updatedAt}`);
      if (ep.shots != null) lines.push(`- shots: ${ep.shots}`);
      if (ep.targetModel) lines.push(`- targetModel: ${ep.targetModel}`);
      if (ep.shotsPath) lines.push(`- shotsPath: ${toDisplayRel(dir, ep.shotsPath, { platform })}`);
      if (ep.timelinePath) lines.push(`- timelinePath: ${toDisplayRel(dir, ep.timelinePath, { platform })}`);
      if (ep.outputPath) lines.push(`- outputPath: ${toDisplayRel(dir, ep.outputPath, { platform })}`);
      if (ep.srtPath) lines.push(`- srtPath: ${toDisplayRel(dir, ep.srtPath, { platform })}`);
      if (ep.nlePath) lines.push(`- nlePath: ${toDisplayRel(dir, ep.nlePath, { platform })}`);
      if (ep.duration != null) lines.push(`- duration: ${ep.duration}s`);
      if (ep.res) lines.push(`- res: ${ep.res}`);
      if (ep.handoffPath) lines.push(`- handoffPath: ${toDisplayRel(dir, ep.handoffPath, { platform })}`);
    }
  }

  const notes = String(record.notes || '').trim();
  if (notes) {
    lines.push('');
    if (/^##\s+/.test(notes)) lines.push(notes);
    else lines.push('## 制作备注', notes);
  }
  return lines.join('\n').trim();
}

export function buildProductionSummary(record) {
  const eps = [...(record.episodes || [])].sort((a, b) => compareEpisodes(a.episode, b.episode));
  const latest = eps.find(e => e.episode === record.latestEpisode) || eps[eps.length - 1];
  const parts = [];
  if (latest) {
    const label = STATUS_LABELS[latest.status] || latest.status || '进行中';
    const meta = [];
    if (latest.duration != null) meta.push(`${latest.duration}s`);
    if (latest.res) meta.push(latest.res);
    if (!meta.length && latest.shots != null) meta.push(`${latest.shots} 镜`);
    if (latest.targetModel) meta.push(latest.targetModel);
    parts.push(`${latest.episode} ${label}${meta.length ? `（${meta.join('，')}）` : ''}`);
  } else {
    parts.push(STATUS_LABELS[record.status] || '已登记');
  }
  if (record.projectDir) parts.push(`目录：${record.projectDir}`);
  return parts.join('｜').slice(0, 140);
}

export function mergeProductionRecord(existing, event, { platform = process.platform } = {}) {
  const nowIso = event.updatedAt || new Date().toISOString();
  const projectDir = event.projectDir || existing?.projectDir;
  const epId = normalizeEpisodeId(event.episode || 'main');
  const epMap = new Map((existing?.episodes || []).map(e => [e.episode, { ...e }]));
  const prevEp = epMap.get(epId) || { episode: epId };

  const nextEp = {
    ...prevEp,
    episode: epId,
    status: event.status || prevEp.status || 'compiled',
    updatedAt: nowIso
  };
  for (const field of ['shots', 'targetModel', 'shotsPath', 'timelinePath', 'outputPath', 'srtPath', 'nlePath', 'duration', 'res', 'handoffPath']) {
    if (event[field] !== undefined && event[field] !== null && event[field] !== '') {
      nextEp[field] = event[field];
    }
  }
  epMap.set(epId, nextEp);

  const characters = [...new Set([
    ...(existing?.characters || []),
    ...(event.characters || [])
  ])].slice(0, MAX_CHARACTERS);

  const merged = {
    title: event.title || existing?.title || inferProjectTitle(projectDir),
    projectDir,
    storyPath: event.storyPath || existing?.storyPath || null,
    castPath: event.castPath || existing?.castPath || null,
    targetModel: event.targetModel || existing?.targetModel || null,
    aspect: event.aspect || existing?.aspect || null,
    characters,
    episodes: [...epMap.values()].sort((a, b) => compareEpisodes(a.episode, b.episode)),
    latestEpisode: epId,
    status: nextEp.status,
    updatedAt: nowIso,
    updated: nowIso.slice(0, 10),
    notes: existing?.notes || ''
  };

  const tags = [...new Set([
    'auto-log',
    ...(existing?.tags || []),
    epId,
    ...(merged.targetModel ? [merged.targetModel] : [])
  ].map(t => String(t).trim().toLowerCase()).filter(Boolean))];

  const summary = buildProductionSummary(merged);
  const body = renderProductionBody(merged, { platform });
  if (detectSecrets(`${merged.title}\n${summary}\n${body}`)) {
    return { skipped: true, reason: 'SECRET_BLOCKED' };
  }

  return {
    skipped: false,
    record: merged,
    title: merged.title,
    tags,
    summary,
    body,
    extraMeta: {
      projectDir: merged.projectDir,
      latestEpisode: merged.latestEpisode,
      status: merged.status,
      updatedAt: merged.updatedAt
    }
  };
}

// Merge episodes from wiki log + live filesystem inspection (disk supplements missing files, wiki keeps rich metadata).
function mergeDiskEpisodes(wikiEps = [], diskEps = []) {
  const byId = new Map();
  for (const ep of diskEps) byId.set(ep.episode, { ...ep });
  for (const ep of wikiEps) {
    const disk = byId.get(ep.episode);
    byId.set(ep.episode, disk ? { ...disk, ...ep, status: ep.status || disk.status } : { ...ep });
  }
  return [...byId.values()].sort((a, b) => compareEpisodes(a.episode, b.episode));
}

function matchesProductionQuery(item, matcher) {
  if (matcher.mode === 'all') return true;
  const haystack = [
    item.title,
    item.key,
    item.projectDir,
    item.summary,
    item.status,
    item.latestEpisode,
    ...(item.tags || []),
    ...(item.characters || []),
    ...(item.episodes || []).map(e => `${e.episode} ${e.status || ''} ${e.outputPath || ''}`)
  ].filter(Boolean).join('\n');
  if (matcher.mode === 'regex') return matcher.re.test(haystack);
  const lower = haystack.toLowerCase();
  return matcher.terms.some(t => lower.includes(t));
}

export function buildProductionList({
  wikiPages = [],
  scanDirs = [],
  projectDir = null,
  matcher = { mode: 'all', terms: [] },
  maxResults = 10,
  env = process.env,
  platform = process.platform,
  extraAllowedRoots = []
} = {}) {
  const items = [];
  const seenDirs = new Set();

  for (const page of wikiPages) {
    if (page.category !== 'productions') continue;
    const parsed = parseProductionBody(page.body, page.meta?.projectDir || null, { platform });
    const dir = page.meta?.projectDir || parsed.projectDir || null;
    const disk = dir ? inspectProjectDir(dir, { env }) : null;
    if (dir) seenDirs.add(normalizePathKey(dir, { platform }));

    const episodes = disk?.exists ? mergeDiskEpisodes(parsed.episodes, disk.episodes) : parsed.episodes;
    const latestEpisode = page.meta?.latestEpisode
      || (episodes.length ? episodes[episodes.length - 1].episode : null);
    const updatedAt = page.meta?.updatedAt || disk?.updatedAt || `${page.updated}T00:00:00.000Z`;
    const characters = [...new Set([...(parsed.characters || []), ...(disk?.characters || [])])].slice(0, MAX_CHARACTERS);

    items.push({
      source: 'wiki',
      scope: page.scope,
      key: page.key,
      title: page.title,
      projectDir: dir,
      exists: disk ? disk.exists : null,
      status: page.meta?.status || (episodes.find(e => e.episode === latestEpisode)?.status) || disk?.status || 'logged',
      latestEpisode,
      updated: page.updated,
      updatedAt,
      storyPath: parsed.storyPath || disk?.storyPath || null,
      castPath: parsed.castPath || disk?.castPath || null,
      hasProjectWiki: Boolean(disk?.hasProjectWiki),
      characters,
      episodes,
      tags: page.tags || [],
      summary: page.summary
    });
  }

  const dirsToScan = [...(Array.isArray(scanDirs) ? scanDirs : [])];
  if (projectDir) dirsToScan.unshift(projectDir);
  const { scannedDirs, projects } = scanProjectDirs(dirsToScan, { env, extraAllowedRoots });

  for (const proj of projects) {
    const key = normalizePathKey(proj.projectDir, { platform });
    if (seenDirs.has(key)) continue;
    seenDirs.add(key);
    items.push({
      source: 'scanned',
      scope: proj.hasProjectWiki ? 'project' : null,
      key: null,
      title: proj.title,
      projectDir: proj.projectDir,
      exists: true,
      status: proj.status,
      latestEpisode: proj.latestEpisode,
      updated: proj.updated,
      updatedAt: proj.updatedAt,
      storyPath: proj.storyPath,
      castPath: proj.castPath,
      hasProjectWiki: proj.hasProjectWiki,
      characters: proj.characters,
      episodes: proj.episodes,
      tags: [],
      summary: buildProductionSummary(proj)
    });
  }

  const filtered = items.filter(item => matchesProductionQuery(item, matcher));
  filtered.sort((a, b) =>
    String(b.updatedAt || b.updated || '').localeCompare(String(a.updatedAt || a.updated || '')) ||
    String(a.title || '').localeCompare(String(b.title || ''))
  );

  const limit = Math.max(1, Math.min(25, Number(maxResults) || 10));
  return {
    scannedDirs,
    total: filtered.length,
    productions: filtered.slice(0, limit)
  };
}
