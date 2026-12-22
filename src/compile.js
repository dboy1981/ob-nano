// ob_compile: Pure-function storyboard linter, multi-model prompt compiler, cost-tier router, and DAG wave scheduler.
import fs from 'node:fs';
import { NanoError, need, resolveSafePath } from './security.js';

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
      return JSON.parse(fs.readFileSync(safe, 'utf8'));
    } catch (err) {
      throw new NanoError('INVALID', `${label} 不是合法 JSON：${err.message}`, { path: pathVal });
    }
  }
  return null;
}

function estimateSpeechSeconds(line) {
  const text = String(line || '').replace(/[\s\p{P}]/gu, '');
  if (!text) return 0;
  const cjk = (text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const latin = text.length - cjk;
  return cjk / 5.2 + latin / 15.0;
}

function classifyTier(shot) {
  if (shot.tier && ['i2v', 'static_25d', 'html_motion'].includes(shot.tier)) return shot.tier;
  if (shot.type === 'title' || shot.type === 'card' || shot.html) return 'html_motion';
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

function compileDialect({ shot, castEntries, sceneEntry, refs, targetModel, aspect, style }) {
  const charLooks = castEntries.map(([name, info]) => `${name}（${info.look || name}）`).join('；');
  const sceneDesc = sceneEntry?.desc ? `场景：${sceneEntry.desc}` : (shot.scene ? `场景：${shot.scene}` : '');
  const framing = shot.framing || '';
  const camera = shot.camera || '';
  const visual = shot.visual || '';
  const action = shot.action || '';
  const line = String(shot.line || '').trim();
  const sound = String(shot.sound || '').trim();

  const firstFrameParts = [
    style,
    framing,
    sceneDesc,
    charLooks,
    visual,
    `画幅 ${aspect}，电影级构图与光影，禁止字幕水印文字`
  ].filter(Boolean);
  const firstFramePrompt = firstFrameParts.join('。');

  if (targetModel === 'seedance') {
    const refTags = refs.map((_, idx) => `@图${idx + 1}`).join(' ');
    const parts = [
      refTags ? `参考 ${refTags}` : '',
      [framing, camera].filter(Boolean).join('，'),
      action || visual,
      line ? `角色口型自然清晰说出：{${line}}` : '',
      sound ? `环境与音效：${sound}` : '',
      style ? `整体质感：${style}` : '',
      '动作连贯物理自然，无静止拖尾，无文字水印'
    ].filter(Boolean);
    return { firstFramePrompt, videoPrompt: parts.join('。') };
  }

  if (targetModel === 'veo') {
    const camEn = CAMERA_EN[camera] || camera || 'cinematic camera movement';
    const frameEn = FRAMING_EN[framing] || framing || 'medium shot';
    const parts = [
      `${frameEn}, ${camEn}.`,
      style ? `Style: ${style}.` : '',
      charLooks ? `Characters: ${charLooks}.` : '',
      action || visual,
      line ? `Spoken dialogue (natural lip-sync): "${line}".` : '',
      sound ? `Audio / SFX: ${sound}.` : '',
      `Aspect ratio ${aspect}, clean frame with no text or watermark.`
    ].filter(Boolean);
    return { firstFramePrompt, videoPrompt: parts.join(' ') };
  }

  if (targetModel === 'kling') {
    const parts = [
      [framing, camera].filter(Boolean).join('，'),
      action || visual,
      charLooks ? `人物一致性：${charLooks}` : '',
      line ? `人物清晰说出台词：“${line}”` : '',
      sound ? `音效：${sound}` : '',
      style,
      '运动流畅自然，保持首帧光线与人物服装一致，无文字水印'
    ].filter(Boolean);
    return { firstFramePrompt, videoPrompt: parts.join('。') };
  }

  // vidu / hailuo / generic
  const parts = [
    [framing, camera].filter(Boolean).join('，'),
    sceneDesc,
    action || visual,
    charLooks ? `人物：${charLooks}` : '',
    line ? `对白：“${line}”` : '',
    sound ? `声效：${sound}` : '',
    style
  ].filter(Boolean);
  return { firstFramePrompt, videoPrompt: parts.join('。') };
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
    const id = String(raw?.id || `s${String(idx + 1).padStart(2, '0')}`).trim();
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

    if (!String(raw?.visual || '').trim() && !String(raw?.action || '').trim() && !raw?.html) {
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

  const compiled = normalized.map(shot => {
    const tier = classifyTier(shot);
    const chars = Array.isArray(shot.characters) ? shot.characters.filter(Boolean) : [];
    const castEntries = [];
    const refs = [];
    let voiceRef = null;

    for (const name of chars) {
      const info = castDict[name];
      if (!info) {
        warnings.push({ id: shot.id, code: 'MISSING_CAST_REF', msg: `角色「${name}」未在 cast 中定义` });
        castEntries.push([name, { look: name }]);
        continue;
      }
      castEntries.push([name, info]);
      if (info.ref) refs.push(info.ref);
      if (Array.isArray(info.refs)) refs.push(...info.refs.filter(Boolean));
      if (!voiceRef && info.voice && (shot.speaker === name || (!shot.speaker && shot.line))) {
        voiceRef = info.voice;
      }
    }

    const sceneEntry = shot.scene ? sceneDict[shot.scene] : null;
    if (sceneEntry?.ref) refs.push(sceneEntry.ref);
    const uniqueRefs = [...new Set(refs)];
    const deps = depsMap.get(shot.id) || [];

    const { firstFramePrompt, videoPrompt } = compileDialect({
      shot, castEntries, sceneEntry, refs: uniqueRefs, targetModel, aspect, style
    });

    return {
      id: shot.id,
      duration: shot.duration,
      tier,
      firstFrameSource: shot.firstFrameSource || (deps.length ? 'previous_tail' : 'independent'),
      dependsOn: deps.length ? (deps.length === 1 ? deps[0] : deps) : null,
      firstFramePrompt,
      videoPrompt,
      refs: uniqueRefs,
      ...(voiceRef ? { voiceRef } : {})
    };
  });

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
