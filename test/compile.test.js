import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compileStoryboard, suggestCloseNames } from '../src/compile.js';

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

const ENDING = '林晚特写，手里只剩半张合同';
test('ob_compile: lastVisual 生成尾帧提示词，参考图只用来画首尾帧，不写时结果不变', () => {
  for (const model of ['seedance', 'kling', 'veo', 'vidu', 'hailuo', 'generic']) {
    const plain = compileDuo(model, { speaker: '顾沉' }).shot;
    assert.ok(!('lastFramePrompt' in plain) && !('frameRefs' in plain), model);

    const { shot, codes } = compileDuo(model, { speaker: '顾沉', visual: '合同在桌子中间', lastVisual: ENDING });
    assert.match(shot.firstFramePrompt, /中景.*合同在桌子中间/);
    assert.ok(!shot.firstFramePrompt.includes(ENDING), model);
    assert.ok(shot.lastFramePrompt.includes(ENDING) && !shot.lastFramePrompt.includes('合同在桌子中间'), model);
    assert.ok(!shot.lastFramePrompt.includes('中景'), '尾帧写明的景别优先');
    assert.ok(shot.videoPrompt.includes(ENDING) && shot.videoPrompt.includes('两人对峙'), shot.videoPrompt);
    // Two frames and reference pictures or voices exclude each other, so words say who is who.
    assert.deepEqual(shot.refs, []);
    assert.deepEqual(shot.frameRefs, ['lin.png', 'lin-side.png', 'gu.png', 'office.png']);
    assert.ok(!shot.videoPrompt.includes('@图') && !('voiceRef' in shot), model);
    assert.match(shot.videoPrompt, /顾沉（黑西装短发）/, model);
    assert.deepEqual(codes, [...(['hailuo', 'generic'].includes(model) ? ['LAST_FRAME_MODEL'] : []), 'LAST_FRAME_VOICE']);
  }
  const same = compileDuo('kling', { line: '', lastVisual: '两人背对背站着' });
  assert.match(same.shot.lastFramePrompt, /中景/);
  assert.deepEqual(same.codes, []);
  assert.deepEqual(compileDuo('seedance', { speaker: '顾沉', lastVisual: '  ' }), compileDuo('seedance', { speaker: '顾沉' }));
});

test('ob_compile: 空镜写了 lastVisual 就用视频模型；片名卡和指定本地合成的镜头会提醒用不到尾帧', () => {
  const res = compileStoryboard({
    targetModel: 'kling',
    shots: [
      { id: 'a', framing: '空镜', visual: '白天的大楼外景', lastVisual: '同一栋大楼的夜景' },
      { id: 'b', type: 'title', html: '<h1>EP01</h1>', lastVisual: '黑屏' },
      { id: 'c', tier: 'static_25d', visual: '桌上的照片', lastVisual: '照片烧掉一半' }
    ]
  });
  assert.deepEqual(res.compiled.map(c => c.tier), ['i2v', 'html_motion', 'static_25d']);
  assert.deepEqual(res.compiled.map(c => 'lastFramePrompt' in c), [true, false, false]);
  const unused = res.warnings.filter(w => w.code === 'LAST_FRAME_UNUSED');
  assert.equal(unused.length, 1);
  assert.match(unused[0].msg, /b、c/);
});

const WARDROBE = {
  '林晚': {
    look: '黑长直发',
    ref: 'lin.png',
    outfits: {
      '职场': { look: '白衬衫', ref: 'lin-office.png', refs: ['lin-office-side.png'] },
      '晚宴': '墨绿长裙'
    },
    story: { secret: '早知道合同是假的' }
  }
};
const compileWear = (targetModel, wear, cast = WARDROBE) => {
  const res = compileStoryboard({ targetModel, cast, shots: [{ id: 's1', characters: ['林晚'], action: '抬眼', line: '好。', ...(wear ? { wear } : {}) }] });
  return { shot: res.compiled[0], warnings: res.warnings, codes: res.warnings.map(w => w.code), ok: res.ok };
};

