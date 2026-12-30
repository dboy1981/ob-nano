// Fixed foreground sequence. No generated commands, persistent jobs or unattended retries.
import { audioEncoder } from './audio-edit.js';
import path from 'node:path';
import { cachedJson, fileFingerprint, readTakeQc } from './cache.js';
import { callBudgetMs, probeMedia } from './ffmpeg.js';
import { fixClip } from './fix.js';
import { inspectBatch } from './inspect.js';
import { assertAssets, loadTimeline, renderTimeline } from './render.js';
import { removedRanges, rippleLayers } from './ripple.js';
import { activeBaseDir, need, readTextFile, resolveSafePath, samePath, withTempDir } from './security.js';
import { cutOffDubs } from './sound.js';
import { parseSrt } from './subtitles.js';
import { safeTrims } from './take-findings.js';
import { isScriptedSilent, loadTimelineLayout } from './timeline-edit.js';

const STAGES = ['inspect', 'safe_fix', 'reinspect', 'render', 'verify'];

// Trim a copy and look at it again. Remembered, so continuing a long render does not repeat it.
const recheckTrim = (file, trim, traits, cacheBase) =>
  cachedJson(cacheBase, 'analysis', { kind: 'recheck', v: 1, file: fileFingerprint(file), trim, traits }, () => withTempDir('reinspect', async dir => {
    const out = path.join(dir, 'trim.mp4');
    await fixClip({ src: file, out, trim });
    const { items: [{ verdict, issues }] } = await inspectBatch({ inputs: [{ path: out, ...traits }], transcribe: 'false' });
    return { ok: verdict === 'ok' || verdict === 'review', verdict, issues };
  }), { keep: r => r.ok });

// Narration lengths and an external subtitle file, which rippleLayers needs to know but cannot read.
async function layerDetails(tl, base) {
  const voice = tl.audio?.voiceover ?? tl.audio?.narration;
  const voiceDurations = await Promise.all((Array.isArray(voice) ? voice : voice ? [voice] : []).map(async v => {
    const src = typeof v === 'string' ? v : v?.src;
    return src ? (await probeMedia(resolveSafePath(src, { cwd: base, mustExist: true }))).duration : 0;
  }));
  const { srtPath, cues, mode } = tl.subtitles ?? {};
  if (!srtPath || mode === 'none' || (Array.isArray(cues) && cues.length)) return { voiceDurations };
  const file = resolveSafePath(srtPath, { cwd: base, mustExist: true });
  // The render writes its subtitles next to the film. Shifted times must never replace the file they came from.
  const film = resolveSafePath(tl.output.path, { cwd: base });
  const stem = film.slice(0, film.length - path.extname(film).length);
  return { voiceDurations, cues: parseSrt(readTextFile(file)), ownSrt: [`${stem}.srt`, `${stem}.preview.srt`].some(out => samePath(out, file)) };
}

