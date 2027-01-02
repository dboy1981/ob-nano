// Stateless local edits on timeline.json: every call reads the file, applies a batch of ops
// atomically (all or nothing), writes it back, and snapshots versions under .ob-cache/history/
// so undo/redo work without any database. Times in ops are seconds of the finished cut.
import fs from 'node:fs';
import path from 'node:path';
import { cacheDir, cachedJson, fileFingerprint, hashKey, readJsonCache, readTakeQc, writeJsonCache } from './cache.js';
import { layScript, scriptReport } from './script-cut.js';
import { numberedScript, sentenceCuts } from './sentence-edit.js';
import { readCachedTranscript } from './transcribe.js';
import { timelineDelta } from './compact.js';
import { audioEncoder } from './audio-edit.js';
import { probeMedia } from './ffmpeg.js';
import { continueAlign, normalizeAlign, overlapDuration } from './effects.js';
import { clipTiming } from './timemap.js';
import { analyzeBeats } from './beats.js';
import { openCodes } from './inspect.js';
import { clipSound, cutOffDubs, cutOffText } from './sound.js';
import { findDubs, findTakes, loadShots } from './takes.js';
import { importNleData } from './nle-import.js';
import { mergeTimelineFragments } from './timeline-merge.js';
import { isTimeRef, remapTimeRef } from './timeline-anchors.js';
import { normalizeRedactions } from './redact.js';
import { activeBaseDir, NanoError, atomicWriteFile, need, readJsonFile, readTextFile, resolveSafePath } from './security.js';

const EPS = 1e-3;
const MAX_OPS = 100;
const SLIVER_SEC = 0.1;
const CLIP_FIELDS = new Set(['id', 'src', 'trim', 'speed', 'ramp', 'transitionIn', 'dialogue', 'audio', 'overlays', 'redactions', 'locked', 'reviewed', 'note', 'fit', 'focus', 'motion', 'align', 'look']);
const BULK_FIELDS = new Set(['speed', 'transitionIn', 'audio', 'locked', 'reviewed', 'fit', 'focus', 'motion', 'look']);
const TIMING_FIELDS = new Set(['src', 'trim', 'start', 'end', 'speed', 'ramp', 'transitionIn']);
const FROM_SHOTS_FIELDS = new Set(['op', 'shotsPath', 'takes', 'dubs', 'partial', 'replace']);
const OUTPUT_ASPECTS = new Set(['9:16', '16:9', '4:3', '21:9', '1:1', '4:5']);
const SETTINGS_KEYS = new Set(['output', 'look', 'audio', 'subtitles', 'sfx', 'texts', 'overlays', 'markers', 'anchors']);

const clone = v => JSON.parse(JSON.stringify(v));
const round = (n, d = 3) => Number(Number(n).toFixed(d));
const serialize = tl => JSON.stringify(tl, null, 2) + '\n';
export const revisionOf = text => hashKey(text, 12);

function conflict(message, details) {
  return new NanoError('CONFLICT', message, details);
}

// Clip lengths need source durations when trim is omitted; probe once per file (cached).
async function makeSourceInfo(baseDir, cacheBase) {
  const memo = new Map();
  return async src => {
    const abs = resolveSafePath(src, { cwd: baseDir, mustExist: true });
    if (!memo.has(abs)) {
      const info = await cachedJson(cacheBase, 'analysis', { kind: 'probe', v: 2, file: fileFingerprint(abs) }, async () => {
        const p = await probeMedia(abs);
        return { duration: p.video?.duration ?? p.duration ?? 0, audioDuration: p.audio?.duration, hasVideo: Boolean(p.video), hasAudio: Boolean(p.audio) };
      });
      memo.set(abs, info);
    }
    return memo.get(abs);
  };
}

async function normalizeClip(clip, sourceInfo, outputPath) {
  need(clip && typeof clip.src === 'string', 'clip.src 必填');
  const info = await sourceInfo(clip.src);
  const audioOnly = Boolean(audioEncoder(outputPath));
  if (audioOnly) {
    need(info.hasAudio, `素材没有音轨：${clip.src}`);
    need(!clip.ramp && (!clip.transitionIn || clip.transitionIn.type === 'cut'), '纯音频不支持曲线变速或视频转场');
    need(!clip.redactions?.length, '纯音频不支持局部打码');
  } else {
    need(info.hasVideo, `素材没有视频轨：${clip.src}`);
    normalizeAlign(clip.align);
    if (clip.redactions != null) {
      try { normalizeRedactions(clip.redactions, 'clip.redactions'); }
      catch (err) { throw new NanoError('INVALID', err.message); }
    }
  }
  const duration = audioOnly ? info.audioDuration : info.duration;
  const a = Array.isArray(clip.trim) ? Math.max(0, Number(clip.trim[0]) || 0) : 0;
  const b = Array.isArray(clip.trim) && clip.trim[1] != null ? Math.min(duration, Number(clip.trim[1])) : duration;
  need(b > a + 0.05, `trim 区间无效：${clip.src} [${a}, ${b}]`);
  const { speed, ramp, map } = clipTiming(clip, a, b, 'clip');
  return { clip, a, b, speed, ramp, map, sourceDuration: duration, hasAudio: info.hasAudio };
}

// Same placement rules as the renderer: overlap transitions (dissolve, wipes, slides…) overlap the previous clip.
async function layout(tl, sourceInfo) {
  const items = [];
  let cursor = 0;
  for (let i = 0; i < tl.clips.length; i++) {
    const n = await normalizeClip(tl.clips[i], sourceInfo, tl.output?.path);
    const dur = n.map.duration; // same time map and rounding as the renderer
    const dissolve = overlapDuration(n.clip.transitionIn, dur, i);
    cursor = Math.max(0, cursor - dissolve);
    items.push({ ...n, index: i, start: cursor, end: cursor + dur, dur, dissolve });
    cursor += dur;
  }
  return { items, total: cursor };
}

// What is heard with each clip. A dub that is not there yet still counts as a voice.
const withSound = (items, baseDir, cacheBase) => Promise.all(items.map(async it => {
  const { audio } = it.clip;
  const dubFile = audio?.mode === 'dub' && audio.dubSrc ? resolveSafePath(audio.dubSrc, { cwd: baseDir }) : null;
  const sound = await clipSound(it, audio, { dubFile: dubFile && fs.existsSync(dubFile) ? dubFile : null, cacheBase });
  const ownVoice = it.hasAudio && (audio?.mode ?? 'original') === 'original' && !isScriptedSilent(it.clip);
  return { ...it, ...sound, voiced: Boolean(dubFile) || ownVoice };
}));

// Read-only layout for reviewers: same clip timing as the renderer and the editor. As in the renderer, a
// timeline given along with timelinePath is used in its place.
export async function loadTimelineLayout(input = {}) {
  const timelineAbs = input.timelinePath ? resolveSafePath(input.timelinePath, { mustExist: true }) : null;
  const inline = input.timeline && typeof input.timeline === 'object';
  need(timelineAbs || inline, '必须提供 timelinePath 或 timeline');
  const baseDir = timelineAbs ? path.dirname(timelineAbs) : activeBaseDir();
  let tl, rev;
  try {
    const text = inline ? serialize(input.timeline) : readTextFile(timelineAbs);
    rev = revisionOf(text);
    tl = inline ? input.timeline : JSON.parse(text);
  } catch (err) {
    throw new NanoError('INVALID', `timeline.json 不是合法 JSON：${err.message}`);
  }
  need(Array.isArray(tl.clips) && tl.clips.length > 0, 'timeline.clips 不能为空');
  const sourceInfo = await makeSourceInfo(baseDir, timelineAbs ? baseDir : null);
  const { items, total } = await layout(tl, sourceInfo);
  return {
    tl,
    baseDir,
    rev,
    saved: Boolean(timelineAbs),
    total,
    items: (await withSound(items, baseDir, timelineAbs ? baseDir : null))
      .map(it => ({ ...it, absSrc: resolveSafePath(it.clip.src, { cwd: baseDir, mustExist: true }) }))
  };
}

function clipAt(tl, n) {
  const i = Number(n) - 1;
  need(Number.isInteger(i) && i >= 0 && i < tl.clips.length, `clip 序号超出范围：${n}（共 ${tl.clips.length} 段，从 1 开始）`);
  return i;
}