test('ob_compile: wear 逐镜切换服装，服装图替换基础图，story 不进提示词', () => {
  for (const model of ['seedance', 'kling', 'veo', 'vidu', 'hailuo', 'generic']) {
    const { shot, codes } = compileWear(model, { '林晚': '职场' });
    assert.deepEqual(shot.refs, ['lin-office.png', 'lin-office-side.png']);
    assert.match(shot.firstFramePrompt, /林晚（黑长直发，白衬衫）/);
    assert.match(shot.videoPrompt, /白衬衫/, model);
    assert.ok(!JSON.stringify(shot).includes('合同'), model);
    assert.deepEqual(codes, []);
  }
  // An outfit without its own picture keeps the base face picture and is described in words.
  const gala = compileWear('seedance', { '林晚': '晚宴' }).shot;
  assert.deepEqual(gala.refs, ['lin.png']);
  assert.match(gala.videoPrompt, /服装：林晚穿墨绿长裙/);
});

test('ob_compile: 不写 wear 时，outfits 与 story 不改变任何编译结果', () => {
  const { outfits, story, ...plain } = WARDROBE['林晚'];
  for (const model of ['seedance', 'kling', 'veo', 'vidu', 'hailuo', 'generic']) {
    assert.deepEqual(compileWear(model), compileWear(model, null, { '林晚': plain }));
  }
});

test('ob_compile: 服装写错时提醒并回退基础造型，不误用对象自带属性', () => {
  for (const wrong of ['泳装', 'constructor']) {
    const { shot, codes, warnings, ok } = compileWear('kling', { '林晚': wrong });
    assert.equal(ok, true);
    assert.deepEqual(codes, ['OUTFIT_UNKNOWN']);
    assert.match(warnings[0].msg, /可选：职场、晚宴/);
    assert.deepEqual(shot.refs, ['lin.png']);
  }
  assert.deepEqual(compileWear('kling', { '顾沉': '西装' }).codes, ['OUTFIT_UNKNOWN']);
  assert.deepEqual(compileWear('kling', '职场').codes, []);
});

test('ob_compile: 缺外貌与缺参考图每个角色只提醒一次，单次无台词的路人不提醒参考图', () => {
  const shots = Array.from({ length: 30 }, (_, i) => ({ id: `s${i}`, characters: ['甲'], action: '走过' }));
  const res = compileStoryboard({ cast: { '甲': {}, '路人': { look: '灰外套' } }, shots: [...shots, { id: 'x', characters: ['路人'], action: '回头' }] });
  assert.deepEqual(res.warnings.map(w => [w.id, w.code]), [['s0', 'MISSING_LOOK'], ['s0', 'MISSING_REF']]);

  const speaking = compileStoryboard({ cast: { '乙': { look: '短发' } }, shots: [{ id: 'a', characters: ['乙'], action: '转身', line: '走。' }] });
  assert.deepEqual(speaking.warnings.map(w => w.code), ['MISSING_REF']);

  // Pictures exist only on outfits: name the choices when wear was forgotten.
  const forgot = compileStoryboard({ cast: { '丙': { look: '短发', outfits: { '校服': { ref: 'c.png' } } } }, shots: [{ id: 'a', characters: ['丙'], action: '转身', line: '走。' }] });
  assert.match(forgot.warnings[0].msg, /wear 指定服装（可选：校服）/);
});

test('ob_compile: 无台词人物镜头缺 action 时合并提醒一次，有台词、空镜与非视频镜头不提醒', () => {
  const cast = { '甲': { look: '红衣', ref: 'a.png' } };
  const codes = shots => compileStoryboard({ cast, shots }).warnings.filter(w => w.code === 'MISSING_ACTION');
  const silent = Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, characters: ['甲'], visual: '甲翻越箱子后急转' }));
  const found = codes(silent);
  assert.equal(found.length, 1);
  assert.equal(found[0].id, 's0');
  assert.match(found[0].msg, /^10 个人物镜头没写 action：s0、.*s7 等。/);

  assert.deepEqual(codes([
    { id: 'a', characters: ['甲'], visual: '甲站在箱前', action: '蹬地翻越，屈膝落地' },
    { id: 'b', characters: ['甲'], visual: '甲看着窗外', line: '走。' },
    { id: 'c', visual: '雨夜窄巷' },
    { id: 'd', characters: ['甲'], visual: '甲的照片', tier: 'static_25d' }
  ]), []);
});

