// ob_render: Declarative timeline.json -> single-pass hardware-accelerated render + VAD subtitles + loudness + NLE export + post-flight verification.
import fs from 'node:fs';
import path from 'node:path';
import { hasFfmpegFilter, locateTools, probeMedia, runBinary, runFfmpeg, runFfmpegWithCodecFallback } from './ffmpeg.js';
import { exportNle } from './nle-export.js';
import { NanoError, assertDistinctOutput, atomicWriteFile, commitTempOutput, need, resolveSafePath, tempOutputSibling, withTempDir } from './security.js';
import { alignDialogueToRanges, detectSpeechRanges, formatAss, formatSrt, wrapAvoidEdgePunctuation } from './subtitles.js';
import { resolveCanvasSize } from './synth.js';

function htmlEscape(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function renderSubtitlePngsWithChrome(cues, workDir, { width, height, fontSize, avoidEdgePunctuation, maxChars }) {
  const { chrome } = locateTools();
  if (!chrome) return null;
  const overlays = [];
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    const text = (avoidEdgePunctuation ? wrapAvoidEdgePunctuation(c.text, maxChars) : c.text)
      .split('\n')
      .map(htmlEscape)
      .join('<br>');
    const htmlPath = path.join(workDir, `sub_${i}.html`);
    const pngPath = path.join(workDir, `sub_${i}.png`);
    const marginBottom = Math.round(height * 0.11);
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;padding:0;width:${width}px;height:${height}px;background:transparent;overflow:hidden;}
      .wrap{position:absolute;left:36px;right:36px;bottom:${marginBottom}px;text-align:center;}
      .txt{display:inline-block;padding:8px 18px;border-radius:10px;background:rgba(0,0,0,0.42);
        color:#fff;font:700 ${fontSize}px/1.35 "PingFang SC","Noto Sans CJK SC","Microsoft YaHei",sans-serif;
        text-shadow:0 2px 6px rgba(0,0,0,0.9);}
    </style></head><body><div class="wrap"><span class="txt">${text}</span></div></body></html>`;
    fs.writeFileSync(htmlPath, html, 'utf8');
    await runBinary(chrome, [
      '--headless=new', '--disable-gpu', '--hide-scrollbars',
      `--window-size=${width},${height}`,
      '--default-background-color=00000000',
      `--screenshot=${pngPath}`,
      `file://${htmlPath}`
    ], { step: 'chrome_sub_png', timeoutMs: 30_000 });
    if (fs.existsSync(pngPath)) {
      overlays.push({ pngPath, start: c.start, end: c.end });
    }
  }
  return overlays;
}

const LOOK_FILTERS = {
  natural_film: 'eq=contrast=1.04:saturation=1.06,curves=r=\'0/0 0.5/0.51 1/1\':b=\'0/0 0.5/0.49 1/1\'',
  noir: 'eq=contrast=1.16:saturation=0.55:brightness=-0.03,colorbalance=bs=0.06:bm=0.03',
  warm_drama: 'eq=contrast=1.06:saturation=1.08,colorbalance=rs=0.04:rm=0.05:bm=-0.04',
  none: null
};

function buildAtempo(speed) {
  const parts = [];
  let r = speed;
  while (r > 2) { parts.push('atempo=2.0'); r /= 2; }
  while (r < 0.5) { parts.push('atempo=0.5'); r /= 0.5; }
  parts.push(`atempo=${r.toFixed(4)}`);
  return parts.join(',');
}

function loadTimeline(input) {
  if (input.timeline && typeof input.timeline === 'object') return input.timeline;
  if (input.timelinePath) {
    const safe = resolveSafePath(input.timelinePath, { mustExist: true });
    try {
      return JSON.parse(fs.readFileSync(safe, 'utf8'));
    } catch (err) {
      throw new NanoError('INVALID', `timelinePath 不是合法 JSON：${err.message}`, { path: input.timelinePath });
    }
  }
  throw new NanoError('INVALID', '必须提供 timeline 对象或 timelinePath');
}

