// ob_compile: Pure-function storyboard linter, multi-model prompt compiler, cost-tier router, and DAG wave scheduler.
import path from 'node:path';
import { NanoError, need, readJsonFile, resolveSafePath } from './security.js';

const MODELS = new Set(['seedance', 'kling', 'veo', 'hailuo', 'vidu', 'generic']);
const ASPECTS = new Set(['9:16', '16:9', '21:9', '1:1', '4:5', '3:4']);

const CAMERA_EN = {
  '慢推': 'slow dolly push-in',
  '推进': 'dolly push-in',
  '拉远': 'dolly pull-out',
  '左摇': 'smooth pan left',
  '右摇': 'smooth pan right',
  '跟拍': 'tracking shot',
  '环绕': 'orbiting camera',
  '固定': 'locked-off static camera',
  '手持': 'subtle handheld camera',
  '俯拍': 'high-angle shot',
  '仰拍': 'low-angle shot'
};

const FRAMING_EN = {
  '大特写': 'extreme close-up',
  '特写': 'close-up',
  '近景': 'medium close-up',
  '中近景': 'medium close-up',
  '中景': 'medium shot',
  '全景': 'wide shot',
  '远景': 'extreme wide establishing shot',
  '空镜': 'establishing empty shot'
};

function readJsonInput(objVal, pathVal, label) {
  if (objVal !== undefined && objVal !== null) return objVal;
  if (pathVal) {
    const safe = resolveSafePath(pathVal, { mustExist: true });
    try {
      return readJsonFile(safe);
    } catch (err) {
      throw new NanoError('INVALID', `${label} 不是合法 JSON：${err.message}`, { path: pathVal });
    }
  }
  return null;
}

export function estimateSpeechSeconds(line) {
  const text = String(line || '').replace(/[\s\p{P}]/gu, '');
  if (!text) return 0;
  const cjk = (text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const latin = text.length - cjk;
  return cjk / 5.2 + latin / 15.0;
}

export const shotIdOf = (raw, idx) => String(raw?.id || `s${String(idx + 1).padStart(2, '0')}`).trim();

// What the last frame shows. A shot that has it is made from two pictures: first and last frame.
const lastVisualOf = shot => String(shot.lastVisual || '').trim();
const isHtmlPrevis = ref => typeof ref === 'string' && (ref.startsWith('recipe:') || /\.(html?|json)$/i.test(ref));
const safeStem = id => String(id || 'shot').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_');

function parsePrevis(shot) {
  const raw = shot?.previs;
  if (raw == null || raw === '') return null;
  const obj = typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  const src = typeof raw === 'string' ? raw.trim() : String(obj?.src || obj?.htmlPath || '').trim();
  if (!src) return null;
  const roleMap = {};
  const addRoles = map => {
    if (!map || typeof map !== 'object' || Array.isArray(map)) return;
    for (const [k, v] of Object.entries(map)) {
      const name = String(k || '').trim();
      const desc = String(v || '').trim();
      if (name && desc) roleMap[name] = desc;
    }
  };
  if (Array.isArray(obj?.params?.actors)) {
    for (const a of obj.params.actors) {
      const name = String(a?.name || '').trim();
      const color = String(a?.labelColor || a?.color || '').trim();
      if (name && color) roleMap[name] = color;
    }
  }
  addRoles(shot.previsRoles);
  addRoles(obj?.roles);
  const htmlSource = isHtmlPrevis(src);
  let videoRef = src;
  if (htmlSource) {
    const customOut = String(obj?.out || '').trim();
    if (customOut) {
      videoRef = customOut;
    } else if (src.startsWith('recipe:')) {
      videoRef = `previs/${safeStem(shot.id)}.mp4`;
    } else {
      videoRef = src.replace(/\.(html?|json)$/i, '.mp4');
    }
  }
  return {
    src,
    videoRef,
    htmlSource,
    roles: roleMap,
    ...(obj?.params && typeof obj.params === 'object' && !Array.isArray(obj.params) ? { params: obj.params } : {})
  };
}

export function classifyTier(shot) {
  if (shot.tier && ['i2v', 'static_25d', 'html_motion'].includes(shot.tier)) return shot.tier;
  if (shot.type === 'title' || shot.type === 'card' || shot.html || shot.htmlPath) return 'html_motion';
  if (shot.product && shot.image && !shot.characters?.length) return 'static_25d';
  if (lastVisualOf(shot) || parsePrevis(shot)) return 'i2v';
  const hasLine = Boolean(String(shot.line || '').trim());
  const chars = Array.isArray(shot.characters) ? shot.characters.filter(Boolean) : [];
  const text = `${shot.framing || ''} ${shot.visual || ''} ${shot.action || ''}`;
  const isEmptyOrStatic = !hasLine && chars.length === 0 && /(空镜|静物|建筑|外景|夜景全景|过渡|黑屏|字幕|照片|道具特写|establishing|still)/i.test(text);
  if (isEmptyOrStatic) return 'static_25d';
  return 'i2v';
}

function computeDagWaves(shots) {
  const idSet = new Set(shots.map(s => s.id));
  const depsMap = new Map();
  const errors = [];

  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    const deps = new Set();
    if (s.firstFrameSource === 'previous_tail' && i > 0) {
      deps.add(shots[i - 1].id);
    }
    if (typeof s.dependsOn === 'string' && s.dependsOn.trim()) {
      deps.add(s.dependsOn.trim());
    } else if (Array.isArray(s.dependsOn)) {
      for (const d of s.dependsOn) if (typeof d === 'string' && d.trim()) deps.add(d.trim());
    }
    for (const d of deps) {
      if (d === s.id) {
        errors.push({ id: s.id, code: 'SELF_DEPENDENCY', msg: `镜头 ${s.id} 不能依赖自身` });
      } else if (!idSet.has(d)) {
        errors.push({ id: s.id, code: 'UNKNOWN_DEPENDENCY', msg: `镜头 ${s.id} 依赖不存在的镜头 ${d}` });
      }
    }
    depsMap.set(s.id, [...deps].filter(d => d !== s.id && idSet.has(d)));
  }

  const waves = [];
  const placed = new Set();
  while (placed.size < shots.length) {
    const wave = [];
    for (const s of shots) {
      if (placed.has(s.id)) continue;
      const deps = depsMap.get(s.id) || [];
      if (deps.every(d => placed.has(d))) wave.push(s.id);
    }
    if (!wave.length) {
      const remaining = shots.filter(s => !placed.has(s.id)).map(s => s.id);
      errors.push({ id: remaining[0], code: 'DEPENDENCY_CYCLE', msg: `检测到循环依赖：${remaining.join(' -> ')}` });
      break;
    }
    waves.push(wave);
    for (const id of wave) placed.add(id);
  }
  return { waves, depsMap, errors };
}

