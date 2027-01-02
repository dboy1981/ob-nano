// Build the ultra-thin Cindy plugin package (.cindy) directly from OB-Nano's canonical MCP tools.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS } from '../src/mcp-server.js';
import { validateCindyPlugin } from './cindy-manifest-check.mjs';
import { publicSkills } from './skill-files.mjs';
import { publicSystemWiki } from './system-wiki-files.mjs';
import { writeZip } from './zip-writer.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_DIR = path.join(REPO_ROOT, 'plugins/cindy');
const RUNTIME_DIR = path.join(PLUGIN_DIR, 'node/ob-nano');

function bumpVersion(current, kind) {
  const [maj, min, pat] = current.split('-')[0].split('.').map(Number);
  if (kind === 'major') return `${maj + 1}.0.0`;
  if (kind === 'minor') return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

function parseArgs(argv) {
  const flag = name => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
  };
  return {
    bump: flag('--bump'),
    noBump: argv.includes('--no-bump'),
    notes: flag('--notes')
  };
}

function copyFileRel(srcRoot, dstRoot, rel) {
  const from = path.join(srcRoot, rel);
  const to = path.join(dstRoot, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function copyDirJs(srcRoot, dstRoot, dirRel) {
  const base = path.join(srcRoot, dirRel);
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || /^(docs?|node_modules)$/i.test(entry.name)) continue;
    const rel = path.join(dirRel, entry.name);
    if (entry.isDirectory()) copyDirJs(srcRoot, dstRoot, rel);
    else if (entry.isFile() && /\.(js|mjs|cjs)$/.test(entry.name)) copyFileRel(srcRoot, dstRoot, rel);
  }
}

