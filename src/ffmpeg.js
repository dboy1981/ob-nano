// Zero-dependency FFmpeg/ffprobe discovery, safe execFile/spawn execution, and hardware encoder fallback.
import { execFileSync, spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cancelSignal, endChild, killOnCancel, throwIfCancelled } from './cancel.js';
import { NanoError, configuredRoots } from './security.js';
import { findFaceBridge } from './face.js';
import { detectJianyingDraftRoot } from './jianying-draft.js';
import { findKokoroPython } from './kokoro.js';

export function candidateBinaryDirs({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const dirs = [];
  if (platform === 'darwin') {
    dirs.push(
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/opt/local/bin',
      path.join(home, '.local', 'bin'),
      path.join(home, 'bin'),
      path.join(home, '.ob-nano', 'bin')
    );
  } else if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    dirs.push(
      path.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
      path.join(localAppData, 'Programs', 'ffmpeg', 'bin'),
      path.join(programFiles, 'ffmpeg', 'bin'),
      path.join(home, 'scoop', 'shims'),
      'C:\\ffmpeg\\bin',
      'C:\\ProgramData\\chocolatey\\bin',
      path.join(home, '.ob-nano', 'bin')
    );
  } else {
    dirs.push(
      '/usr/local/bin',
      '/usr/bin',
      '/snap/bin',
      '/home/linuxbrew/.linuxbrew/bin',
      path.join(home, '.linuxbrew', 'bin'),
      path.join(home, '.local', 'bin'),
      path.join(home, 'bin'),
      path.join(home, '.ob-nano', 'bin')
    );
  }
  return [...new Set(dirs.filter(Boolean))];
}

function findInDirs(names, dirs, platform = process.platform) {
  for (const name of names) {
    const exe = platform === 'win32' && !/\.exe$/i.test(name) ? `${name}.exe` : name;
    for (const dir of dirs) {
      const full = path.join(dir, exe);
      try {
        if (fs.statSync(full).isFile()) return full;
      } catch {}
    }
  }
  return null;
}

export function findChrome(platform = process.platform, env = process.env, home = os.homedir()) {
  const explicit = env.OB_NANO_CHROME || env.CHROME_PATH;
  if (explicit) {
    try { if (fs.statSync(explicit).isFile()) return explicit; } catch {}
  }
  if (platform === 'darwin') {
    const candidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
      path.join(home, 'Applications/Chromium.app/Contents/MacOS/Chromium')
    ];
    for (const c of candidates) {
      try { if (fs.statSync(c).isFile()) return c; } catch {}
    }
  } else if (platform === 'win32') {
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const candidates = [
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    ];
    for (const c of candidates) {
      try { if (fs.statSync(c).isFile()) return c; } catch {}
    }
  }
  const pathDirs = (env.PATH || '').split(path.delimiter).filter(Boolean);
  return findInDirs(['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome', 'microsoft-edge', 'microsoft-edge-stable', 'msedge'], [...pathDirs, ...candidateBinaryDirs({ platform, env, home })], platform);
}

// whisper.cpp model: OB_NANO_WHISPER_MODEL, else the first ggml model in ~/.ob-nano/models/
// (so hosts that cannot pass environment variables, like desktop plugins, still find it).
const WHISPER_MODEL_PREFERENCE = ['large-v3-turbo', 'small', 'base', 'medium', 'large-v3', 'tiny'];
export function findWhisperModel({ env = process.env, home = os.homedir() } = {}) {
  if (env.OB_NANO_WHISPER_MODEL) {
    return fs.existsSync(env.OB_NANO_WHISPER_MODEL) ? env.OB_NANO_WHISPER_MODEL : null;
  }
  const dir = path.join(home, '.ob-nano', 'models');
  let names = [];
  try {
    names = fs.readdirSync(dir).filter(n => /^ggml-.+\.bin$/.test(n)).sort();
  } catch {
    return null;
  }
  const rank = n => {
    const i = WHISPER_MODEL_PREFERENCE.findIndex(p => n.startsWith(`ggml-${p}`));
    return i < 0 ? WHISPER_MODEL_PREFERENCE.length : i;
  };
  names.sort((a, b) => rank(a) - rank(b));
  return names.length ? path.join(dir, names[0]) : null;
}

