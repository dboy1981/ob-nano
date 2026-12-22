// ob_fix: Zero-cost local FFmpeg micro-surgery (speech-safe autoTrim, trim, cuts, cross-take splice, speed, zoom, colorRef).
import fs from 'node:fs';
import path from 'node:path';
import { probeMedia, runFfmpeg, runFfmpegWithCodecFallback } from './ffmpeg.js';
import { computeSafeAutoTrim, measureVideoSignals } from './inspect.js';
import { assertDistinctOutput, commitTempOutput, need, resolveSafePath, tempOutputSibling, withTempDir } from './security.js';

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
  const appliedOps = [];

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
        fs.writeFileSync(listFile, parts.map(p => `file '${p}'`).join('\n') + '\n', 'utf8');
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
          fs.renameSync(visualMerged, tmp);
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
      try { fs.rmSync(tmp, { force: true }); } catch {}
      throw err;
    }
  }

  // Mode B: Single-clip surgery
  const src = resolveSafePath(input.src, { mustExist: true });
  assertDistinctOutput(out, [src]);
  const info = await probeMedia(src);
  need(info.video, '输入文件缺少视频轨');
  const dur = info.video.duration ?? info.duration ?? 0;

  let trimRange = null;
  if (Array.isArray(input.trim) && input.trim.length === 2) {
    const s = Math.max(0, Number(input.trim[0]) || 0);
    const e = Math.min(dur, Number(input.trim[1]));
    need(Number.isFinite(e) && e > s + 0.05, 'trim 区间无效');
    trimRange = [s, e];
    appliedOps.push(`trim(${s.toFixed(2)}-${e.toFixed(2)})`);
  } else if (input.autoTrim) {
    const signals = await measureVideoSignals(src, info);
    const computed = computeSafeAutoTrim(signals);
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

    const vChain = [];
    if (colorFilter) vChain.push(colorFilter);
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

    const filterParts = [];
    const concatInputs = [];
    for (let i = 0; i < keepSegments.length; i++) {
      const [s, e] = keepSegments[i];
      filterParts.push(`[0:v]trim=start=${s.toFixed(3)}:end=${e.toFixed(3)},setpts=PTS-STARTPTS[v${i}]`);
      if (info.audio) {
        filterParts.push(`[0:a]atrim=start=${s.toFixed(3)}:end=${e.toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`);
        concatInputs.push(`[v${i}][a${i}]`);
      } else {
        concatInputs.push(`[v${i}]`);
      }
    }

    if (keepSegments.length > 1) {
      filterParts.push(`${concatInputs.join('')}concat=n=${keepSegments.length}:v=1:a=${info.audio ? 1 : 0}[vcat]${info.audio ? '[acat]' : ''}`);
    } else {
      filterParts.push(`[v0]null[vcat]`);
      if (info.audio) filterParts.push(`[a0]anull[acat]`);
    }

    filterParts.push(`[vcat]${vChain.length ? vChain.join(',') : 'null'}[vout]`);
    if (info.audio) {
      const aFilter = Math.abs(speed - 1) > 0.005 ? buildAtempoChain(speed) : 'anull';
      filterParts.push(`[acat]${aFilter}[aout]`);
    }

    await runFfmpegWithCodecFallback(codec => {
      const args = [
        '-nostdin', '-v', 'error', '-y', '-i', src,
        '-filter_complex', filterParts.join(';'),
        '-map', '[vout]'
      ];
      if (info.audio) args.push('-map', '[aout]');
      args.push(...codec);
      if (info.audio) args.push('-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2');
      args.push('-movflags', '+faststart', tmp);
      return args;
    }, { hwAccel: input.hwAccel ?? 'auto', step: 'ob_fix', timeoutMs: 120_000 });

    commitTempOutput(tmp, out);
    const outInfo = await probeMedia(out);
    return {
      out,
      duration: Number((outInfo.duration || 0).toFixed(3)),
      appliedOps: appliedOps.length ? appliedOps : ['copy_reencode'],
      verified: Boolean(outInfo.video && outInfo.duration > 0)
    };
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw err;
  }
}
