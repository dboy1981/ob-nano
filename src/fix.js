// ob_fix: Zero-cost local FFmpeg micro-surgery (speech-safe autoTrim, trim, cuts, cross-take splice, speed, zoom, colorRef).
import { audioEncoder } from './audio-edit.js';
import { fixAudio } from './audio-only.js';
import fs from 'node:fs';
import path from 'node:path';
import { findLipSyncBridge, probeMedia, runFfmpeg, runFfmpegWithCodecFallback, writeConcatList } from './ffmpeg.js';
import { replaceBackdrop } from './backdrop.js';
import { buildCropBarsFilter } from './black-bars.js';
import { buildPadFilterSpec, buildRestoreFilterSpec } from './speed-pad.js';
import { findBlackBars, findSafeTrim } from './inspect.js';
import { computeDubFit, extractAudioEnvelope, extractFaceMotionEnvelope, findActiveSpan, runLipSyncBridge } from './lipsync.js';
import { filterRedactionsInRange, normalizeRedactions, redactionGraph, summarizeRedactions } from './redact.js';
import { NanoError, assertDistinctOutput, commitTempOutput, need, removeSafe, renameSafe, resolveSafePath, tempOutputSibling, withTempDir } from './security.js';

const IMAGE_OUT_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

function buildAtempoChain(speed) {
  const filters = [];
  let rem = speed;
  while (rem > 2.0) {
    filters.push('atempo=2.0');
    rem /= 2.0;
  }
  while (rem < 0.5) {
    filters.push('atempo=0.5');
    rem /= 0.5;
  }
  filters.push(`atempo=${rem.toFixed(4)}`);
  return filters.join(',');
}

async function sampleLuma(file) {
  const { stdout } = await runFfmpeg([
    '-nostdin', '-hide_banner', '-v', 'error', '-i', file,
    '-vf', 'scale=160:-2,signalstats,metadata=mode=print:file=-',
    '-frames:v', '5', '-an', '-f', 'null', '-'
  ], { step: 'color_profile', timeoutMs: 25_000 });
  const vals = [...stdout.toString('utf8').matchAll(/lavfi\.signalstats\.YAVG=([-\d.]+)/g)].map(m => Number(m[1]));
  if (!vals.length) return null;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

function invertCutsToSegments(duration, cuts) {
  const sorted = cuts
    .map(([a, b]) => [Math.max(0, Number(a)), Math.min(duration, Number(b))])
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a + 0.02)
    .sort((x, y) => x[0] - y[0]);
  const keep = [];
  let cursor = 0;
  for (const [cs, ce] of sorted) {
    if (cs > cursor + 0.05) keep.push([cursor, cs]);
    cursor = Math.max(cursor, ce);
  }
  if (duration - cursor > 0.05) keep.push([cursor, duration]);
  return keep;
}