const NARRATOR = /^(旁白|画外音|解说|narrator|narration|voice-?over|v\.?o\.?|o\.?s\.?)$/i;

// Who says shot.line: a visible character, an off-screen voice, or unknown (several people, no speaker).
function resolveSpeaker(shot, chars) {
  if (!String(shot.line || '').trim()) return null;
  const present = [...new Set(chars)];
  const name = String(shot.speaker || '').trim();
  if (!name) return present.length === 1 ? { name: present[0], others: [] } : { name: '', others: [], ambiguous: present.length > 1 };
  if (NARRATOR.test(name)) return { name, others: present, offscreen: true };
  if (present.length && !present.includes(name)) return { name, others: present, offscreen: true, notInShot: true };
  return { name, others: present.filter(c => c !== name) };
}

// Character card for one shot: fixed looks plus the outfit chosen in shot.wear. An outfit's own pictures
// replace the base ones, so two sets of clothes never reach the model together.
function dressCharacter(info, wanted) {
  const outfits = info.outfits && typeof info.outfits === 'object' ? info.outfits : {};
  const refsOf = card => [card.ref, ...(Array.isArray(card.refs) ? card.refs : [])].filter(Boolean);
  const names = Object.keys(outfits);
  const found = names.includes(wanted) && outfits[wanted];
  if (!found) return { look: info.look, refs: refsOf(info), names, unknown: Boolean(wanted) };
  const outfit = typeof found === 'string' ? { look: found } : found;
  const own = refsOf(outfit);
  return { look: [info.look, outfit.look].filter(Boolean).join('，'), refs: own.length ? own : refsOf(info), names, clothes: outfit.look };
}