let cachedTools = null;
let cachedEnvKey = '';

export function findLipSyncBridge({ env = process.env, platform = process.platform, homeDir = os.homedir() } = {}) {
  const rawCmd = String(env.OB_NANO_LIPSYNC_CMD || '').trim();
  if (rawCmd) {
    try {
      if (fs.statSync(rawCmd).isFile()) {
        if (/\.[cm]?js$/i.test(rawCmd)) return { kind: 'node', bin: process.execPath, args: [path.resolve(rawCmd)] };
        return { kind: 'cmd', bin: path.resolve(rawCmd), args: [] };
      }
    } catch {}
  }
  const root = path.join(homeDir, '.ob-nano', 'lipsync');
  const script = path.join(root, 'run.py');
  const py = String(env.OB_NANO_LIPSYNC_PYTHON || '').trim()
    || (platform === 'win32'
      ? path.join(root, 'Scripts', 'python.exe')
      : path.join(root, 'bin', 'python3'));
  try {
    if (fs.statSync(script).isFile() && fs.statSync(py).isFile()) {
      return { kind: 'python', bin: path.resolve(py), args: [path.resolve(script)] };
    }
  } catch {}
  return null;
}

export function locateTools({ refresh = false } = {}) {
  const env = process.env;
  const envKey = [
    env.OB_NANO_FFMPEG, env.OB_NANO_FFPROBE, env.OPENBACKLOT_FFMPEG, env.OPENBACKLOT_FFPROBE,
    env.OB_NANO_WHISPER, env.OB_NANO_CHROME, env.OB_NANO_EDGE_TTS, env.OB_NANO_KOKORO_PYTHON, env.PATH
  ].map(x => x || '').join('|');
  if (cachedTools && !refresh && cachedEnvKey === envKey) return cachedTools;

  const dirs = [...(env.PATH || '').split(path.delimiter).filter(Boolean), ...candidateBinaryDirs()];
  const resolveExplicit = (...keys) => {
    for (const key of keys) {
      const val = env[key];
      if (!val) continue;
      try { if (fs.statSync(val).isFile()) return val; } catch {}
    }
    return null;
  };

  cachedEnvKey = envKey;
  cachedTools = {
    ffmpeg: resolveExplicit('OB_NANO_FFMPEG', 'OPENBACKLOT_FFMPEG') || findInDirs(['ffmpeg'], dirs),
    ffprobe: resolveExplicit('OB_NANO_FFPROBE', 'OPENBACKLOT_FFPROBE') || findInDirs(['ffprobe'], dirs),
    whisper: resolveExplicit('OB_NANO_WHISPER') || findInDirs(['whisper-cli', 'whisper-cpp', 'whisper'], dirs),
    chrome: findChrome(),
    say: process.platform === 'darwin' ? (findInDirs(['say'], dirs) || (fs.existsSync('/usr/bin/say') ? '/usr/bin/say' : null)) : null,
    edgeTts: resolveExplicit('OB_NANO_EDGE_TTS') || findInDirs(['edge-tts'], dirs),
    kokoro: findKokoroPython()
  };
  return cachedTools;
}

