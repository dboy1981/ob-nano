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
    style: '暗黑校园写实电影感',
    cast: {
      '林澈': { look: '黑发深蓝校服', ref: 'assets/linche.png', voice: 'assets/linche.wav' }
    },
    scenes: {
      '医务室': { desc: '冷白荧光灯校园医务室', ref: 'assets/clinic.png' }
    },
    shots: [
      { id: 's01', duration: 4, framing: '空镜', visual: '雨夜空镜教学楼外景', scene: '医务室' },
      { id: 's02', duration: 4, framing: '中近景', camera: '慢推', characters: ['林澈'], scene: '医务室', action: '林澈扣住对方手腕', line: '这支针剂不是退烧药。' },
      { id: 's03', duration: 3, firstFrameSource: 'previous_tail', framing: '特写', characters: ['林澈'], action: '林澈抬眼冷笑', line: '你以为把病历烧掉就没有人知道昨晚天台到底发生过什么事了吗？' },
      { id: 's04', duration: 2, type: 'title', html: '<h1>EP06</h1>', visual: '剧名卡' }
    ]
  });

  assert.equal(res.ok, true);
  assert.deepEqual(res.waves, [['s01', 's02', 's04'], ['s03']]);
  assert.equal(res.compiled[0].tier, 'static_25d');
  assert.equal(res.compiled[1].tier, 'i2v');
  assert.equal(res.compiled[3].tier, 'html_motion');
  assert.match(res.compiled[1].videoPrompt, /@图1/);
  assert.match(res.compiled[1].videoPrompt, /\{这支针剂不是退烧药。\}/);
  assert.equal(res.compiled[1].voiceRef, 'assets/linche.wav');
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