// "@图1、@图2 是林晚，@图3 是场景「办公室」": numbering follows the order of refs.
function describeRefs(refs, refOwners) {
  const byOwner = new Map();
  refs.forEach((ref, idx) => {
    const owner = [...refOwners.get(ref)].join('和');
    byOwner.set(owner, [...(byOwner.get(owner) || []), `@图${idx + 1}`]);
  });
  return [...byOwner].map(([owner, tags]) => `${tags.join('、')} 是${owner}`).join('，');
}

function formatPrevisInstruction(previs, isEn) {
  if (!previs) return '';
  const roleEntries = Object.entries(previs.roles || {});
  if (isEn) {
    const mapText = roleEntries.length
      ? `Previs mapping: ${roleEntries.map(([name, desc]) => `${name} is ${desc}`).join(', ')}. `
      : '';
    return `${mapText}Use the reference video only for blocking, path and camera motion; do not copy the puppet gait or gray clay look; follow the first frame for character appearance, textures and lighting.`;
  }
  const mapText = roleEntries.length
    ? `白模对应：${roleEntries.map(([name, desc]) => `${name}为${desc}`).join('、')}。`
    : '';
  return `${mapText}参考视频只用于站位、路线和运镜，不要模仿人偶的步态和姿势；人物外观、材质和光线以首帧为准，不要出现灰色模型`;
}

function compileDialect({ shot, castEntries, sceneEntry, refs, refOwners, speaker, targetModel, aspect, style, lastVisual, previs }) {
  const charLooks = castEntries.map(([name, info]) => `${name}（${info.look || name}）`).join('；');
  const sceneDesc = sceneEntry?.desc ? `场景：${sceneEntry.desc}` : (shot.scene ? `场景：${shot.scene}` : '');
  const framing = shot.framing || '';
  const camera = shot.camera || '';
  const visual = shot.visual || '';
  const action = shot.action || '';
  const line = String(shot.line || '').trim();
  const sound = String(shot.sound || '').trim();

  const who = speaker?.name || '';
  const silent = speaker?.others.join('、') || '';
  // Chinese dialogue sentence shared by every dialect except Veo; `say` builds the on-screen wording.
  const dialogue = (quoted, say) => {
    if (!line) return '';
    if (speaker.offscreen) return `画外音（${who}）：${quoted}${silent ? '，画面中人物不开口' : ''}`;
    return `${say(who)}${quoted}${silent ? `，${silent}不说话` : ''}`;
  };

  const framePrompt = (size, ...content) =>
    [style, size, sceneDesc, charLooks, ...content, `画幅 ${aspect}，电影级构图与光影，禁止字幕水印文字`].filter(Boolean).join('。');
  const firstFramePrompt = framePrompt(framing, visual);
  // A camera move may end on another shot size; the one named in lastVisual wins.
  const lastFraming = Object.keys(FRAMING_EN).some(size => lastVisual.includes(size)) ? '' : framing;
  const prompts = videoPrompt => ({
    firstFramePrompt,
    ...(lastVisual ? { lastFramePrompt: framePrompt(lastFraming, lastVisual, '与首帧是同一个镜头，没有写明变化的人物、服装、场景和光线都与首帧一致') } : {}),
    videoPrompt
  });
  const ending = lastVisual ? `从首帧连贯过渡到尾帧，结尾画面：${lastVisual}` : '';
  const previsZh = formatPrevisInstruction(previs, false);
  const previsEn = formatPrevisInstruction(previs, true);

  if (targetModel === 'seedance') {
    // Looks come from the pictures here, so a chosen outfit is spelled out in case they show other clothes.
    const clothes = castEntries.filter(([, info]) => info.clothes).map(([name, info]) => `${name}穿${info.clothes}`).join('；');
    const parts = [
      refs.length ? `参考图：${describeRefs(refs, refOwners)}` : '',
      // No reference pictures with two frames, so words must say who is who.
      lastVisual ? (charLooks ? `人物：${charLooks}` : '') : (clothes ? `服装：${clothes}` : ''),
      previsZh,
      [framing, camera].filter(Boolean).join('，'),
      action || visual,
      ending,
      dialogue(`{${line}}`, name => `${name || '角色'}口型自然清晰说出：`),
      sound ? `环境与音效：${sound}` : '',
      style ? `整体质感：${style}` : '',
      '动作连贯物理自然，无静止拖尾，无文字水印'
    ].filter(Boolean);
    return prompts(parts.join('。'));
  }

  if (targetModel === 'veo') {
    const camEn = CAMERA_EN[camera] || camera || 'cinematic camera movement';
    const frameEn = FRAMING_EN[framing] || framing || 'medium shot';
    let veoDialogue = '';
    if (line && speaker.offscreen) {
      veoDialogue = `Off-screen voiceover (${who}): "${line}".${silent ? ' No on-screen character speaks.' : ''}`;
    } else if (line) {
      veoDialogue = `${who ? `${who} speaks` : 'Spoken dialogue'} (natural lip-sync): "${line}".${silent ? ` ${silent} stays silent.` : ''}`;
    }
    const parts = [
      `${frameEn}, ${camEn}.`,
      style ? `Style: ${style}.` : '',
      charLooks ? `Characters: ${charLooks}.` : '',
      previsEn,
      action || visual,
      lastVisual ? `Move continuously from the first frame to the last frame, ending on: ${lastVisual}.` : '',
      veoDialogue,
      sound ? `Audio / SFX: ${sound}.` : '',
      `Aspect ratio ${aspect}, clean frame with no text or watermark.`
    ].filter(Boolean);
    return prompts(parts.join(' '));
  }

  if (targetModel === 'kling') {
    const parts = [
      [framing, camera].filter(Boolean).join('，'),
      previsZh,
      action || visual,
      ending,
      charLooks ? `人物一致性：${charLooks}` : '',
      dialogue(`“${line}”`, name => `${name || '人物'}清晰说出台词：`),
      sound ? `音效：${sound}` : '',
      style,
      lastVisual ? '运动流畅自然，无文字水印' : '运动流畅自然，保持首帧光线与人物服装一致，无文字水印'
    ].filter(Boolean);
    return prompts(parts.join('。'));
  }

  // vidu / hailuo / generic
  const parts = [
    [framing, camera].filter(Boolean).join('，'),
    previsZh,
    sceneDesc,
    action || visual,
    ending,
    charLooks ? `人物：${charLooks}` : '',
    dialogue(`“${line}”`, name => (name ? `${name}说：` : '对白：')),
    sound ? `声效：${sound}` : '',
    style
  ].filter(Boolean);
  return prompts(parts.join('。'));
}