export async function fixClip(input = {}) {
  need(input.out, 'out 输出路径必填');
  const out = resolveSafePath(input.out);
  if (input.detailFilter != null) {
    const f = input.detailFilter;
    need(!audioEncoder(out) && !input.splice && !input.lipSync && f && typeof f === 'object' &&
      Object.keys(f).length && Object.keys(f).every(k => ['sharpen','denoise'].includes(k) &&
      Number.isFinite(f[k]) && f[k] >= 0 && f[k] <= 1), 'detailFilter 仅限单段视频，sharpen / denoise 取 0–1');
  }
  if (input.cropBars != null) {
    need(typeof input.cropBars === 'boolean', 'cropBars 须为布尔值');
    if (input.cropBars) need(!audioEncoder(out) && !input.splice && !input.lipSync, 'cropBars 仅限单段视频');
  }
  let redactions = [];
  if (input.redactions != null) {
    try { redactions = normalizeRedactions(input.redactions, 'redactions'); }
    catch (err) { throw new NanoError('INVALID', err.message); }
    if (redactions.length) need(!audioEncoder(out) && !input.splice && !input.lipSync, 'redactions 仅限单段视频或图片');
  }
  if (input.backdrop != null) {
    need(!audioEncoder(out) && ['splice', 'cuts', 'speed', 'speedPad', 'zoomEnd', 'colorRef', 'audioShift', 'dub', 'dubRange', 'lipSync',
      'autoTrim', 'cropBars', 'detailFilter', 'audio'].every(k => input[k] == null || input[k] === false) && !redactions.length,
      'backdrop 只能与 trim 同用；其他修复请先做或后做');
    return replaceBackdrop(input, out);
  }
  if (audioEncoder(out)) return fixAudio(input, out);
  need(input.audio === undefined, 'audio 需要 .mp3、.wav、.flac、.m4a 或 .aac 输出');

  // Mode 0: Short-clip speed-pad (slow-mo pad to model min duration, or restore generated clip + original audio).
  if (input.speedPad != null) {
    const sp = input.speedPad;
    need(sp && typeof sp === 'object' && !Array.isArray(sp), 'speedPad 须为对象');
    const mode = sp.mode ?? sp.action;
    need(['pad', 'restore'].includes(mode), 'speedPad.mode 须为 pad 或 restore');
    need(input.src, 'speedPad 需要 src 输入视频');
    need(!input.splice && !input.lipSync && !input.trim && !input.cuts && !input.speed && !input.autoTrim && !input.dub && !input.cropBars && !redactions.length,
      'speedPad 不可与其他单段修复选项同时使用');
    const src = resolveSafePath(input.src, { mustExist: true });
    const origSrc = mode === 'restore' && sp.originalSrc ? resolveSafePath(sp.originalSrc, { mustExist: true }) : null;
    assertDistinctOutput(out, [src, ...(origSrc ? [origSrc] : [])]);
    const info = await probeMedia(src);
    need(info.video, 'speedPad 输入文件缺少视频轨');
    const tmp = tempOutputSibling(out, '.mp4');
    try {
      if (mode === 'pad') {
        let spec;
        try {
          spec = buildPadFilterSpec({
            sourceDuration: info.video.duration ?? info.duration,
            minTargetDuration: sp.minTargetDuration ?? 4,
            maxSlowFactor: sp.maxSlowFactor ?? 8,
            fps: sp.fps ?? 24,
            muteAudio: sp.muteAudio !== false,
            hasAudio: Boolean(info.audio)
          });
        } catch (err) { throw new NanoError('INVALID', err.message); }
        await runFfmpegWithCodecFallback(codec => {
          const args = ['-nostdin', '-v', 'error', '-y', '-i', src, '-vf', spec.videoFilter, '-map', '0:v:0'];
          if (spec.keepAudio && spec.audioFilter) {
            args.push('-af', spec.audioFilter, '-map', '0:a:0', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2');
          } else {
            args.push('-an');
          }
          args.push(...codec, '-movflags', '+faststart', tmp);
          return args;
        }, { hwAccel: input.hwAccel ?? 'auto', step: 'ob_fix_speed_pad', timeoutMs: 120_000 });
        commitTempOutput(tmp, out);
        const outInfo = await probeMedia(out);
        const actualDuration = Number((outInfo.video?.duration ?? outInfo.duration ?? spec.plan.paddedDuration).toFixed(3));
        return {
          out,
          duration: actualDuration,
          appliedOps: [spec.plan.needed ? `speed_pad(factor=${spec.plan.factor}x,target=${spec.plan.paddedDuration}s)` : 'speed_pad(noop)'],
          speedPad: { ...spec.plan, mode: 'pad', actualDuration, originalHasAudio: Boolean(info.audio), audioMuted: !spec.keepAudio },
          verified: Boolean(outInfo.video && actualDuration > 0)
        };
      }
      const origInfo = origSrc ? await probeMedia(origSrc) : null;
      let spec;
      try {
        spec = buildRestoreFilterSpec({
          generatedDuration: info.video.duration ?? info.duration,
          targetDuration: sp.targetDuration ?? null,
          originalDuration: origInfo ? (origInfo.video?.duration ?? origInfo.duration ?? null) : null,
          factor: sp.factor ?? null,
          originalHasAudio: Boolean(origInfo?.audio),
          generatedHasAudio: Boolean(info.audio),
          restoreOriginalAudio: sp.restoreOriginalAudio !== false,
          fps: sp.fps ?? 24
        });
      } catch (err) { throw new NanoError('INVALID', err.message); }
      await runFfmpegWithCodecFallback(codec => {
        const args = ['-nostdin', '-v', 'error', '-y', '-i', src];
        if (spec.audioSource === 'original' && origSrc) args.push('-i', origSrc);
        args.push('-filter_complex', spec.filters.join(';'), '-map', '[v]');
        if (spec.hasAudioOutput) args.push('-map', '[a]', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2');
        else args.push('-an');
        args.push(...codec, '-movflags', '+faststart', tmp);
        return args;
      }, { hwAccel: input.hwAccel ?? 'auto', step: 'ob_fix_speed_restore', timeoutMs: 120_000 });
      commitTempOutput(tmp, out);
      const outInfo = await probeMedia(out);
      const actualDuration = Number((outInfo.video?.duration ?? outInfo.duration ?? spec.targetDuration).toFixed(3));
      return {
        out,
        duration: actualDuration,
        appliedOps: [`speed_pad_restore(speed=${spec.effectiveSpeed}x,audio=${spec.audioSource})`],
        speedPad: {
          mode: 'restore',
          generatedDuration: spec.generatedDuration,
          targetDuration: spec.targetDuration,
          actualDuration,
          effectiveSpeed: spec.effectiveSpeed,
          audioSource: spec.audioSource
        },
        verified: Boolean(outInfo.video && actualDuration > 0)
      };
    } catch (err) {
      try { removeSafe(tmp); } catch {}
      throw err;
    }
  }
  const appliedOps = [];
  const range = input.dubRange;
  if (range !== undefined) {
    need(input.lipSync === true && input.dub && !input.splice && !input.trim && !input.cuts && !input.speed &&
      !input.dubFit && !input.autoTrim && !input.audioShift && !input.zoomEnd && !input.colorRef && !input.cropBars && !redactions.length,
      'dubRange 仅用于 lipSync=true + dub，不能同时应用其他修复');
    need(Array.isArray(range) && range.length === 2 && range.every(Number.isFinite) &&
      range[0] >= 0 && range[1] - range[0] >= 0.5 && range[1] - range[0] <= 30, 'dubRange 须为歌曲中的 [起点秒, 终点秒]，长度 0.5–30 秒');
  }

  // Mode A: Cross-take splice (combines segments across takes, optionally keeping audioMaster track).
  if (Array.isArray(input.splice) && input.splice.length > 0) {
    const segs = input.splice.map((s, idx) => {
      need(s && s.src, `splice[${idx}].src 必填`);
      const abs = resolveSafePath(s.src, { mustExist: true });
      const start = Math.max(0, Number(s.start ?? 0));
      const end = Number(s.end);
      need(Number.isFinite(end) && end > start, `splice[${idx}] 起止时间无效`);
      return { src: abs, start, end, audioMaster: Boolean(s.audioMaster) };
    });
    assertDistinctOutput(out, segs.map(s => s.src));

    const firstInfo = await probeMedia(segs[0].src);
    need(firstInfo.video, 'splice 首段缺少视频轨');
    const tw = firstInfo.video.width;
    const th = firstInfo.video.height;
    const fps = Math.round(firstInfo.video.fps || 24);
    const masterAudioSeg = segs.find(s => s.audioMaster) || null;
    const tmp = tempOutputSibling(out, '.mp4');

    try {
      await withTempDir('splice', async dir => {
        const parts = [];
        for (let i = 0; i < segs.length; i++) {
          const s = segs[i];
          const sInfo = await probeMedia(s.src);
          const partPath = path.join(dir, `part_${i}.mp4`);
          const argsBuilder = codec => {
            const args = ['-nostdin', '-v', 'error', '-y', '-ss', s.start.toFixed(3), '-to', s.end.toFixed(3), '-i', s.src];
            const vf = `scale=${tw}:${th}:force_original_aspect_ratio=decrease,pad=${tw}:${th}:(ow-iw)/2:(oh-ih)/2:black,fps=${fps}`;
            if (sInfo.audio) {
              args.push('-vf', vf, ...codec, '-c:a', 'aac', '-ar', '48000', '-ac', '2', partPath);
            } else {
              const segDur = (s.end - s.start).toFixed(3);
              args.push('-f', 'lavfi', '-t', segDur, '-i', 'anullsrc=r=48000:cl=stereo',
                '-vf', vf, '-map', '0:v:0', '-map', '1:a:0', ...codec, '-c:a', 'aac', '-shortest', partPath);
            }
            return args;
          };
          await runFfmpegWithCodecFallback(argsBuilder, { hwAccel: input.hwAccel ?? 'auto', step: 'splice_part', timeoutMs: 90_000 });
          parts.push(partPath);
        }

        const listFile = path.join(dir, 'concat.txt');
        writeConcatList(listFile, parts);
        const visualMerged = path.join(dir, 'merged.mp4');
        await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', visualMerged], { step: 'splice_concat', timeoutMs: 60_000 });

        if (masterAudioSeg) {
          const mergedInfo = await probeMedia(visualMerged);
          const totalDur = mergedInfo.duration || segs.reduce((a, s) => a + (s.end - s.start), 0);
          await runFfmpeg([
            '-nostdin', '-v', 'error', '-y',
            '-i', visualMerged,
            '-ss', masterAudioSeg.start.toFixed(3), '-t', totalDur.toFixed(3), '-i', masterAudioSeg.src,
            '-map', '0:v:0', '-map', '1:a:0?',
            '-c:v', 'copy', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
            '-shortest', '-movflags', '+faststart', tmp
          ], { step: 'splice_audio_master', timeoutMs: 60_000 });
          appliedOps.push('splice_with_audio_master');
        } else {
          renameSafe(visualMerged, tmp);
          appliedOps.push('splice');
        }
      });
      commitTempOutput(tmp, out);
      const outInfo = await probeMedia(out);
      return {
        out,
        duration: Number((outInfo.duration || 0).toFixed(3)),
        appliedOps,
        verified: Boolean(outInfo.video && outInfo.duration > 0)
      };
    } catch (err) {
      try { removeSafe(tmp); } catch {}
      throw err;
    }
  }

  // Mode B: Single-clip surgery
  const src = resolveSafePath(input.src, { mustExist: true });
  const dubPath = input.dub ? resolveSafePath(input.dub, { mustExist: true }) : null;
  assertDistinctOutput(out, [src, dubPath]);
  const info = await probeMedia(src);
  need(info.video, '输入文件缺少视频轨');
  const outExt = path.extname(out).toLowerCase();
  if (IMAGE_OUT_EXTS.has(outExt)) {
    need(redactions.length > 0, '图片输出仅支持 redactions 局部遮挡');
    need(!dubPath && !input.trim && !input.cuts && !input.autoTrim && input.speed == null &&
      input.zoomEnd == null && !input.colorRef && !input.cropBars && !input.detailFilter &&
      input.audioShift == null && !input.lipSync, '图片输出仅支持 redactions，不能同时使用视频/音频修复参数');
    const tmp = tempOutputSibling(out, outExt);
    try {
      const graph = redactionGraph(redactions, {
        inLabel: '0:v',
        outLabel: 'vout',
        width: info.video.width,
        height: info.video.height,
        tag: 'rdimg',
        ignoreTime: true
      });
      await runFfmpeg([
        '-nostdin', '-v', 'error', '-y', '-i', src,
        '-filter_complex', graph, '-map', '[vout]',
        '-frames:v', '1', tmp
      ], { step: 'ob_fix_image_redact', timeoutMs: 45_000 });
      commitTempOutput(tmp, out);
      const outInfo = await probeMedia(out);
      return {
        out,
        duration: 0,
        appliedOps: [summarizeRedactions(redactions)],
        verified: Boolean(outInfo.video)
      };
    } catch (err) {
      try { removeSafe(tmp); } catch {}
      throw err;
    }
  }
  const dur = info.video.duration ?? info.duration ?? 0;

  // Optional external pixel-level lip-sync bridge (configured via OB_NANO_LIPSYNC_CMD / ~/.ob-nano/lipsync/run.py).
  if (input.lipSync === true) {
    const bridge = findLipSyncBridge();
    if (!bridge) {
      throw new NanoError(
        'TOOL_MISSING',
        '未配置本机对口型桥接（OB_NANO_LIPSYNC_CMD 或 ~/.ob-nano/lipsync/run.py）；可使用 dub + dubFit 做本地音画贴合，或交由 OpenBacklot / 外部对口型 API 处理',
        { tool: 'lipsync' }
      );
    }
    const tmp = tempOutputSibling(out, '.mp4');
    try {
      await withTempDir('lipsync_bridge', async dir => {
        let audioIn = dubPath;
        if (range) {
          const length = range[1] - range[0];
          const track = await probeMedia(dubPath);
          need(track.audio && track.audio.duration + 0.001 >= range[1], 'dubRange 超出人声轨');
          need(dur + 0.001 >= length, '视频比歌唱选段短，请补足画面');
          audioIn = path.join(dir, 'vocal.wav');
          const videoIn = path.join(dir, 'take.mp4');
          const painted = path.join(dir, 'sung.mp4');
          await runFfmpeg(['-nostdin', '-v', 'error', '-i', dubPath, '-ss', String(range[0]), '-t', String(length),
            '-map', '0:a:0', '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', audioIn], { step: 'singing_vocal' });
          await runFfmpegWithCodecFallback(codec => ['-nostdin', '-v', 'error', '-y', '-i', src, '-t', String(length),
            '-map', '0:v:0', '-an', ...codec, videoIn], { step: 'singing_take', hwAccel: input.hwAccel });
          await runLipSyncBridge(bridge, { src: videoIn, dub: audioIn, out: painted });
          // A bridge may return silent video or alter the audio. Restore the exact vocal cue for QC.
          await runFfmpeg(['-nostdin', '-v', 'error', '-i', painted, '-i', audioIn, '-map', '0:v:0', '-map', '1:a:0',
            '-t', String(length), '-c:v', 'copy', '-c:a', 'aac', tmp], { step: 'singing_mux' });
          return;
        }
        if (!audioIn) {
          need(info.audio, 'lipSync 模式需要 dub 配音文件，或源视频包含音轨');
          audioIn = path.join(dir, 'src_audio.wav');
          await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-i', src, '-vn', '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', audioIn], { step: 'lipsync_extract', timeoutMs: 45_000 });
        }
        await runLipSyncBridge(bridge, { src, dub: audioIn, out: tmp });
      });
      const outInfo = await probeMedia(tmp);
      need(outInfo.video && outInfo.duration > 0, '对口型模型未返回有效视频');
      if (range) {
        const length = range[1] - range[0];
        need(outInfo.audio && Math.abs(outInfo.audio.duration - length) < 0.08 &&
          Math.abs(outInfo.video.duration - length) <= 1 / (outInfo.video.fps || 24) + 0.01, '对口型模型输出与选定歌声时长不符');
      }
      commitTempOutput(tmp, out);
      return {
        out,
        duration: Number((outInfo.duration || 0).toFixed(3)),
        appliedOps: range ? ['dub_range', 'lipsync_bridge'] : ['lipsync_bridge'],
        verified: Boolean(outInfo.video && outInfo.duration > 0)
      };
    } catch (err) {
      try { removeSafe(tmp); } catch {}
      throw err;
    }
  }

  const audioShift = input.audioShift != null ? Number(input.audioShift) : 0;
  need(Number.isFinite(audioShift) && audioShift >= -5 && audioShift <= 5, 'audioShift 须在 -5 到 5 秒之间');
  if (Math.abs(audioShift) > 0.005) appliedOps.push(`audio_shift(${audioShift >= 0 ? '+' : ''}${audioShift.toFixed(3)}s)`);

  let dubInfo = null;
  if (dubPath) {
    dubInfo = await probeMedia(dubPath);
    need(dubInfo.audio, 'dub 文件不包含音轨');
  }

  need(input.trim == null || (Array.isArray(input.trim) && input.trim.length === 2), 'trim 须为 [入点秒, 出点秒]，例如 [0.5, 3.2]');
  let trimRange = null;
  if (input.trim) {
    const s = Math.max(0, Number(input.trim[0]) || 0);
    const e = Math.min(dur, Number(input.trim[1]));
    need(Number.isFinite(e) && e > s + 0.05, 'trim 区间无效');
    trimRange = [s, e];
    appliedOps.push(`trim(${s.toFixed(2)}-${e.toFixed(2)})`);
  } else if (input.autoTrim) {
    const computed = await findSafeTrim(src, info);
    if (computed) {
      trimRange = computed.keep;
      appliedOps.push(`auto_trim(${computed.keep[0].toFixed(2)}-${computed.keep[1].toFixed(2)})`);
    }
  }

  const speed = input.speed != null ? Number(input.speed) : 1;
  need(Number.isFinite(speed) && speed >= 0.25 && speed <= 4.0, 'speed 须在 0.25–4.0 之间');
  if (Math.abs(speed - 1) > 0.005) appliedOps.push(`speed(${speed}x)`);

  const zoomEnd = input.zoomEnd != null ? Number(input.zoomEnd) : 1;
  need(Number.isFinite(zoomEnd) && zoomEnd >= 1.0 && zoomEnd <= 1.6, 'zoomEnd 须在 1.0–1.6 之间');

  let cropBarsFilter = null;
  if (input.cropBars) {
    const bars = await findBlackBars(src, info);
    if (bars) {
      cropBarsFilter = buildCropBarsFilter(bars, info.video.width, info.video.height);
      if (cropBarsFilter) appliedOps.push(`crop_bars(${bars.kind},${bars.crop[0]}x${bars.crop[1]})`);
    }
  }

  let colorFilter = null;
  if (input.colorRef) {
    const refPath = resolveSafePath(input.colorRef, { mustExist: true });
    const [refY, srcY] = await Promise.all([sampleLuma(refPath), sampleLuma(src)]);
    if (refY != null && srcY != null) {
      const diff = Math.max(-0.18, Math.min(0.18, ((refY - srcY) / 255) * 0.72));
      if (Math.abs(diff) > 0.01) {
        colorFilter = `eq=brightness=${diff.toFixed(3)}`;
        appliedOps.push(`color_match(${diff >= 0 ? '+' : ''}${diff.toFixed(3)})`);
      }
    }
  }

  const tmp = tempOutputSibling(out, '.mp4');
  try {
    const hasCuts = Array.isArray(input.cuts) && input.cuts.length > 0;
    const baseStart = trimRange ? trimRange[0] : 0;
    const baseEnd = trimRange ? trimRange[1] : dur;
    const keepSegments = hasCuts
      ? invertCutsToSegments(baseEnd - baseStart, input.cuts.map(([a, b]) => [a - baseStart, b - baseStart])).map(([a, b]) => [a + baseStart, b + baseStart])
      : [[baseStart, baseEnd]];
    if (hasCuts) appliedOps.push(`cuts(${input.cuts.length})`);
    if (redactions.length) appliedOps.push(summarizeRedactions(redactions));

    const vChain = [];
    if (cropBarsFilter) vChain.push(cropBarsFilter);
    if (colorFilter) vChain.push(colorFilter);
    const { denoise, sharpen } = input.detailFilter || {};
    if (denoise) {
      vChain.push('hqdn3d=' + (3 * denoise).toFixed(3));
      appliedOps.push('denoise(' + denoise + ')');
    }
    if (sharpen) {
      vChain.push('unsharp=5:5:' + sharpen.toFixed(3) + ':5:5:0');
      appliedOps.push('sharpen(' + sharpen + ')');
    }
    if (zoomEnd > 1.005) {
      const segDur = Math.max(0.2, keepSegments.reduce((acc, [a, b]) => acc + (b - a), 0));
      const fps = Math.round(info.video.fps || 24);
      const totalFrames = Math.max(2, Math.round(segDur * fps));
      const step = (zoomEnd - 1) / totalFrames;
      vChain.push(`zoompan=z='min(${zoomEnd.toFixed(3)},1+${step.toFixed(6)}*in)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${info.video.width}x${info.video.height}:fps=${fps}`);
      appliedOps.push(`zoom(${zoomEnd}x)`);
    }
    if (Math.abs(speed - 1) > 0.005) {
      vChain.push(`setpts=PTS/${speed.toFixed(4)}`);
    }

    const keepDur = Math.max(0.1, keepSegments.reduce((acc, [a, b]) => acc + (b - a), 0));
    const expectedOutDur = Math.max(0.1, keepDur / speed);

    const filterParts = [];
    const concatInputs = [];
    const useOriginalAudio = Boolean(info.audio && !dubPath);
    for (let i = 0; i < keepSegments.length; i++) {
      const [s, e] = keepSegments[i];
      const segRedactions = filterRedactionsInRange(redactions, s, e);
      if (segRedactions.length) {
        filterParts.push(`[0:v]trim=start=${s.toFixed(3)}:end=${e.toFixed(3)}[vr${i}]`);
        filterParts.push(redactionGraph(segRedactions, {
          inLabel: `vr${i}`,
          outLabel: `vrd${i}`,
          width: info.video.width,
          height: info.video.height,
          tag: `rd${i}`
        }));
        filterParts.push(`[vrd${i}]setpts=PTS-STARTPTS[v${i}]`);
      } else {
        filterParts.push(`[0:v]trim=start=${s.toFixed(3)}:end=${e.toFixed(3)},setpts=PTS-STARTPTS[v${i}]`);
      }
      if (useOriginalAudio) {
        // Sound may start later than the picture or have a hole: silence keeps its place.
        filterParts.push(`[0:a]atrim=start=${s.toFixed(3)}:end=${e.toFixed(3)},asetpts=PTS-${s.toFixed(3)}/TB,aresample=async=1:first_pts=0[a${i}]`);
        concatInputs.push(`[v${i}][a${i}]`);
      } else {
        concatInputs.push(`[v${i}]`);
      }
    }

    if (keepSegments.length > 1) {
      filterParts.push(`${concatInputs.join('')}concat=n=${keepSegments.length}:v=1:a=${useOriginalAudio ? 1 : 0}[vcat]${useOriginalAudio ? '[acat]' : ''}`);
    } else {
      filterParts.push(`[v0]null[vcat]`);
      if (useOriginalAudio) filterParts.push(`[a0]anull[acat]`);
    }

    filterParts.push(`[vcat]${vChain.length ? vChain.join(',') : 'null'}[vout]`);

    let dubFitResult = null;
    // Bounded on purpose: an endless apad after atrim + adelay + loudnorm never finishes on FFmpeg 9.
    const padToOutDur = [`apad=whole_dur=${expectedOutDur.toFixed(3)}`, `atrim=0:${expectedOutDur.toFixed(3)}`];
    const hasOutAudio = Boolean(useOriginalAudio || dubPath);
    if (dubPath) {
      const doFit = input.dubFit !== false;
      const [dubEnv, srcAudioEnv, srcMotionEnv] = await Promise.all([
        extractAudioEnvelope(dubPath).catch(() => []),
        doFit && info.audio ? extractAudioEnvelope(src).catch(() => []) : Promise.resolve([]),
        doFit ? extractFaceMotionEnvelope(src).catch(() => []) : Promise.resolve([])
      ]);
      const dubSpanObj = findActiveSpan(dubEnv, { minAbs: 0.015, relPeak: 0.14 });
      const srcSpeechObj = findActiveSpan(srcAudioEnv, { minAbs: 0.015, relPeak: 0.16 });
      const srcMotionObj = findActiveSpan(srcMotionEnv, { minAbs: 2.2, relPeak: 0.2 });

      const plan = doFit
        ? computeDubFit({
            videoDuration: expectedOutDur,
            videoSpeechSpan: srcSpeechObj ? [srcSpeechObj.start, srcSpeechObj.end] : null,
            videoMotionSpan: srcMotionObj ? [srcMotionObj.start, srcMotionObj.end] : null,
            dubDuration: dubInfo.duration || 0.2,
            dubSpeechSpan: dubSpanObj ? [dubSpanObj.start, dubSpanObj.end] : null
          })
        : {
            dubTrimStart: 0,
            dubTrimEnd: dubInfo.duration || expectedOutDur,
            offsetSec: 0,
            tempo: 1,
            fittedDur: dubInfo.duration || expectedOutDur,
            overflowSec: Math.max(0, (dubInfo.duration || 0) - expectedOutDur)
          };

      const finalOffset = Math.max(0, plan.offsetSec + audioShift);
      const aSteps = [`atrim=start=${plan.dubTrimStart.toFixed(3)}:end=${plan.dubTrimEnd.toFixed(3)}`, 'asetpts=PTS-STARTPTS'];
      if (doFit && Math.abs(plan.tempo - 1) > 0.005) aSteps.push(buildAtempoChain(plan.tempo));
      if (finalOffset > 0.005) aSteps.push(`adelay=${Math.round(finalOffset * 1000)}:all=1`);
      aSteps.push('loudnorm=I=-16:TP=-1.5:LRA=11', ...padToOutDur);
      filterParts.push(`[1:a]${aSteps.join(',')}[aout]`);
      appliedOps.push(doFit ? `dub_fit(offset=${finalOffset.toFixed(2)}s,tempo=${plan.tempo}x)` : 'dub_replace');
      dubFitResult = {
        offsetSec: Number(finalOffset.toFixed(3)),
        tempo: plan.tempo,
        fittedDur: plan.fittedDur,
        overflowSec: plan.overflowSec
      };
    } else if (useOriginalAudio) {
      const aSteps = [];
      if (Math.abs(speed - 1) > 0.005) aSteps.push(buildAtempoChain(speed));
      if (audioShift > 0.005) {
        aSteps.push(`adelay=${Math.round(audioShift * 1000)}:all=1`, ...padToOutDur);
      } else if (audioShift < -0.005) {
        aSteps.push(`atrim=start=${Math.abs(audioShift).toFixed(3)}`, 'asetpts=PTS-STARTPTS', ...padToOutDur);
      }
      filterParts.push(`[acat]${aSteps.length ? aSteps.join(',') : 'anull'}[aout]`);
    }

    await runFfmpegWithCodecFallback(codec => {
      const args = ['-nostdin', '-v', 'error', '-y', '-i', src];
      if (dubPath) args.push('-i', dubPath);
      args.push('-filter_complex', filterParts.join(';'), '-map', '[vout]');
      if (hasOutAudio) args.push('-map', '[aout]');
      args.push(...codec);
      if (hasOutAudio) args.push('-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2');
      args.push('-movflags', '+faststart', tmp);
      return args;
    }, { hwAccel: input.hwAccel ?? 'auto', step: 'ob_fix', timeoutMs: 120_000 });

    commitTempOutput(tmp, out);
    const outInfo = await probeMedia(out);
    return {
      out,
      duration: Number((outInfo.duration || 0).toFixed(3)),
      appliedOps: appliedOps.length ? appliedOps : ['copy_reencode'],
      ...(dubFitResult ? { dubFit: dubFitResult } : {}),
      verified: Boolean(outInfo.video && outInfo.duration > 0)
    };
  } catch (err) {
    try { removeSafe(tmp); } catch {}
    throw err;
  }
}