const opts = parseArgs(process.argv.slice(2));
const pkgPath = path.join(REPO_ROOT, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const version = opts.bump && !opts.noBump ? bumpVersion(pkg.version, opts.bump) : pkg.version;
if (version !== pkg.version) {
  pkg.version = version;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
}

const repoSlug = process.env.OB_NANO_GITHUB_RELEASE || 'dboy1981/ob-nano';

// 1) Sync runtime files cleanly into plugins/cindy/node/ob-nano
fs.rmSync(RUNTIME_DIR, { recursive: true, force: true });
fs.mkdirSync(RUNTIME_DIR, { recursive: true });
copyFileRel(REPO_ROOT, RUNTIME_DIR, 'package.json');
copyFileRel(REPO_ROOT, RUNTIME_DIR, 'LICENSE');
copyDirJs(REPO_ROOT, RUNTIME_DIR, 'bin');
copyDirJs(REPO_ROOT, RUNTIME_DIR, 'src');
const { files: skillFiles } = publicSkills(REPO_ROOT);
for (const sf of skillFiles) copyFileRel(REPO_ROOT, RUNTIME_DIR, sf);
const { files: systemWikiFiles } = publicSystemWiki(REPO_ROOT);
for (const wf of systemWikiFiles) copyFileRel(REPO_ROOT, RUNTIME_DIR, wf);

// 2) Generate ghost.json + en / zh-CN locales directly from canonical TOOLS
const ghost = {
  schemaVersion: 3,
  minCindyVersion: '0.1.157',
  id: 'ob-nano',
  name: 'OpenBacklot Nano',
  description: 'Stateless, zero-database, zero-dependency MCP video engine & lightweight grep/LLM wiki memory.',
  whenToUse: 'Use when the user says OB-Nano, obnano, ob nano, OB Nano, OpenBacklot Nano, 轻量片场 or Nano 片场 (this plugin, not the full OpenBacklot/开放片场), or wants 口播画面设计, MP3 editing, batch QC, contact sheets, tail frames, grid slicing, FFmpeg repair, 2.5D motion, timeline render or local wiki.',
  icon: 'assets/icon.png',
  readme: { en: 'README.md', 'zh-CN': 'README.zh-CN.md' },
  locales: { en: 'locales/en.json', 'zh-CN': 'locales/zh-CN.json' },
  version,
  releaseNotes: opts.notes || `OpenBacklot Nano v${version}: stateless 8-tool MCP video engine & local grep/LLM wiki memory.`,
  entry: 'main.js',
  command: 'ob-nano',
  settingsHtml: 'settings.html',
  tools: TOOLS.map(t => ({
    name: t.name,
    description: t.description,
    parameters: t.inputSchema
  })),
  node: {
    entry: 'node/worker.cjs',
    protocol: 'mcp-stdio',
    lifecycle: 'resident'
  },
  githubRelease: repoSlug
};

fs.mkdirSync(path.join(PLUGIN_DIR, 'locales'), { recursive: true });
fs.writeFileSync(path.join(PLUGIN_DIR, 'ghost.json'), JSON.stringify(ghost, null, 2) + '\n');

const zhDescriptions = {
  ob_env: '探测本机 FFmpeg/ffprobe、硬件编码器、wikiDir 及可选 whisper/Chrome/TTS。',
  ob_wiki: '轻型本地 grep + LLM wiki 辅助记忆（偏好、非敏感配置、自动落档与查询的拍摄记录 productions、Skill、实体），纯 Markdown，拦截凭据。',
  ob_compile: '分镜编译、排期与剪辑审核。compact 按列去重，maxBytes 限制回执。detail=summary 保存报告，handoff 另存阶段交接。只传 handoffPath 恢复，或只传 budgetPath 查询用量。用 reportPath、section 和 id 或 offset/limit 分页读任一报告。',
  ob_inspect: 'sharpness 局部锐度与参考图对比，hasPerson:false 跳过人脸。批量 L1 机器质检（解码/黑场/闪烁/整条没动/头尾坏段/响度/镜内变脸与定妆照或尾帧漂移/口型音画同步、danceBeats 舞蹈节奏与局部突变/可选转写与本机比脸）输出 ok/review/auto_trim/hard_fail 及定妆照并排联系表。compact 略过正常项，summary 只列统计和异常位置，handoff 另存交接。',
  ob_frame: 'photo 实物抠图、配准合成与像素检查。确定性提取尾帧、指定时刻/裁切帧、24kHz 音色样本、宫格切分、A/B 对照、切点微切片或整集角色比脸总检图 cast_sheet；strip 时间色带；分析镜头切换、相似镜头、多机位音频对齐与音乐节拍，music_video 生成唱跳分镜与剪辑模板。compact 压缩批量结果。',
  ob_fix: 'backdrop 给纯色背景的人物视频换背景图或背景视频，保留脚下影子。detailFilter 视频降噪锐化。纯音频裁剪、删段、拼接、变速、降噪、音量、淡入淡出和转码（MP3/WAV/FLAC/M4A/AAC）。零费用本机 FFmpeg 微创救镜（护语音 autoTrim、裁切、跨版拼镜、变速、推进、色彩拉齐、音画偏移 audioShift、配音贴合 dub/dubFit 与可选外部对口型桥接，dubRange 按镜选歌声），绝不覆写原片。',
  ob_synth: 'product 实物摄影运镜、翻面与光效，sound 定时分层音效。零视频 API 本地合成（2.5D 运镜、无头 Chrome 动效卡（times 先出静帧并查字幕遮挡，scenes 一次渲染多个场景，自带 recipe:compare/zoom/callout）、Animatic、TTS（Kokoro/edge-tts/say，支持多行逐句时间与按 shotsPath+castPath 角色音色批量配音）、程序化配乐与音效）。',
  ob_render: 'output.quality 或 crf 控制编码，sharpness 复查细节。设计口播画面先用 ob_wiki 读取 key=ob-nano://skills/ob-nano-visual-director，maxChars=16000。output.visualReview 标注视觉复审点。支持纯音频时间线拼接、配乐、定时混音与导出。声明式 timeline.json 分段可续接硬件加速渲染（maxMB 限容、maxSeconds 时长检查、focus 主体取景、转场、画幅适配、推拉运镜、曲线变速、文字层、调色/LUT、J/L-Cut、-16 LUFS+BGM 压低与淡入淡出、字幕、NLE 导出），ops 编辑时间线（含 keep_sentences 按句选片、beats 按音乐节拍卡点），dryRun 渲染前体检并给出可套用的 suggestedOps，compact 只列变化，detail=handoff 另存交接。pipeline 可传 [inspect,safe_fix,reinspect,render,verify]。仅 pending=true 续调，长调用可用 finish=true。'
};

fs.writeFileSync(path.join(PLUGIN_DIR, 'locales/en.json'), JSON.stringify({
  name: ghost.name,
  description: ghost.description,
  tools: Object.fromEntries(TOOLS.map(t => [t.name, { description: t.description }]))
}, null, 2) + '\n');

fs.writeFileSync(path.join(PLUGIN_DIR, 'locales/zh-CN.json'), JSON.stringify({
  name: 'OB-Nano 轻量片场',
  description: '无控制台、无数据库、零依赖的跨平台纯 MCP 短剧视频引擎与本地 grep + LLM wiki 辅助记忆。',
  tools: Object.fromEntries(TOOLS.map(t => [t.name, { description: zhDescriptions[t.name] || t.description }]))
}, null, 2) + '\n');

// Clean older .cindy archives before validating & packing
for (const f of fs.readdirSync(PLUGIN_DIR)) {
  if (f.endsWith('.cindy')) fs.rmSync(path.join(PLUGIN_DIR, f), { force: true });
}

const check = validateCindyPlugin(PLUGIN_DIR);
if (!check.ok) {
  throw Error('Cindy manifest check failed:\n- ' + check.errors.join('\n- '));
}

const archiveName = `ob-nano-${version}.cindy`;
const archivePath = path.join(PLUGIN_DIR, archiveName);
const packEntries = [
  'ghost.json', 'main.js', 'settings.html', 'README.md', 'README.zh-CN.md',
  'assets', 'locales', 'node'
];
writeZip(archivePath, PLUGIN_DIR, packEntries);

let fileCount = 0;
const countFiles = dir => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) countFiles(path.join(dir, e.name));
    else fileCount++;
  }
};
countFiles(RUNTIME_DIR);
console.log(`Built Cindy plugin: ${archiveName} (${fileCount} runtime files, ${check.toolCount} tools, schema ${check.toolsBytes} B)`);