const MISSING_FILES_SHOWN = 8;
const SHOTS_SHOWN = 8;
const CAST_LIST_SHOWN = 6;
const listShots = ids => `${ids.slice(0, SHOTS_SHOWN).join('、')}${ids.length > SHOTS_SHOWN ? ' 等' : ''}`;
const formatNames = names => names.map(name => `「${name}」`).join('、');
const normalizeName = value => String(value || '').trim().toLowerCase().replace(/[\s·•・._-]+/g, '');

function damerauDistance(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = best;
    }
  }
  return dp[m][n];
}

// Suggest close character, outfit, or scene names on a likely typo without flagging unrelated entries.
export function suggestCloseNames(raw, candidates, maxSuggestions = 3) {
  const target = normalizeName(raw);
  if (!target || !Array.isArray(candidates) || !candidates.length) return [];
  const a = [...target];
  const scored = [];
  const seen = new Set();
  for (const cand of candidates) {
    const text = String(cand || '');
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const norm = normalizeName(text);
    if (!norm) continue;
    if (norm === target) {
      scored.push({ name: text, rank: 0, dist: 0 });
      continue;
    }
    const b = [...norm];
    const maxLen = Math.max(a.length, b.length);
    const minLen = Math.min(a.length, b.length);
    const dist = damerauDistance(a, b);
    const maxDist = maxLen <= 1 ? 0 : (maxLen >= 6 ? 2 : 1);
    if (dist <= maxDist) {
      scored.push({ name: text, rank: 1, dist });
    } else if (minLen >= 2 && (norm.includes(target) || target.includes(norm))) {
      scored.push({ name: text, rank: 2, dist });
    }
  }
  scored.sort((x, y) => x.rank - y.rank || x.dist - y.dist || x.name.length - y.name.length);
  return scored.slice(0, maxSuggestions).map(item => item.name);
}

