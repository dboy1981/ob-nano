// Offline tests for src/pptx.js, ob_synth(mode="ppt"), ob-nano-ppt skill, and standard MCP/CLI parity.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { probeMedia, runFfmpeg } from '../src/ffmpeg.js';
import { callTool } from '../src/mcp-server.js';
import {
  PPT_LAYOUTS,
  PPT_THEMES,
  buildPptxBuffer,
  deckFromShots,
  inspectImageBuffer,
  packZipBuffers,
  parsePptxBuffer,
  renderDeckHtml,
  renderSlideHtml,
  unpackZipBuffers,
  writePptxFile
} from '../src/pptx.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'ob-nano.js');

async function makeTestImage(outPath, { color = '0x2563EB', size = '320x180' } = {}) {
  await runFfmpeg([
    '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:d=0.1`,
    '-frames:v', '1', outPath
  ], { step: 'test_ppt_img', timeoutMs: 20_000 });
  return outPath;
}

function makeRichDeck(imgPng, imgJpg) {
  return {
    title: 'Q4 商业汇报 & 影视提案演示',
    subtitle: '一份结构化 Deck，同时产出可编辑 PPTX、网页幻灯片与讲解视频',
    author: 'OB-Nano Team',
    date: '2026-12',
    theme: 'business',
    aspect: '16:9',
    narrate: false,
    defaultDuration: 1.0,
    slides: [
      {
        layout: 'cover',
        eyebrow: 'QUARTERLY REVIEW',
        title: 'Q4 商业汇报 & 影视提案',
        subtitle: '核心指标达成 128% · 全流程自动化交付',
        meta: '产品与制片联合团队 · 2026-12',
        image: imgPng,
        notes: '欢迎来到第四季度复盘汇报。'
      },
      {
        layout: 'section',
        number: '01',
        title: '核心业务增长指标',
        subtitle: '收入、留存与效率全面超额完成'
      },
      {
        layout: 'metrics',
        eyebrow: 'KEY METRICS',
        title: '四项核心 KPI 全部超标',
        metrics: [
          { label: '季度收入', value: '¥1,280万', delta: '同比 +42%' },
          { label: '次月留存', value: '68.5%', delta: '+6.2 pt' },
          { label: '制作周期', value: '-55%', delta: '从 10 天降至 4.5 天' },
          { label: 'NPS 评分', value: '74', note: '行业前 10%' }
        ],
        bullets: [
          { title: '主要拉动', text: '自动化剪辑与模板化提案显著提升交付吞吐' }
        ],
        notes: '本季度四项核心指标全部达成目标。'
      },
      {
        layout: 'bars',
        eyebrow: 'CHANNEL MIX',
        title: '各渠道转化贡献对比',
        bars: [
          { label: '企业直客', value: 86, max: 100, display: '86%' },
          { label: '生态合作', value: 64, max: 100, display: '64%' },
          { label: '自助转化', value: 49, max: 100, display: '49%' }
        ],
        bullets: ['企业直客仍是主力增长引擎']
      },
      {
        layout: 'two_col',
        eyebrow: 'COMPARISON',
        title: '改造前后流程对比',
        left: {
          title: '改造前（手工拼装）',
          bullets: ['PPT 与视频分头维护', '修改文案需全量重做']
        },
        right: {
          title: '改造后（同源输出）',
          bullets: ['一份 JSON 同时出 PPTX + HTML + MP4', '演讲备注自动驱动配音与字幕'],
          image: imgJpg
        }
      },
      {
        layout: 'table',
        eyebrow: 'DELIVERABLES',
        title: '下一阶段交付排期表',
        table: {
          headers: ['阶段', '交付物', '负责人', '状态'],
          rows: [
            ['M1', '通用商业 PPT 引擎', 'Core', '已完成'],
            ['M2', '影视分镜自动提案', 'Studio', '进行中'],
            ['M3', '多语种讲解视频', 'Audio', '规划中']
          ]
        },
        note: '数据口径截至 2026-12-24',
        notes: '这是下一阶段的交付排期表。'
      },
      {
        layout: 'cards',
        eyebrow: 'PILLARS',
        title: '四大核心能力卡片',
        cards: [
          { tag: 'PPTX', title: '原生可编辑', text: 'PowerPoint / Keynote / WPS 直接编辑', image: imgPng },
          { tag: 'HTML', title: '单文件预览', text: '键盘翻页、备注与打印 PDF' },
          { tag: 'MP4', title: '配音讲解视频', text: '自动串联 TTS 与转场' },
          { tag: 'NLE', title: '时间线精修', text: '输出 timeline.json 进 ob_render' }
        ]
      },
      {
        layout: 'image',
        eyebrow: 'VISUAL PROOF',
        title: '关键画面与对比展示',
        images: [
          { src: imgPng, caption: '图 1：方案架构示意图' },
          { src: imgJpg, caption: '图 2：成片关键帧效果' }
        ]
      },
      {
        layout: 'timeline',
        eyebrow: 'ROADMAP',
        title: '2027 年度路线图',
        steps: [
          { time: 'Q1', title: '模板库扩展', desc: '补齐行业汇报与路演范式' },
          { time: 'Q2', title: '多语种配音', desc: '一键中英双语讲解视频' },
          { time: 'Q3', title: '双向同步', desc: 'PPTX 修改反写时间线' },
          { time: 'Q4', title: '规模化交付', desc: '全平台统一工作流' }
        ]
      },
      {
        layout: 'bullets',
        eyebrow: 'TAKEAWAY',
        title: '总结与行动建议',
        bullets: [
          { title: '立即试点', text: '从下周周报与项目立项 PPT 开始切换' },
          { title: '沉淀模板', text: '将团队视觉规范写入 ob_wiki 复用' }
        ],
        callout: { title: '关键提醒', text: '所有生成过程 100% 本地离线，零外部 API 依赖。' }
      },
      {
        layout: 'bento',
        eyebrow: 'OVERVIEW',
        title: '四大业务支柱同步突破',
        bento: {
          hero: { tag: 'TOP WIN', value: '¥1,280万', title: '季度收入创历史新高', text: '企业直客与生态合作双轮驱动', image: imgPng },
          items: [
            { tag: 'RETENTION', value: '68.5%', title: '次月留存 +6.2pt' },
            { tag: 'SPEED', value: '-55%', title: '交付周期腰斩' },
            { tag: 'NPS', value: '74', title: '进入行业前 10%' }
          ]
        }
      },
      {
        layout: 'hero_stat',
        eyebrow: 'EFFICIENCY',
        title: '单项目制作耗时从 10 天降至 4.5 天',
        stat: { value: '-55%', label: '端到端周期', delta: '提速 2.2×', context: '核心环节全部实现结构化复用' },
        bullets: [
          { title: '同源产出', text: 'PPTX、网页与讲解视频一份 JSON 直出' },
          { title: '自动质检', text: '返工率较上季度下降 60%' }
        ]
      },
      {
        layout: 'closing',
        title: '感谢聆听 · Q&A',
        subtitle: 'OpenBacklot Nano — One Deck, Every Format',
        meta: 'github.com/dboy1981/ob-nano'
      }
    ]
  };
}