test('ob_compile: 拼写相近匹配覆盖常见笔误、倒置、空格大小写与别名，不误匹配无关名字', () => {
  assert.deepEqual(suggestCloseNames('林厦', ['林夏', '周野']), ['林夏']);
  assert.deepEqual(suggestCloseNames('夏林', ['林夏', '周野']), ['林夏']);
  assert.deepEqual(suggestCloseNames('林夏 ', ['林夏', '周野']), ['林夏']);
  assert.deepEqual(suggestCloseNames('lin xia', ['LinXia', 'ZhouYe']), ['LinXia']);
  assert.deepEqual(suggestCloseNames('Alcie', ['Alice', 'Bob']), ['Alice']);
  assert.deepEqual(suggestCloseNames('Detctve', ['Detective', 'Doctor']), ['Detective']);
  assert.deepEqual(suggestCloseNames('林夏', ['林夏（少年）', '周野']), ['林夏（少年）']);
  assert.deepEqual(suggestCloseNames('甲', ['乙', '丙']), []);
  assert.deepEqual(suggestCloseNames('张三', ['李四', '王五']), []);
  assert.deepEqual(suggestCloseNames('路人', ['林夏', '周野']), []);
});

test('ob_compile: 人物、说话人、服装和场景写错时给出候选提示，并忽略原型属性名', () => {
  const cast = {
    林夏: { look: '短发风衣', ref: 'lin.png', outfits: { 职场: { look: '白衬衫' }, 晚宴: { look: '长裙' } } },
    周野: { look: '深灰夹克', ref: 'zhou.png', voice: 'zhou.wav' }
  };
  const scenes = { 咖啡馆: { desc: '暖光卡座', ref: 'cafe.png' } };
  const res = compileStoryboard({
    cast,
    scenes,
    shots: [
      { id: 's1', characters: ['林厦'], scene: '咖啡管', action: '推门进来' },
      { id: 's2', characters: ['路人'], scene: '雨夜街道', action: '走过' },
      { id: 's3', characters: ['constructor'], action: '站立' },
      { id: 's4', characters: ['林夏'], speaker: '林厦', wear: { 林厦: '职场', 林夏: '职常' }, action: '转身', line: '等等。' },
      { id: 's5', characters: ['林夏'], speaker: '周爷', action: '停步', line: '回头看。' }
    ]
  });

  const find = (id, code) => res.warnings.find(w => w.id === id && w.code === code);
  assert.match(find('s1', 'MISSING_CAST_REF').msg, /是不是「林夏」？.*该镜不会带入外貌与参考图/);
  assert.match(find('s1', 'MISSING_SCENE_REF').msg, /是不是「咖啡馆」？/);
  assert.match(find('s2', 'MISSING_CAST_REF').msg, /cast 已定义：林夏、周野/);
  assert.doesNotMatch(find('s2', 'MISSING_CAST_REF').msg, /是不是/);
  assert.equal(find('s2', 'MISSING_SCENE_REF'), undefined);
  assert.ok(find('s3', 'MISSING_CAST_REF'), '原型属性名 constructor 不应命中 castDict');
  assert.match(find('s4', 'SPEAKER_NOT_IN_SHOT').msg, /是不是「林夏」？/);
  const s4Outfits = res.warnings.filter(w => w.id === 's4' && w.code === 'OUTFIT_UNKNOWN').map(w => w.msg);
  assert.ok(s4Outfits.some(m => /wear 写了「林厦」.*是不是「林夏」？/.test(m)));
  assert.ok(s4Outfits.some(m => /服装「职常」.*是不是「职场」？可选：职场、晚宴/.test(m)));
  assert.match(find('s5', 'SPEAKER_NOT_IN_SHOT').msg, /cast 中相近角色：「周野」/);

  // Empty cast never prints an empty cast list or false suggestions.
  const noCast = compileStoryboard({ shots: [{ id: 'x1', characters: ['林夏'], action: '走过' }] });
  assert.equal(noCast.warnings[0].msg, '角色「林夏」未在 cast 中定义，该镜不会带入外貌与参考图');
});

