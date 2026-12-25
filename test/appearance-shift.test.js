// A person who turns into someone else inside one shot, while the background stays the same.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { findAppearanceShift, SHIFT_SIDE as S } from '../src/appearance-shift.js';
import { runFfmpeg } from '../src/ffmpeg.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ob-nano.js');
const WALL = [150, 145, 138];
const A = { hair: [40, 30, 28], skin: [214, 170, 146], top: [30, 50, 110] };
const B = { hair: [150, 100, 50], skin: [236, 196, 170], top: [170, 40, 46] };

// Hair, face and clothes as plain areas; `turn` slides hair over the face, `zoom` grows the person.
function person({ hair, skin, top }, { turn = 0, zoom = 1, light = 1 } = {}) {
  const out = Buffer.alloc(S * S * 3);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = (x - S / 2) / zoom;
      const v = (y - S / 2) / zoom;
      const c = v > 4 && Math.abs(u) < 20 ? top
        : v > -18 && v <= 4 && Math.abs(u) < 8 && u > -8 + turn ? skin
          : v > -24 && v <= 4 && Math.abs(u) < 12 ? hair : WALL;
      for (let k = 0; k < 3; k++) out[(y * S + x) * 3 + k] = Math.min(255, c[k] * light);
    }
  }
  return out;
}
const clip = frame => Array.from({ length: 40 }, (_, i) => frame(i));
const mix = (a, b, t) => Buffer.from(a.map((v, i) => v * (1 - t) + b[i] * t));

test('外观突变：换人、半秒内渐变换人要检出并给出时间；转头、推近、变暗不报', () => {
  const cut = findAppearanceShift(clip(i => person(i < 20 ? A : B)));
  assert.equal(cut.changed, true, JSON.stringify(cut));
  assert.ok(Math.abs(cut.at - 2.5) <= 0.5, `at ${cut.at}`);
  const morph = findAppearanceShift(clip(i => mix(person(A), person(B), Math.max(0, Math.min(1, (i - 18) / 4)))));
  assert.equal(morph.changed, true, JSON.stringify(morph));

  const same = {
    still: () => person(A),
    turn: i => person(A, { turn: Math.max(0, Math.min(12, i - 14)) }),
    zoom: i => person(A, { zoom: 1 + i / 100 }),
    dim: i => person(A, { light: 1 - i / 100 }),
    lights: i => person(A, { light: i < 20 ? 0.6 : 1 }),
    black: i => person(A, { light: i >= 14 && i < 24 ? 0 : 1 }),
    fade: i => person(A, { light: Math.min(1, i / 10, (39 - i) / 10) }),
    flash: i => person(A, { light: i >= 18 && i < 21 ? 6 : 1 })
  };
  for (const [name, frame] of Object.entries(same)) {
    const r = findAppearanceShift(clip(frame));
    assert.equal(r.changed, false, `${name} ${JSON.stringify(r)}`);
  }
  assert.equal(findAppearanceShift(clip(() => person(A)).slice(0, 5)), null, 'too short to tell');
  const behindBlack = findAppearanceShift(clip(i => (i >= 16 && i < 24 ? person(A, { light: 0 }) : person(i < 20 ? A : B))));
  assert.equal(behindBlack.changed, true, '黑场前后换了人');
  assert.ok(Math.abs(behindBlack.at - 2.5) <= 0.6, `at ${behindBlack.at}`);
});

test('标准 MCP CLI：ob_inspect 检出镜内换人（背景不变），无人物的镜头不做此检查', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ob nano 换人 #% o'k "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const takes = path.join(dir, 'takes');
  fs.mkdirSync(takes);
  const hex = c => `0x${c.map(v => v.toString(16).padStart(2, '0')).join('')}`;
  const draw = ({ hair, skin, top }, when) => [[72, 70, 216, 290, hair], [108, 130, 144, 200, skin], [20, 350, 320, 290, top]]
    .map(([x, y, w, h, c]) => `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=${hex(c)}:t=fill:enable='${when}'`).join(',');
  const make = (id, vf) => runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${hex(WALL)}:s=360x640:r=24:d=4`,
    '-vf', vf, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(takes, `${id}.mp4`)]);
  const swap = `${draw(A, 'lt(t,2)')},${draw(B, 'gte(t,2)')}`;
  await Promise.all([make('s1', draw(A, '1')), make('s2', swap), make('s3', swap)]);
  const shotsPath = path.join(dir, 'shots.json');
  fs.writeFileSync(shotsPath, JSON.stringify({ shots: [
    { id: 's1', duration: 4, characters: ['甲'], action: '站着' },
    { id: 's2', duration: 4, characters: ['甲'], action: '站着' },
    { id: 's3', duration: 4, visual: '空镜' }
  ] }));
  const args = path.join(dir, 'args.json');
  fs.writeFileSync(args, JSON.stringify({ inputs: [{ shotsPath }], transcribe: 'false' }));
  const { items } = JSON.parse(execFileSync(process.execPath, ['--no-warnings', BIN, 'call', 'ob_inspect', args], { encoding: 'utf8' }));
  const [steady, swapped, empty] = items;
  const drift = item => item.issues.find(i => i.code === 'IDENTITY_DRIFT');
  assert.equal(drift(steady), undefined, JSON.stringify(steady));
  assert.notEqual(swapped.verdict, 'ok');
  assert.ok(Math.abs(swapped.identity.shiftAt - 2) <= 0.5, JSON.stringify(swapped));
  assert.match(drift(swapped).msg, /s 处人物外观突变/);
  assert.equal(empty.identity.shiftAt, undefined);
});