test('纯模块 src/pptx.js：ZIP 往返、全 11 种版式/主题/画幅、图片裁剪、演讲备注与 PPTX 解析往返', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-pptx-unit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  // 1. Pure ZIP pack/unpack with UTF-8 entry names
  const zipBuf = packZipBuffers([
    { name: 'hello.txt', data: 'world' },
    { name: '中文/数据.json', data: JSON.stringify({ ok: true }) }
  ]);
  const unpacked = unpackZipBuffers(zipBuf);
  assert.equal(unpacked.get('hello.txt').toString('utf8'), 'world');
  assert.deepEqual(JSON.parse(unpacked.get('中文/数据.json').toString('utf8')), { ok: true });

  // 2. Build rich 11-slide PPTX with real PNG + JPEG images
  const imgPng = await makeTestImage(path.join(dir, 'hero 封面.png'), { color: '0x2563EB', size: '320x180' });
  const imgJpg = await makeTestImage(path.join(dir, 'frame.jpg'), { color: '0xF59E0B', size: '240x320' });
  const pngMeta = inspectImageBuffer(fs.readFileSync(imgPng));
  const jpgMeta = inspectImageBuffer(fs.readFileSync(imgJpg));
  assert.equal(pngMeta.ext, 'png');
  assert.equal(pngMeta.width, 320);
  assert.equal(jpgMeta.ext, 'jpeg');
  assert.equal(jpgMeta.width, 240);

  const deck = makeRichDeck(imgPng, imgJpg);
  assert.equal(deck.slides.length, PPT_LAYOUTS.length);
  const built = buildPptxBuffer(deck, { baseDir: dir });
  assert.equal(built.slideCount, 13);
  assert.equal(built.warnings.length, 0);

  // Verify required OOXML parts inside the ZIP
  const parts = unpackZipBuffers(built.buffer);
  for (const required of [
    '[Content_Types].xml',
    '_rels/.rels',
    'ppt/presentation.xml',
    'ppt/_rels/presentation.xml.rels',
    'ppt/slideMasters/slideMaster1.xml',
    'ppt/slideLayouts/slideLayout1.xml',
    'ppt/notesMasters/notesMaster1.xml',
    'ppt/theme/theme1.xml',
    'docProps/core.xml',
    'docProps/app.xml',
    'ppt/slides/slide1.xml',
    'ppt/slides/slide13.xml',
    'ppt/notesSlides/notesSlide1.xml'
  ]) {
    assert.ok(parts.has(required), `PPTX 缺少关键 OOXML 部件: ${required}`);
  }
  const slide1Xml = parts.get('ppt/slides/slide1.xml').toString('utf8');
  assert.match(slide1Xml, /<a:srcRect\b/, 'cover 模式图片应写入原生 OOXML 裁剪避免拉伸');
  const slide3Xml = parts.get('ppt/slides/slide3.xml').toString('utf8');
  assert.match(slide3Xml, /<a:outerShdw\b/, '卡片应包含柔和 OOXML 投影');
  const slide6Xml = parts.get('ppt/slides/slide6.xml').toString('utf8');
  assert.match(slide6Xml, /<a:tbl>/, 'table 版式应生成原生 OOXML 表格');
  assert.match(slide6Xml, /通用商业 PPT 引擎/);

  // 3. Round-trip parsePptxBuffer
  const parsed = parsePptxBuffer(built.buffer);
  assert.equal(parsed.aspect, '16:9');
  assert.equal(parsed.slides.length, 13);
  assert.equal(parsed.title, 'Q4 商业汇报 & 影视提案演示');
  assert.equal(parsed.slides[0].notes, '欢迎来到第四季度复盘汇报。');
  assert.equal(parsed.slides[5].layout, 'table');
  assert.deepEqual(parsed.slides[5].table.headers, ['阶段', '交付物', '负责人', '状态']);
  assert.equal(parsed.slides[5].table.rows.length, 3);
  assert.equal(parsed.slides[5].notes, '这是下一阶段的交付排期表。');

  // 4. All themes (including non-corporate scrapbook / pop_zine), custom theme, and 4:3 / 9:16 aspects + writePptxFile
  for (const themeName of Object.keys(PPT_THEMES)) {
    const r = buildPptxBuffer({ title: themeName, theme: themeName, slides: [{ title: themeName, bullets: ['a'] }] });
    assert.equal(r.theme, themeName);
  }
  for (const [alias, expected] of [['scrapbook', 'diary'], ['matcha', 'matcha_diary'], ['neo_brutal', 'pop_zine']]) {
    const craftDeck = {
      title: '2026 工作手账',
      eyebrow: '2026 / WORK DIARY',
      footer: '从邀约到结算 / 2026 年度述职',
      theme: alias,
      slides: [
        { layout: 'cover', title: '年度手账封面', subtitle: '轻盈手账风', meta: '2026.12' },
        {
          layout: 'two_col',
          title: '面向 2027：先提高确定性',
          subtitle: '两项提议',
          columns: [
            { tag: '流程提效', title: '收敛卡点', bullets: ['统一流转表', '压缩返工周期'] },
            { tag: '经验复用', title: '沉淀清单', bullets: ['优先复盘音乐节', '沉淀报价边界'] }
          ]
        },
        { layout: 'closing', quote: '慢一点没关系', meta: '2027' }
      ]
    };
    const builtCraft = buildPptxBuffer(craftDeck);
    assert.equal(builtCraft.theme, expected);
    const craftParts = unpackZipBuffers(builtCraft.buffer);
    const s2Xml = craftParts.get('ppt/slides/slide2.xml').toString('utf8');
    assert.match(s2Xml, /<a:xfrm\s+rot="-?\d+"/, `${expected} 应输出原生旋转胶带/贴纸`);
    assert.match(s2Xml, /name="CardShadow"/, `${expected} 应包含实色偏移阴影卡片`);
    assert.match(s2Xml, /name="WashiTape"/, `${expected} 应包含胶带装饰`);
    assert.match(s2Xml, /name="StickerPill"/, `${expected} 应包含贴纸标签`);
    const parsedCraft = parsePptxBuffer(builtCraft.buffer);
    assert.equal(parsedCraft.slides[1].title, '面向 2027：先提高确定性', '解析应忽略装饰性胶带/贴纸并保留真实标题');
    const craftHtml = renderDeckHtml(craftDeck);
    assert.match(craftHtml, expected === 'pop_zine' ? /is-zine/ : /is-scrapbook/);
    assert.match(craftHtml, /class="diary-list"/);
    assert.match(craftHtml, /class="washi-tape/);
  }
  const custom = writePptxFile(path.join(dir, '竖屏 4x3.pptx'), {
    title: 'Portrait & Custom',
    aspect: '9:16',
    theme: { base: 'cinema', accent: '#10B981' },
    slides: [
      { layout: 'cover', title: '竖屏提案' },
      { layout: 'timeline', title: '拍摄排期', steps: [{ time: 'D1', title: '定妆' }, { time: 'D2', title: '开拍' }] }
    ]
  });
  assert.equal(custom.aspect, '9:16');
  assert.equal(parsePptxBuffer(fs.readFileSync(custom.out)).aspect, '9:16');
  const ratio43 = buildPptxBuffer({ title: '4:3', aspect: '4:3', slides: [{ title: 'Classic' }] });
  assert.equal(parsePptxBuffer(ratio43.buffer).aspect, '4:3');

  // 5. HTML renderer + XSS escaping
  const htmlDeck = renderDeckHtml({
    title: '<script>alert(1)</script>汇报',
    slides: [{ title: '<b>标题</b>', bullets: ['内容 & 说明'], notes: '备注 "test"' }]
  }, { baseDir: dir, embedImages: true });
  assert.doesNotMatch(htmlDeck, /<script>alert\(1\)<\/script>/);
  assert.match(htmlDeck, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(htmlDeck, /@media print/);
  const singleHtml = renderSlideHtml(deck, 0, { baseDir: dir });
  assert.match(singleHtml, /Q4 商业汇报/);

  // 6. deckFromShots (storyboard + cast -> cinema pitch deck)
  const shotsDeck = deckFromShots(
    {
      title: '霓虹雨夜 · EP01',
      shots: [
        { id: 's01', duration: 3, scene: '雨夜天台', action: '女主回头望向霓虹灯海', speaker: '林雾', line: '今晚不会再退让。', image: imgPng },
        { id: 's02', duration: 2.5, scene: '走廊特写', action: '推镜至手中钥匙', line: '时间不多了。' }
      ]
    },
    { characters: { 林雾: { role: '女主', desc: '短发黑风衣', ttsVoice: 'zf_xiaobei', ref: imgJpg } } }
  );
  assert.equal(shotsDeck.theme, 'cinema');
  assert.ok(shotsDeck.slides.length >= 3, '应生成封面 + 角色卡 + 分镜概览');
  const perShotDeck = deckFromShots([{ id: 's01', duration: 2, action: '特写', line: '开始' }], null, { perShot: true });
  assert.equal(perShotDeck.slides[1].layout, 'bullets');
});

test('ob_synth(mode="ppt")：多端产出（.pptx / .html / .mp4 / timeline.json + ob_render）与 shotsPath / 已有 .pptx 导入', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob ppt 合成 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  const imgPng = await makeTestImage(path.join(dir, '配图 01.png'), { color: '0x0EA5E9', size: '320x180' });
  const deckPath = path.join(dir, '季度汇报.json');
  fs.writeFileSync(deckPath, JSON.stringify({
    title: '2026 Q4 工作汇报',
    theme: 'business',
    aspect: '16:9',
    narrate: false,
    defaultDuration: 0.8,
    slides: [
      { layout: 'cover', title: '2026 Q4 工作汇报', subtitle: '业务与效率双提升', image: '配图 01.png', notes: '开场白' },
      { layout: 'metrics', title: '关键数据', metrics: [{ label: '收入', value: '+38%' }, { label: '毛利', value: '62%' }], notes: '核心数据说明' }
    ]
  }, null, 2), 'utf8');

  // 1. deckPath -> .pptx
  const pptxOut = path.join(dir, '汇报 终版.pptx');
  const rPptx = await callTool('ob_synth', { mode: 'ppt', deckPath, out: pptxOut });
  assert.equal(rPptx.mode, 'ppt');
  assert.equal(rPptx.format, 'pptx');
  assert.equal(rPptx.slideCount, 2);
  assert.ok(fs.existsSync(pptxOut));
  assert.equal(parsePptxBuffer(fs.readFileSync(pptxOut)).slides.length, 2);

  // 2. deckPath -> .html & contact sheet .jpg
  const htmlOut = path.join(dir, '汇报.html');
  const rHtml = await callTool('ob_synth', { mode: 'ppt', deckPath, out: htmlOut });
  assert.equal(rHtml.format, 'html');
  const htmlText = fs.readFileSync(htmlOut, 'utf8');
  assert.match(htmlText, /data:image\/png;base64,/);

  const sheetOut = path.join(dir, '汇报联系表.jpg');
  const rSheet = await callTool('ob_synth', { mode: 'ppt', deckPath, out: sheetOut });
  assert.equal(rSheet.format, 'contact_sheet');
  assert.equal(rSheet.slideCount, 2);
  assert.ok(fs.existsSync(sheetOut) && fs.statSync(sheetOut).size > 1000);

  // 3. deckPath -> .mp4 (fast silent test with narrate:false)
  const mp4Out = path.join(dir, '汇报视频.mp4');
  const rMp4 = await callTool('ob_synth', { mode: 'ppt', deckPath, out: mp4Out, resolution: '720p', fps: 12 });
  assert.equal(rMp4.format, 'mp4');
  assert.equal(rMp4.slideCount, 2);
  assert.ok(rMp4.duration >= 1.4, `mp4 时长应 >= 1.4s，实际 ${rMp4.duration}`);
  const mp4Info = await probeMedia(mp4Out);
  assert.equal(mp4Info.video.width, 1280);
  assert.equal(mp4Info.video.height, 720);
  assert.ok(mp4Info.audio, 'PPT 视频应带有效音轨');

  // 4. deckPath -> timeline.json -> ob_render(dryRun + finish)
  const tlOut = path.join(dir, 'deck.timeline.json');
  const rTl = await callTool('ob_synth', { mode: 'ppt', deckPath, out: tlOut, resolution: '720p', fps: 12 });
  assert.equal(rTl.format, 'timeline');
  assert.equal(rTl.slideCount, 2);
  const dry = await callTool('ob_render', { timelinePath: tlOut, dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.clipCount, 2);
  const rendered = await callTool('ob_render', { timelinePath: tlOut, finish: true });
  assert.equal(rendered.done, true);
  assert.equal(rendered.ok, true);
  assert.ok(fs.existsSync(rendered.outputPath));

  // 5. shotsPath + castPath -> .pptx
  const shotsPath = path.join(dir, 'shots.json');
  const castPath = path.join(dir, 'cast.json');
  fs.writeFileSync(shotsPath, JSON.stringify([{ id: 's01', duration: 3, scene: '雨夜', action: '转身', speaker: '林雾', line: '走吧', image: '配图 01.png' }]));
  fs.writeFileSync(castPath, JSON.stringify({ 林雾: { look: '黑风衣', ref: '配图 01.png' } }));
  const pitchOut = path.join(dir, 'pitch.pptx');
  const rPitch = await callTool('ob_synth', { mode: 'ppt', shotsPath, castPath, out: pitchOut });
  assert.equal(rPitch.format, 'pptx');
  assert.ok(rPitch.slideCount >= 3);

  // 6. Existing .pptx -> .html (round-trip import)
  const fromPptxHtml = path.join(dir, 'from-pptx.html');
  const rFromPptx = await callTool('ob_synth', { mode: 'ppt', deckPath: pptxOut, out: fromPptxHtml });
  assert.equal(rFromPptx.format, 'html');
  assert.equal(rFromPptx.slideCount, 2);

  // 7. Source protection & OB_ROOTS sandbox guard
  await assert.rejects(
    () => callTool('ob_synth', { mode: 'ppt', deckPath: pptxOut, out: pptxOut }),
    err => err.code === 'INVALID' && /禁止覆写/.test(err.message)
  );
  const outside = path.join(os.tmpdir(), `ob-ppt-outside-${Date.now()}.png`);
  fs.copyFileSync(imgPng, outside);
  const prevRoots = process.env.OB_ROOTS;
  const sub = path.join(dir, 'sandbox');
  fs.mkdirSync(sub, { recursive: true });
  const escapeDeck = path.join(sub, 'escape.json');
  fs.writeFileSync(escapeDeck, JSON.stringify({
    title: 'Escape',
    slides: [{ layout: 'image', title: 'Bad', image: pathToFileURL(outside).href }]
  }));
  // Use a sandbox root that excludes outside (note os.tmpdir() is always allowed by resolveSafePath, so test a path outside both)
  const forbiddenPath = process.platform === 'win32' ? 'C:\\Windows\\System32\\drivers\\etc\\hosts' : '/etc/hosts';
  const escapeDeck2 = path.join(sub, 'escape2.json');
  fs.writeFileSync(escapeDeck2, JSON.stringify({
    title: 'Escape2',
    slides: [{ layout: 'image', title: 'Bad', image: forbiddenPath }]
  }));
  try {
    process.env.OB_ROOTS = sub;
    await assert.rejects(
      () => callTool('ob_synth', { mode: 'ppt', deckPath: escapeDeck2, out: path.join(sub, 'bad.pptx') }),
      err => err.code === 'FORBIDDEN'
    );
  } finally {
    if (prevRoots === undefined) delete process.env.OB_ROOTS;
    else process.env.OB_ROOTS = prevRoots;
    try { fs.rmSync(outside, { force: true }); } catch {}
  }
});

test('标准 MCP stdio 与 CLI 路径：读取 ob-nano-ppt Skill 并通过 MCP / CLI 调用 ob_synth(mode="ppt")', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-ppt-mcp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  // 1. Standard MCP stdio
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'mcp'], {
    cwd: ROOT,
    env: { ...process.env, OB_USER_WIKI_DIR: path.join(dir, 'wiki') },
    stdio: ['pipe', 'pipe', 'inherit']
  });
  const pending = new Map();
  createInterface({ input: child.stdout }).on('line', line => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  });
  t.after(() => child.kill());
  let id = 0;
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    const timer = setTimeout(() => reject(new Error(`${method} timeout`)), 30_000);
    pending.set(n, msg => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
  });

  await rpc('initialize', { protocolVersion: '2025-06-18' });
  const resList = await rpc('resources/list');
  assert.ok(resList.result.resources.some(r => r.uri === 'ob-nano://skills/ob-nano-ppt'));
  const skillDoc = await rpc('resources/read', { uri: 'ob-nano://skills/ob-nano-ppt' });
  assert.match(skillDoc.result.contents[0].text, /ob_synth\(mode="ppt"\)/);

  const mcpOut = path.join(dir, 'mcp-deck.pptx');
  const mcpRes = await rpc('tools/call', {
    name: 'ob_synth',
    arguments: {
      mode: 'ppt',
      deck: { title: 'MCP Deck', slides: [{ layout: 'cover', title: 'Hello MCP' }] },
      out: mcpOut
    }
  });
  assert.equal(mcpRes.result.isError, undefined);
  assert.equal(mcpRes.result.structuredContent.format, 'pptx');
  assert.equal(mcpRes.result.structuredContent.slideCount, 1);
  assert.ok(fs.existsSync(mcpOut));

  // 2. Universal CLI (`ob-nano call ob_synth -`)
  const cliOut = path.join(dir, 'cli-deck.html');
  const stdout = execFileSync(process.execPath, ['--no-warnings', BIN, 'call', 'ob_synth', '-'], {
    cwd: ROOT,
    input: JSON.stringify({
      mode: 'ppt',
      deck: { title: 'CLI Deck', slides: [{ layout: 'cover', title: 'Hello CLI' }] },
      out: cliOut
    }),
    encoding: 'utf8'
  });
  const cliReply = JSON.parse(stdout);
  assert.equal(cliReply.format, 'html');
  assert.equal(cliReply.slideCount, 1);
  assert.ok(fs.existsSync(cliOut));
});
