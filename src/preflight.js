// What a render would bake into the film, found before anything is encoded (ob_render dryRun). Faults with one
// clear remedy also come back as edit operations, so a single call repairs them.
import path from 'node:path';
import { readTakeQc } from './cache.js';
import { estimateSpeechSeconds } from './compile.js';
import { cutOffDubs, cutOffText } from './sound.js';
import { safeTrims, unresolvedTakeWarnings } from './take-findings.js';
import { PLATFORM_SAFE_ZONES, reviewSafeZone } from './visual-review.js';

const VISIBLE_BARS = 0.005; // share of the frame
const HARMLESS_CROP = 0.1;
const MAX_UPSCALE = 2;
const TOO_FAST = 1.5;       // usual speaking time compared with the time there is
const NAMED = 8;
const ASPECTS = { '9:16': 9 / 16, '16:9': 16 / 9, '1:1': 1, '4:5': 4 / 5, '4:3': 4 / 3, '3:4': 3 / 4, '21:9': 21 / 9 };

const clipsText = numbers => `第 ${numbers.slice(0, NAMED).join('、')}${numbers.length > NAMED ? ` 等 ${numbers.length}` : ''} 段`;

// clips: resolved by the renderer; pieces: the same clips with their place in source and output seconds.
export function preflight({ tl, clips, pieces, width, height, preview, texts = [] }) {
  const warnings = [];
  const suggestedOps = [];
  const numbersOf = test => clips.flatMap((c, i) => (test(c, i) ? [i + 1] : []));

  // Edits that change the length run from the end, so that the times of the others stay valid.
  const trims = safeTrims(tl, pieces);
  if (trims.length) {
    warnings.push(`${clipsText(trims.map(t => t.clip))}头尾还有黑场或定格没剪掉`);
    suggestedOps.push(...trims.reverse().flatMap(t => t.ops));
  }

  // Bars nobody asked for: crop a sliver, put a blurred copy behind a really different shape.
  const bars = (c, aspect = width / height) => 1 - Math.min(c.width / c.height / aspect, aspect * c.height / c.width);
  const unset = numbersOf((c, i) => !tl.clips[i].fit && tl.clips[i].focus == null && !tl.output?.fit && bars(c) > VISIBLE_BARS);
  const shared = tl.output?.aspect ? null : Object.keys(ASPECTS).find(k => clips.every(c => bars(c, ASPECTS[k]) <= HARMLESS_CROP));
  if (unset.length && shared && shared !== '9:16') {
    warnings.push(`没有写 output.aspect，成片会按 9:16 输出，而素材都接近 ${shared}`);
    suggestedOps.push({ op: 'settings', output: { aspect: shared, ...(clips.some(c => bars(c, ASPECTS[shared]) > VISIBLE_BARS) && { fit: 'cover' }) } });
  } else if (unset.length) {
    warnings.push(`${clipsText(unset)}画幅与成片不同，会留黑边`);
    const crop = unset.filter(n => bars(clips[n - 1]) <= HARMLESS_CROP);
    const blur = unset.filter(n => !crop.includes(n));
    // The film's default does not change clips that fill the frame anyway.
    const [main, rest] = crop.length > blur.length ? ['cover', blur] : ['blur', crop];
    suggestedOps.push({ op: 'settings', output: { fit: main } });
    for (const n of rest) if (!tl.clips[n - 1].locked) suggestedOps.push({ op: 'set', clip: n, fit: main === 'cover' ? 'blur' : 'cover' });
  }

  const upscale = c => (c.fit === 'cover' ? Math.max : Math.min)(width / c.width, height / c.height)
    * (c.motion ? Math.max(c.motion.from.zoom, c.motion.to.zoom) : 1);
  const soft = preview ? [] : numbersOf(c => upscale(c) > MAX_UPSCALE);
  if (soft.length) {
    const worst = clips[soft.reduce((a, b) => (upscale(clips[b - 1]) > upscale(clips[a - 1]) ? b : a)) - 1];
    warnings.push(`${clipsText(soft)}分辨率偏低（最低 ${worst.width}x${worst.height}，要放大 ${upscale(worst).toFixed(1)} 倍），成片会发虚，请换更清晰的版本`);
  }

  // A take split into pieces keeps its line on the first one.
  const timeFor = i => {
    let sec = clips[i].clipDuration;
    for (let k = i + 1; k < clips.length && clips[k].absSrc === clips[i].absSrc && !clips[k].dialogue; k++) sec += clips[k].clipDuration;
    return sec;
  };
  const rushed = numbersOf((c, i) => c.dialogue && !c.dub && estimateSpeechSeconds(c.dialogue) > timeFor(i) * TOO_FAST);
  if (rushed.length) warnings.push(`${clipsText(rushed)}台词太长，正常语速念不完，请删短或加长镜头`);
  const cutOff = cutOffDubs(tl, pieces, trims);
  if (cutOff.length) {
    warnings.push(cutOffText(cutOff));
    suggestedOps.push(...cutOff.flatMap(c => c.op ?? []));
  }
  // Narration may also run on from an earlier clip or be laid in as a sound effect.
  const tailOf = i => cutOff.find(c => c.clip === i + 1)?.op?.audio?.lCutSec ?? pieces[i].tail;
  const narrated = i => pieces.some((p, k) => k < i && p.dub && p.end + tailOf(k) > pieces[i].start + 0.2);
  const voiceless = tl.sfx?.length ? [] : numbersOf((c, i) => c.dialogue && !pieces[i].voiced && !narrated(i));
  if (voiceless.length) warnings.push(`${clipsText(voiceless)}有台词但没有声音，请先配音（audio.mode 设为 dub）`);

  warnings.push(...unresolvedTakeWarnings(pieces));
  const unresolvedMarkers = (Array.isArray(tl.markers) ? tl.markers : [])
    .filter(m => m && !m.resolved && (m.severity === 'error' || m.severity === 'warn'));
  if (unresolvedMarkers.length) {
    const sample = unresolvedMarkers.slice(0, 3)
      .map(m => `${Number(m.at || 0).toFixed(1)}s${m.note ? `(${m.note})` : ''}`).join('、');
    warnings.push(`时间线有 ${unresolvedMarkers.length} 条未解决标记：${sample}`);
  }
  const safePlatform = tl.output?.platformSafeZone;
  if (safePlatform) {
    const key = String(safePlatform).trim().toLowerCase();
    if (!PLATFORM_SAFE_ZONES[key]) {
      warnings.push(`未知 platformSafeZone：${safePlatform}（支持 ${Object.keys(PLATFORM_SAFE_ZONES).join(' / ')}）`);
    } else {
      const subY = tl.subtitles?.mode === 'burn_in'
        ? (tl.subtitles.y ?? (tl.subtitles.marginBottom != null ? 1 - Number(tl.subtitles.marginBottom) / height : 0.88))
        : null;
      const safeHits = reviewSafeZone(texts, key, { subtitleY: subY });
      for (const hit of safeHits) {
        if (hit.target === 'subtitles') {
          warnings.push(`烧录字幕落在 ${key} 平台遮挡区（${hit.zone}），建议 subtitles.y 调整到 ${hit.recommendedY}`);
          suggestedOps.push({ op: 'settings', subtitles: { y: hit.recommendedY } });
        } else {
          warnings.push(`第 ${hit.layer} 条文字层落在 ${key} 平台遮挡区（${hit.zone}），建议 y 调整到 ${hit.recommendedY}`);
        }
      }
    }
  }
  const unchecked = numbersOf((c, i) => !c.traits.still && !readTakeQc(pieces[i].absSrc));
  if (unchecked.length && pieces.some(p => readTakeQc(p.absSrc))) {
    warnings.push(`${clipsText(unchecked)}还没质检：${[...new Set(unchecked.map(n => path.basename(clips[n - 1].absSrc)))].slice(0, NAMED).join('、')}，请先用 ob_inspect 检查`);
  }
  return { warnings, suggestedOps };
}
