// Pure, deterministic 3-way merge for parallel timeline fragments (zero I/O, zero relative imports).
// Lets independent workers edit disjoint clips or disjoint fields concurrently and merge back safely.

export const CLIP_FIELDS = Object.freeze([
  'id', 'src', 'trim', 'speed', 'ramp', 'transitionIn', 'dialogue',
  'audio', 'overlays', 'locked', 'reviewed', 'note', 'fit', 'focus', 'motion', 'align', 'look'
]);

const CLIP_FIELD_SET = new Set(CLIP_FIELDS);
const SETTING_SECTIONS = Object.freeze(['output', 'look', 'audio', 'subtitles']);
const DELETE_SENTINEL = Symbol('delete');

const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(v => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  const keys = Object.keys(value).filter(k => value[k] !== undefined).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function keyOf(value) {
  return value === DELETE_SENTINEL ? '__OB_DELETE__' : canonicalJson(value);
}

function normalizeFragment(raw, index) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`第 ${index + 1} 个片段须为对象`);
  }
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : `fragment-${index + 1}`;
  const src = raw.timeline && typeof raw.timeline === 'object' && !Array.isArray(raw.timeline) ? raw.timeline : raw;
  const full = Boolean(raw.full);
  const clips = src.clips === undefined ? [] : src.clips;
  if (!Array.isArray(clips)) throw new Error(`${label} 的 clips 须为数组`);
  const removedIds = raw.removedIds === undefined ? [] : raw.removedIds;
  if (!Array.isArray(removedIds) || !removedIds.every(id => typeof id === 'string' && id.trim())) {
    throw new Error(`${label} 的 removedIds 须为非空字符串数组`);
  }
  const seen = new Set();
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error(`${label}.clips[${i}] 须为对象`);
    if (typeof c.id !== 'string' || !c.id.trim()) throw new Error(`${label}.clips[${i}] 缺少镜头 id，无法按编号合并`);
    if (seen.has(c.id)) throw new Error(`${label} 存在重复镜头 id：${c.id}`);
    seen.add(c.id);
    for (const k of Object.keys(c)) {
      if (k !== 'afterId' && !CLIP_FIELD_SET.has(k)) throw new Error(`${label} 镜头 ${c.id} 包含不支持的字段：${k}`);
    }
  }
  return { label, full, clips, removedIds, src };
}

function mergeArrayLayer(baseArr, fragmentArrs, sortKey) {
  const result = Array.isArray(baseArr) ? baseArr.map(clone) : [];
  const seen = new Set(result.map(canonicalJson));
  let added = 0;
  for (const arr of fragmentArrs) {
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const sig = canonicalJson(item);
      if (seen.has(sig)) continue;
      seen.add(sig);
      result.push(clone(item));
      added++;
    }
  }
  if (added > 0 && sortKey) {
    result.sort((a, b) => (Number(a?.[sortKey]) || 0) - (Number(b?.[sortKey]) || 0));
  }
  return { items: result, added };
}

