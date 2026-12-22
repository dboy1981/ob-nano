import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compileStoryboard } from '../src/compile.js';

test('ob_compile: Seedance 方言编译、DAG 并发波次、零费用分层与台词超速静检', () => {
  const res = compileStoryboard({
    targetModel: 'seedance',
    aspect: '9:16',
    style: '都市悬疑电影感',
    cast: {
      '陈默': { look: '短黑发深灰风衣', ref: 'assets/chenmo.png', voice: 'assets/chenmo.wav' }
    },
    scenes: {
      '档案室': { desc: '冷白顶灯旧档案室', ref: 'assets/archive.png' }
    },
    shots: [
      { id: 's01', duration: 4, framing: '空镜', visual: '雨夜空镜大楼外景', scene: '档案室' },
      { id: 's02', duration: 4, framing: '中近景', camera: '慢推', characters: ['陈默'], scene: '档案室', action: '陈默翻开泛黄卷宗', line: '这份记录被人改过。' },
      { id: 's03', duration: 3, firstFrameSource: 'previous_tail', framing: '特写', characters: ['陈默'], action: '陈默抬头直视镜头', line: '你以为把这份档案藏在顶楼保险柜里就没有人能查到昨晚的真相了吗？' },
      { id: 's04', duration: 2, type: 'title', html: '<h1>EP01</h1>', visual: '剧名卡' }
    ]
  });

  assert.equal(res.ok, true);
  assert.deepEqual(res.waves, [['s01', 's02', 's04'], ['s03']]);
  assert.equal(res.compiled[0].tier, 'static_25d');
  assert.equal(res.compiled[1].tier, 'i2v');
  assert.equal(res.compiled[3].tier, 'html_motion');
  assert.match(res.compiled[1].videoPrompt, /@图1/);
  assert.match(res.compiled[1].videoPrompt, /\{这份记录被人改过。\}/);
  assert.equal(res.compiled[1].voiceRef, 'assets/chenmo.wav');
  assert.ok(res.warnings.some(w => w.id === 's03' && w.code === 'DIALOGUE_PACE'));
});

test('ob_compile: Veo 英文方言、循环依赖拦截与 shotsPath 文件读入', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-compile-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const shotsFile = path.join(dir, 'shots.json');
  fs.writeFileSync(shotsFile, JSON.stringify([
    { id: 'a', duration: 4, framing: '特写', camera: '慢推', visual: '雨水滑落窗玻璃', dependsOn: 'b' },
    { id: 'b', duration: 4, framing: '中景', visual: '走廊灯光闪烁', dependsOn: 'a' }
  ]));

  const cyclic = compileStoryboard({ shotsPath: shotsFile, targetModel: 'veo', aspect: '16:9' });
  assert.equal(cyclic.ok, false);
  assert.ok(cyclic.errors.some(e => e.code === 'DEPENDENCY_CYCLE'));
  assert.match(cyclic.compiled[0].videoPrompt, /close-up, slow dolly push-in/);
});

const DUO = {
  cast: {
    characters: {
      '林晚': { look: '白衬衫长发', ref: 'lin.png', refs: ['lin-side.png'], voice: 'lin.wav' },
      '顾沉': { look: '黑西装短发', ref: 'gu.png', voice: 'gu.wav' }
    },
    scenes: { '办公室': { desc: '夜晚办公室', ref: 'office.png' } }
  }
};
const duoShot = extra => ({ id: 's1', duration: 5, framing: '中景', scene: '办公室', characters: ['林晚', '顾沉'], action: '两人对峙', line: '签了它。', ...extra });
const compileDuo = (targetModel, extra) => {
  const res = compileStoryboard({ ...DUO, targetModel, shots: [duoShot(extra)] });
  return { shot: res.compiled[0], codes: res.warnings.map(w => w.code) };
};

test('ob_compile: 多人镜头在所有方言中写明说话人，并让其他角色不说话', () => {
  const expected = {
    seedance: '顾沉口型自然清晰说出：{签了它。}，林晚不说话',
    kling: '顾沉清晰说出台词：“签了它。”，林晚不说话',
    veo: '顾沉 speaks (natural lip-sync): "签了它。". 林晚 stays silent.',
    vidu: '顾沉说：“签了它。”，林晚不说话',
    hailuo: '顾沉说：“签了它。”，林晚不说话',
    generic: '顾沉说：“签了它。”，林晚不说话'
  };
  for (const [model, text] of Object.entries(expected)) {
    const { shot, codes } = compileDuo(model, { speaker: '顾沉' });
    assert.ok(shot.videoPrompt.includes(text), `${model}: ${shot.videoPrompt}`);
    assert.equal(shot.voiceRef, 'gu.wav');
    assert.deepEqual(codes, []);
  }
});

test('ob_compile: Seedance 参考图逐张标明角色与场景，编号与 refs 顺序一致', () => {
  const { shot } = compileDuo('seedance', { speaker: '顾沉' });
  assert.deepEqual(shot.refs, ['lin.png', 'lin-side.png', 'gu.png', 'office.png']);
  assert.ok(shot.videoPrompt.startsWith('参考图：@图1、@图2 是林晚，@图3 是顾沉，@图4 是场景「办公室」。'), shot.videoPrompt);

  // One group picture shared by two characters keeps a single number.
  const shared = compileStoryboard({
    targetModel: 'seedance',
    cast: { '甲': { ref: 'both.png' }, '乙': { ref: 'both.png' } },
    shots: [{ characters: ['甲', '乙'], action: '并肩走' }]
  }).compiled[0];
  assert.deepEqual(shared.refs, ['both.png']);
  assert.match(shared.videoPrompt, /@图1 是甲和乙/);
});

test('ob_compile: 说话人缺失、不在镜头内与旁白的处理', () => {
  const ambiguous = compileDuo('seedance', {});
  assert.deepEqual(ambiguous.codes, ['SPEAKER_AMBIGUOUS']);
  assert.equal(ambiguous.shot.voiceRef, undefined);

  const absent = compileDuo('kling', { characters: ['林晚'], speaker: '顾沉' });
  assert.deepEqual(absent.codes, ['SPEAKER_NOT_IN_SHOT']);
  assert.equal(absent.shot.voiceRef, 'gu.wav');
  assert.match(absent.shot.videoPrompt, /画外音（顾沉）：“签了它。”，画面中人物不开口/);

  const narrated = compileDuo('veo', { speaker: '旁白' });
  assert.deepEqual(narrated.codes, []);
  assert.match(narrated.shot.videoPrompt, /Off-screen voiceover \(旁白\).*No on-screen character speaks\./);

  // A single character needs no speaker; silent shots never warn.
  const solo = compileDuo('vidu', { characters: ['林晚'] });
  assert.deepEqual(solo.codes, []);
  assert.equal(solo.shot.voiceRef, 'lin.wav');
  assert.match(solo.shot.videoPrompt, /林晚说：“签了它。”/);
  assert.deepEqual(compileDuo('kling', { line: '' }).codes, []);
});
