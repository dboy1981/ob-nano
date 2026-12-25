// Labelled takes for measuring ob_inspect. Every sample is made from a good take, so the fault in it is known.
//   want   the code that has to be reported (none: a good take)
//   hard   the take is useless and must be hard_fail; anything else must never be
//   allow  codes that are also right, or a fair question about this sample
import fs from 'node:fs';
import path from 'node:path';
import { runFfmpeg } from '../../src/ffmpeg.js';

const SEC = 5;
const during = (a, b) => `enable='between(t,${a},${b})'`;
const box = (color, when) => `drawbox=x=0:y=0:w=iw:h=ih:color=${color}:t=fill:${when}`;
const mute = (a, b) => `volume=0:${during(a, b)}`;
const HOLD = 'loop=loop=-1:size=1:start=0,setpts=N/24/TB';
const JUMP = ['LUMA_JUMP'];

export const CASES = [
  // Useless takes.
  { name: 'black', want: 'BLACK_FRAME', hard: true, vf: box('black', during(0, SEC)) },
  { name: 'mostly_black', want: 'BLACK_FRAME', hard: true, vf: box('black', during(1.7, SEC)), allow: ['TAIL_OR_HEAD_DEAD', 'DEAD_EDGE', ...JUMP] },
  { name: 'strobe', want: 'FLICKER_STROBE', hard: true, vf: box('white', "enable='between(t,1.5,3.5)*lt(mod(t,0.25),0.125)'"), allow: JUMP },
  { name: 'corrupt', want: 'DECODE_ERROR', hard: true, damage: 'junk' },
  { name: 'cut_short', want: 'DECODE_ERROR', hard: true, damage: 'truncate' },
  // Usable, but the fault has to be named.
  { name: 'black_gap', want: 'BLACK_GAP', vf: box('black', during(2, 3)), allow: JUMP },
  { name: 'freeze_middle', want: 'FREEZE_MID', vf: 'loop=loop=36:size=1:start=48,setpts=N/24/TB' },
  { name: 'never_moves', want: 'FROZEN_TAKE', vf: HOLD },
  { name: 'dead_tail', want: 'TAIL_OR_HEAD_DEAD', vf: 'trim=0:3.4,tpad=stop_mode=clone:stop_duration=2', af: mute(3.4, SEC) },
  { name: 'dead_head', want: 'TAIL_OR_HEAD_DEAD', vf: box('black', during(0, 0.7)), af: mute(0, 0.7), allow: JUMP },
  { name: 'sound_drops_out', want: 'SOUND_GAP', af: mute(1.4, 3.6) },
  { name: 'far_too_loud', want: 'LOUD_AUDIO', af: 'loudnorm=I=-16,volume=24dB' },
  { name: 'almost_silent', want: 'LOW_AUDIO', af: 'loudnorm=I=-16,volume=-40dB', allow: ['SOUND_GAP'] },
  { name: 'exposure_pop', want: 'LUMA_JUMP', vf: "eq=brightness=0.4:enable='gt(t,2.5)'" },
  // Good takes that look like faults.
  { name: 'clean' },
  { name: 'night_scene', vf: 'lutyuv=y=16+(val-16)*0.25' },
  { name: 'lightning', vf: box('white', during(2, 2.1)), allow: JUMP },
  { name: 'double_lightning', vf: `${box('white', during(2, 2.1))},${box('white', during(2.35, 2.45))}`, allow: ['FLICKER', ...JUMP] },
  { name: 'shot_reverse_shot', vf: "eq=brightness=-0.3:enable='lt(mod(t,1.6),0.8)'", allow: JUMP },
  { name: 'fast_montage', vf: "eq=brightness=-0.3:enable='lt(mod(t,1),0.5)'", allow: ['FLICKER', ...JUMP] },
  { name: 'police_lights', vf: "drawbox=w=iw/2:h=ih:color=blue@0.45:t=fill:enable='lt(mod(t,0.5),0.25)',drawbox=x=iw/2:w=iw/2:h=ih:color=red@0.45:t=fill:enable='gte(mod(t,0.5),0.25)'" },
  { name: 'only_the_mouth_moves', vf: `${HOLD},drawbox=x=iw*0.44:y=ih*0.42:w=iw*0.12:h=ih*0.03:color=black@0.7:t=fill:enable='lt(mod(t,0.3),0.15)'` },
  { name: 'pause_in_speech', af: mute(2, 2.9) },
  { name: 'fades', vf: `fade=in:0:d=0.4,fade=out:st=${SEC - 0.5}:d=0.5` },
  { name: 'meant_to_hold', vf: HOLD, input: { still: true } },
  { name: 'title_card', vf: `${box('black', during(0, SEC))},drawbox=x=iw*0.2:y=ih*0.45:w=iw*0.6:h=ih*0.06:color=white:t=fill`, input: { titleCard: true } }
];

