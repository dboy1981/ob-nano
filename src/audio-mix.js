// Shared FFmpeg mixer for video soundtracks and standalone audio exports.
import { runFfmpeg } from './ffmpeg.js';

function buildAtempo(speed) {
  const parts = [];
  let r = speed;
  while (r > 2) { parts.push('atempo=2.0'); r /= 2; }
  while (r < 0.5) { parts.push('atempo=0.5'); r /= 0.5; }
  parts.push(`atempo=${r.toFixed(4)}`);
  return parts.join(',');
}

export async function mixAudioGraph(ctx, outFile) {
  const { clips, tl, bgmSpec, bgmList: rawBgmList, voiceoverList: rawVoList, sfxList, totalDuration } = ctx;
  const bgmList = Array.isArray(rawBgmList) && rawBgmList.length ? rawBgmList : (bgmSpec ? [bgmSpec] : []);
  const voiceoverList = Array.isArray(rawVoList) ? rawVoList : [];
  const audioOnly = Boolean(ctx.audioEncoder);
  const inputs = [];
  const addInput = (file, extraArgs = []) => {
    inputs.push({ file, extraArgs });
    return inputs.length - 1;
  };
  const parts = [];
  const clipLabels = [];
  const crossfadeSec = Math.max(0, Math.min(0.1, (Number(tl.audio?.crossfadeMs ?? 20)) / 1000));
  // Dialogue clean-up: rumble high-pass, FFT denoise at the noise floor of that recording, gentle compression.
  const cleanup = chain => (chain ? `,${chain}` : '');

  clips.forEach((c, i) => {
    const label = `a${i}`;
    const length = c.lead + c.clipDuration + c.tail;
    // file, the part of it to play, and its speed. A ramped clip has its sound pre-computed at clip length.
    const [file, from, to, speed] = c.absDub ? [c.absDub, 0, length, 1]
      : ctx.rampWavs[i] ? [ctx.rampWavs[i], 0, length, 1]
        : c.audioMode === 'original' && c.hasAudio ? [c.absSrc, c.trimStart - c.lead * c.speed, c.trimEnd + c.tail * c.speed, c.speed] : [];
    if (file) {
      const tempo = (audioOnly ? speed !== 1 : Math.abs(speed - 1) > 0.005) ? `,${buildAtempo(speed)}` : '';
      const effects = c.effects?.length ? ',' + c.effects.join(',') : '';
      const voice = (ctx.gains[i] ? `,volume=${ctx.gains[i]}dB` : '') + cleanup(ctx.voiceChains?.[i]) + effects;
      const fades = crossfadeSec > 0 && length > crossfadeSec * 3
        ? `,afade=t=in:st=0:d=${crossfadeSec.toFixed(3)},afade=t=out:st=${(length - crossfadeSec).toFixed(3)}:d=${crossfadeSec.toFixed(3)}`
        : '';
      // Sound that starts late or ends early is filled up with silence; else all that follows would come too soon.
      parts.push(`[${addInput(file, ['-vn'])}:a]atrim=start=${from.toFixed(3)}:end=${to.toFixed(3)},asetpts=${audioOnly ? 'PTS-STARTPTS' : 'PTS-' + from.toFixed(3) + '/TB'},aresample=48000:async=1:first_pts=0` +
        `${tempo}${voice},aformat=channel_layouts=stereo,apad=whole_dur=${length.toFixed(3)},atrim=end=${length.toFixed(3)}${fades}[${label}]`);
    } else {
      parts.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${c.clipDuration.toFixed(3)},asetpts=PTS-STARTPTS[${label}]`);
    }
    clipLabels.push(label);
  });

  // Dialogue bus: sequential concat, or adelay placement for J/L-cuts and dissolve overlaps.
  const placed = clips.some(c => c.lead > 0 || c.tail > 0 || c.dissolveDur > 0);
  let dialogue;
  if (clips.length === 1) {
    dialogue = clipLabels[0];
  } else if (!placed) {
    parts.push(`${clipLabels.map(l => `[${l}]`).join('')}concat=n=${clips.length}:v=0:a=1[adlg]`);
    dialogue = 'adlg';
  } else {
    const delayed = clips.map((c, i) => {
      const ms = Math.round((c.timelineStart - c.lead) * 1000);
      parts.push(`[${clipLabels[i]}]adelay=${ms}|${ms}[adel${i}]`);
      return `[adel${i}]`;
    });
    parts.push(`${delayed.join('')}amix=inputs=${delayed.length}:duration=longest:dropout_transition=0:normalize=0[adlg]`);
    dialogue = 'adlg';
  }

  // Merge top-level voiceover/narration tracks into the dialogue bus so BGM ducking responds to narration.
  if (voiceoverList.length) {
    const voLabels = [`[${dialogue}]`];
    voiceoverList.forEach((v, i) => {
      const vIn = addInput(v.absSrc, ['-vn']);
      const at = Math.max(0, Number(v.at) || 0);
      const ms = Math.round(at * 1000);
      const maxDur = Math.max(0.05, totalDuration - at);
      const fadeIn = Math.min(Number(v.fadeIn) || 0, maxDur / 2);
      const fadeOut = Math.min(Number(v.fadeOut) || 0, maxDur / 2);
      const fades = (fadeIn > 0 ? `,afade=t=in:st=0:d=${fadeIn.toFixed(3)}` : '') +
        (fadeOut > 0 ? `,afade=t=out:st=${Math.max(0, maxDur - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)}` : '');
      const delay = ms > 0 ? `,adelay=${ms}|${ms}` : '';
      parts.push(`[${vIn}:a]aresample=48000,aformat=channel_layouts=stereo${cleanup(ctx.voiceoverChains?.[i])},volume=${Number(v.volume ?? 1).toFixed(3)}${fades}${delay},apad=whole_dur=${totalDuration.toFixed(3)},atrim=end=${totalDuration.toFixed(3)}[avo${i}]`);
      voLabels.push(`[avo${i}]`);
    });
    parts.push(`${voLabels.join('')}amix=inputs=${voLabels.length}:duration=first:dropout_transition=0:normalize=0[adlg_vo]`);
    dialogue = 'adlg_vo';
  }

  const mix = [`[${dialogue}]`];
  if (tl.audio?.roomTone && tl.audio.roomTone !== 'none') {
    const amp = tl.audio.roomTone === 'night_wind' ? 0.008 : 0.003;
    parts.push(`anoisesrc=color=brown:a=${amp}:r=48000:d=${totalDuration.toFixed(3)},lowpass=f=900[aroom]`);
    mix.push('[aroom]');
  }
  const duckedCount = bgmList.filter(b => b.ducking).length;
  let scIndex = 0;
  // stems: { voice, music }, files for the two as they go into the mix, to compare their levels.
  const stems = bgmList.length ? ctx.stems : null;
  if (duckedCount > 0 || stems) {
    const splitOuts = ['[adlg_keep]', ...Array.from({ length: duckedCount }, (_, k) => `[adlg_sc${k}]`), ...(stems ? ['[stem_voice]'] : [])];
    parts.push(`[${dialogue}]asplit=${splitOuts.length}${splitOuts.join('')}`);
    mix[0] = '[adlg_keep]';
  }
  bgmList.forEach((b, idx) => {
    const bIn = addInput(b.absSrc, ['-stream_loop', '-1', '-vn']);
    const startAt = Math.max(0, Math.min(totalDuration, Number(b.start ?? 0)));
    const endAt = b.end != null ? Math.max(startAt + 0.05, Math.min(totalDuration, Number(b.end))) : totalDuration;
    const dur = Math.max(0.05, endAt - startAt);
    // from: start point inside the music; fades are clamped to half the track segment each.
    const fadeIn = Math.min(Number(b.fadeIn) || 0, dur / 2);
    const fadeOut = Math.min(Number(b.fadeOut) || 0, dur / 2);
    const fades = (fadeIn > 0 ? `,afade=t=in:st=0:d=${fadeIn.toFixed(3)}` : '') +
      (fadeOut > 0 ? `,afade=t=out:st=${(dur - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)}` : '');
    const delayMs = Math.round(startAt * 1000);
    const delay = delayMs > 0 ? `,adelay=${delayMs}|${delayMs}` : '';
    const rawLabel = `abgm_raw${idx}`;
    const outLabel = `abgm${idx}`;
    parts.push(`[${bIn}:a]atrim=start=${(Number(b.from) || 0).toFixed(3)}:duration=${dur.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,volume=${Number(b.volume ?? 0.14).toFixed(3)}${fades}${delay}[${rawLabel}]`);
    if (b.ducking) {
      parts.push(`[${rawLabel}][adlg_sc${scIndex++}]sidechaincompress=threshold=0.04:ratio=6:attack=25:release=260[${outLabel}]`);
    } else {
      parts.push(`[${rawLabel}]anull[${outLabel}]`);
    }
    if (stems) {
      parts.push(`[${outLabel}]asplit=2[${outLabel}_mix][${outLabel}_stem]`);
      mix.push(`[${outLabel}_mix]`);
    } else mix.push(`[${outLabel}]`);
  });
  if (stems) parts.push(`${bgmList.map((_, i) => `[abgm${i}_stem]`).join('')}amix=inputs=${bgmList.length}:duration=longest:dropout_transition=0:normalize=0[stem_music]`);
  const stemArgs = stems ? [['stem_voice', stems.voice], ['stem_music', stems.music]].flatMap(([label, file]) =>
    ['-map', `[${label}]`, '-t', totalDuration.toFixed(3), '-ac', '1', '-ar', String(stems.rate), '-f', 'f32le', file]) : [];
  sfxList.forEach((s, i) => {
    const sIn = addInput(s.absSrc, ['-vn']);
    const ms = Math.round(s.at * 1000);
    parts.push(`[${sIn}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${s.volume.toFixed(3)},adelay=${ms}|${ms}[asfx${i}]`);
    mix.push(`[asfx${i}]`);
  });

  let master = dialogue;
  if (mix.length > 1) {
    parts.push(`${mix.join('')}amix=inputs=${mix.length}:duration=first:dropout_transition=0:normalize=0[amix]`);
    master = 'amix';
  }
  if (ctx.effects?.length) {
    parts.push(`[${master}]${ctx.effects.join(',')}[processed]`);
    master = 'processed';
  }
  const targetLufs = tl.audio?.loudnorm !== false ? Number(tl.audio?.loudnorm ?? -16) : null;
  // A purely synthetic silent track needs no loudness pass.
  const normalize = (inputs.length || mix.length > 1) && targetLufs != null && Number.isFinite(targetLufs);
  const run = (filter, outArgs, { quiet = true } = {}) => runFfmpeg([
    '-nostdin', ...(audioOnly ? ['-xerror'] : []), ...(quiet ? ['-v', 'error'] : ['-hide_banner']), '-y',
    ...inputs.flatMap(inp => [...inp.extraArgs, '-i', inp.file]),
    // The mix has no gaps, so its samples count the time: afftdn and loudnorm together leave broken timestamps.
    '-filter_complex', [...parts, `[${master}]${filter},aresample=48000,asetpts=N/SR/TB[afinal]`].join(';'),
    '-map', '[afinal]', '-t', totalDuration.toFixed(3), ...outArgs, ...stemArgs
  ], { step: 'ob_render_audio', timeoutMs: 10 * 60_000 });
  const encode = filter => run(filter, [...(ctx.audioEncoder ?? ['-c:a', 'aac', '-b:a', '192k']), '-ar', '48000', '-ac', '2', outFile]);

  if (!normalize) return void await encode('anull');
  try {
    await encode(`loudnorm=I=${targetLufs}:TP=-1.5:LRA=11`);
  } catch (err) {
    // loudnorm turns complete silence shorter than 3 s into NaNs, which the AAC encoder rejects.
    // Only a mix that really is silent may go out without the loudness pass.
    const { stderr } = await run('volumedetect', ['-f', 'null', '-'], { quiet: false }).catch(() => ({ stderr: '' }));
    const peak = Number([...stderr.matchAll(/max_volume:\s*(-?[\d.]+)\s*dB/g)].at(-1)?.[1] ?? NaN);
    if (!(peak <= -90)) throw err;
    await encode('anull');
  }
}
