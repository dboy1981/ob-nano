// Pure, zero-dependency declarative timeline anchor & relative-time resolver.
// Lets sfx, texts, overlays, audio tracks, subtitle cues, and markers bind to
// clip boundaries ({ clip: 1 | "hero", edge?: "start"|"end"|"mid", offset?: s })
// or named anchors ({ anchor: "hero_reveal", offset?: s }) so edits stay in sync.

const VALID_EDGES = new Set(['start', 'end', 'mid']);
const VALID_REF_KEYS = new Set(['clip', 'edge', 'anchor', 'offset']);
const EPS = 1e-3;

const round = (n, digits = 3) => Number(Number(n).toFixed(digits));

export function isTimeRef(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Remap 1-based numeric clip references across clip insert/move/remove operations.
// String clip IDs and named anchor references stay declarative and untouched.
export function remapTimeRef(value, oldToNew) {
  if (!isTimeRef(value) || typeof value.clip !== 'number' || !Number.isInteger(value.clip)) {
    return { ref: value, dropped: false };
  }
  const oldIdx = value.clip - 1;
  if (oldIdx < 0 || oldIdx >= oldToNew.length) return { ref: value, dropped: false };
  const nextIdx = oldToNew[oldIdx];
  if (nextIdx < 0) return { ref: value, dropped: true };
  if (nextIdx === oldIdx) return { ref: value, dropped: false };
  return { ref: { ...value, clip: nextIdx + 1 }, dropped: false };
}

function validateRefShape(ref, where) {
  const keys = Object.keys(ref);
  for (const k of keys) {
    if (!VALID_REF_KEYS.has(k)) {
      throw new Error(`${where} 包含不支持的时间锚点字段：${k}（仅支持 clip / edge / anchor / offset）`);
    }
  }
  const hasClip = ref.clip !== undefined && ref.clip !== null;
  const hasAnchor = ref.anchor !== undefined && ref.anchor !== null;
  if (hasClip === hasAnchor) {
    throw new Error(`${where} 须在 clip 与 anchor 中二选一`);
  }
  if (hasClip) {
    const okNum = typeof ref.clip === 'number' && Number.isInteger(ref.clip) && ref.clip >= 1;
    const okStr = typeof ref.clip === 'string' && ref.clip.trim().length > 0;
    if (!okNum && !okStr) throw new Error(`${where}.clip 须为 1 起的镜头序号或镜头 id`);
    if (ref.edge != null && !VALID_EDGES.has(ref.edge)) {
      throw new Error(`${where}.edge 须为 start / end / mid（当前 ${ref.edge}）`);
    }
  }
  if (hasAnchor) {
    if (typeof ref.anchor !== 'string' || !ref.anchor.trim()) {
      throw new Error(`${where}.anchor 须为非空锚点名`);
    }
    if (ref.edge != null) {
      throw new Error(`${where} 引用命名 anchor 时不能同时指定 edge`);
    }
  }
  if (ref.offset != null) {
    const off = Number(ref.offset);
    if (!Number.isFinite(off)) throw new Error(`${where}.offset 须为有限秒数`);
  }
}

export function resolveTimelineAnchors(timeline, resolvedClips = [], totalDuration = 0) {
  if (!timeline || typeof timeline !== 'object') {
    return { timeline, anchors: {}, warnings: [] };
  }

  const clipList = Array.isArray(resolvedClips) ? resolvedClips : [];
  const clipById = new Map();
  for (let i = 0; i < clipList.length; i++) {
    const c = clipList[i];
    if (c?.id != null && String(c.id).trim()) {
      const key = String(c.id).trim();
      if (!clipById.has(key)) clipById.set(key, c);
    }
  }

  const rawAnchors = timeline.anchors;
  if (rawAnchors != null && (typeof rawAnchors !== 'object' || Array.isArray(rawAnchors))) {
    throw new Error('timeline.anchors 须为对象，如 { "hero_reveal": { "clip": 2, "edge": "start", "offset": 0.4 } }');
  }

  const resolvedAnchors = {};
  const visiting = new Set();
  const warnings = [];

  function resolveClipEdge(clipRef, edge, where) {
    let target = null;
    if (typeof clipRef === 'number') {
      if (clipRef < 1 || clipRef > clipList.length) {
        throw new Error(`${where}.clip=${clipRef} 超出范围（当前共 ${clipList.length} 个镜头）`);
      }
      target = clipList[clipRef - 1];
    } else {
      target = clipById.get(String(clipRef).trim()) || null;
      if (!target) {
        throw new Error(`${where}.clip="${clipRef}" 未找到对应 id 的镜头`);
      }
    }
    const start = Number(target.timelineStart ?? target.start ?? 0);
    const dur = Number(target.clipDuration ?? (target.end != null ? target.end - start : 0));
    const end = start + dur;
    if (edge === 'end') return end;
    if (edge === 'mid') return start + dur / 2;
    return start;
  }

  function resolveAnchorName(name, where) {
    const key = String(name).trim();
    if (Object.hasOwn(resolvedAnchors, key)) return resolvedAnchors[key];
    if (!rawAnchors || !Object.hasOwn(rawAnchors, key)) {
      throw new Error(`${where} 引用了未定义的锚点 "${key}"`);
    }
    if (visiting.has(key)) {
      throw new Error(`timeline.anchors 存在循环引用：${[...visiting, key].join(' -> ')}`);
    }
    visiting.add(key);
    try {
      const val = resolveSpec(rawAnchors[key], `anchors.${key}`);
      resolvedAnchors[key] = val;
      return val;
    } finally {
      visiting.delete(key);
    }
  }

  function resolveSpec(spec, where) {
    if (typeof spec === 'number') {
      if (!Number.isFinite(spec)) throw new Error(`${where} 须为有限秒数`);
      return round(spec);
    }
    if (!isTimeRef(spec)) {
      throw new Error(`${where} 须为秒数或锚点对象（{ clip/anchor, edge?, offset? }）`);
    }
    validateRefShape(spec, where);
    const offset = spec.offset == null ? 0 : Number(spec.offset);
    const base = spec.clip != null
      ? resolveClipEdge(spec.clip, spec.edge || 'start', where)
      : resolveAnchorName(spec.anchor, where);
    return round(base + offset);
  }

  if (rawAnchors) {
    for (const key of Object.keys(rawAnchors)) {
      if (!key.trim()) throw new Error('timeline.anchors 的锚点名不能为空');
      resolveAnchorName(key, `anchors.${key}`);
    }
  }

  const resolveField = (value, where, { clampStart = true, warnOutOfBounds = true } = {}) => {
    if (!isTimeRef(value)) return value;
    const raw = resolveSpec(value, where);
    let out = raw;
    if (clampStart && out < 0) {
      warnings.push(`${where} 锚点解析结果 ${raw}s 早于片头，已钳位到 0s`);
      out = 0;
    }
    if (warnOutOfBounds && totalDuration > 0 && out > totalDuration + EPS) {
      warnings.push(`${where} 锚点解析结果 ${raw}s 超出成片总长 ${round(totalDuration)}s`);
    }
    return round(out);
  };

  const resolveSpan = (item, where) => {
    if (!item || typeof item !== 'object') return item;
    const hasRefStart = isTimeRef(item.start);
    const hasRefEnd = isTimeRef(item.end);
    const hasDur = item.end == null && item.duration != null;
    if (!hasRefStart && !hasRefEnd && !hasDur) return item;
    const next = { ...item };
    if (hasRefStart) next.start = resolveField(item.start, `${where}.start`);
    if (hasRefEnd) {
      next.end = resolveField(item.end, `${where}.end`, { clampStart: true, warnOutOfBounds: false });
    } else if (hasDur) {
      const dur = Number(item.duration);
      if (!Number.isFinite(dur) || dur <= 0) throw new Error(`${where}.duration 须为大于 0 的秒数`);
      const s = Number(next.start ?? 0);
      if (!Number.isFinite(s)) throw new Error(`${where}.start 须为有效秒数`);
      next.end = round(s + dur);
    }
    return next;
  };

  const next = { ...timeline };

  if (Array.isArray(timeline.sfx)) {
    next.sfx = timeline.sfx.map((s, i) => (s && isTimeRef(s.at)
      ? { ...s, at: resolveField(s.at, `sfx[${i}].at`) }
      : s));
  }

  if (Array.isArray(timeline.texts)) {
    next.texts = timeline.texts.map((t, i) => resolveSpan(t, `texts[${i}]`));
  }

  if (Array.isArray(timeline.overlays)) {
    next.overlays = timeline.overlays.map((o, i) => resolveSpan(o, `overlays[${i}]`));
  }

  if (Array.isArray(timeline.markers)) {
    next.markers = timeline.markers.map((m, i) => {
      if (!m || typeof m !== 'object') return m;
      const changed = isTimeRef(m.at) || isTimeRef(m.start) || isTimeRef(m.end);
      if (!changed) return m;
      const out = { ...m };
      if (isTimeRef(m.at)) out.at = resolveField(m.at, `markers[${i}].at`);
      if (isTimeRef(m.start)) out.start = resolveField(m.start, `markers[${i}].start`);
      if (isTimeRef(m.end)) out.end = resolveField(m.end, `markers[${i}].end`, { clampStart: true, warnOutOfBounds: false });
      return out;
    });
  }

  if (timeline.subtitles && Array.isArray(timeline.subtitles.cues)) {
    next.subtitles = {
      ...timeline.subtitles,
      cues: timeline.subtitles.cues.map((c, i) => resolveSpan(c, `subtitles.cues[${i}]`))
    };
  }

  if (timeline.audio && typeof timeline.audio === 'object') {
    const audio = { ...timeline.audio };
    const resolveMusic = (item, where) => {
      if (!item || typeof item !== 'object') return item;
      if (!isTimeRef(item.start) && !isTimeRef(item.at) && !isTimeRef(item.end)) return item;
      const out = { ...item };
      if (isTimeRef(item.start)) out.start = resolveField(item.start, `${where}.start`);
      if (isTimeRef(item.at)) out.at = resolveField(item.at, `${where}.at`);
      if (isTimeRef(item.end)) out.end = resolveField(item.end, `${where}.end`, { clampStart: true, warnOutOfBounds: false });
      return out;
    };
    if (audio.bgm != null) {
      audio.bgm = Array.isArray(audio.bgm)
        ? audio.bgm.map((b, i) => resolveMusic(b, `audio.bgm[${i}]`))
        : resolveMusic(audio.bgm, 'audio.bgm');
    }
    if (Array.isArray(audio.bgmTracks)) {
      audio.bgmTracks = audio.bgmTracks.map((b, i) => resolveMusic(b, `audio.bgmTracks[${i}]`));
    }
    const resolveVoice = (entry, where) => {
      if (!entry || typeof entry !== 'object') return entry;
      if (!isTimeRef(entry.at) && !isTimeRef(entry.start)) return entry;
      const out = { ...entry };
      if (isTimeRef(entry.at)) out.at = resolveField(entry.at, `${where}.at`);
      if (isTimeRef(entry.start)) out.start = resolveField(entry.start, `${where}.start`);
      return out;
    };
    for (const key of ['voiceover', 'narration']) {
      if (audio[key] != null) {
        audio[key] = Array.isArray(audio[key])
          ? audio[key].map((v, i) => resolveVoice(v, `audio.${key}[${i}]`))
          : resolveVoice(audio[key], `audio.${key}`);
      }
    }
    next.audio = audio;
  }

  return { timeline: next, anchors: resolvedAnchors, warnings };
}