function assertUnlocked(clip, n) {
  if (clip.locked) throw conflict(`第 ${n} 段已锁定（locked:true），先用 set 解锁`, { clip: n });
}

function splitOverlays(overlays, from, to) {
  // Keep overlays (clip-local seconds) that intersect [from, to), re-based to `from`.
  return (Array.isArray(overlays) ? overlays : [])
    .map(o => ({ ...o, start: Number(o.start ?? 0), end: o.end == null ? null : Number(o.end) }))
    .filter(o => (o.end == null || o.end > from + EPS) && o.start < to - EPS)
    .map(o => ({ ...o, start: round(Math.max(0, o.start - from)), end: o.end == null ? undefined : round(Math.min(to, o.end) - from) }));
}

function withTrim(clip, a, b) {
  return { ...clip, trim: [round(a, 4), round(b, 4)] };
}

const formatTimeTag = v => {
  if (!isTimeRef(v)) return `${round(Number(v) || 0)}s`;
  const base = v.anchor != null ? `#${v.anchor}` : `clip:${v.clip}${v.edge ? `.${v.edge}` : ''}`;
  const off = Number(v.offset) || 0;
  return off ? `${base}${off > 0 ? '+' : ''}${round(off)}s` : base;
};
const clipTag = (item, idx) => `第 ${idx + 1} 段${item.clip.id ? `（${item.clip.id}）` : ''}`;
const sfxTag = s => `${String(s?.src || 'sfx').split(/[/\\]/).pop()} @ ${formatTimeTag(s?.at)}`;
const textTag = t => {
  const raw = String(t?.text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return `HTML文字 @ ${formatTimeTag(t?.start ?? 0)}`;
  return `「${raw.length > 12 ? `${raw.slice(0, 12)}…` : raw}」`;
};

// Layers with a start and an end in programme seconds. A text without an end stays for 3 s, an overlay to the end of the film.
const topLevel = key => ({ list: tl => tl[key], put: (tl, list) => { tl[key] = list; } });
const SPAN_LAYERS = [
  { ...topLevel('texts'), name: '文字', tag: textTag, seconds: 3 },
  {
    list: tl => tl.subtitles?.cues,
    put: (tl, cues) => {
      tl.subtitles = {
        ...tl.subtitles,
        cues: [...cues].sort((a, b) => (typeof a?.start === 'number' && typeof b?.start === 'number' ? a.start - b.start : 0))
      };
    },
    name: '字幕',
    tag: textTag,
    seconds: 3
  },
  { ...topLevel('overlays'), name: '叠层', tag: o => `${String(o?.src || '叠层').split(/[/\\]/).pop()} @ ${formatTimeTag(o?.start)}`, seconds: Infinity }
];

const hasLayers = tl => Boolean(
  (tl.anchors && typeof tl.anchors === 'object' && !Array.isArray(tl.anchors) && Object.keys(tl.anchors).length > 0)
  || [tl.sfx, ...SPAN_LAYERS.map(l => l.list(tl))].some(list => Array.isArray(list) && list.length > 0)
);

function ownerStart(items, t) {
  const k = items.findLastIndex(it => t >= it.start - EPS);
  return k < 0 ? 0 : k;
}

function ownerEnd(items, ts, te) {
  const sk = ownerStart(items, ts);
  if (te <= ts + EPS) return sk;
  const k = items.findLastIndex(it => te > it.start + EPS);
  return k < sk ? sk : k;
}

// Map an output timestamp inside oldItem to its corresponding moment on newItem.
// Preserves exact source-frame timing across trim, speed and ramp changes.
function mapInClip(oldItem, newItem, t, { keepEntry = false } = {}) {
  const local = t - oldItem.start;
  if (oldItem.clip.src !== newItem.clip.src) {
    const clamped = Math.max(0, Math.min(newItem.dur, local));
    return { time: newItem.start + clamped, srcChanged: true, outOfTrim: local > newItem.dur + EPS };
  }
  if (
    Math.abs(oldItem.a - newItem.a) <= EPS &&
    Math.abs(oldItem.b - newItem.b) <= EPS &&
    oldItem.speed === newItem.speed &&
    !oldItem.ramp && !newItem.ramp
  ) {
    return { time: newItem.start + Math.max(0, Math.min(newItem.dur, local)), outOfTrim: false };
  }
  const clampedLocal = Math.max(0, Math.min(oldItem.dur, local));
  const srcSec = oldItem.map.src(clampedLocal);
  if (keepEntry && local <= EPS) return { time: newItem.start, outOfTrim: false };
  if (srcSec < newItem.a - EPS) return { time: newItem.start, outOfTrim: true };
  if (srcSec > newItem.b + EPS) return { time: newItem.end, outOfTrim: true };
  const s = Math.max(newItem.a, Math.min(newItem.b, srcSec));
  return { time: newItem.start + newItem.map.out(s), outOfTrim: false };
}

function groupByClip(entries) {
  const map = new Map();
  for (const e of entries) {
    if (!map.has(e.clip)) map.set(e.clip, []);
    map.get(e.clip).push(e.label);
  }
  return map;
}

// Keep top-level sfx, texts and overlays attached to their owning clips across clip edits.
// oldToNew maps each index in before.items to its new index in after.items (or -1 if removed).
function syncLayers(tl, before, after, oldToNew, warnings, { removedIndex = -1 } = {}) {
  if (!hasLayers(tl) || !before.items.length || !after.items.length) return;
  const droppedSfx = [];
  const trimmedOutSfx = [];
  const srcChangedClips = new Set();

  if (tl.anchors && typeof tl.anchors === 'object' && !Array.isArray(tl.anchors)) {
    const nextAnchors = {};
    for (const [name, spec] of Object.entries(tl.anchors)) {
      const mapped = remapTimeRef(spec, oldToNew);
      if (mapped.dropped) {
        const oldIdx = spec.clip - 1;
        warnings.push(`${clipTag(before.items[oldIdx], oldIdx)}已删除，锚点 anchors.${name} 的镜头引用失效，请更新`);
        nextAnchors[name] = spec;
      } else {
        nextAnchors[name] = mapped.ref;
      }
    }
    tl.anchors = nextAnchors;
  }

  if (Array.isArray(tl.sfx) && tl.sfx.length) {
    const nextSfx = [];
    for (const s of tl.sfx) {
      if (isTimeRef(s?.at)) {
        const mapped = remapTimeRef(s.at, oldToNew);
        if (mapped.dropped) {
          droppedSfx.push(sfxTag(s));
          continue;
        }
        nextSfx.push({ ...s, at: mapped.ref });
        continue;
      }
      const at = Number(s.at) || 0;
      const k = ownerStart(before.items, at);
      const nk = oldToNew[k];
      if (nk < 0) {
        droppedSfx.push(sfxTag(s));
        continue;
      }
      const m = mapInClip(before.items[k], after.items[nk], at, { keepEntry: true });
      if (m.srcChanged) srcChangedClips.add(k);
      if (m.outOfTrim && !m.srcChanged) {
        trimmedOutSfx.push({ clip: k, label: sfxTag(s) });
        continue;
      }
      nextSfx.push({ ...s, at: Math.max(0, round(m.time)) });
    }
    tl.sfx = nextSfx;
  }

  if (removedIndex >= 0 && droppedSfx.length) {
    warnings.push(`${clipTag(before.items[removedIndex], removedIndex)}已删除，随该段移除 ${droppedSfx.length} 条音效：${droppedSfx.join('、')}`);
  }
  for (const [k, labels] of groupByClip(trimmedOutSfx)) {
    warnings.push(`${clipTag(before.items[k], k)}裁剪后，移除落在裁掉区间内的音效：${labels.join('、')}`);
  }

  for (const layer of SPAN_LAYERS) {
    const droppedTexts = [];
    const trimmedTexts = [];
    const trimDroppedTexts = [];
    const trimShortenedTexts = [];
    const reorderedTexts = [];

    if (Array.isArray(layer.list(tl)) && layer.list(tl).length) {
      const nextTexts = [];
      for (const t of layer.list(tl)) {
        if (isTimeRef(t?.start) || isTimeRef(t?.end)) {
          const mStart = isTimeRef(t.start) ? remapTimeRef(t.start, oldToNew) : { ref: t.start, dropped: false };
          const mEnd = isTimeRef(t.end) ? remapTimeRef(t.end, oldToNew) : { ref: t.end, dropped: false };
          if (mStart.dropped && (t.end == null || mEnd.dropped)) {
            droppedTexts.push(layer.tag(t));
            continue;
          }
          nextTexts.push({
            ...t,
            ...(isTimeRef(t.start) ? { start: mStart.ref } : {}),
            ...(isTimeRef(t.end) ? { end: mEnd.ref } : {})
          });
          continue;
        }
        const ts = Number(t.start ?? 0);
        const hasEnd = t.end != null;
        const openEnd = !hasEnd && layer.seconds === Infinity;
        const te = hasEnd ? Number(t.end) : openEnd ? before.total : ts + layer.seconds;
        const fullTail = hasEnd && te > before.total + EPS;
        const sk = ownerStart(before.items, ts);
        const ek = ownerEnd(before.items, ts, te);
        const nsk = oldToNew[sk];
        const nek = oldToNew[ek];

        if (nsk < 0 && nek < 0) {
          droppedTexts.push(layer.tag(t));
          continue;
        }

        let newStart;
        let newEnd;
        let touchedByRemove = false;
        let touchedByTrim = false;
        let trimClip = sk;
        let reordered = false;

        if (nsk < 0) {
          const firstSurv = oldToNew.slice(sk + 1, ek + 1).find(x => x >= 0);
          newStart = after.items[firstSurv].start;
          const me = fullTail ? { time: te, outOfTrim: false } : mapInClip(before.items[ek], after.items[nek], te);
          newEnd = me.time;
          touchedByRemove = true;
        } else if (nek < 0) {
          const ms = mapInClip(before.items[sk], after.items[nsk], ts);
          newStart = ms.time;
          let lastSurv = nsk;
          for (let idx = ek - 1; idx >= sk; idx--) {
            if (oldToNew[idx] >= 0) { lastSurv = oldToNew[idx]; break; }
          }
          newEnd = after.items[lastSurv].end;
          touchedByRemove = true;
        } else {
          const ms = mapInClip(before.items[sk], after.items[nsk], ts);
          const me = fullTail ? { time: te, outOfTrim: false } : mapInClip(before.items[ek], after.items[nek], te);
          if (ms.srcChanged) srcChangedClips.add(sk);
          if (me.srcChanged) srcChangedClips.add(ek);
          newStart = ms.time;
          newEnd = me.time;
          if ((ms.outOfTrim && !ms.srcChanged) || (me.outOfTrim && !me.srcChanged)) {
            touchedByTrim = true;
            trimClip = me.outOfTrim && !me.srcChanged ? ek : sk;
          }
          if (sk < ek && (nsk > nek || newEnd <= newStart + 0.04)) {
            const dur = Math.max(0.1, te - ts);
            newEnd = Math.min(after.total, newStart + dur);
            if (newEnd - newStart <= 0.04) {
              newStart = Math.max(0, after.total - dur);
              newEnd = after.total;
            }
            reordered = true;
          }
        }

        if (openEnd) newEnd = after.total;
        if (newEnd - newStart <= 0.04) {
          if (touchedByRemove) droppedTexts.push(layer.tag(t));
          else if (touchedByTrim) trimDroppedTexts.push({ clip: trimClip, label: layer.tag(t) });
          continue;
        }

        if (touchedByRemove) trimmedTexts.push(layer.tag(t));
        else if (touchedByTrim) trimShortenedTexts.push({ clip: trimClip, label: layer.tag(t) });
        if (reordered) reorderedTexts.push(layer.tag(t));

        const outStart = Math.max(0, round(newStart));
        const outEnd = round(newEnd);
        const keepImplicitEnd = openEnd
          || (!hasEnd && !touchedByRemove && !touchedByTrim && !reordered && Math.abs((newEnd - newStart) - (te - ts)) <= EPS);
        nextTexts.push(keepImplicitEnd ? { ...t, start: outStart } : { ...t, start: outStart, end: Math.max(outStart + 0.05, outEnd) });
      }
      layer.put(tl, nextTexts);
    }

    if (removedIndex >= 0) {
      const tag = clipTag(before.items[removedIndex], removedIndex);
      if (droppedTexts.length) warnings.push(`${tag}已删除，随该段移除 ${droppedTexts.length} 条${layer.name}：${droppedTexts.join('、')}`);
      if (trimmedTexts.length) warnings.push(`${tag}已删除，跨段${layer.name}已截短，请核对：${trimmedTexts.join('、')}`);
    }
    for (const [k, labels] of groupByClip(trimDroppedTexts)) {
      warnings.push(`${clipTag(before.items[k], k)}裁剪后，移除落在裁掉区间内的${layer.name}：${labels.join('、')}`);
    }
    for (const [k, labels] of groupByClip(trimShortenedTexts)) {
      warnings.push(`${clipTag(before.items[k], k)}裁剪后，${layer.name}已截短，请核对：${labels.join('、')}`);
    }
    if (reorderedTexts.length) {
      warnings.push(`跨片段${layer.name}所跨片段顺序已变，已保留原时长，请核对位置：${reorderedTexts.join('、')}`);
    }
  }
  for (const k of srcChangedClips) {
    warnings.push(`${clipTag(before.items[k], k)}已更换素材，请核对落在其中的音效、文字或叠层位置`);
  }
}

// Remove clip-local output range [ls, le) from item; returns replacement clips.
function cutItem(item, ls, le, warnings) {
  const { clip, dur, map } = item;
  if (ls <= EPS && le >= dur - EPS) return [];
  const overlays = clip.overlays;
  if (ls <= EPS) {
    const c = withTrim(clip, map.src(le), item.b);
    if (overlays) c.overlays = splitOverlays(overlays, le, dur);
    return [c];
  }
  if (le >= dur - EPS) {
    const c = withTrim(clip, item.a, map.src(ls));
    if (overlays) c.overlays = splitOverlays(overlays, 0, ls);
    return [c];
  }
  const first = withTrim(clip, item.a, map.src(ls));
  const second = continueAlign(withTrim(clip, map.src(le), item.b), le);
  delete second.transitionIn;
  second.id = `${clip.id || `c${item.index + 1}`}b`;
  if (overlays) {
    first.overlays = splitOverlays(overlays, 0, ls);
    second.overlays = splitOverlays(overlays, le, dur);
  }
  if (clip.dialogue) {
    delete second.dialogue;
    warnings.push(`第 ${item.index + 1} 段被一分为二，台词保留在前半段，请核对字幕`);
  }
  return [first, second];
}

// Cut to the music: move each cut (and the programme end) to the nearest beat grid point by
// trimming or extending the clip before it. Grid = every N beats counted from the first bar start.
// Music time = programme time + bgm.from. Locked, ramped or too-short clips are left alone.
async function snapToBeats(tl, op, ctx) {
  const { sourceInfo, warnings, baseDir } = ctx;
  const music = op.src ?? tl.audio?.bgm?.src;
  need(typeof music === 'string', 'beats 需要 src（音乐文件）或已设置 audio.bgm.src');
  const every = op.every == null ? 4 : Number(op.every);
  need(Number.isInteger(every) && every >= 1 && every <= 32, 'beats.every 须为 1–32 的整数（每几拍一刀，4≈一小节）');
  const offset = Number(op.from ?? (op.src ? 0 : tl.audio?.bgm?.from) ?? 0) || 0;
  const tolerance = op.tolerance == null ? Infinity : Number(op.tolerance);
  const first = op.clips?.[0] ?? 1;
  const last = op.clips?.[1] ?? tl.clips.length;
  need(Number.isInteger(first) && Number.isInteger(last) && first >= 1 && last >= first && last <= tl.clips.length,
    'beats.clips 须为 [起, 止] 片段序号');
  const abs = resolveSafePath(music, { cwd: baseDir, mustExist: true });
  const a = await analyzeBeats(abs);
  const base = Math.max(0, a.beats.indexOf(a.downbeats[0]));
  const grid = a.beats
    .filter((_, i) => (((i - base) % every) + every) % every === 0)
    .map(t => t - offset)
    .filter(t => t > 0.05);
  need(grid.length > 1, '音乐在成片范围内的节拍太少');
  const spacing = (60 / a.bpm) * every;
  const minDur = Math.min(0.5, spacing * 0.5);
  let snapped = 0;
  const skipped = [];
  const before = (await layout(tl, sourceInfo)).items;
  for (let k = first - 1; k < last; k++) {
    const { items } = await layout(tl, sourceInfo);
    const it = items[k];
    const isLast = k === items.length - 1;
    const boundary = isLast ? it.end : items[k + 1].start;
    const lead = boundary - it.end; // negative with an overlap transition into the next clip
    if (it.clip.locked || it.ramp) { skipped.push(k + 1); continue; }
    const maxEnd = it.start + (it.sourceDuration - it.a) / it.speed;
    const target = grid
      .map(g => ({ g, end: g - lead }))
      .filter(x => x.end - it.start >= minDur && x.end <= maxEnd + EPS && Math.abs(x.g - boundary) <= tolerance)
      .sort((p, q) => Math.abs(p.g - boundary) - Math.abs(q.g - boundary))[0];
    if (!target) { skipped.push(k + 1); continue; }
    if (Math.abs(target.g - boundary) < 0.5 / 1000) { snapped++; continue; }
    const b = Math.min(it.sourceDuration, it.a + (target.end - it.start) * it.speed);
    tl.clips[k] = withTrim(it.clip, it.a, b);
    if (it.clip.overlays) tl.clips[k].overlays = splitOverlays(it.clip.overlays, 0, target.end - it.start);
    snapped++;
  }
  // Text layers and sound effects live in programme seconds: keep them on the same clip moment.
  const after = (await layout(tl, sourceInfo)).items;
  const remap = t => {
    const k = before.findLastIndex(it => t >= it.start - EPS);
    if (k < 0) return t;
    return round(after[k].start + Math.min(t - before[k].start, after[k].dur));
  };
  if (Array.isArray(tl.sfx)) tl.sfx = tl.sfx.map(x => ({ ...x, at: remap(Number(x.at) || 0) }));
  for (const layer of SPAN_LAYERS) {
    if (!Array.isArray(layer.list(tl))) continue;
    layer.put(tl, layer.list(tl).map(x => {
      const st = Number(x.start ?? 0);
      return { ...x, start: remap(st), ...(x.end == null ? {} : { end: Math.max(remap(st) + 0.1, remap(Number(x.end))) }) };
    }));
  }
  if (skipped.length) warnings.push(`beats：第 ${skipped.join('、')} 段未卡点（锁定、变速曲线、素材不够长或超出 tolerance）`);
  ctx.notes.beats = { bpm: a.bpm, every, confidence: a.confidence, snapped, skipped: skipped.length };
  if (a.confidence < 0.5) warnings.push(`beats：节拍置信度 ${a.confidence}，切分节奏较自由，请试听；也可改 every 或参考 altBpm ${a.altBpm}`);
}

// dialogue: "" means the script has no line here, so nothing in the clip's own sound counts as speech.
// Leaving dialogue out means unknown: the transcript decides.
export const isScriptedSilent = clip => typeof clip.dialogue === 'string' && !clip.dialogue.trim();

// First cut from the storyboard: one clip per shot in script order, with the scripted line as subtitle
// (an empty one for shots without a line) and its dub, without the dead head or tail ob_inspect found.
async function buildFromShots(tl, op, ctx) {
  const { sourceInfo, warnings, baseDir, notes, fresh } = ctx;
  for (const k of Object.keys(op)) need(FROM_SHOTS_FIELDS.has(k), `from_shots 不支持字段：${k}`);
  if (tl.clips.length) {
    if (op.replace !== true) throw conflict('时间线已有片段，确认重建请加 replace:true（可用 undo 撤销）');
    const locked = tl.clips.findIndex(c => c.locked);
    if (locked >= 0) assertUnlocked(tl.clips[locked], locked + 1);
    if (hasLayers(tl)) warnings.push('片段已重建，sfx、texts、字幕 cues 与 overlays 仍按原来的秒数，请核对位置');
  }
  const board = loadShots(op.shotsPath, { cwd: baseDir });
  const { files, missing, picked } = findTakes(board, op.takes);
  need(files.size > 0 && (op.partial === true || !missing.length),
    `缺少镜头文件：${missing.join('、')}。文件名须以镜头编号开头${files.size ? '；先看已有镜头请加 partial:true' : ''}`, { missing });
  if (missing.length) warnings.push(`粗剪不完整，缺少镜头：${missing.join('、')}`);
  const dubs = op.dubs === undefined ? new Map() : findDubs(board, op.dubs);
  // Forward slashes keep the saved timeline usable on every OS; another Windows drive stays absolute.
  const stored = file => {
    const rel = path.relative(baseDir, file);
    return path.isAbsolute(rel) ? file : rel.split(path.sep).join('/');
  };
  tl.clips = [];
  const trimmed = [];
  const open = [];
  for (const shot of board.shots) {
    const file = files.get(shot.id);
    if (!file) continue;
    const qc = readTakeQc(file);
    const dub = dubs.get(shot.id);
    const codes = openCodes(qc, dub && 'dub');
    if (codes.length) open.push(`${shot.id}（${qc.verdict === 'hard_fail' ? '需重拍' : '待复核'}：${codes.join('、')}）`);
    if (qc?.keep) trimmed.push(shot.id);
    const clip = { id: shot.id, src: stored(file), ...(qc?.keep && { trim: qc.keep }), dialogue: String(shot.line || '').trim(),
      ...(dub && { audio: { mode: 'dub', dubSrc: stored(dub) } }) };
    await normalizeClip(clip, sourceInfo, tl.output?.path);
    tl.clips.push(clip);
  }
  if (open.length) warnings.push(`质检还有没处理完的镜头：${open.join('、')}`);
  if (dubs.size) {
    // No line may lose its end, not even to the trim above.
    const cutOff = async () => cutOffDubs({}, await withSound((await layout(tl, sourceInfo)).items, baseDir, baseDir));
    for (const { op: fit } of await cutOff()) if (fit) await applyOp(tl, fit, ctx);
    const rest = await cutOff();
    if (rest.length) warnings.push(cutOffText(rest));
  }
  if (fresh) {
    const known = OUTPUT_ASPECTS.has(board.aspect);
    if (board.aspect && !known) warnings.push(`成片不支持画幅 ${board.aspect}，已用默认 9:16，可用 settings 修改`);
    tl.output = { path: `${path.basename(baseDir) || 'episode'}_final.mp4`, ...(known ? { aspect: board.aspect } : {}) };
    tl.audio = { levelMatch: true };
  }
  notes.fromShots = { clips: tl.clips.length, ...(missing.length ? { missing } : {}), ...(picked.length ? { picked } : {}), ...(trimmed.length ? { trimmed } : {}),
    ...(dubs.size ? { dubbed: tl.clips.filter(c => c.audio).map(c => c.id) } : {}) };
}

function cutLayers(tl, start, end) {
  if (Array.isArray(tl.sfx)) {
    const removed = end - start;
    tl.sfx = tl.sfx
      .filter(s => !(Number(s.at) >= start && Number(s.at) < end))
      .map(s => (Number(s.at) >= end ? { ...s, at: round(Number(s.at) - removed) } : s));
  }
  for (const { list, put, seconds } of SPAN_LAYERS) {
    // These layers live in output seconds: drop the removed span from each one.
    if (!Array.isArray(list(tl))) continue;
    const removed = end - start;
    const shift = x => (x <= start ? x : x >= end ? x - removed : start);
    put(tl, list(tl)
      .map(t => {
        const ts = Number(t.start ?? 0);
        if (t.end == null && seconds === Infinity) return { ...t, start: round(shift(ts)) };
        const te = t.end == null ? ts + seconds : Number(t.end);
        return { ...t, start: round(shift(ts)), end: round(shift(te)) };
      })
      .filter(t => t.end == null || t.end - t.start > 0.04));
  }
}

async function applyOp(tl, op, ctx) {
  const { sourceInfo, warnings } = ctx;
  need(op && typeof op === 'object' && typeof op.op === 'string', '每条操作须为 {op:"...", ...}');
  const kind = op.op;

  if (kind === 'cut') {
    let start = Number(op.start);
    let end = Number(op.end);
    const { items, total } = await layout(tl, sourceInfo);
    need(Number.isFinite(start) && Number.isFinite(end) && end > start + EPS, 'cut 需要 start < end（成片秒数）');
    need(start >= -EPS && end <= total + EPS, `cut 区间超出成片时长 ${round(total)}s`);
    // Two or three frames left over beside a cut would only flash by.
    const head = items.find(it => start > it.start + EPS && start - it.start < SLIVER_SEC && end > start && it.end > start + SLIVER_SEC);
    const tail = items.find(it => end < it.end - EPS && it.end - end < SLIVER_SEC && it.start < end - SLIVER_SEC);
    if (head) start = head.start;
    if (tail) end = tail.end;
    const next = [];
    for (const it of items) {
      const ls = Math.max(start, it.start) - it.start;
      const le = Math.min(end, it.end) - it.start;
      if (le - ls <= EPS) { next.push(it.clip); continue; }
      assertUnlocked(it.clip, it.index + 1);
      next.push(...cutItem(it, ls, le, warnings));
    }
    need(next.length > 0, '不能删除全部画面');
    tl.clips = next;
    cutLayers(tl, start, end);
    return;
  }

  if (kind === 'split') {
    const at = Number(op.at);
    const { items } = await layout(tl, sourceInfo);
    const hits = items.filter(it => at > it.start + EPS && at < it.end - EPS);
    need(hits.length > 0, `split 位置 ${at}s 不在任何片段内部`);
    if (hits.length > 1) throw conflict(`${at}s 落在叠化转场里，换个位置分割`, { at });
    const it = hits[0];
    assertUnlocked(it.clip, it.index + 1);
    const ls = at - it.start;
    const first = withTrim(it.clip, it.a, it.map.src(ls));
    const second = continueAlign(withTrim(it.clip, it.map.src(ls), it.b), ls);
    delete second.transitionIn;
    second.id = `${it.clip.id || `c${it.index + 1}`}b`;
    if (it.clip.overlays) {
      first.overlays = splitOverlays(it.clip.overlays, 0, ls);
      second.overlays = splitOverlays(it.clip.overlays, ls, it.dur);
    }
    if (it.clip.dialogue) {
      delete second.dialogue;
      warnings.push(`第 ${it.index + 1} 段已分割，台词保留在前半段，请核对字幕`);
    }
    tl.clips.splice(it.index, 1, first, second);
    return;
  }

  if (kind === 'move') {
    const i = clipAt(tl, op.clip);
    assertUnlocked(tl.clips[i], op.clip);
    const to = Math.max(1, Math.min(tl.clips.length, Number(op.to) || 1));
    const toIdx = to - 1;
    const before = hasLayers(tl) && toIdx !== i ? await layout(tl, sourceInfo) : null;
    const [c] = tl.clips.splice(i, 1);
    tl.clips.splice(toIdx, 0, c);
    if (before) {
      const order = before.items.map((_, idx) => idx);
      const [m] = order.splice(i, 1);
      order.splice(toIdx, 0, m);
      const oldToNew = Array(before.items.length).fill(-1);
      order.forEach((oldIdx, newIdx) => { oldToNew[oldIdx] = newIdx; });
      syncLayers(tl, before, await layout(tl, sourceInfo), oldToNew, warnings);
    }
    return;
  }

  if (kind === 'set') {
    const i = clipAt(tl, op.clip);
    const clip = tl.clips[i];
    const fields = Object.keys(op).filter(k => k !== 'op' && k !== 'clip');
    const unlocking = fields.length === 1 && fields[0] === 'locked' && op.locked === false;
    if (!unlocking) assertUnlocked(clip, op.clip);
    const next = { ...clip };
    for (const k of fields) {
      if (k === 'start' || k === 'end') continue;
      need(CLIP_FIELDS.has(k), `set 不支持字段：${k}`);
      if (op[k] === null) delete next[k];
      else next[k] = clone(op[k]);
    }
    if (op.start != null || op.end != null) {
      const n = await normalizeClip(clip, sourceInfo, tl.output?.path);
      next.trim = [round(op.start ?? n.a, 4), round(op.end ?? n.b, 4)];
    }
    await normalizeClip(next, sourceInfo, tl.output?.path);
    const before = hasLayers(tl) && fields.some(k => TIMING_FIELDS.has(k)) ? await layout(tl, sourceInfo) : null;
    tl.clips[i] = next;
    if (before) {
      const oldToNew = before.items.map((_, idx) => idx);
      syncLayers(tl, before, await layout(tl, sourceInfo), oldToNew, warnings);
    }
    return;
  }

  if (kind === 'set_all') {
    const fields = Object.keys(op).filter(k => k !== 'op' && k !== 'src');
    need(fields.length > 0, 'set_all 至少要改一个字段');
    for (const k of fields) need(BULK_FIELDS.has(k), `set_all 不支持字段：${k}（可用：${[...BULK_FIELDS].join(', ')}）`);
    const before = hasLayers(tl) && fields.some(k => TIMING_FIELDS.has(k)) ? await layout(tl, sourceInfo) : null;
    let changed = 0;
    for (let i = 0; i < tl.clips.length; i++) {
      const c = tl.clips[i];
      if (c.locked || (op.src && c.src !== op.src)) continue;
      const next = { ...c };
      for (const k of fields) {
        if (op[k] === null) delete next[k];
        else next[k] = clone(op[k]);
      }
      await normalizeClip(next, sourceInfo, tl.output?.path);
      tl.clips[i] = next;
      changed++;
    }
    if (!changed) warnings.push('set_all 没有命中任何未锁定片段');
    else if (before) {
      const oldToNew = before.items.map((_, idx) => idx);
      syncLayers(tl, before, await layout(tl, sourceInfo), oldToNew, warnings);
    }
    return;
  }

  if (kind === 'slip') {
    const i = clipAt(tl, op.clip);
    assertUnlocked(tl.clips[i], op.clip);
    const n = await normalizeClip(tl.clips[i], sourceInfo, tl.output?.path);
    const len = n.b - n.a;
    const wanted = op.start != null ? Number(op.start) : n.a + Number(op.delta || 0);
    need(Number.isFinite(wanted), 'slip 需要 start 或 delta（原素材秒数）');
    const a = Math.max(0, Math.min(n.sourceDuration - len, wanted));
    if (Math.abs(a - wanted) > EPS) warnings.push(`第 ${op.clip} 段滑动受原片边界限制，实际起点 ${round(a)}s`);
    tl.clips[i] = withTrim(tl.clips[i], a, a + len);
    return;
  }

  if (kind === 'retime') {
    const f = Number(op.factor);
    need(Number.isFinite(f) && f > 0, 'retime 需要正数 factor');
    const before = hasLayers(tl) && Math.abs(f - 1) > EPS ? await layout(tl, sourceInfo) : null;
    let changed = 0;
    for (let i = 0; i < tl.clips.length; i++) {
      const c = tl.clips[i];
      if (c.locked) continue;
      const s = (c.speed != null ? Number(c.speed) : 1) * f;
      need(s >= 0.25 && s <= 4, `第 ${i + 1} 段变速后为 ${round(s)}，超出 0.25–4`);
      tl.clips[i] = { ...c, speed: round(s, 4) };
      changed++;
    }
    if (before && changed > 0) {
      const oldToNew = before.items.map((_, idx) => idx);
      syncLayers(tl, before, await layout(tl, sourceInfo), oldToNew, warnings);
    }
    return;
  }

  if (kind === 'copy') {
    const i = clipAt(tl, op.clip);
    const before = hasLayers(tl) ? await layout(tl, sourceInfo) : null;
    const c = clone(tl.clips[i]);
    c.id = `${c.id || `c${i + 1}`}-copy`;
    delete c.locked;
    tl.clips.splice(i + 1, 0, c);
    if (before) {
      const oldToNew = before.items.map((_, idx) => (idx <= i ? idx : idx + 1));
      syncLayers(tl, before, await layout(tl, sourceInfo), oldToNew, warnings);
    }
    return;
  }

  if (kind === 'remove') {
    const i = clipAt(tl, op.clip);
    assertUnlocked(tl.clips[i], op.clip);
    need(tl.clips.length > 1, '不能删除最后一段');
    const before = hasLayers(tl) ? await layout(tl, sourceInfo) : null;
    tl.clips.splice(i, 1);
    if (before) {
      const oldToNew = before.items.map((_, idx) => (idx < i ? idx : idx === i ? -1 : idx - 1));
      syncLayers(tl, before, await layout(tl, sourceInfo), oldToNew, warnings, { removedIndex: i });
    }
    return;
  }

  if (kind === 'insert') {
    need(op.clip && typeof op.clip === 'object', 'insert 需要 clip:{src, trim?, ...}');
    for (const k of Object.keys(op.clip)) need(CLIP_FIELDS.has(k), `insert 不支持字段：${k}`);
    await normalizeClip(op.clip, sourceInfo, tl.output?.path);
    const to = op.to == null ? tl.clips.length + 1 : Math.max(1, Math.min(tl.clips.length + 1, Number(op.to)));
    const toIdx = to - 1;
    const before = hasLayers(tl) ? await layout(tl, sourceInfo) : null;
    tl.clips.splice(toIdx, 0, clone(op.clip));
    if (before) {
      const oldToNew = before.items.map((_, idx) => (idx < toIdx ? idx : idx + 1));
      syncLayers(tl, before, await layout(tl, sourceInfo), oldToNew, warnings);
    }
    return;
  }

  if (kind === 'settings') {
    const keys = Object.keys(op).filter(k => k !== 'op');
    need(keys.length > 0, 'settings 至少要改一项');
    for (const k of keys) {
      need(SETTINGS_KEYS.has(k), `settings 不支持：${k}（可用：${[...SETTINGS_KEYS].join(', ')}）`);
      if (op[k] === null) delete tl[k];
      else if (k === 'sfx' || k === 'texts' || k === 'overlays' || k === 'markers') tl[k] = clone(op[k]);
      else if (k === 'anchors') {
        need(op[k] && typeof op[k] === 'object' && !Array.isArray(op[k]), 'settings.anchors 须为对象或 null');
        const nextAnchors = { ...(tl.anchors || {}) };
        for (const [ak, av] of Object.entries(op[k])) {
          if (av === null) delete nextAnchors[ak];
          else nextAnchors[ak] = clone(av);
        }
        if (Object.keys(nextAnchors).length) tl.anchors = nextAnchors;
        else delete tl.anchors;
      } else tl[k] = { ...(tl[k] || {}), ...clone(op[k]) };
    }
    return;
  }

  if (kind === 'beats') return snapToBeats(tl, op, ctx);

  if (kind === 'from_shots') return buildFromShots(tl, op, ctx);

  if (kind === 'from_nle') return buildFromNle(tl, op, ctx);

  if (kind === 'merge') return mergeFragmentsOp(tl, op, ctx);

  throw new NanoError('INVALID', `未知操作：${kind}（可用：cut, split, move, set, set_all, slip, retime, copy, remove, insert, settings, beats, keep_sentences, follow_script, from_shots, from_nle, merge, undo, redo）`);
}

async function buildFromNle(tl, op, ctx) {
  need(typeof op.nlePath === 'string' && op.nlePath.trim(), 'from_nle 需要 nlePath（.otio、draft_info.json 或剪映草稿目录）');
  need(ctx.fresh || op.replace === true || !tl.clips.length, 'timeline.json 已有内容，覆写导入请显式传 replace:true');
  let target = resolveSafePath(op.nlePath, { cwd: ctx.baseDir, mustExist: true });
  let draftDir = null;
  if (fs.statSync(target).isDirectory()) {
    draftDir = target;
    target = resolveSafePath(path.join(target, 'draft_info.json'), { mustExist: true });
  } else if (path.basename(target).toLowerCase() === 'draft_info.json') {
    draftDir = path.dirname(target);
  }
  const doc = readJsonFile(target);
  const safeReal = p => { try { return fs.realpathSync(p); } catch { return p; } };
  let imported;
  try {
    imported = importNleData(doc, { format: op.format, baseDir: ctx.baseDir, draftDir, realpath: safeReal });
  } catch (err) {
    throw new NanoError('INVALID', err.message);
  }
  need(Array.isArray(imported.timeline.clips) && imported.timeline.clips.length > 0, 'NLE 工程中没有可导入的镜头');
  const nextOut = { ...(tl.output || {}), ...(imported.timeline.output || {}) };
  for (const c of imported.timeline.clips) {
    await normalizeClip(c, ctx.sourceInfo, nextOut.path);
  }
  tl.output = nextOut;
  tl.clips = imported.timeline.clips;
  for (const key of ['look', 'audio', 'subtitles', 'sfx', 'texts', 'overlays', 'markers']) {
    if (imported.timeline[key] !== undefined) tl[key] = imported.timeline[key];
    else if (op.replace) delete tl[key];
  }
  ctx.notes.fromNle = { format: imported.format, ...imported.stats };
}

function rebaseRelPath(val, fromDir, toDir) {
  if (typeof val !== 'string' || !val.trim() || path.isAbsolute(val)) return val;
  const abs = resolveSafePath(val, { cwd: fromDir });
  return path.relative(toDir, abs).split(path.sep).join('/');
}

function rebaseFragmentPaths(frag, fromDir, toDir) {
  if (path.resolve(fromDir) === path.resolve(toDir)) return frag;
  const copy = clone(frag);
  const root = copy.timeline && typeof copy.timeline === 'object' && !Array.isArray(copy.timeline) ? copy.timeline : copy;
  if (root.look?.lut) root.look.lut = rebaseRelPath(root.look.lut, fromDir, toDir);
  if (root.audio?.bgm?.src) root.audio.bgm.src = rebaseRelPath(root.audio.bgm.src, fromDir, toDir);
  if (root.subtitles?.srtPath) root.subtitles.srtPath = rebaseRelPath(root.subtitles.srtPath, fromDir, toDir);
  for (const s of [...(root.sfx || []), ...(root.overlays || [])]) if (s?.src) s.src = rebaseRelPath(s.src, fromDir, toDir);
  for (const c of root.clips || []) {
    if (!c || typeof c !== 'object') continue;
    if (c.src) c.src = rebaseRelPath(c.src, fromDir, toDir);
    if (c.audio?.dubSrc) c.audio.dubSrc = rebaseRelPath(c.audio.dubSrc, fromDir, toDir);
    if (c.look?.lut) c.look.lut = rebaseRelPath(c.look.lut, fromDir, toDir);
    for (const o of c.overlays || []) if (o?.src) o.src = rebaseRelPath(o.src, fromDir, toDir);
  }
  return copy;
}

async function mergeFragmentsOp(tl, op, ctx) {
  need(Array.isArray(op.fragments) && op.fragments.length >= 1 && op.fragments.length <= 50, 'merge 需要 1–50 个片段（文件路径或片段对象）');
  const strategy = op.strategy ?? 'fail';
  need(strategy === 'fail' || strategy === 'last', 'merge 的 strategy 须为 fail 或 last');
  const loaded = op.fragments.map((entry, idx) => {
    if (typeof entry === 'string') {
      const abs = resolveSafePath(entry, { cwd: ctx.baseDir, mustExist: true });
      const data = readJsonFile(abs);
      return { label: path.basename(abs), ...rebaseFragmentPaths(data, path.dirname(abs), ctx.baseDir) };
    }
    if (entry && typeof entry === 'object' && typeof entry.path === 'string') {
      const abs = resolveSafePath(entry.path, { cwd: ctx.baseDir, mustExist: true });
      const data = readJsonFile(abs);
      return {
        ...rebaseFragmentPaths(data, path.dirname(abs), ctx.baseDir),
        label: entry.label || path.basename(abs),
        ...(entry.full !== undefined ? { full: entry.full } : {}),
        ...(entry.removedIds !== undefined ? { removedIds: entry.removedIds } : {})
      };
    }
    need(entry && typeof entry === 'object' && !Array.isArray(entry), `第 ${idx + 1} 个片段须为文件路径或对象`);
    return entry;
  });
  let res;
  try {
    res = mergeTimelineFragments(tl, loaded, { strategy });
  } catch (err) {
    throw new NanoError('INVALID', err.message);
  }
  if (!res.ok) {
    throw conflict(`并行片段存在 ${res.conflicts.length} 处冲突，未合并`, { conflicts: res.conflicts });
  }
  need(Array.isArray(res.timeline.clips) && res.timeline.clips.length > 0, '合并后 timeline.clips 不能为空');
  for (const c of res.timeline.clips) {
    await normalizeClip(c, ctx.sourceInfo, res.timeline.output?.path);
  }
  tl.clips = res.timeline.clips;
  for (const key of SETTINGS_KEYS) {
    if (res.timeline[key] !== undefined) tl[key] = res.timeline[key];
    else delete tl[key];
  }
  for (const w of res.warnings) {
    ctx.warnings.push(`merge(${w.code}): ${w.scope}${w.id ? ` ${w.id}` : ''}${w.field ? `.${w.field}` : ''} 采用 ${w.chosen}`);
  }
  ctx.notes.merged = res.summary;
}

function historyPaths(baseDir, timelineAbs) {
  const dir = cacheDir(baseDir, 'history', `${path.basename(timelineAbs, '.json').replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 40)}-${hashKey(timelineAbs, 8)}`);
  return { dir, log: path.join(dir, 'log.json') };
}

function loadLog(h) {
  const log = readJsonCache(h.log);
  return Array.isArray(log?.revs) ? log.revs : [];
}

function snapshot(h, rev, text) {
  const file = path.join(h.dir, `${rev}.json`);
  if (!fs.existsSync(file)) atomicWriteFile(file, text);
}

async function summarize(tl, sourceInfo, { rev, warnings = [], log = [], extra = {}, limit = 60 }) {
  const { items, total } = await layout(tl, sourceInfo);
  const pos = log.lastIndexOf(rev);
  return {
    rev,
    duration: round(total),
    clipCount: items.length,
    clips: items.slice(0, limit).map(it => ({
      n: it.index + 1,
      id: it.clip.id,
      start: round(it.start),
      end: round(it.end),
      src: path.basename(it.clip.src),
      trim: [round(it.a), round(it.b)],
      ...(it.speed !== 1 ? { speed: it.speed } : {}),
      ...(it.ramp ? { ramp: true } : {}),
      ...(it.clip.transitionIn ? { transitionIn: it.clip.transitionIn.type } : {}),
      ...(it.clip.locked ? { locked: true } : {}),
      ...(it.clip.dialogue ? { dialogue: it.clip.dialogue } : {})
    })),
    ...(items.length > limit ? { truncated: items.length - limit } : {}),
    canUndo: pos > 0,
    canRedo: pos >= 0 && pos < log.length - 1,
    warnings,
    ...extra
  };
}

export function scriptVersion(rev, pieces) {
  return hashKey([rev, pieces.map(({ transcript: tr }) => tr && [tr.file, tr.language, tr.segments])]);
}

// Clips with what is said in them, for edits that go by the words.
export function spokenPieces(items, baseDir) {
  return items.map(piece => {
    const c = piece.clip;
    need(!piece.dissolve && !c.audio?.jCutSec && !c.audio?.lCutSec && c.audio?.mode !== 'dub',
      '按句剪辑需要原声硬切时间线，请先处理叠化、配音和 J/L 剪辑');
    const spoken = piece.hasAudio && c.audio?.mode !== 'mute' && !isScriptedSilent(c);
    const absSrc = resolveSafePath(c.src, { cwd: baseDir, mustExist: true });
    const transcript = spoken ? readCachedTranscript(absSrc) : null;
    need(!spoken || transcript, `第 ${piece.index + 1} 段缺少转写，请先用 ob_inspect 转写`);
    return { piece, transcript, absSrc };
  });
}

// Where a moment of the old timeline is in the new one. from: new clips with the old clip they come from.
// near: 'next' or 'previous' kept moment of the same recording when the moment itself was cut.
function movedTime(before, after, from, t, near) {
  const k = ownerStart(before, t);
  const src = before[k].map.src(Math.max(0, Math.min(before[k].dur, t - before[k].start)));
  const mine = after.filter((_, i) => from[i] === k);
  const same = mine.find(it => src >= it.a - EPS && src <= it.b + EPS);
  if (same) return same.start + same.map.out(Math.max(same.a, Math.min(same.b, src)));
  if (near === 'next') return mine.filter(it => it.a > src).sort((x, y) => x.a - y.a)[0]?.start ?? null;
  if (near === 'previous') return mine.filter(it => it.b < src).sort((x, y) => y.b - x.b)[0]?.end ?? null;
  return null;
}

// Rebuild the cut from a script: the last full read-through of every line, in the order of the script. The words go
// into dialogue, so the subtitles follow; sound effects, texts and overlays stay on the moment they were put on.
async function followScriptOp(tl, op, ctx, rev) {
  const { items, total } = await layout(tl, ctx.sourceInfo);
  const pieces = spokenPieces(items, ctx.baseDir);
  const laid = await layScript(pieces, op, { baseDir: ctx.baseDir, cacheBase: ctx.cacheBase, version: scriptVersion(rev, pieces) });
  if (op.scriptRev !== laid.scriptRev) throw conflict('提词稿、转写或时间线已变化，请重新 ob_compile({timelinePath, script})', { rev });
  items.forEach(it => assertUnlocked(it.clip, it.index + 1));
  const clips = [];
  const from = [];
  for (const { clip: k, start, end, text } of laid.cut) {
    const it = items[k];
    const piece = { ...withTrim(it.clip, start, end), dialogue: text };
    const c = from.includes(k) ? continueAlign(piece, it.map.out(start)) : piece;
    delete c.transitionIn;
    if (it.clip.overlays) c.overlays = splitOverlays(it.clip.overlays, it.map.out(start), it.map.out(end));
    c.id = from.includes(k) ? `${it.clip.id || `c${k + 1}`}b` : it.clip.id || `c${k + 1}`;
    clips.push(c);
    from.push(k);
  }
  // Pictures nobody speaks in stay behind the recording they followed.
  pieces.forEach(({ transcript }, k) => {
    if (transcript) return;
    const at = from.reduce((last, owner, i) => (owner < k && owner >= (from[last] ?? -1) ? i : last), -1) + 1;
    clips.splice(at, 0, items[k].clip);
    from.splice(at, 0, k);
  });
  tl.clips = clips;
  const after = (await layout(tl, ctx.sourceInfo)).items;
  const lost = [];
  const { cues, srtPath, source, ...subtitles } = tl.subtitles ?? {};
  if (cues?.length || srtPath || source === 'transcript') {
    tl.subtitles = subtitles;
    ctx.warnings.push('字幕改为跟着提词稿走，原来的 cues / srtPath / source 已移除，可用 undo 撤销');
  }
  if (Array.isArray(tl.sfx)) {
    tl.sfx = tl.sfx.flatMap(s => {
      const at = movedTime(items, after, from, Number(s.at) || 0);
      if (at == null) lost.push(sfxTag(s));
      return at == null ? [] : [{ ...s, at: round(at) }];
    });
  }
  for (const layer of SPAN_LAYERS) {
    if (!Array.isArray(layer.list(tl))) continue;
    layer.put(tl, layer.list(tl).flatMap(t => {
      const openEnd = t.end == null && layer.seconds === Infinity;
      const end = t.end == null ? Math.min(total, Number(t.start ?? 0) + layer.seconds) : Number(t.end);
      const start = movedTime(items, after, from, Number(t.start ?? 0), 'next');
      const until = openEnd ? after.at(-1).end : movedTime(items, after, from, end, 'previous');
      if (start != null && until != null && until - start > 0.1) return [{ ...t, start: round(start), ...(!openEnd && { end: round(until) }) }];
      lost.push(layer.tag(t));
      return [];
    }));
  }
  if (lost.length) ctx.warnings.push(`所在画面已剪掉，一并移除：${lost.join('、')}`);
  if (laid.plan.adlibs.some(a => a.kept)) ctx.warnings.push('稿外的话字幕来自语音识别，请核对错字');
  const { pieces: count, missing, listen } = scriptReport(laid, pieces);
  ctx.notes.scriptCut = { pieces: count, removedSeconds: round(total - after.at(-1).end), ...(missing.length && { missing }), ...(listen && { listen }) };
}

async function keepSentences(tl, op, ctx, rev) {
  const { items } = await layout(tl, ctx.sourceInfo);
  const pieces = spokenPieces(items, ctx.baseDir);
  if (op.scriptRev !== scriptVersion(rev, pieces)) throw conflict('转写或时间线已变化，请重新 ob_compile 选句', { rev });
  const script = numberedScript(pieces);
  need(Array.isArray(op.ids) && op.ids.length && op.ids.every(id => Number.isInteger(id) && id >= 1 && id <= script.length)
    && new Set(op.ids).size === op.ids.length, 'ids 须为本次复查中非重复的句子编号');
  for (const [i, r] of script.entries()) {
    need(!i || r.at >= script[i - 1].end, '句子时间重叠，请先校对转写');
    need(!tl.clips[r.clip - 1].dialogue, '手写台词无法按词同步裁切，请先改用转写字幕');
  }
  const cuts = sentenceCuts(script, items, op.ids);
  // All cuts are expressed on the original, non-overlapping layout. Traverse
  // that layout once instead of probing and re-laying out the cut after every line.
  const ranges = [];
  for (const cut of cuts) cutLayers(tl, cut.start, cut.end);
  let k = cuts.length - 1;
  for (const it of items) {
    let cursor = it.start;
    let first = true;
    const add = end => {
      if (end - cursor <= EPS) return;
      if (cursor <= it.start + EPS && end >= it.end - EPS) {
        ranges.push(it.clip);
        return;
      }
      const from = cursor - it.start, to = end - it.start;
      const piece = withTrim(it.clip, it.map.src(from), it.map.src(to));
      const c = first ? piece : continueAlign(piece, from);
      if (!first) {
        delete c.transitionIn;
        c.id = `${it.clip.id || `c${it.index + 1}`}b`;
      }
      if (it.clip.overlays) c.overlays = splitOverlays(it.clip.overlays, from, to);
      ranges.push(c);
      first = false;
    };
    while (k >= 0 && cuts[k].start < it.end - EPS) {
      assertUnlocked(it.clip, it.index + 1);
      add(cuts[k].start);
      cursor = cuts[k--].end;
    }
    add(it.end);
  }
  need(ranges.length, '不能删除全部画面');
  tl.clips = ranges;
  await layout(tl, ctx.sourceInfo); // reject too-short trims before writing history
  ctx.notes.keptSentences = op.ids.length;
}

export async function editTimeline(input = {}) {
  const compact = input.detail === 'compact';
  const limit = input.detail === 'summary' || compact ? Infinity : 60;
  const ops = input.ops;
  need(Array.isArray(ops), 'ops 必须是数组；传 [] 只读取当前时间线');
  need(ops.length <= MAX_OPS, `一次最多 ${MAX_OPS} 条操作`);
  // from_shots is the only op that may start a new timeline file.
  const building = ops[0]?.op === 'from_shots' || ops[0]?.op === 'from_nle';
  need(!ops.slice(1).some(o => o?.op === 'from_shots' || o?.op === 'from_nle'), 'from_shots / from_nle 只能是第一条操作');
  need(!building || input.timelinePath, 'from_shots 需要 timelinePath');
  const timelineAbs = input.timelinePath ? resolveSafePath(input.timelinePath, { mustExist: !building }) : null;
  need(timelineAbs || (input.timeline && typeof input.timeline === 'object'), '必须提供 timelinePath 或 timeline');
  const fresh = building && !fs.existsSync(timelineAbs);
  need(!fresh || path.extname(timelineAbs).toLowerCase() === '.json', '新时间线须为 .json 文件');
  const baseDir = timelineAbs ? path.dirname(timelineAbs) : activeBaseDir();
  // Inline timelines are returned, not saved, so they leave no cache behind.
  const sourceInfo = await makeSourceInfo(baseDir, timelineAbs ? baseDir : null);

  const text = fresh ? serialize({ clips: [] }) : timelineAbs ? readTextFile(timelineAbs) : serialize(input.timeline);
  let tl;
  try {
    tl = JSON.parse(text);
  } catch (err) {
    throw new NanoError('INVALID', `timeline.json 不是合法 JSON：${err.message}`);
  }
  need(Array.isArray(tl.clips) && (tl.clips.length > 0 || building), 'timeline.clips 不能为空');
  const rev = revisionOf(text);
  if (input.expect && input.expect !== rev) {
    throw conflict('时间线已被修改，请重新读取后再改', { expect: input.expect, current: rev });
  }

  const h = timelineAbs ? historyPaths(baseDir, timelineAbs) : null;
  let log = h ? loadLog(h) : [];
  const warnings = [];

  if (!ops.length) return summarize(tl, sourceInfo, { limit, rev, log });

  // Undo / redo move along the saved version log without creating new entries.
  if (ops.length === 1 && (ops[0]?.op === 'undo' || ops[0]?.op === 'redo')) {
    need(h, 'undo/redo 需要 timelinePath');
    const pos = log.lastIndexOf(rev);
    const target = ops[0].op === 'undo' ? pos - 1 : pos + 1;
    if (pos < 0 || target < 0 || target >= log.length) {
      throw conflict(ops[0].op === 'undo' ? '没有可撤销的版本' : '没有可重做的版本', { rev });
    }
    const targetRev = log[target];
    const snap = path.join(h.dir, `${targetRev}.json`);
    need(fs.existsSync(snap), `历史版本 ${targetRev} 已被清理（.ob-cache 可随时删除）`);
    const restored = readTextFile(snap);
    const targetTimeline = JSON.parse(restored);
    const extra = { previousRev: rev, changed: true };
    if (compact) extra.delta = timelineDelta(tl, targetTimeline);
    atomicWriteFile(timelineAbs, restored);
    return summarize(targetTimeline, sourceInfo, { limit, rev: targetRev, log, extra });
  }
  need(!ops.some(o => o?.op === 'undo' || o?.op === 'redo'), 'undo/redo 须单独提交');

  const next = clone(tl);
  const notes = {};
  for (let k = 0; k < ops.length; k++) {
    try {
      const ctx = { sourceInfo, warnings, baseDir, notes, fresh, cacheBase: timelineAbs ? baseDir : null };
      if (ops[k]?.op === 'keep_sentences') {
        need(ops.length === 1 && input.expect === rev, 'keep_sentences 须单独提交并传入 ob_compile 给出的 expect=rev');
        await keepSentences(next, ops[k], ctx, rev);
      } else if (ops[k]?.op === 'follow_script') {
        need(ops.length === 1, 'follow_script 须单独提交');
        await followScriptOp(next, ops[k], ctx, rev);
      } else await applyOp(next, ops[k], ctx);
    } catch (err) {
      if (err instanceof NanoError) {
        err.details = { ...(err.details || {}), opIndex: k, op: ops[k]?.op };
        err.message = `第 ${k + 1} 条操作（${ops[k]?.op}）失败，整组未保存：${err.message}`;
      }
      throw err;
    }
  }
  // Splitting the same clip twice would repeat ids (c1b, c1b); keep them unique for NLE export.
  const seen = new Set();
  for (const c of next.clips) {
    if (!c.id) continue;
    let id = c.id;
    for (let k = 2; seen.has(id); k++) id = `${c.id}${k}`;
    c.id = id;
    seen.add(id);
  }
  // A change between audio and video can invalidate unchanged clips. Check before saving history.
  if (Boolean(audioEncoder(tl.output?.path)) !== Boolean(audioEncoder(next.output?.path))) {
    await layout(next, sourceInfo);
  }
  const nextText = serialize(next);
  const nextRev = revisionOf(nextText);
  if (nextRev === rev) return summarize(tl, sourceInfo, { limit, rev, warnings, log, extra: { changed: false, ...notes } });

  if (!timelineAbs) {
    return { ...(await summarize(next, sourceInfo, { limit, rev: nextRev, warnings })), ...notes, changed: true, previousRev: rev, timeline: next };
  }

  const extra = { ...notes, ...(fresh ? { created: true } : { previousRev: rev }), changed: true };
  if (compact && !fresh) extra.delta = timelineDelta(tl, next);
  // A new file has nothing to undo to; forget versions of a deleted timeline with the same name.
  if (fresh) {
    snapshot(h, nextRev, nextText);
    atomicWriteFile(timelineAbs, nextText);
    writeJsonCache(h.log, { revs: [nextRev] });
    return summarize(next, sourceInfo, { limit, rev: nextRev, warnings, log: [nextRev], extra });
  }
  // Record the version being replaced, drop any redo branch, then append the new one.
  snapshot(h, rev, text);
  let pos = log.lastIndexOf(rev);
  if (pos < 0) {
    log.push(rev);
    pos = log.length - 1;
  }
  log = [...log.slice(0, pos + 1), nextRev].slice(-200);
  snapshot(h, nextRev, nextText);
  atomicWriteFile(timelineAbs, nextText);
  writeJsonCache(h.log, { revs: log });
  return summarize(next, sourceInfo, { limit, rev: nextRev, warnings, log, extra });
}