export function runBinary(bin, args, { step = 'exec', timeoutMs = 15 * 60_000, input = null, cwd = undefined, env = undefined, onStdout = null } = {}) {
  return new Promise((resolve, reject) => {
    throwIfCancelled();
    const signal = cancelSignal();
    const child = spawn(bin, args, {
      cwd,
      ...(env ? { env } : {}),
      stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe']
    });
    killOnCancel(child);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      endChild(child);
    }, timeoutMs);
    const out = [];
    const err = [];
    let errBytes = 0;
    // onStdout: read long output as it arrives. A promise it returns holds the child back until that settles.
    child.stdout.on('data', onStdout ? chunk => {
      const wait = onStdout(chunk);
      if (!wait) return;
      child.stdout.pause();
      wait.finally(() => child.stdout.resume());
    } : chunk => out.push(chunk));
    child.stderr.on('data', chunk => {
      errBytes += chunk.length;
      err.push(chunk);
      while (errBytes > 2 * 1024 * 1024 && err.length > 1) errBytes -= err.shift().length;
    });
    // Recreate streaming sources when a hardware encoder falls back to CPU.
    let producer, inputError;
    if (typeof input === 'function') {
      producer = pipeline(input, child.stdin).catch(error => {
        inputError = error;
        if (!['EPIPE', 'ERR_STREAM_PREMATURE_CLOSE', 'ECONNRESET'].includes(error.code)) endChild(child);
      });
    } else if (input != null) {
      child.stdin.on('error', () => {}); // a child that stops early closes the pipe; its exit code says why
      child.stdin.end(input);
    }
    child.on('error', error => {
      clearTimeout(timer);
      reject(new NanoError('TOOL_FAILED', `${step} 启动失败：${error.message}`, { step }));
    });
    child.on('close', async code => {
      clearTimeout(timer);
      await producer;
      if (inputError && (code === 0 || (!signal?.aborted && !timedOut && !errBytes))) return reject(inputError);
      const stderr = Buffer.concat(err).toString('utf8');
      if (code === 0) return resolve({ stdout: Buffer.concat(out), stderr });
      if (signal?.aborted) return reject(new NanoError('CANCELLED', '调用已取消', { step }));
      if (timedOut) {
        return reject(new NanoError('TOOL_FAILED', `${step} 超过 ${Math.round(timeoutMs / 1000)} 秒未完成，已终止`, { step, timeoutMs }));
      }
      const tail = stderr.trim().split(/\r?\n/).slice(-4).join(' ').slice(0, 600);
      const diskFull = /No space left on device|ENOSPC/i.test(stderr);
      reject(new NanoError(
        diskFull ? 'DISK_FULL' : 'TOOL_FAILED',
        diskFull ? '磁盘空间不足' : `${step} 失败（exit ${code}）：${tail || '未知错误'}`,
        { step, exitCode: code }
      ));
    });
  });
}

// Results in the order of items, with at most `limit` running at once.
export function envNumber(name, fallback, min, max) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}

// How long one call may work before it hands back what it has. Hosts drop a call after a fixed time and get nothing
// (OB_CALL_LIMIT_SEC, set by whoever starts the server); a third of that is left for the step already running.
export function callBudgetMs({ finish = false, knob = 'OB_RENDER_BUDGET_SEC' } = {}) {
  const limit = envNumber('OB_CALL_LIMIT_SEC', 0, 0, 3600);
  const own = finish ? Infinity : envNumber(knob, 80, 0, 3600);
  return Math.min(own, limit ? limit * 2 / 3 : Infinity) * 1000;
}

