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
  const { clips, tl, bgmSpec, sfxList, totalDuration } = ctx;
  const audioOnly = Boolean(ctx.audioEncoder);
  const inputs = [];
  const addInput = (file, extraArgs = []) => {
    inputs.push({ file, extraArgs });
    return inputs.length - 1;
  };
  const parts = [];
  const clipLabels = [];
  const crossfadeSec = Math.max(0, Math.min(0.1, (Number(tl.audio?.crossfadeMs ?? 20)) / 1000));
  // Dialogue clean-up: rumble high-pass, FFT denoise, gentle compression (only on clips we hear speech from).
  const cleanup = ctx.voiceChain ? `,${ctx.voiceChain}` : '';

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
      const voice = (ctx.gains[i] ? `,volume=${ctx.gains[i]}dB` : '') + cleanup + effects;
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

  const mix = [`[${dialogue}]`];
  if (tl.audio?.roomTone && tl.audio.roomTone !== 'none') {
    const amp = tl.audio.roomTone === 'night_wind' ? 0.008 : 0.003;
    parts.push(`anoisesrc=color=brown:a=${amp}:r=48000:d=${totalDuration.toFixed(3)},lowpass=f=900[aroom]`);
    mix.push('[aroom]');
  }
  if (bgmSpec) {
    const bIn = addInput(bgmSpec.absSrc, ['-stream_loop', '-1', '-vn']);
    // from: start point inside the music; fades are clamped to half the programme each.
    const fadeIn = Math.min(bgmSpec.fadeIn, totalDuration / 2);
    const fadeOut = Math.min(bgmSpec.fadeOut, totalDuration / 2);
    const fades = (fadeIn > 0 ? `,afade=t=in:st=0:d=${fadeIn.toFixed(3)}` : '') +
      (fadeOut > 0 ? `,afade=t=out:st=${(totalDuration - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)}` : '');
    parts.push(`[${bIn}:a]atrim=start=${bgmSpec.from.toFixed(3)}:duration=${totalDuration.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,volume=${bgmSpec.volume.toFixed(3)}${fades}[abgm_raw]`);
    if (bgmSpec.ducking) {
      parts.push(`[${dialogue}]asplit=2[adlg_keep][adlg_sc]`);
      mix[0] = '[adlg_keep]';
      parts.push('[abgm_raw][adlg_sc]sidechaincompress=threshold=0.04:ratio=6:attack=25:release=260[abgm]');
    } else {
      parts.push('[abgm_raw]anull[abgm]');
    }
    mix.push('[abgm]');
  }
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
    '-map', '[afinal]', '-t', totalDuration.toFixed(3), ...outArgs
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