export function mergeTimelineFragments(base, rawFragments, { strategy = 'fail' } = {}) {
  if (!base || typeof base !== 'object' || !Array.isArray(base.clips)) {
    throw new Error('base 时间线须包含 clips 数组');
  }
  if (!Array.isArray(rawFragments) || rawFragments.length === 0) {
    throw new Error('fragments 须为非空数组');
  }
  if (strategy !== 'fail' && strategy !== 'last') {
    throw new Error('strategy 须为 fail 或 last');
  }

  const fragments = rawFragments.map(normalizeFragment);
  const baseById = new Map();
  for (const clip of base.clips) {
    if (typeof clip?.id === 'string' && clip.id.trim()) {
      if (baseById.has(clip.id)) throw new Error(`base 时间线存在重复镜头 id：${clip.id}`);
      baseById.set(clip.id, clip);
    }
  }

  // Track field mutations per existing clip: clipId -> Map<field, Array<{from, order, value}>>
  const clipMutations = new Map();
  // Track removals: clipId -> Array<{from, order}>
  const removals = new Map();
  // Track new clips: clipId -> Array<{from, order, clip, afterId}>
  const additions = new Map();
  const additionOrder = [];
  // Track top-level section key mutations: section -> Map<subKey, Array<{from, order, value}>>
  const settingMutations = new Map(SETTING_SECTIONS.map(s => [s, new Map()]));

  const pushMap = (map, key, entry) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(entry);
  };

  for (let order = 0; order < fragments.length; order++) {
    const frag = fragments[order];
    const presentIds = new Set();

    for (const fc of frag.clips) {
      presentIds.add(fc.id);
      const baseClip = baseById.get(fc.id);
      if (baseClip) {
        if (!clipMutations.has(fc.id)) clipMutations.set(fc.id, new Map());
        const fieldMap = clipMutations.get(fc.id);
        for (const k of Object.keys(fc)) {
          if (k === 'id' || k === 'afterId') continue;
          if (canonicalJson(fc[k]) !== canonicalJson(baseClip[k])) {
            pushMap(fieldMap, k, { from: frag.label, order, value: clone(fc[k]) });
          }
        }
        if (frag.full) {
          for (const k of Object.keys(baseClip)) {
            if (k === 'id') continue;
            if (!(k in fc) && baseClip[k] !== undefined) {
              pushMap(fieldMap, k, { from: frag.label, order, value: DELETE_SENTINEL });
            }
          }
        }
      } else {
        const { afterId, ...cleanClip } = fc;
        if (!additions.has(fc.id)) additionOrder.push(fc.id);
        pushMap(additions, fc.id, { from: frag.label, order, clip: clone(cleanClip), afterId: afterId || null });
      }
    }

    const removedInFrag = new Set(frag.removedIds);
    if (frag.full) {
      for (const id of baseById.keys()) {
        if (!presentIds.has(id)) removedInFrag.add(id);
      }
    }
    for (const id of removedInFrag) {
      if (baseById.has(id)) pushMap(removals, id, { from: frag.label, order });
    }

    for (const section of SETTING_SECTIONS) {
      const fragSec = frag.src[section];
      if (!fragSec || typeof fragSec !== 'object' || Array.isArray(fragSec)) continue;
      const baseSec = base[section] && typeof base[section] === 'object' ? base[section] : {};
      const subMap = settingMutations.get(section);
      for (const k of Object.keys(fragSec)) {
        if (canonicalJson(fragSec[k]) !== canonicalJson(baseSec[k])) {
          pushMap(subMap, k, { from: frag.label, order, value: clone(fragSec[k]) });
        }
      }
    }
  }

  const conflicts = [];
  const warnings = [];
  const updatedClips = new Set();
  const addedClips = [];
  const removedClips = [];
  const updatedSettings = [];

  const merged = clone(base);
  const nextClips = [];

  for (const baseClip of merged.clips) {
    const id = baseClip?.id;
    if (!id) {
      nextClips.push(baseClip);
      continue;
    }
    const remList = removals.get(id) || [];
    const fieldMap = clipMutations.get(id);
    const hasEdits = Boolean(fieldMap && fieldMap.size > 0);

    if (remList.length > 0 && hasEdits) {
      const modifiedBy = [...new Set([...fieldMap.values()].flat().map(e => e.from))];
      const removedBy = [...new Set(remList.map(e => e.from))];
      const lastRemOrder = remList.at(-1).order;
      const lastEditOrder = Math.max(...[...fieldMap.values()].flat().map(e => e.order));
      if (strategy === 'fail') {
        conflicts.push({ scope: 'clip', id, reason: 'DELETE_MODIFY_CONFLICT', removedBy, modifiedBy });
        nextClips.push(baseClip);
        continue;
      }
      if (lastRemOrder > lastEditOrder) {
        warnings.push({ code: 'DELETE_WON', scope: 'clip', id, chosen: remList.at(-1).from });
        removedClips.push(id);
        continue;
      }
      warnings.push({ code: 'EDIT_WON', scope: 'clip', id, chosen: modifiedBy.at(-1) });
    } else if (remList.length > 0) {
      removedClips.push(id);
      continue;
    }

    if (hasEdits) {
      for (const [field, edits] of fieldMap.entries()) {
        const distinct = [];
        const seenVal = new Set();
        for (const e of edits) {
          const sig = keyOf(e.value);
          if (!seenVal.has(sig)) {
            seenVal.add(sig);
            distinct.push(e);
          }
        }
        let chosen = distinct[0];
        if (distinct.length > 1) {
          if (strategy === 'fail') {
            conflicts.push({
              scope: 'clip',
              id,
              field,
              reason: 'FIELD_CONFLICT',
              base: clone(baseClip[field]),
              values: distinct.map(d => ({ from: d.from, value: d.value === DELETE_SENTINEL ? null : d.value }))
            });
            continue;
          }
          chosen = edits.at(-1);
          warnings.push({ code: 'OVERWRITE', scope: 'clip', id, field, chosen: chosen.from });
        }
        if (chosen.value === DELETE_SENTINEL) delete baseClip[field];
        else baseClip[field] = clone(chosen.value);
        updatedClips.add(id);
      }
    }
    nextClips.push(baseClip);
  }

  // Insert new clips deterministically (honoring optional afterId when present).
  for (const id of additionOrder) {
    const list = additions.get(id);
    const distinct = [];
    const seenVal = new Set();
    for (const entry of list) {
      const sig = canonicalJson(entry.clip);
      if (!seenVal.has(sig)) {
        seenVal.add(sig);
        distinct.push(entry);
      }
    }
    let chosen = distinct[0];
    if (distinct.length > 1) {
      if (strategy === 'fail') {
        conflicts.push({
          scope: 'clip',
          id,
          reason: 'DUPLICATE_NEW_CLIP',
          values: distinct.map(d => ({ from: d.from, value: d.clip }))
        });
        continue;
      }
      chosen = list.at(-1);
      warnings.push({ code: 'OVERWRITE', scope: 'clip', id, chosen: chosen.from });
    }
    const anchor = chosen.afterId ? nextClips.findIndex(c => c.id === chosen.afterId) : -1;
    if (anchor >= 0) nextClips.splice(anchor + 1, 0, clone(chosen.clip));
    else nextClips.push(clone(chosen.clip));
    addedClips.push(id);
  }

  merged.clips = nextClips;

  // Merge top-level settings sections.
  for (const section of SETTING_SECTIONS) {
    const subMap = settingMutations.get(section);
    if (!subMap.size) continue;
    for (const [k, edits] of subMap.entries()) {
      const distinct = [];
      const seenVal = new Set();
      for (const e of edits) {
        const sig = canonicalJson(e.value);
        if (!seenVal.has(sig)) {
          seenVal.add(sig);
          distinct.push(e);
        }
      }
      let chosen = distinct[0];
      if (distinct.length > 1) {
        if (strategy === 'fail') {
          conflicts.push({
            scope: 'settings',
            section,
            field: k,
            reason: 'SETTING_CONFLICT',
            base: clone(base[section]?.[k]),
            values: distinct.map(d => ({ from: d.from, value: d.value }))
          });
          continue;
        }
        chosen = edits.at(-1);
        warnings.push({ code: 'OVERWRITE', scope: 'settings', section, field: k, chosen: chosen.from });
      }
      merged[section] = merged[section] && typeof merged[section] === 'object' ? merged[section] : {};
      merged[section][k] = clone(chosen.value);
      updatedSettings.push(`${section}.${k}`);
    }
  }

  // Merge timed layers (sfx, texts, overlays, markers) without duplicates.
  for (const [layer, sortKey] of [['sfx', 'at'], ['texts', 'start'], ['overlays', 'start'], ['markers', 'at']]) {
    const fragLayers = fragments.map(f => f.src[layer]).filter(Array.isArray);
    if (!fragLayers.length) continue;
    const { items, added } = mergeArrayLayer(base[layer], fragLayers, sortKey);
    if (added > 0) {
      merged[layer] = items;
      updatedSettings.push(layer);
    }
  }

  return {
    ok: conflicts.length === 0,
    timeline: conflicts.length === 0 ? merged : null,
    summary: {
      fragments: fragments.length,
      updatedClips: [...updatedClips],
      addedClips,
      removedClips,
      updatedSettings
    },
    conflicts,
    warnings
  };
}