export async function mapConcurrent(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// concat demuxer list: names relative to the list's folder when possible (no drive letters, quotes or
// backslashes to escape on Windows), otherwise quoted absolute paths with forward slashes.
export function writeConcatList(listFile, files) {
  const dir = path.dirname(path.resolve(listFile));
  const line = file => {
    const abs = path.resolve(file);
    const rel = path.relative(dir, abs);
    const inside = rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
    const p = (inside ? rel : abs).split(path.sep).join('/');
    return `file '${p.replace(/'/g, "'\\''")}'`;
  };
  fs.writeFileSync(listFile, files.map(line).join('\n') + '\n', 'utf8');
  return listFile;
}

export function runFfmpeg(args, opts = {}) {
  const { ffmpeg } = locateTools();
  if (!ffmpeg) {
    throw new NanoError('TOOL_MISSING', '未找到 ffmpeg，请安装 FFmpeg 或设置 OB_NANO_FFMPEG 环境变量', { tool: 'ffmpeg' });
  }
  return runBinary(ffmpeg, args, { step: opts.step || 'ffmpeg', ...opts });
}

export function runFfprobe(args, opts = {}) {
  const { ffprobe } = locateTools();
  if (!ffprobe) {
    throw new NanoError('TOOL_MISSING', '未找到 ffprobe，请安装 FFmpeg 或设置 OB_NANO_FFPROBE 环境变量', { tool: 'ffprobe' });
  }
  return runBinary(ffprobe, args, { step: opts.step || 'ffprobe', ...opts });
}

let cachedHwEncoder = undefined;
let cachedFilters = null;

export async function hasFfmpegFilter(filterName, { refresh = false } = {}) {
  if (!cachedFilters || refresh) {
    const found = new Set();
    try {
      const { stdout } = await runFfmpeg(['-hide_banner', '-filters'], { step: 'filters', timeoutMs: 10_000 });
      for (const line of stdout.toString('utf8').split(/\r?\n/)) {
        const m = /^\s*[T.S.C.]+\s+([a-z0-9_]+)\s+/i.exec(line);
        if (m) found.add(m[1]);
      }
    } catch {
      throwIfCancelled();
    }
    cachedFilters = found;
  }
  return cachedFilters.has(filterName);
}

export async function detectHardwareEncoder({ refresh = false } = {}) {
  if (cachedHwEncoder !== undefined && !refresh) return cachedHwEncoder;
  const { ffmpeg } = locateTools();
  if (!ffmpeg) {
    cachedHwEncoder = 'libx264';
    return cachedHwEncoder;
  }
  try {
    const { stdout } = await runFfmpeg(['-hide_banner', '-encoders'], { step: 'encoders', timeoutMs: 10_000 });
    const text = stdout.toString('utf8');
    const candidates = process.platform === 'darwin'
      ? ['h264_videotoolbox']
      : ['h264_nvenc', 'h264_qsv', 'h264_vaapi'];
    for (const enc of candidates) {
      if (!text.includes(enc)) continue;
      // Probe actual encode capability (virtualized CI runners may list videotoolbox without GPU support).
      try {
        await runFfmpeg([
          '-hide_banner', '-v', 'error',
          '-f', 'lavfi', '-i', 'color=c=black:s=128x128:r=24:d=0.1',
          '-c:v', enc, '-pix_fmt', 'yuv420p', '-f', 'null', '-'
        ], { step: `probe_${enc}`, timeoutMs: 10_000 });
        cachedHwEncoder = enc;
        return cachedHwEncoder;
      } catch {}
    }
  } catch {}
  throwIfCancelled();
  cachedHwEncoder = 'libx264';
  return cachedHwEncoder;
}

// HD players assume BT.709, while FFmpeg converts RGB with BT.601 unless told otherwise.
// Use the filter as the last step before encoding, together with the tags.
export const BT709_TAGS = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];
export const bt709Filter = (pixFmt = 'yuv420p') =>
  `scale=out_color_matrix=bt709:out_range=tv,format=${pixFmt},setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709`;

// ob_synth notes in the file which mode made it: a card that holds still on purpose is not a frozen take.
// Kept by ob_fix, dropped by joins, so finished films never carry it.
export const synthTag = mode => ['-metadata', `comment=ob-nano:${mode}`];

export function videoCodecArgs(encoder, { crf = 19, preset = 'medium', bitrate = '6M' } = {}) {
  if (encoder === 'h264_videotoolbox') {
    return ['-c:v', 'h264_videotoolbox', '-b:v', bitrate, '-allow_sw', '1', '-pix_fmt', 'yuv420p'];
  }
  if (encoder === 'h264_nvenc') {
    return ['-c:v', 'h264_nvenc', '-cq', String(crf), '-preset', 'p4', '-pix_fmt', 'yuv420p'];
  }
  return ['-c:v', 'libx264', '-crf', String(crf), '-preset', preset, '-pix_fmt', 'yuv420p'];
}