// Pictures and voices named in cast.json / scenes.json that are not on disk. Paths are relative to that
// file; the working directory also counts. Links and platform asset ids (no extension) are not files.
function fileMissing(ref, baseDir) {
  if (typeof ref !== 'string' || !path.extname(ref) || /^[a-z][a-z\d+.-]+:/i.test(ref)) return false;
  const lookup = cwd => {
    try {
      resolveSafePath(ref, { cwd, mustExist: true });
      return 'FOUND';
    } catch (err) {
      return err.code;
    }
  };
  // FORBIDDEN (outside OB_ROOTS) stays silent, so a reply never tells whether such a file exists.
  return lookup(baseDir) === 'NOT_FOUND' && lookup(process.cwd()) !== 'FOUND';
}

export function compileStoryboard(input = {}) {
  const rawShots = readJsonInput(input.shots, input.shotsPath, 'shots');
  const rawCast = readJsonInput(input.cast, input.castPath, 'cast') || {};
  const rawScenes = readJsonInput(input.scenes, input.scenesPath, 'scenes') || {};

  const shotsArr = Array.isArray(rawShots) ? rawShots : (Array.isArray(rawShots?.shots) ? rawShots.shots : null);
  need(Array.isArray(shotsArr) && shotsArr.length > 0, 'shots 不能为空数组（或提供包含 shots 的 shotsPath）');
  need(shotsArr.length <= 200, '单次编译最多支持 200 个镜头');

  const targetModel = String(input.targetModel || rawShots?.targetModel || 'generic').toLowerCase();
  need(MODELS.has(targetModel), `targetModel 须为 ${[...MODELS].join(' / ')}`);

  const aspect = String(input.aspect || rawShots?.aspect || '9:16');
  need(ASPECTS.has(aspect), `aspect 须为 ${[...ASPECTS].join(' / ')}`);
  const style = String(input.style || rawShots?.style || '').trim();

  const errors = [];
  const warnings = [];
  const seenIds = new Set();

  const normalized = shotsArr.map((raw, idx) => {
    const id = shotIdOf(raw, idx);
    if (seenIds.has(id)) {
      errors.push({ id, code: 'DUPLICATE_ID', msg: `镜头编号重复：${id}` });
    }
    seenIds.add(id);

    const duration = Number(raw?.duration ?? 4);
    if (!Number.isFinite(duration) || duration < 0.5 || duration > 30) {
      errors.push({ id, code: 'INVALID_DURATION', msg: `镜头 ${id} 时长须在 0.5–30s 之间（当前 ${raw?.duration}）` });
    } else if (duration > 10 && classifyTier(raw) === 'i2v') {
      warnings.push({ id, code: 'LONG_SHOT', msg: `镜头 ${id} 时长 ${duration}s 超过常见视频模型最佳窗口（建议拆镜 <=8s）` });
    }

    if (!String(raw?.visual || '').trim() && !String(raw?.action || '').trim() && !raw?.html && !raw?.htmlPath) {
      errors.push({ id, code: 'EMPTY_PROMPT', msg: `镜头 ${id} 缺少 visual 或 action 描述` });
    }

    const estSpeech = estimateSpeechSeconds(raw?.line);
    if (estSpeech > 0 && Number.isFinite(duration) && estSpeech > duration - 0.35) {
      warnings.push({
        id,
        code: 'DIALOGUE_PACE',
        msg: `镜头 ${id} 台词预计需 ${estSpeech.toFixed(1)}s，当前时长 ${duration}s 偏紧，建议加长至 ${Math.ceil((estSpeech + 0.6) * 2) / 2}s`
      });
    }

    return { ...raw, id, duration: Number.isFinite(duration) ? duration : 4 };
  });

  const { waves, depsMap, errors: dagErrors } = computeDagWaves(normalized);
  errors.push(...dagErrors);

  const castDict = rawCast.characters && typeof rawCast.characters === 'object' ? rawCast.characters : rawCast;
  const sceneDict = Object.keys(rawScenes).length ? rawScenes : (rawCast.scenes && typeof rawCast.scenes === 'object' ? rawCast.scenes : {});
  const castNames = Object.keys(castDict).filter(k => !(castDict === rawCast && k === 'scenes' && sceneDict === rawCast.scenes));
  const sceneNames = Object.keys(sceneDict);

  // Only files are checked: inline cast and scenes have no folder to resolve paths against.
  const folderOf = (inline, file) => (inline == null && file ? path.dirname(resolveSafePath(file)) : null);
  const shotsDir = folderOf(input.shots, input.shotsPath);
  const castDir = folderOf(input.cast, input.castPath);
  const sceneDir = sceneDict === rawScenes ? folderOf(input.scenes, input.scenesPath) : castDir;
  const missingFiles = new Map();
  const checkFile = (ref, dir, label, id) => {
    if (dir && !missingFiles.has(ref) && fileMissing(ref, dir)) missingFiles.set(ref, { label, id });
  };

  const usage = new Map();
  const lastFrame = { used: [], unused: [], voiced: [] };
  const previsTrack = { used: [], unused: [], withLastFrame: [] };
  const compiled = normalized.map(shot => {
    const tier = classifyTier(shot);
    const lastVisual = tier === 'i2v' ? lastVisualOf(shot) : '';
    if (lastVisual) lastFrame.used.push(shot.id);
    else if (lastVisualOf(shot) && !(shot.product && shot.image && tier === 'static_25d')) lastFrame.unused.push(shot.id);
    const rawPrevis = parsePrevis(shot);
    const previs = tier === 'i2v' ? rawPrevis : null;
    if (previs) {
      previsTrack.used.push(shot.id);
      if (lastVisual) previsTrack.withLastFrame.push(shot.id);
      checkFile(previs.src, shotsDir, previs.htmlSource ? '白模预演页' : '白模预演', shot.id);
    } else if (rawPrevis) {
      previsTrack.unused.push(shot.id);
    }
    const chars = Array.isArray(shot.characters) ? shot.characters.filter(Boolean) : [];
    const wear = shot.wear && typeof shot.wear === 'object' && !Array.isArray(shot.wear) ? shot.wear : {};
    const castEntries = [];
    const refOwners = new Map();
    const addRef = (ref, owner) => {
      if (ref) refOwners.set(ref, (refOwners.get(ref) || new Set()).add(owner));
    };
    const speaker = resolveSpeaker(shot, chars);
    if (speaker?.ambiguous) {
      warnings.push({ id: shot.id, code: 'SPEAKER_AMBIGUOUS', msg: `镜头 ${shot.id} 有多个角色和台词但没写 speaker，视频模型可能让错的人开口，请用 speaker 指定说话人` });
    } else if (speaker?.notInShot) {
      const inShotGuesses = suggestCloseNames(speaker.name, chars);
      const castGuesses = !Object.hasOwn(castDict, speaker.name) ? suggestCloseNames(speaker.name, castNames) : [];
      const hint = inShotGuesses.length
        ? `（是不是${formatNames(inShotGuesses)}？）`
        : (castGuesses.length ? `（cast 中相近角色：${formatNames(castGuesses)}）` : '');
      warnings.push({ id: shot.id, code: 'SPEAKER_NOT_IN_SHOT', msg: `说话人「${speaker.name}」不在镜头 ${shot.id} 的 characters 中${hint}，已按画外音处理；若应出镜请加入 characters` });
    }
    const voiceRef = (speaker?.name && Object.hasOwn(castDict, speaker.name) && castDict[speaker.name]?.voice) || null;
    checkFile(voiceRef, castDir, `「${speaker?.name}」音色`, shot.id);

    for (const name of chars) {
      const info = Object.hasOwn(castDict, name) ? castDict[name] : null;
      if (!info || typeof info !== 'object') {
        const guesses = suggestCloseNames(name, castNames);
        const hint = guesses.length
          ? `（是不是${formatNames(guesses)}？）`
          : (castNames.length > 0 && castNames.length <= CAST_LIST_SHOWN ? `（cast 已定义：${castNames.join('、')}）` : '');
        warnings.push({ id: shot.id, code: 'MISSING_CAST_REF', msg: `角色「${name}」未在 cast 中定义${hint}，该镜不会带入外貌与参考图` });
        castEntries.push([name, { look: name }]);
        continue;
      }
      const wanted = String(wear[name] || '').trim();
      const dressed = dressCharacter(info, wanted);
      castEntries.push([name, dressed]);
      for (const ref of dressed.refs) {
        addRef(ref, name);
        checkFile(ref, castDir, `「${name}」参考图`, shot.id);
      }
      if (dressed.unknown) {
        const guesses = suggestCloseNames(wanted, dressed.names);
        const choices = dressed.names.length ? `可选：${dressed.names.join('、')}` : '';
        const hint = guesses.length
          ? `（是不是${formatNames(guesses)}？${choices}）`
          : (choices ? `（${choices}）` : '');
        warnings.push({ id: shot.id, code: 'OUTFIT_UNKNOWN', msg: `镜头 ${shot.id} 里「${name}」的服装「${wanted}」不在 cast 的 outfits 中${hint}，已按基础造型编译` });
      }
      const use = usage.get(name) || { shots: new Set(), speaks: false, noLook: null, noRef: null };
      usage.set(name, use);
      use.shots.add(shot.id);
      if (speaker?.name === name && !speaker.offscreen) use.speaks = true;
      if (!dressed.look) use.noLook ??= shot.id;
      if (!dressed.refs.length) use.noRef ??= { id: shot.id, outfits: wanted ? [] : dressed.names };
    }
    for (const name of Object.keys(wear)) {
      if (!chars.includes(name)) {
        const guesses = suggestCloseNames(name, chars);
        const hint = guesses.length ? `（是不是${formatNames(guesses)}？）` : '';
        warnings.push({ id: shot.id, code: 'OUTFIT_UNKNOWN', msg: `镜头 ${shot.id} 的 wear 写了「${name}」，但该角色不在 characters 中${hint}` });
      }
    }

    const sceneRaw = typeof shot.scene === 'string' ? shot.scene : '';
    const sceneEntry = sceneRaw && Object.hasOwn(sceneDict, sceneRaw) ? sceneDict[sceneRaw] : null;
    if (sceneRaw && !sceneEntry && sceneNames.length) {
      const guesses = suggestCloseNames(sceneRaw, sceneNames);
      if (guesses.length) {
        warnings.push({ id: shot.id, code: 'MISSING_SCENE_REF', msg: `场景「${sceneRaw}」未在 scenes 中定义（是不是${formatNames(guesses)}？），该镜不会带入场景描述与参考图` });
      }
    }
    addRef(sceneEntry?.ref, `场景「${sceneRaw}」`);
    checkFile(sceneEntry?.ref, sceneDir, `场景「${sceneRaw}」`, shot.id);
    const uniqueRefs = [...refOwners.keys()];
    const deps = depsMap.get(shot.id) || [];

    // Seedance and Hailuo H3 refuse reference pictures and voices next to two frames, and no other family is
    // known to need them there. The pictures then serve to draw the frames.
    const refs = lastVisual ? [] : uniqueRefs;
    if (lastVisual && voiceRef) lastFrame.voiced.push(shot.id);

    const prompts = compileDialect({
      shot, castEntries, sceneEntry, refs, refOwners, speaker, targetModel, aspect, style, lastVisual, previs
    });

    const previsSynth = previs?.htmlSource
      ? {
          mode: 'html',
          htmlPath: previs.src,
          ...(previs.params ? { params: previs.params } : {}),
          out: previs.videoRef,
          duration: shot.duration,
          aspect,
          resolution: '720p'
        }
      : null;

    return {
      id: shot.id,
      duration: shot.duration,
      tier,
      ...(tier === 'static_25d' && shot.image && shot.product && {
        synth: { mode: 'product', image: shot.image, product: shot.product, duration: shot.duration, aspect }
      }),
      ...(tier === 'html_motion' && shot.htmlPath && {
        synth: {
          mode: 'html',
          htmlPath: shot.htmlPath,
          ...(shot.params && typeof shot.params === 'object' ? { params: shot.params } : {}),
          duration: shot.duration,
          aspect
        }
      }),
      firstFrameSource: shot.firstFrameSource || (deps.length ? 'previous_tail' : 'independent'),
      dependsOn: deps.length ? (deps.length === 1 ? deps[0] : deps) : null,
      ...prompts,
      refs,
      ...(lastVisual && uniqueRefs.length ? { frameRefs: uniqueRefs } : {}),
      ...(previs ? { previsRef: previs.videoRef } : {}),
      ...(previsSynth ? { previsSynth } : {}),
      ...(voiceRef && !lastVisual ? { voiceRef } : {})
    };
  });

  // One reminder per character, not per shot, so long episodes keep a short reply.
  for (const [name, use] of usage) {
    if (use.noLook) warnings.push({ id: use.noLook, code: 'MISSING_LOOK', msg: `角色「${name}」没有外貌描述，请在 cast 补 look（年龄、发型、固定特征）` });
    if (use.noRef && (use.speaks || use.shots.size > 1)) {
      const { id, outfits } = use.noRef;
      warnings.push({ id, code: 'MISSING_REF', msg: `角色「${name}」在镜头 ${id} 没有参考图，跨镜头容易变脸，请在 cast 补 ref${outfits.length ? `，或在镜头 wear 指定服装（可选：${outfits.join('、')}）` : ''}` });
    }
  }

  // Without action, movement written in visual also ends up in the first-frame prompt. Lines count as movement.
  const still = normalized.filter((shot, i) => compiled[i].tier === 'i2v' && Array.isArray(shot.characters) && shot.characters.some(Boolean)
    && !String(shot.action || '').trim() && String(shot.visual || '').trim() && !String(shot.line || '').trim()).map(shot => shot.id);
  if (still.length) {
    warnings.push({
      id: still[0],
      code: 'MISSING_ACTION',
      msg: `${still.length} 个人物镜头没写 action：${listShots(still)}。visual 只写首帧静态画面，动作过程（发力、触地、缓冲）请写进 action`
    });
  }

  if (lastFrame.used.length && ['hailuo', 'generic'].includes(targetModel)) {
    warnings.push({
      id: lastFrame.used[0],
      code: 'LAST_FRAME_MODEL',
      msg: `${listShots(lastFrame.used)} 要用首尾帧生成，${targetModel === 'hailuo'
        ? '海螺 2.3 只收首帧，请选 H3 或 Hailuo 02'
        : '不是每个视频模型都支持，出片前请先确认所用型号'}`
    });
  }
  if (lastFrame.voiced.length) {
    warnings.push({
      id: lastFrame.voiced[0],
      code: 'LAST_FRAME_VOICE',
      msg: `${listShots(lastFrame.voiced)} 有台词又用首尾帧，生成时一般不能再附音色样本，声音可能和其他镜头不同；请后期配音，或去掉 lastVisual`
    });
  }
  if (lastFrame.unused.length) {
    warnings.push({
      id: lastFrame.unused[0],
      code: 'LAST_FRAME_UNUSED',
      msg: `${listShots(lastFrame.unused)} 写了 lastVisual，但按 tier 在本地合成，不会用到尾帧；要用视频模型生成请把 tier 改为 i2v`
    });
  }
  if (previsTrack.withLastFrame.length) {
    warnings.push({
      id: previsTrack.withLastFrame[0],
      code: 'PREVIS_LAST_FRAME',
      msg: `${listShots(previsTrack.withLastFrame)} 同时写了 previs 与 lastVisual，多数视频模型不能同时收参考视频与首尾双帧；请二选一，或用 ob_frame / ob_synth(times) 从白模抽首尾关键帧`
    });
  }
  if (previsTrack.used.length && ['veo', 'hailuo', 'generic'].includes(targetModel)) {
    warnings.push({
      id: previsTrack.used[0],
      code: 'PREVIS_MODEL',
      msg: `${listShots(previsTrack.used)} 用了白模参考视频，${targetModel === 'generic'
        ? '不是每个视频模型都支持视频运动参考'
        : `${targetModel} 部分型号以首尾帧为主，不一定支持视频运动参考`}；若不支持，请从白模抽关键帧再生成`
    });
  }
  if (previsTrack.unused.length) {
    warnings.push({
      id: previsTrack.unused[0],
      code: 'PREVIS_UNUSED',
      msg: `${listShots(previsTrack.unused)} 写了 previs，但按 tier 在本地合成，不会传给视频模型；要用视频模型渲染请把 tier 改为 i2v`
    });
  }

  // One warning for all files; while writing the script they may simply not exist yet.
  if (missingFiles.size) {
    const all = [...missingFiles];
    const shown = all.slice(0, MISSING_FILES_SHOWN).map(([ref, { label }]) => `${label} ${ref}`).join('、');
    warnings.push({
      id: all[0][1].id,
      code: 'MISSING_FILE',
      msg: `找不到 ${all.length} 个参考文件：${shown}${all.length > MISSING_FILES_SHOWN ? ' 等' : ''}。相对路径以所在 JSON 的文件夹为准，出片前请补齐`
    });
  }

  const tierSummary = { i2v: 0, static_25d: 0, html_motion: 0 };
  for (const c of compiled) tierSummary[c.tier] = (tierSummary[c.tier] || 0) + 1;

  return {
    ok: errors.length === 0,
    targetModel,
    aspect,
    shotCount: compiled.length,
    tierSummary,
    errors,
    warnings,
    waves,
    compiled
  };
}
