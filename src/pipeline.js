// Fixed foreground sequence. No generated commands, persistent jobs or unattended retries.
import path from 'node:path';
import { fixClip } from './fix.js';
import { inspectBatch } from './inspect.js';
import { loadTimeline, renderTimeline } from './render.js';
import { need, resolveSafePath, withTempDir } from './security.js';

const STAGES = ['inspect', 'safe_fix', 'reinspect', 'render', 'verify'];

export async function runRender(input) {
  need(input.finish === undefined || typeof input.finish === 'boolean', 'finish 须为布尔值');
  need(!input.finish || (input.ops === undefined && !input.dryRun), 'finish 仅用于实际渲染');
  const options = { finish: input.finish };
  if (input.pipeline === undefined) return renderTimeline(input, options);
  need(JSON.stringify(input.pipeline) === JSON.stringify(STAGES), 'pipeline 须依次包含 ' + STAGES.join(', '));
  need(input.ops === undefined && !input.dryRun, 'pipeline 不能与 ops 或 dryRun 同用');
  const tl = structuredClone(loadTimeline(input));
  need(Array.isArray(tl.clips) && tl.clips.length, 'timeline.clips 不能为空');
  const base = input.timelinePath ? path.dirname(resolveSafePath(input.timelinePath)) : process.cwd();
  const sources = tl.clips.map(c => resolveSafePath(c?.src, { cwd: base, mustExist: true }));
  const unique = [...new Set(sources)];
  const results = new Map();
  for (let start = 0; start < unique.length; start += 24) {
    const batch = unique.slice(start, start + 24);
    const { items } = await inspectBatch({ inputs: batch.map(file => ({ path: file })), transcribe: 'false' });
    batch.forEach((file, i) => results.set(file, items[i]));
  }

  const checks = sources.map((file, i) => {
    const { verdict, issues, suggestedFix, hasAudio, kind } = results.get(file);
    const c = tl.clips[i];
    const check = { clip: i + 1, verdict, issues };
    if (verdict === 'hard_fail' || kind !== 'video') check.blocked = 'SOURCE_FAILED';
    if (verdict === 'auto_trim') {
      // Never silently change speech, a locked edit, or a synchronized overlay/track.
      if (hasAudio || c.locked || c.trim || c.ramp || c.audio || c.dialogue || c.overlays?.length ||
          c.transitionIn || tl.clips[i + 1]?.transitionIn || tl.texts?.length || tl.sfx?.length ||
          tl.audio?.bgm || (c.speed != null && c.speed !== 1)) check.blocked = 'REVIEW_TRIM';
      else check.trim = suggestedFix.keep;
    }
    return check;
  });
  const stopped = check => ({ done: false, pending: false, ok: false, phase: 'review',
    blockedClip: check.clip, reason: check.blocked, checks });
  const blocked = checks.find(c => c.blocked);
  if (blocked) return stopped(blocked);

  let repaired = 0;
  for (const check of checks) {
    if (!check.trim) continue;
    const index = check.clip - 1;
    const retry = await withTempDir('reinspect', async dir => {
      const out = path.join(dir, 'trim.mp4');
      await fixClip({ src: sources[index], out, trim: check.trim });
      const result = await inspectBatch({ path: out, transcribe: 'false' });
      return result.items[0];
    });
    check.recheck = retry.verdict;
    if (retry.verdict !== 'ok' && retry.verdict !== 'review') {
      check.blocked = 'RECHECK_FAILED';
      check.recheckIssues = retry.issues;
      return stopped(check);
    }
    tl.clips[index].trim = check.trim;
    repaired++;
  }
  const result = await renderTimeline({ ...input, timeline: tl }, options);
  // Keep the native resumable reply small even for long cuts.
  return result.pending ? result : { ...result, repaired, checks };
}