const SYNTHETIC = {
  bars: 'testsrc2=size=360x640:rate=24',
  fractal: 'mandelbrot=size=360x640:rate=24:start_scale=1:end_scale=0.2:end_pts=240',
  drift: 'gradients=size=360x640:rate=24:c0=0x305070:c1=0xd0a080:c2=0x608040:n=3:speed=0.05:seed=7',
  cells: 'life=size=90x160:rate=12:mold=20:life_color=0xd8c8a8:death_color=0x503828:mold_color=0x282018:ratio=0.3:seed=5,scale=360:640,fps=24'
};
const VOICE = `aevalsrc='0.25*sin(2*PI*210*t)*(0.65+0.35*sin(2*PI*3*t))':s=48000`;
const ENCODE = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000',
  '-movflags', '+faststart', '-t', String(SEC)];
const ff = args => runFfmpeg(['-nostdin', '-y', '-v', 'error', ...args]);

// Good takes to start from: made up, or the first seconds of real ones (footage: [file]).
async function makeBases(dir, footage, names = Object.keys(SYNTHETIC)) {
  const bases = [];
  if (!footage) {
    for (const name of names) {
      const file = path.join(dir, `base-${name}.mp4`);
      await ff(['-f', 'lavfi', '-i', SYNTHETIC[name], '-f', 'lavfi', '-i', VOICE, ...ENCODE, file]);
      bases.push({ name, file });
    }
    return bases;
  }
  for (const [i, src] of footage.entries()) {
    const file = path.join(dir, `base-${i + 1}.mp4`);
    // A take without sound gets a voice, or the sound faults could not be told apart.
    await ff(['-i', src, '-map', '0:V:0', '-map', '0:a:0', '-vf', 'scale=540:-2,fps=24', ...ENCODE, file])
      .catch(() => ff(['-i', src, '-f', 'lavfi', '-i', VOICE, '-map', '0:V:0', '-map', '1:a:0', '-vf', 'scale=540:-2,fps=24', ...ENCODE, file]));
    bases.push({ name: `real${i + 1}`, file });
  }
  return bases;
}

export function damage(kind, from, to) {
  const data = fs.readFileSync(from);
  if (kind === 'truncate') return fs.writeFileSync(to, data.subarray(0, Math.floor(data.length * 0.55)));
  const at = Math.floor(data.length * 0.5);
  for (let i = at; i < at + Math.min(6000, data.length * 0.1); i++) data[i] = (i * 73 + 41) & 255;
  fs.writeFileSync(to, data);
}

export async function makeSamples(dir, { footage, bases, cases = CASES } = {}) {
  const samples = [];
  for (const base of await makeBases(dir, footage, bases)) {
    for (const c of cases) {
      const file = path.join(dir, `${base.name}-${c.name}.mp4`);
      if (c.damage) damage(c.damage, base.file, file);
      else await ff(['-i', base.file, '-vf', c.vf || 'null', '-af', c.af || 'anull', ...ENCODE, file]);
      samples.push({ id: `${base.name}-${c.name}`, base: base.name, case: c.name, path: file, want: c.want, hard: Boolean(c.hard), allow: c.allow || [], input: c.input });
    }
  }
  return samples;
}