export async function runFfmpegWithCodecFallback(buildArgs, { hwAccel = 'auto', crf = 19, preset = 'medium', bitrate = '6M', ...opts } = {}) {
  const encoder = hwAccel === 'none' || hwAccel === 'cpu'
    ? 'libx264'
    : (hwAccel === 'auto' ? await detectHardwareEncoder() : hwAccel);
  try {
    const result = await runFfmpeg(buildArgs(videoCodecArgs(encoder, { crf, preset, bitrate }), encoder), opts);
    return { ...result, encoder };
  } catch (err) {
    if (encoder !== 'libx264') {
      const result = await runFfmpeg(buildArgs(videoCodecArgs('libx264', { crf, preset, bitrate }), 'libx264'), opts);
      return { ...result, encoder: 'libx264', fallbackFrom: encoder };
    }
    throw err;
  }
}

const toNum = v => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const parseRate = r => {
  if (!r) return null;
  const parts = String(r).split('/').map(Number);
  if (parts.length === 2 && parts[1]) return Math.round((parts[0] / parts[1]) * 1000) / 1000;
  return Number.isFinite(parts[0]) && parts[0] > 0 ? parts[0] : null;
};

export async function probeMedia(file) {
  const { stdout } = await runFfprobe([
    '-v', 'error', '-print_format', 'json',
    '-show_format', '-show_streams', file
  ], { step: 'ffprobe', timeoutMs: 30_000 });
  const raw = JSON.parse(stdout.toString('utf8'));
  const streams = Array.isArray(raw.streams) ? raw.streams : [];
  const v = streams.find(s => s.codec_type === 'video' && s.disposition?.attached_pic !== 1) || null;
  const a = streams.find(s => s.codec_type === 'audio') || null;
  const fmtDur = toNum(raw.format?.duration);
  const vDur = toNum(v?.duration) ?? fmtDur;
  const aDur = toNum(a?.duration) ?? fmtDur;
  const isImage = Boolean(v && !a && (
    ['png', 'mjpeg', 'webp', 'bmp', 'gif', 'tiff'].includes(v.codec_name) ||
    /image2|png_pipe|jpeg_pipe|webp_pipe/.test(String(raw.format?.format_name || ''))
  ));
  // Phones store portrait footage sideways plus a rotation. FFmpeg turns it upright, so report that size.
  const rotation = Number(v?.side_data_list?.find(d => d.rotation != null)?.rotation ?? v?.tags?.rotate ?? 0);
  const sideways = Math.abs(Math.abs(rotation) % 180 - 90) < 1;
  const comment = Object.entries(raw.format?.tags || {}).find(([k]) => k.toLowerCase() === 'comment')?.[1];
  return {
    kind: isImage ? 'image' : (v ? 'video' : (a ? 'audio' : 'unknown')),
    format: raw.format?.format_name || null,
    duration: fmtDur ?? vDur ?? aDur ?? 0,
    sizeBytes: toNum(raw.format?.size) ?? (fs.existsSync(file) ? fs.statSync(file).size : 0),
    synth: /^ob-nano:(\w+)$/.exec(comment || '')?.[1] ?? null,
    video: v ? {
      codec: v.codec_name,
      width: toNum(sideways ? v.height : v.width),
      height: toNum(sideways ? v.width : v.height),
      fps: parseRate(v.avg_frame_rate) || parseRate(v.r_frame_rate) || null,
      duration: vDur,
      start: toNum(v.start_time) ?? 0,
      pixFmt: v.pix_fmt || null,
      colorSpace: v.color_space && v.color_space !== 'unknown' ? v.color_space : null
    } : null,
    audio: a ? {
      codec: a.codec_name,
      sampleRate: toNum(a.sample_rate),
      channels: toNum(a.channels),
      duration: aDur
    } : null
  };
}

