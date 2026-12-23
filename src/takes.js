// shots.json -> generated files on disk. Shared by batch QC (what each take should say) and by the
// from_shots edit op (first cut of a timeline), so nobody copies ids, lines and paths by hand.
import fs from 'node:fs';
import path from 'node:path';
import { classifyTier, shotIdOf } from './compile.js';
import { loadCastNearShots, resolveShotPrimaryRef } from './identity.js';
import { NanoError, need, readJsonFile, resolveSafePath } from './security.js';

const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv']);
const DEFAULT_DIRS = ['fixed', 'takes'];     // repaired copies win over raw takes
const MAX_BATCH = 24;
const fold = s => String(s).normalize('NFC').toLowerCase();

export function loadShots(shotsPath, { cwd } = {}) {
  const file = resolveSafePath(shotsPath, { cwd, mustExist: true });
  let raw;
  try {
    raw = readJsonFile(file);
  } catch (err) {
    throw new NanoError('INVALID', `shots 不是合法 JSON：${err.message}`, { path: shotsPath });
  }
  const list = Array.isArray(raw) ? raw : raw?.shots;
  need(Array.isArray(list) && list.length > 0 && list.length <= 200, 'shotsPath 须包含 1–200 个镜头');
  const shots = list.map((shot, i) => ({ ...shot, id: shotIdOf(shot, i) }));
  const seen = new Set();
  for (const { id } of shots) {
    need(!seen.has(fold(id)), `镜头编号重复：${id}`);
    seen.add(fold(id));
  }
  return { file, dir: path.dirname(file), aspect: Array.isArray(raw) ? null : raw.aspect, shots };
}

// Files named "<id>.mp4" or "<id>_2.mp4", "<id>-take3.mp4"… belong to the longest matching shot id
// (s1 never takes s10 or s1-2 when that shot exists). The highest version in the first folder wins.
export function findTakes({ dir, shots }, takes) {
  const given = takes === undefined ? DEFAULT_DIRS : [takes].flat();
  need(given.length > 0 && given.every(d => typeof d === 'string'), 'takes 须为文件夹路径或路径数组');
  const ids = shots.map(s => fold(s.id));
  const folders = given.map(name => {
    const folder = resolveSafePath(name, { cwd: dir, mustExist: takes !== undefined });
    const found = new Map();
    if (!fs.existsSync(folder)) return found;
    for (const name of fs.readdirSync(folder)) {
      const { name: rawStem, ext } = path.parse(name);
      const stem = fold(rawStem);
      if (name.startsWith('.') || !VIDEO_EXT.has(ext.toLowerCase()) || stem.endsWith('.preview')) continue;
      const owner = ids.filter(id => stem === id || (stem.startsWith(id) && /^[\s._(（-]/.test(stem.slice(id.length))))
        .sort((a, b) => b.length - a.length)[0];
      if (owner !== undefined) found.set(owner, [...(found.get(owner) || []), path.join(folder, name)]);
    }
    return found;
  });

  const files = new Map();
  const missing = [];
  const picked = [];
  for (const shot of shots) {
    if (shot.take) {
      const file = resolveSafePath(shot.take, { cwd: dir });
      if (fs.existsSync(file)) files.set(shot.id, file);
      else missing.push(shot.id);
      continue;
    }
    const options = folders.map(found => found.get(fold(shot.id))).find(Boolean);
    if (!options) {
      missing.push(shot.id);
      continue;
    }
    const versions = options.sort((a, b) => path.parse(a).name.localeCompare(path.parse(b).name, 'en', { numeric: true }));
    files.set(shot.id, resolveSafePath(versions.at(-1), { mustExist: true }));
    if (versions.length > 1) picked.push(`${shot.id}: ${path.basename(versions.at(-1))} (${versions.length})`);
  }
  return { files, missing, picked };
}

// Framings where a face is too small for the lip-motion threshold used on close shots.
const SMALL_FACE_RE = /^中景|全景|远景|\b(wide|long|full|medium shot)\b/i;
export const hasSmallFace = shot => (Array.isArray(shot.characters) && shot.characters.filter(Boolean).length > 1) || SMALL_FACE_RE.test(String(shot.framing || '').trim());

// ob_inspect inputs:[{shotsPath, takes?, ids?}] -> one input per take with its scripted line and length.
export function expandShotInputs(args) {
  if (!Array.isArray(args.inputs) || !args.inputs.some(item => item?.shotsPath !== undefined)) return args;
  const inputs = [];
  const missing = [];
  const picked = [];
  for (const item of args.inputs) {
    if (item?.shotsPath === undefined) {
      inputs.push(item);
      continue;
    }
    const board = loadShots(item.shotsPath);
    if (item.ids !== undefined) {
      need(Array.isArray(item.ids) && item.ids.length > 0, 'ids 须为镜头编号数组');
      const unknown = item.ids.filter(id => !board.shots.some(s => s.id === id));
      need(!unknown.length, `shots 中没有镜头：${unknown.join('、')}`);
    }
    const wanted = item.ids === undefined ? board.shots : board.shots.filter(s => item.ids.includes(s.id));
    const found = findTakes(board, item.takes);
    const { castDict, castDir } = loadCastNearShots(board.dir, item.castPath || null);
    const indexById = new Map(board.shots.map((s, idx) => [s.id, idx]));
    for (const shot of wanted) {
      const file = found.files.get(shot.id);
      if (!file) {
        missing.push(shot.id);
        continue;
      }
      // Stills and title cards are silent by design; their lines are dubbed later.
      const line = classifyTier(shot) === 'i2v' ? String(shot.line || '').trim() : '';
      const { refPath } = resolveShotPrimaryRef(shot, { castDict, castDir });
      let prevTake = null;
      if (shot.firstFrameSource === 'previous_tail') {
        const idx = indexById.get(shot.id);
        if (idx > 0) prevTake = found.files.get(board.shots[idx - 1].id) || null;
      } else if (typeof shot.dependsOn === 'string' && shot.dependsOn.trim()) {
        prevTake = found.files.get(shot.dependsOn.trim()) || null;
      }
      inputs.push({
        id: shot.id,
        path: file,
        fromShots: true,
        expectedDuration: shot.duration,
        ...(line ? { expectedLine: line } : {}),
        ...(hasSmallFace(shot) ? { smallFace: true } : {}),
        ...(Array.isArray(shot.characters) && shot.characters.some(Boolean) ? { hasPerson: true } : {}),
        ...(classifyTier(shot) === 'html_motion' ? { titleCard: true } : {}),
        ...(refPath ? { ref: refPath } : {}),
        ...(prevTake ? { prevTake } : {})
      });
    }
    picked.push(...found.picked.filter(note => wanted.some(s => note.startsWith(`${s.id}: `))));
  }
  need(inputs.length > 0, `没有找到任何镜头文件（缺：${missing.join('、')}）。文件名须以镜头编号开头，默认查找 shots.json 旁的 fixed/ 与 takes/`);
  need(inputs.length <= MAX_BATCH, `一次最多质检 ${MAX_BATCH} 个文件，当前 ${inputs.length} 个，请用 ids 按波次分批`);
  return { ...args, inputs, shotTakes: { ...(missing.length ? { missing } : {}), ...(picked.length ? { picked } : {}) } };
}