export async function runRender(input) {
  need(input.finish === undefined || typeof input.finish === 'boolean', 'finish 须为布尔值');
  need(!input.finish || (input.ops === undefined && !input.dryRun), 'finish 仅用于实际渲染');
  const options = { finish: input.finish, startedAt: Date.now() };
  const deadline = options.startedAt + callBudgetMs({ finish: input.finish, knob: 'OB_INSPECT_BUDGET_SEC' });
  if (input.pipeline === undefined) return renderTimeline(input, options);
  need(JSON.stringify(input.pipeline) === JSON.stringify(STAGES), 'pipeline 须依次包含 ' + STAGES.join(', '));
  need(input.ops === undefined && !input.dryRun, 'pipeline 不能与 ops 或 dryRun 同用');
  const tl = structuredClone(loadTimeline(input));
  need(Array.isArray(tl.clips) && tl.clips.length, 'timeline.clips 不能为空');
  need(!audioEncoder(tl.output?.path), '纯音频不支持视频 pipeline，请用 dryRun 检查');
  const base = input.timelinePath ? path.dirname(resolveSafePath(input.timelinePath)) : activeBaseDir();
  assertAssets(tl, base);
  const sources = tl.clips.map(c => resolveSafePath(c?.src, { cwd: base, mustExist: true }));
  const unique = [...new Set(sources)];
  // No clip of this file has a line in the script, so none of its sound is speech.
  const isSilent = file => tl.clips.every((c, i) => sources[i] !== file || isScriptedSilent(c));
  const results = new Map();
  for (let start = 0; start < unique.length; start += 24) {
    const batch = unique.slice(start, start + 24);
    const { items, pending, progress } = await inspectBatch(
      { inputs: batch.map(file => ({ path: file, silent: isSilent(file) })), transcribe: 'false' }, { deadline });
    if (pending) {
      return {
        done: false,
        pending,
        ok: true,
        phase: 'inspect',
        progress: { filesDone: start + progress.filesDone, filesTotal: unique.length },
        next: 'Call ob_render again with the same arguments to continue; finished checks are reused.'
      };
    }
    batch.forEach((file, i) => results.set(file, items[i]));
  }

  const checks = sources.map((file, i) => {
    const { verdict, issues, kind } = results.get(file);
    return { clip: i + 1, verdict, issues, ...(verdict === 'hard_fail' || kind !== 'video' ? { blocked: 'SOURCE_FAILED' } : {}) };
  });
  // Every blocked clip is marked in checks; blockedClip names the first.
  const stopped = extra => {
    const { clip, blocked } = checks.find(c => c.blocked);
    return { done: false, pending: false, ok: false, phase: 'review', blockedClip: clip, reason: blocked, checks, ...extra };
  };
  if (checks.some(c => c.blocked)) return stopped();

  const { items } = await loadTimelineLayout({ ...input, timeline: tl });
  const trims = safeTrims(tl, items, ({ absSrc }) => {
    const fix = results.get(absSrc).suggestedFix;
    return fix?.op === 'auto_trim' ? fix.keep : null;
  });
  // Texts, sound effects, music and written subtitles follow the picture, unless a trim would damage one of them.
  const { ownSrt, ...details } = trims.length ? await layerDetails(tl, base) : {};
  const layers = rippleLayers(tl, removedRanges(items, trims), details);
  if (ownSrt && trims.length) for (const { clip } of trims) layers.blocked.set(clip, [...(layers.blocked.get(clip) ?? []), 'subtitles']);
  const byHand = trims.filter(({ clip: n, removed }) => {
    // The trim never touches speech, but it could undo an edit made by hand.
    const { clip: c, start, end } = items[n - 1];
    return c.locked || c.trim || c.ramp || c.audio || c.focus || c.overlays?.length || c.transitionIn || tl.clips[n]?.transitionIn ||
      (c.speed != null && c.speed !== 1) || removed > (end - start) / 2 || layers.blocked.has(n);
  });
  for (const { clip, trim } of trims) checks[clip - 1].trim = trim;
  for (const { clip } of byHand) {
    checks[clip - 1].blocked = 'REVIEW_TRIM';
    if (layers.blocked.has(clip)) checks[clip - 1].affects = layers.blocked.get(clip);
  }
  const cutOff = cutOffDubs(tl, items, trims);
  for (const { clip } of cutOff) checks[clip - 1].blocked ??= 'DUB_CUT';
  if (byHand.length || cutOff.length) {
    // An edit does not move narration or written subtitles, so there is no safe one to offer for those.
    const unsafe = n => layers.blocked.get(n)?.some(layer => layer === 'voiceover' || layer === 'subtitles');
    const suggestedOps = [...byHand.reverse().flatMap(t => (unsafe(t.clip) ? [] : t.ops)), ...cutOff.flatMap(c => c.op ?? [])];
    return stopped(suggestedOps.length ? { suggestedOps } : {});
  }

  for (const { clip, trim } of trims) {
    const check = checks[clip - 1];
    const file = sources[clip - 1];
    const { still, titleCard, silent = isSilent(file) } = readTakeQc(file) || {};
    const retry = await recheckTrim(file, trim, { still, titleCard, silent }, input.timelinePath ? base : null);
    check.recheck = retry.verdict;
    if (!retry.ok) {
      check.blocked = 'RECHECK_FAILED';
      check.recheckIssues = retry.issues;
      return stopped();
    }
    tl.clips[clip - 1].trim = trim;
  }
  const { texts, overlays, sfx, audio, subtitles } = layers.timeline;
  Object.assign(tl, trims.length ? { texts, overlays, sfx, audio, subtitles } : {});
  const result = await renderTimeline({ ...input, timeline: tl }, options);
  // Keep the native resumable reply small even for long cuts.
  return result.pending ? result : { ...result, repaired: trims.length, ...(layers.moved && { realigned: layers.moved }), checks };
}