test('ob_compile: previs 白模契约输出 previsRef、防灰模提示词、recipe:previs 渲染参数与冲突告警', t => {
  for (const model of ['seedance', 'kling', 'veo', 'vidu', 'hailuo', 'generic']) {
    const plain = compileDuo(model, { speaker: '顾沉' }).shot;
    assert.ok(!('previsRef' in plain) && !('previsSynth' in plain), model);

    const { shot, codes } = compileDuo(model, {
      speaker: '顾沉',
      previs: 'previs/s1.mp4',
      previsRoles: { 林晚: '红色胶囊', 顾沉: '蓝色胶囊' }
    });
    assert.equal(shot.previsRef, 'previs/s1.mp4');
    assert.equal(shot.previsSynth, undefined);
    if (model === 'veo') {
      assert.match(shot.videoPrompt, /Previs mapping: 林晚 is 红色胶囊, 顾沉 is 蓝色胶囊/);
      assert.match(shot.videoPrompt, /do not copy the puppet gait or gray clay look/);
    } else {
      assert.match(shot.videoPrompt, /白模对应：林晚为红色胶囊、顾沉为蓝色胶囊/);
      assert.match(shot.videoPrompt, /参考视频只用于站位、路线和运镜.*不要出现灰色模型/);
    }
    const expectModelWarn = ['veo', 'hailuo', 'generic'].includes(model) ? ['PREVIS_MODEL'] : [];
    assert.deepEqual(codes, expectModelWarn, model);
  }

  // recipe:previs object yields previsRef + ready-to-call previsSynth and infers role colours from actors.
  const rec = compileStoryboard({
    targetModel: 'seedance',
    aspect: '16:9',
    shots: [
      {
        id: 's03',
        duration: 5,
        framing: '空镜',
        action: '红胶囊沿走廊冲刺，机位跟拍',
        previs: {
          src: 'recipe:previs',
          params: { actors: [{ name: '林晚', color: '#d9534f', path: [[0, 0], [0, -12]] }] }
        }
      },
      { id: 's04', duration: 4, htmlPath: 'recipe:compare', params: { left: 'a.png', right: 'b.png' } },
      { id: 's05', duration: 4, tier: 'static_25d', visual: '照片', previs: 'previs/s05.mp4' },
      { id: 's06', duration: 4, action: '对峙', visual: '起势', lastVisual: '落地', previs: 'previs/s06.mp4' }
    ]
  });
  assert.equal(rec.ok, true);
  assert.equal(rec.compiled[0].tier, 'i2v');
  assert.equal(rec.compiled[0].previsRef, 'previs/s03.mp4');
  assert.deepEqual(rec.compiled[0].previsSynth, {
    mode: 'html',
    htmlPath: 'recipe:previs',
    params: { actors: [{ name: '林晚', color: '#d9534f', path: [[0, 0], [0, -12]] }] },
    out: 'previs/s03.mp4',
    duration: 5,
    aspect: '16:9',
    resolution: '720p'
  });
  assert.match(rec.compiled[0].videoPrompt, /白模对应：林晚为#d9534f/);
  assert.equal(rec.compiled[1].tier, 'html_motion');
  assert.equal(rec.compiled[1].synth.htmlPath, 'recipe:compare');
  assert.equal(rec.compiled[2].previsRef, undefined);
  assert.ok(rec.warnings.some(w => w.code === 'PREVIS_UNUSED' && /s05/.test(w.msg)));
  assert.ok(rec.warnings.some(w => w.code === 'PREVIS_LAST_FRAME' && /s06/.test(w.msg)));

  // Disk-backed shotsPath checks missing previs file while allowing existing file and recipe:previs.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-nano-previs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'previs'));
  fs.writeFileSync(path.join(dir, 'previs', 'ok.mp4'), 'stub');
  const shotsPath = path.join(dir, 'shots.json');
  fs.writeFileSync(shotsPath, JSON.stringify([
    { id: 'p1', action: '冲刺', previs: 'previs/ok.mp4' },
    { id: 'p2', action: '转向', previs: 'previs/missing.mp4' },
    { id: 'p3', action: '环绕', previs: { src: 'recipe:previs', params: { actors: [{ name: '甲', path: [[0, 0]] }] } } }
  ]));
  const diskRes = compileStoryboard({ shotsPath, targetModel: 'seedance' });
  const miss = diskRes.warnings.find(w => w.code === 'MISSING_FILE');
  assert.ok(miss);
  assert.match(miss.msg, /previs\/missing\.mp4/);
  assert.doesNotMatch(miss.msg, /previs\/ok\.mp4|recipe:previs/);
});
