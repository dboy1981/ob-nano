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
    ['./jianying-draft', 'src/jianying-draft.js'],
    ['./identity-core', 'src/identity-core.js'],
    ['./lipsync-core', 'src/lipsync-core.js']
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
});
