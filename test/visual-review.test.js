import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewLayout, createVisualReader, repeatedRanges } from '../src/visual-review.js';
import { normalizeTexts } from '../src/text-layers.js';
import { normalizePathKey } from '../src/productions.js';

test('视觉复审只统计同时可见图层，识别相同锚点、堆叠、阅读负担和边界', () => {
  const review = texts => reviewLayout(normalizeTexts(texts, 10));
  const title = { text: '标题', style: 'title', start: 0, end: 2 };
  assert.deepEqual(review([title, { ...title, start: 2, end: 3 }, { text: '', style: 'title' }]), []);
  assert.deepEqual(review([title, { text: '结论', x: 0.5, start: 1, end: 3 }]),
    [{ code: 'TEXT_ANCHOR', start: 1, end: 2, layers: [1, 2], count: 2 }]);
  const badge = { text: '标签', style: 'tag', start: 1, end: 4 };
  assert.deepEqual(review([title, badge, { text: '说明', start: 1.5, end: 3 }]),
    [{ code: 'TEXT_STACK', start: 1.5, end: 2, layers: [1, 2, 3], count: 3 }]);
  assert.deepEqual(review([title, badge, { text: '说明', start: 2.1, end: 3 }]), []);
  assert.equal(review([{ text: '这句话太长来不及看', end: 1 }])[0].units, 9);
  assert.equal(review([{ text: 'a\r\nb\r\nc\r\nd', end: 4 }])[0].code, 'TEXT_LOAD');
  assert.deepEqual(review([{ text: 'Reading text', end: 2 }, { html: '<b>test</b>', start: 2 }]), []);
});

test('视觉复审区分刻意复用和同一原片的不同片段，跨平台路径比较', () => {
  const clip = { trimStart: 1, trimEnd: 3, clipDuration: 1, timelineStart: 4 };
  const ranges = platform => repeatedRanges(['Scene.mp4', 'scene.mp4', 'Scene.mp4'].map((name, i) =>
    ({ ...clip, sourceId: normalizePathKey(name, { platform }), ...(i === 2 && { trimStart: 2 }) })));
  assert.deepEqual(ranges('win32'), [{ code: 'REUSED_RANGE', clip: 2, previous: 1, start: 4, end: 5 }]);
  assert.deepEqual(ranges('linux'), []);
});

test('低变化复审允许微小局部运动，缓慢累积变化及短停顿不会误报', () => {
  const reader = createVisualReader();
  const frame = new Uint8Array(100);
  for (let i = 0; i < 48; i++) {
    frame.fill(i < 14 ? 20 : 50 + i);
    frame[1] = (i % 2) * 255;
    reader.push(frame, i / 2);
  }
  assert.deepEqual(reader.finish(24), [{ code: 'LOW_CHANGE', start: 0, end: 7 }]);
  const short = createVisualReader();
  short.push(frame, 0);
  assert.deepEqual(short.finish(5.9), []);
});
