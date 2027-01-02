import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as identityCore from '../src/identity-core.js';
import * as lipsyncCore from '../src/lipsync-core.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('pure export modules have zero relative imports for standalone lock-version sync', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const pureExports = [
    ...['photo-core', 'backdrop-core', 'product-camera', 'sound-design', 'sharpness'].map(name => ['./' + name, 'src/' + name + '.js']),
    ['./audio-edit', 'src/audio-edit.js'],
    ['./jianying-draft', 'src/jianying-draft.js'],
    ['./nle-import', 'src/nle-import.js'],
    ['./music-video', 'src/music-video.js'],
    ['./take-seam', 'src/take-seam.js'],
    ['./identity-core', 'src/identity-core.js'],
    ['./lipsync-core', 'src/lipsync-core.js'],
    ['./appearance-shift', 'src/appearance-shift.js'],
    ['./sentence-edit', 'src/sentence-edit.js'],
    ['./script-match', 'src/script-match.js'],
    ['./han-sounds', 'src/han-sounds.js'],
    ['./subtitle-align', 'src/subtitle-align.js'],
    ['./framing', 'src/framing.js'],
    ['./delivery', 'src/delivery.js'],
    ['./stillness', 'src/stillness.js'],
    ['./black-bars', 'src/black-bars.js'],
    ['./redact', 'src/redact.js'],
    ['./motion-recipe', 'src/motion-recipe.js'],
    ['./lookdev-diff', 'src/lookdev-diff.js'],
    ['./temporal-stability', 'src/temporal-stability.js'],
    ['./rational-time', 'src/rational-time.js'],
    ['./render-plan', 'src/render-plan.js'],
    ['./timeline-anchors', 'src/timeline-anchors.js'],
    ['./timeline-merge', 'src/timeline-merge.js'],
    ['./pptx', 'src/pptx.js']
  ];
  for (const [key, relPath] of pureExports) {
    assert.equal(pkg.exports[key], `./${relPath}`, `package.json exports should expose ${key}`);
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    assert.doesNotMatch(src, /from\s+['"]\.\.?\//, `${relPath} must not import relative internal modules`);
  }
});

test('identity-core pure evaluator produces consistent drift metrics and verdicts', () => {
  const solid = (r, g, b) => {
    const buf = Buffer.alloc(64 * 64 * 3);
    for (let i = 0; i < buf.length; i += 3) {
      buf[i] = r;
      buf[i + 1] = g;
      buf[i + 2] = b;
    }
    return identityCore.computeVisualPatch(buf);
  };
  const red = solid(220, 40, 40);
  const blue = solid(30, 60, 220);

  const stable = identityCore.evaluateIdentityPatches({
    headPatch: red,
    midPatch: red,
    tailPatch: red,
    refPatch: red,
    prevTailPatch: red,
    refName: 'hero.png'
  });
  assert.equal(stable.issues.length, 0);
  assert.equal(stable.identity.intraDrift, 0);
  assert.equal(stable.identity.refDrift, 0);
  assert.equal(stable.identity.seamDrift, 0);
  assert.equal(stable.identity.ref, 'hero.png');

  const drifted = identityCore.evaluateIdentityPatches({
    headPatch: red,
    midPatch: blue,
    tailPatch: blue,
    refPatch: blue,
    prevTailPatch: blue,
    faceSim: 0.35
  });
  // A swap found by appearance-shift replaces the whole-frame message and is reported once, with its time.
  const swapped = identityCore.evaluateIdentityPatches({
    headPatch: red, midPatch: blue, tailPatch: blue, appearanceShift: { changed: true, at: 1.5, head: 0.3, body: 0.8 }
  });
  assert.deepEqual(swapped.issues.map(i => i.code), ['IDENTITY_DRIFT']);
  assert.match(swapped.issues[0].msg, /1\.5s/);
  assert.equal(swapped.identity.shiftAt, 1.5);

  const codes = drifted.issues.map(i => i.code);
  assert.ok(codes.includes('IDENTITY_DRIFT'));
  assert.ok(codes.includes('SEAM_MISMATCH'));
  assert.ok(codes.includes('FACE_MISMATCH'));
  assert.equal(identityCore.pickCharacterRefSpec({ ref: 'a.png', outfits: { battle: { ref: 'b.png' } } }, { wear: 'battle' }), 'b.png');
});

test('lipsync-core pure helpers support custom fixHint and buffer envelope decoding', () => {
  const pcm = Buffer.alloc(8000 * 4); // 1.0s @ 8kHz
  for (let i = 0; i < 8000; i++) {
    pcm.writeFloatLE(i >= 4000 ? 0.5 : 0, i * 4);
  }
  const env = lipsyncCore.computeAudioEnvelopeFromF32(pcm);
  assert.equal(env.length, 10);
  assert.equal(env[0], 0);
  assert.ok(env[9] > 0.45);

  const motion = [0, 0, 12, 14, 15, 13, 12, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const audio = [0, 0, 0, 0, 0, 0, 0.3, 0.35, 0.36, 0.33, 0.3, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const res = lipsyncCore.evaluateLipSyncEnvelopes(audio, motion, { fixHint: 'localRepair' });
  const av = res.issues.find(i => i.code === 'AV_OFFSET');
  assert.ok(av);
  assert.match(av.msg, /localRepair audioShift=/);
  assert.ok(res.lipSync.suggestedAudioShift < 0);
  // The lag is real but its size is not certain: no value is suggested, and the caller's hint is still used.
  const voice = [0, 0, 0, .29, .18, .17, .2, .16, .27, .22, .18, .05, .19, .12, .14, .14, .28, .08, .23, .1, .21, .09, .16, .08, .15, .04, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const face = [0, .5, .4, .4, .2, .5, .5, .6, .8, 1.7, .7, .6, 1.2, 1.7, .7, 2.4, 3, 1.8, 4.4, 5.7, 3.3, .9, 3, 3.1, 3.1, 5.3, 4.2, 1.9, .9, 3.3, 2, .8, 1, 1.3, .8, 1.1, .7, .6, .7, .4];
  const unsure = lipsyncCore.evaluateLipSyncEnvelopes(voice, face, { fixHint: 'localRepair' });
  assert.equal(unsure.lipSync.suggestedAudioShift, undefined);
  assert.match(unsure.issues.find(i => i.code === 'AV_OFFSET').msg, /不确定.*localRepair audioShift/);
});

test('auto framing holds the crop in its safe area, follows a move and falls back for lost faces', async () => {
  const { followFace } = await import('../src/framing.js');
  const a = [0.15, 0.2, 0.1, 0.2];
  const track = boxes => followFace(boxes, 16 / 9, 9 / 16, x => 3 * x);
  const { points } = track([a, [0.16, 0.2, 0.1, 0.2], [0.7, 0.2, 0.1, 0.2]]);
  assert.deepEqual(points.map(p => p.at), [0.5, 1.5, 2.5]);
  assert.equal(points[0].x, points[1].x);
  assert.equal(points[2].x, 0.75);
  assert.deepEqual(track([a, null, a]), { samples: 3, missed: [1.5], points: [] });
  assert.equal(track([[0, 0, 0.5, 0.3]]).points.length, 0);
});