export async function renderTimeline(input = {}) {
  const tl = loadTimeline(input);
  const dryRun = Boolean(input.dryRun);
  const outSpec = tl.output || {};
  need(outSpec.path, 'timeline.output.path 必填');
  need(Array.isArray(tl.clips) && tl.clips.length > 0, 'timeline.clips 不能为空');

  const baseDir = input.timelinePath ? path.dirname(resolveSafePath(input.timelinePath)) : process.cwd();
  const resolveRel = (p, mustExist = true) => resolveSafePath(p, { cwd: baseDir, mustExist });

  const outPath = resolveRel(outSpec.path, false);
  const aspect = outSpec.aspect || '9:16';
  const resolution = outSpec.resolution || '1080p';
  const fps = Math.max(12, Math.min(60, Number(outSpec.fps) || 24));
  const { width, height } = resolveCanvasSize(aspect, resolution);

  // Resolve and probe every input asset
  const resolvedClips = [];
  const allInputPaths = [];
  const warnings = [];
  let cursor = 0;

  for (let i = 0; i < tl.clips.length; i++) {
    const c = tl.clips[i];
    need(c && c.src, `clips[${i}].src 必填`);
    const absSrc = resolveRel(c.src, true);
    allInputPaths.push(absSrc);
    const info = await probeMedia(absSrc);
    need(info.video, `clips[${i}] 缺少视频轨：${c.src}`);

    const srcDur = info.video.duration ?? info.duration ?? 0;
    need(srcDur > 0.05, `clips[${i}] 时长无效`);
    const trimStart = Array.isArray(c.trim) ? Math.max(0, Number(c.trim[0]) || 0) : 0;
    const trimEnd = Array.isArray(c.trim) && c.trim[1] != null ? Math.min(srcDur, Number(c.trim[1])) : srcDur;
    need(trimEnd > trimStart + 0.05, `clips[${i}] trim 区间无效`);
    const speed = c.speed != null ? Number(c.speed) : 1;
    need(Number.isFinite(speed) && speed >= 0.25 && speed <= 4.0, `clips[${i}].speed 须在 0.25–4.0`);
    const clipDuration = Number(((trimEnd - trimStart) / speed).toFixed(3));

    const audioSpec = c.audio || {};
    const audioMode = audioSpec.mode || (info.audio ? 'original' : 'mute');
    const absDub = audioMode === 'dub' && audioSpec.dubSrc ? resolveRel(audioSpec.dubSrc, true) : null;
    if (absDub) allInputPaths.push(absDub);

    const trans = c.transitionIn || null;
    const dissolveDur = i > 0 && trans?.type === 'dissolve' ? Math.min(clipDuration * 0.4, Math.max(0.1, Number(trans.duration) || 0.25)) : 0;
    if (dissolveDur > 0) cursor = Math.max(0, cursor - dissolveDur);

    const overlays = [];
    for (const ov of Array.isArray(c.overlays) ? c.overlays : []) {
      if (!ov?.src) continue;
      const absOv = resolveRel(ov.src, true);
      allInputPaths.push(absOv);
      overlays.push({
        absSrc: absOv,
        start: Number(ov.start ?? 0),
        end: Number(ov.end ?? clipDuration),
        x: ov.x ?? '(W-w)/2',
        y: ov.y ?? '(H-h)/2'
      });
    }

    resolvedClips.push({
      id: String(c.id || `c${i + 1}`),
      absSrc,
      hasAudio: Boolean(info.audio),
      sourceDuration: srcDur,
      trimStart,
      trimEnd,
      speed,
      clipDuration,
      timelineStart: Number(cursor.toFixed(3)),
      transitionIn: trans,
      dissolveDur,
      audioMode,
      absDub,
      jCutSec: Math.max(0, Number(audioSpec.jCutSec) || 0),
      lCutSec: Math.max(0, Number(audioSpec.lCutSec) || 0),
      dialogue: c.dialogue ? String(c.dialogue).trim() : '',
      overlays
    });
    cursor += clipDuration;
  }

  const totalDuration = Number(cursor.toFixed(3));
  const bgmSpec = tl.audio?.bgm?.src ? {
    absSrc: resolveRel(tl.audio.bgm.src, true),
    volume: Math.max(0.01, Math.min(1.0, Number(tl.audio.bgm.volume ?? 0.14))),
    ducking: tl.audio.bgm.ducking !== false
  } : null;
  if (bgmSpec) allInputPaths.push(bgmSpec.absSrc);

  const sfxList = [];
  for (const s of Array.isArray(tl.sfx) ? tl.sfx : []) {
    if (!s?.src) continue;
    const absSfx = resolveRel(s.src, true);
    allInputPaths.push(absSfx);
    sfxList.push({
      absSrc: absSfx,
      at: Math.max(0, Number(s.at) || 0),
      volume: Math.max(0.05, Math.min(2.0, Number(s.volume ?? 0.7)))
    });
  }

  assertDistinctOutput(outPath, allInputPaths);

  if (dryRun) {
    return {
      dryRun: true,
      ok: true,
      outputPath: outPath,
      clipCount: resolvedClips.length,
      estimatedDuration: totalDuration,
      targetRes: `${width}x${height}`,
      fps,
      hasBgm: Boolean(bgmSpec),
      sfxCount: sfxList.length,
      dialogueClips: resolvedClips.filter(c => c.dialogue).length,
      warnings
    };
  }

  // Build aligned subtitle cues (VAD when enabled)
  const subSpec = tl.subtitles || {};
  const subMode = subSpec.mode || 'soft_srt';
  const allCues = [];
  if (subMode !== 'none') {
    for (const c of resolvedClips) {
      if (!c.dialogue) continue;
      const speechFile = c.absDub || (c.hasAudio ? c.absSrc : null);
      const speechRanges = subSpec.vadAlign !== false && speechFile
        ? (await detectSpeechRanges(speechFile, c.sourceDuration))
            .map(([s, e]) => [Math.max(0, (s - c.trimStart) / c.speed), Math.min(c.clipDuration, (e - c.trimStart) / c.speed)])
            .filter(([s, e]) => e > s + 0.08)
        : [];
      allCues.push(...alignDialogueToRanges(c.dialogue, speechRanges, c.clipDuration, c.timelineStart, {
        maxChars: aspect === '16:9' || aspect === '21:9' ? 24 : 16
      }));
    }
  }

  let srtPath = null;
  let srtText = null;
  let assText = null;
  if (allCues.length && subMode !== 'none') {
    const outStem = outPath.slice(0, outPath.length - path.extname(outPath).length);
    srtPath = `${outStem}.srt`;
    srtText = formatSrt(allCues, {
      avoidEdgePunctuation: subSpec.avoidEdgePunctuation !== false,
      maxChars: aspect === '16:9' || aspect === '21:9' ? 24 : 16
    });
    atomicWriteFile(srtPath, srtText);
    if (subMode === 'ass_karaoke' || subMode === 'burn_in') {
      assText = formatAss(allCues, {
        width,
        height,
        fontSize: Number(subSpec.fontSize) || (height >= 1600 ? 52 : 42),
        karaoke: subMode === 'ass_karaoke',
        avoidEdgePunctuation: subSpec.avoidEdgePunctuation !== false,
        maxChars: aspect === '16:9' || aspect === '21:9' ? 24 : 16
      });
    }
  }

  const tmpOut = tempOutputSibling(outPath, '.mp4');
  let usedEncoder = 'libx264';
  let subtitleBurnEngine = subMode;
  try {
    await withTempDir('render', async workDir => {
      const inputs = [];
      const addInput = (file, extraArgs = []) => {
        const idx = inputs.length;
        inputs.push({ file, extraArgs });
        return idx;
      };

      const filterParts = [];
      const clipVideoLabels = [];
      const clipAudioLabels = [];
      const crossfadeSec = Math.max(0, Math.min(0.1, (Number(tl.audio?.crossfadeMs ?? 20)) / 1000));

      for (let i = 0; i < resolvedClips.length; i++) {
        const c = resolvedClips[i];
        const vIn = addInput(c.absSrc);
        const vFilters = [
          `trim=start=${c.trimStart.toFixed(3)}:end=${c.trimEnd.toFixed(3)}`,
          `setpts=(PTS-STARTPTS)/${c.speed.toFixed(4)}`,
          `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
          `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`,
          'setsar=1',
          `fps=${fps}`,
          'format=yuv420p'
        ];
        if (c.transitionIn?.type === 'fadeblack') {
          const fd = Math.min(c.clipDuration * 0.4, Math.max(0.1, Number(c.transitionIn.duration) || 0.25));
          vFilters.push(`fade=t=in:st=0:d=${fd.toFixed(3)}`);
        }
        filterParts.push(`[${vIn}:v]${vFilters.join(',')}[v${i}]`);
        clipVideoLabels.push(`v${i}`);

        // Audio per clip
        const aLabel = `a${i}`;
        const fadeFilters = crossfadeSec > 0 && c.clipDuration > crossfadeSec * 3
          ? `,afade=t=in:st=0:d=${crossfadeSec.toFixed(3)},afade=t=out:st=${(c.clipDuration - crossfadeSec).toFixed(3)}:d=${crossfadeSec.toFixed(3)}`
          : '';
        if (c.audioMode === 'dub' && c.absDub) {
          const dIn = addInput(c.absDub);
          filterParts.push(`[${dIn}:a]atrim=start=0:end=${c.clipDuration.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo${fadeFilters}[${aLabel}]`);
        } else if (c.audioMode === 'original' && c.hasAudio) {
          const tempo = Math.abs(c.speed - 1) > 0.005 ? `,${buildAtempo(c.speed)}` : '';
          filterParts.push(`[${vIn}:a]atrim=start=${c.trimStart.toFixed(3)}:end=${c.trimEnd.toFixed(3)},asetpts=PTS-STARTPTS${tempo},aresample=48000,aformat=channel_layouts=stereo${fadeFilters}[${aLabel}]`);
        } else {
          filterParts.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${c.clipDuration.toFixed(3)},asetpts=PTS-STARTPTS[${aLabel}]`);
        }
        clipAudioLabels.push(aLabel);
      }

      // Stitch video timeline (supports hard cuts + dissolve xfade)
      let currentV = clipVideoLabels[0];
      let accDur = resolvedClips[0].clipDuration;
      const hasDissolve = resolvedClips.some(c => c.dissolveDur > 0);
      if (resolvedClips.length === 1) {
        // single clip
      } else if (!hasDissolve) {
        filterParts.push(`${clipVideoLabels.map(l => `[${l}]`).join('')}concat=n=${resolvedClips.length}:v=1:a=0[vconcat]`);
        currentV = 'vconcat';
      } else {
        for (let i = 1; i < resolvedClips.length; i++) {
          const c = resolvedClips[i];
          const outV = `vx${i}`;
          if (c.dissolveDur > 0) {
            const offset = Math.max(0, accDur - c.dissolveDur);
            filterParts.push(`[${currentV}][${clipVideoLabels[i]}]xfade=transition=fade:duration=${c.dissolveDur.toFixed(3)}:offset=${offset.toFixed(3)}[${outV}]`);
            accDur = offset + c.clipDuration;
          } else {
            filterParts.push(`[${currentV}][${clipVideoLabels[i]}]concat=n=2:v=1:a=0[${outV}]`);
            accDur += c.clipDuration;
          }
          currentV = outV;
        }
      }

      // Overlays per clip (timed on global timeline)
      for (let i = 0; i < resolvedClips.length; i++) {
        const c = resolvedClips[i];
        for (let j = 0; j < c.overlays.length; j++) {
          const ov = c.overlays[j];
          const ovIn = addInput(ov.absSrc);
          const s = (c.timelineStart + ov.start).toFixed(3);
          const e = (c.timelineStart + ov.end).toFixed(3);
          const nextV = `vov_${i}_${j}`;
          filterParts.push(`[${currentV}][${ovIn}:v]overlay=x=${ov.x}:y=${ov.y}:enable='between(t,${s},${e})':eof_action=pass[${nextV}]`);
          currentV = nextV;
        }
      }

      // Global Look / Grade / Grain / Vignette / Burn-in Subtitles
      const postV = [];
      const look = tl.look || {};
      const gradeFilter = LOOK_FILTERS[look.grade || 'none'];
      if (gradeFilter) postV.push(gradeFilter);
      if (Number(look.grain) > 0) {
        const g = Math.max(1, Math.min(20, Math.round(Number(look.grain))));
        postV.push(`noise=alls=${g}:allf=t+u`);
      }
      if (look.vignette) postV.push('vignette=angle=PI/5');

      // Burn-in subtitles: prefer libass (ass=filename=sub.ass), else Chrome transparent PNG overlays, else soft SRT fallback.
      if (assText && (subMode === 'burn_in' || subMode === 'ass_karaoke')) {
        if (await hasFfmpegFilter('ass')) {
          fs.writeFileSync(path.join(workDir, 'sub.ass'), assText, 'utf8');
          postV.push('ass=filename=sub.ass');
          subtitleBurnEngine = 'libass';
        } else {
          const pngSubs = await renderSubtitlePngsWithChrome(allCues, workDir, {
            width,
            height,
            fontSize: Number(subSpec.fontSize) || (height >= 1600 ? 52 : 42),
            avoidEdgePunctuation: subSpec.avoidEdgePunctuation !== false,
            maxChars: aspect === '16:9' || aspect === '21:9' ? 24 : 16
          });
          if (pngSubs && pngSubs.length) {
            if (postV.length) {
              filterParts.push(`[${currentV}]${postV.join(',')}[vlook]`);
              currentV = 'vlook';
              postV.length = 0;
            }
            for (let k = 0; k < pngSubs.length; k++) {
              const s = pngSubs[k];
              const subIn = addInput(s.pngPath);
              const nextV = `vsub_${k}`;
              filterParts.push(`[${currentV}][${subIn}:v]overlay=0:0:enable='between(t,${s.start.toFixed(3)},${s.end.toFixed(3)})'[${nextV}]`);
              currentV = nextV;
            }
            subtitleBurnEngine = 'chrome_png_overlay';
          } else {
            warnings.push('当前 FFmpeg 未编译 libass 且本机无 Chrome，字幕已回退为外挂 SRT（.srt）');
            subtitleBurnEngine = 'soft_srt_fallback';
          }
        }
      }
      if (postV.length) {
        filterParts.push(`[${currentV}]${postV.join(',')}[vfinal]`);
        currentV = 'vfinal';
      }

      // Audio timeline assembly (supports J-Cut / L-Cut via explicit adelay mix or fast sequential concat)
      const hasJLCut = resolvedClips.some(c => c.jCutSec > 0 || c.lCutSec > 0) || hasDissolve;
      let dialogueBus;
      if (resolvedClips.length === 1) {
        dialogueBus = clipAudioLabels[0];
      } else if (!hasJLCut) {
        filterParts.push(`${clipAudioLabels.map(l => `[${l}]`).join('')}concat=n=${resolvedClips.length}:v=0:a=1[adlg]`);
        dialogueBus = 'adlg';
      } else {
        const delayed = [];
        for (let i = 0; i < resolvedClips.length; i++) {
          const c = resolvedClips[i];
          const delayMs = Math.max(0, Math.round((c.timelineStart - c.jCutSec) * 1000));
          const lbl = `adel_${i}`;
          filterParts.push(`[${clipAudioLabels[i]}]adelay=${delayMs}|${delayMs}[${lbl}]`);
          delayed.push(`[${lbl}]`);
        }
        filterParts.push(`${delayed.join('')}amix=inputs=${delayed.length}:duration=longest:dropout_transition=0:normalize=0[adlg]`);
        dialogueBus = 'adlg';
      }

      // Optional roomTone, BGM (with ducking), and SFX
      const mixTracks = [`[${dialogueBus}]`];
      if (tl.audio?.roomTone && tl.audio.roomTone !== 'none') {
        const amp = tl.audio.roomTone === 'night_wind' ? 0.008 : 0.003;
        filterParts.push(`anoisesrc=color=brown:a=${amp}:r=48000:d=${totalDuration.toFixed(3)},lowpass=f=900[aroom]`);
        mixTracks.push('[aroom]');
      }

      if (bgmSpec) {
        const bIn = addInput(bgmSpec.absSrc, ['-stream_loop', '-1']);
        filterParts.push(`[${bIn}:a]atrim=duration=${totalDuration.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,volume=${bgmSpec.volume.toFixed(3)}[abgm_raw]`);
        if (bgmSpec.ducking) {
          filterParts.push(`[${dialogueBus}]asplit=2[adlg_keep][adlg_sc]`);
          mixTracks[0] = '[adlg_keep]';
          filterParts.push('[abgm_raw][adlg_sc]sidechaincompress=threshold=0.04:ratio=6:attack=25:release=260[abgm]');
        } else {
          filterParts.push('[abgm_raw]anull[abgm]');
        }
        mixTracks.push('[abgm]');
      }

      for (let i = 0; i < sfxList.length; i++) {
        const s = sfxList[i];
        const sIn = addInput(s.absSrc);
        const ms = Math.round(s.at * 1000);
        filterParts.push(`[${sIn}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${s.volume.toFixed(3)},adelay=${ms}|${ms}[asfx_${i}]`);
        mixTracks.push(`[asfx_${i}]`);
      }

      let masterAudio = dialogueBus;
      if (mixTracks.length > 1) {
        filterParts.push(`${mixTracks.join('')}amix=inputs=${mixTracks.length}:duration=first:dropout_transition=0:normalize=0[amix_out]`);
        masterAudio = 'amix_out';
      }

      const targetLufs = tl.audio?.loudnorm !== false ? Number(tl.audio?.loudnorm ?? -16) : null;
      if (targetLufs != null && Number.isFinite(targetLufs)) {
        filterParts.push(`[${masterAudio}]loudnorm=I=${targetLufs}:TP=-1.5:LRA=11[afinal]`);
        masterAudio = 'afinal';
      }

      const buildArgs = codec => {
        const args = ['-nostdin', '-v', 'error', '-y'];
        for (const inp of inputs) {
          if (inp.extraArgs?.length) args.push(...inp.extraArgs);
          args.push('-i', inp.file);
        }
        args.push(
          '-filter_complex', filterParts.join(';'),
          '-map', `[${currentV}]`,
          '-map', `[${masterAudio}]`,
          ...codec,
          '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
          '-t', totalDuration.toFixed(3),
          '-movflags', '+faststart',
          tmpOut
        );
        return args;
      };

      const res = await runFfmpegWithCodecFallback(buildArgs, {
        hwAccel: outSpec.hwAccel ?? 'auto',
        step: 'ob_render',
        cwd: workDir,
        timeoutMs: 20 * 60_000
      });
      usedEncoder = res.encoder;
    });

    commitTempOutput(tmpOut, outPath);

    // Optional NLE export
    const nlePath = outSpec.exportNle
      ? exportNle({ format: outSpec.exportNle, baseOutputPath: outPath, clips: resolvedClips, width, height, fps, totalDuration, bgm: bgmSpec })
      : null;

    // Post-flight verification
    const finalInfo = await probeMedia(outPath);
    const qcWarnings = [...warnings];
    if (!finalInfo.video || !finalInfo.audio) qcWarnings.push('成片缺少视频轨或音频轨');
    if (Math.abs((finalInfo.duration || 0) - totalDuration) > 0.6) {
      qcWarnings.push(`成片实际时长 ${(finalInfo.duration || 0).toFixed(2)}s 与预期 ${totalDuration.toFixed(2)}s 存在偏差`);
    }

    return {
      ok: Boolean(finalInfo.video && finalInfo.audio && finalInfo.duration > 0),
      outputPath: outPath,
      srtPath,
      nlePath,
      duration: Number((finalInfo.duration || 0).toFixed(3)),
      res: finalInfo.video ? `${finalInfo.video.width}x${finalInfo.video.height}` : `${width}x${height}`,
      fps: finalInfo.video?.fps ?? fps,
      sizeBytes: finalInfo.sizeBytes,
      encoder: usedEncoder,
      subtitleEngine: subtitleBurnEngine,
      cueCount: allCues.length,
      verified: Boolean(finalInfo.video && finalInfo.audio),
      qcWarnings
    };
  } catch (err) {
    try { fs.rmSync(tmpOut, { force: true }); } catch {}
    throw err;
  }
}