const LINUX_CJK_FONTS = [
  'Noto Sans CJK SC',
  'Source Han Sans SC',
  'WenQuanYi Micro Hei',
  'WenQuanYi Zen Hei',
  'PingFang SC',
  'Microsoft YaHei',
  'Droid Sans Fallback'
];

let cachedSubtitleFont = null;

function probeLinuxCjkFonts() {
  try {
    const out = execFileSync('fc-list', [':lang=zh', 'family'], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return out
      .split(/\r?\n/)
      .flatMap(line => line.split(','))
      .map(name => name.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function detectSubtitleFont({
  platform = process.platform,
  env = process.env,
  listLinuxFonts = null,
  refresh = false
} = {}) {
  const override = String(env?.OB_SUBTITLE_FONT || '').trim();
  if (override) return override;
  const useCache = platform === process.platform && env === process.env && !listLinuxFonts;
  if (useCache && !refresh && cachedSubtitleFont) return cachedSubtitleFont;

  let chosen;
  if (platform === 'darwin') {
    chosen = 'PingFang SC';
  } else if (platform === 'win32') {
    chosen = 'Microsoft YaHei';
  } else {
    const installed = (listLinuxFonts ? listLinuxFonts() : probeLinuxCjkFonts())
      .map(name => String(name || '').trim())
      .filter(Boolean);
    const byLower = new Map();
    for (const font of installed) {
      const key = font.toLowerCase();
      if (!byLower.has(key)) byLower.set(key, font);
    }
    chosen = LINUX_CJK_FONTS.map(font => byLower.get(font.toLowerCase())).find(Boolean)
      || installed[0]
      || 'Noto Sans CJK SC';
  }
  if (useCache) cachedSubtitleFont = chosen;
  return chosen;
}

export async function inspectEnv({ wikiDir, systemWikiDir = null, userPreferences = null } = {}) {
  const tools = locateTools({ refresh: true });
  const ready = Boolean(tools.ffmpeg && tools.ffprobe);
  const hwEncoder = ready ? await detectHardwareEncoder({ refresh: true }) : null;
  const tts = [];
  if (tools.kokoro) tts.push('kokoro');
  if (tools.say) tts.push('macos-say');
  if (tools.edgeTts) tts.push('edge-tts');
  const userWikiDir = wikiDir || process.env.OB_USER_WIKI_DIR || process.env.OB_WIKI_DIR || path.join(os.homedir(), '.ob-nano', 'wiki');
  const jianyingDraftRoot = detectJianyingDraftRoot(process.platform, process.env, os.homedir(), { existsSync: fs.existsSync });
  return {
    ready,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    ffmpeg: tools.ffmpeg,
    ffprobe: tools.ffprobe,
    hwEncoder,
    wikiDir: userWikiDir,
    userWikiDir,
    ...(systemWikiDir ? { systemWikiDir } : {}),
    userPreferences: Array.isArray(userPreferences) ? userPreferences : [],
    roots: configuredRoots(),
    optional: {
      whisper: Boolean(tools.whisper),
      whisperModel: findWhisperModel() ? path.basename(findWhisperModel()) : null,
      ...(tools.whisper && /^ggml-(tiny|base)/i.test(path.basename(findWhisperModel() || '')) && {
        whisperNote: '当前模型听中文错字较多，口播建议换 ggml-large-v3-turbo-q5_0.bin（547 MB），下载方式见 ob-nano-setup 第 7 节'
      }),
      chrome: Boolean(tools.chrome),
      tts,
      faceCheck: Boolean(findFaceBridge()),
      lipSync: Boolean(findLipSyncBridge()),
      vmaf: ready ? await hasFfmpegFilter('libvmaf') : false,
      subtitleFont: detectSubtitleFont({ refresh: true }),
      jianyingDraftRoot
    },
    missingHint: ready ? null : '请安装 FFmpeg 与 ffprobe（macOS: brew install ffmpeg；Linux: apt install ffmpeg；Windows: winget install Gyan.FFmpeg）'
  };
}
