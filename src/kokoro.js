// Optional Kokoro (open-weight 82M TTS) engine. Never bundled or installed by OB-Nano: the user
// points OB_NANO_KOKORO_PYTHON at a Python that has `kokoro` (+ `misaki[zh]` for Chinese), or
// creates a venv at ~/.ob-nano/kokoro. A tiny bridge script is written to the job's temp dir.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NanoError } from './security.js';
import { runBinary } from './ffmpeg.js';

export const KOKORO_VOICE = /^[abefhijpz][fm]_[a-z0-9]+$/;
export const DEFAULT_KOKORO_REPO = 'hexgrad/Kokoro-82M';
const MODEL_WEIGHTS = {
  'hexgrad/Kokoro-82M': 'kokoro-v1_0.pth',
  'hexgrad/Kokoro-82M-v1.1-zh': 'kokoro-v1_1-zh.pth'
};
const PREFERRED_ZH_VOICES = ['zf_xiaobei', 'zf_xiaoxiao', 'zf_xiaoni', 'zf_xiaoyi', 'zm_yunxi', 'zm_yunjian', 'zm_yunyang'];
const PREFERRED_EN_VOICES = ['af_heart', 'af_bella', 'af_nicole', 'am_adam', 'am_michael'];
const CJK = /[\u3400-\u9fff]/;
const PROXY_ENV_KEYS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];
const DEFAULT_PROBE_SEC = 5;

function isFileSafe(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

function isDirSafe(dir) {
  try { return fs.statSync(dir).isDirectory(); } catch { return false; }
}

// HuggingFace Hub cache lookup, matching huggingface_hub's cross-platform precedence.
export function resolveHfHubCache({ env = process.env, home = os.homedir() } = {}) {
  const explicit = String(env?.HF_HUB_CACHE || env?.HUGGINGFACE_HUB_CACHE || '').trim();
  if (explicit) return explicit;
  const hfHome = String(env?.HF_HOME || '').trim();
  if (hfHome) return path.join(hfHome, 'hub');
  const xdg = String(env?.XDG_CACHE_HOME || '').trim();
  if (xdg) return path.join(xdg, 'huggingface', 'hub');
  return path.join(home, '.cache', 'huggingface', 'hub');
}

// Inspect locally cached Kokoro weights and voice packs without touching the network.
export function inspectKokoroCache({ env = process.env, home = os.homedir(), repo } = {}) {
  const repoId = String(repo || env?.OB_NANO_KOKORO_REPO || DEFAULT_KOKORO_REPO).trim() || DEFAULT_KOKORO_REPO;
  const hubCache = resolveHfHubCache({ env, home });
  const modelDir = path.join(hubCache, `models--${repoId.replace(/\//g, '--')}`);
  const snapshotsDir = path.join(modelDir, 'snapshots');
  const revCandidates = [];
  const refMain = path.join(modelDir, 'refs', 'main');
  if (isFileSafe(refMain)) {
    try {
      const rev = fs.readFileSync(refMain, 'utf8').trim();
      if (rev) revCandidates.push(path.join(snapshotsDir, rev));
    } catch {}
  }
  if (isDirSafe(snapshotsDir)) {
    try {
      for (const entry of fs.readdirSync(snapshotsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const full = path.join(snapshotsDir, entry.name);
        if (!revCandidates.includes(full)) revCandidates.push(full);
      }
    } catch {}
  }

  let hasConfig = false;
  let hasWeights = false;
  const voices = new Set();
  const expectedWeight = Object.hasOwn(MODEL_WEIGHTS, repoId) ? MODEL_WEIGHTS[repoId] : null;
  for (const snap of revCandidates) {
    if (!isDirSafe(snap)) continue;
    if (isFileSafe(path.join(snap, 'config.json'))) hasConfig = true;
    if (expectedWeight) {
      if (isFileSafe(path.join(snap, expectedWeight))) hasWeights = true;
    } else {
      try {
        if (fs.readdirSync(snap).some(name => /\.pth$/i.test(name) && isFileSafe(path.join(snap, name)))) hasWeights = true;
      } catch {}
    }
    const voicesDir = path.join(snap, 'voices');
    if (isDirSafe(voicesDir)) {
      try {
        for (const name of fs.readdirSync(voicesDir)) {
          if (/\.pt$/i.test(name) && isFileSafe(path.join(voicesDir, name))) {
            voices.add(name.replace(/\.pt$/i, ''));
          }
        }
      } catch {}
    }
  }
  return {
    repo: repoId,
    cacheDir: modelDir,
    ready: hasConfig && hasWeights,
    hasConfig,
    hasWeights,
    voices: [...voices].sort()
  };
}

// Python of the user's Kokoro install; the venv layout differs on Windows.
export function findKokoroPython({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const explicit = env.OB_NANO_KOKORO_PYTHON;
  if (explicit) {
    return isFileSafe(explicit) ? explicit : null;
  }
  const venv = path.join(home, '.ob-nano', 'kokoro');
  const candidates = platform === 'win32'
    ? [path.join(venv, 'Scripts', 'python.exe')]
    : [path.join(venv, 'bin', 'python3'), path.join(venv, 'bin', 'python')];
  return candidates.find(isFileSafe) || null;
}

export function defaultKokoroVoice(text, { env = process.env, home = os.homedir(), repo } = {}) {
  const isZh = CJK.test(String(text || ''));
  if (!env?.OB_NANO_KOKORO_BRIDGE) {
    const lang = isZh ? 'z' : 'a';
    const preferred = isZh ? PREFERRED_ZH_VOICES : PREFERRED_EN_VOICES;
    const cached = inspectKokoroCache({ env, home, repo }).voices.filter(v => v.startsWith(lang));
    if (cached.length) {
      const match = preferred.find(v => cached.includes(v));
      if (match) return match;
      return cached[0];
    }
  }
  return isZh ? 'zf_xiaobei' : 'af_heart';
}

const BRIDGE = String.raw`import json, os, sys, urllib.request, wave

req = json.load(open(sys.argv[1], encoding='utf-8'))
if req.get('needsDownload'):
    endpoint = (os.environ.get('HF_ENDPOINT') or 'https://huggingface.co').rstrip('/')
    probe_url = f"{endpoint}/api/models/{req.get('repo') or 'hexgrad/Kokoro-82M'}"
    probe_sec = float(req.get('probeSec') or 5)
    try:
        r = urllib.request.Request(probe_url, method='HEAD')
        with urllib.request.urlopen(r, timeout=probe_sec):
            pass
    except Exception as exc:
        sys.stderr.write(f"OB_KOKORO_OFFLINE: {exc}\n")
        sys.exit(2)

import numpy as np
from kokoro import KPipeline

voice = req['voice']
pipe = KPipeline(lang_code=voice[0], repo_id=req.get('repo') or 'hexgrad/Kokoro-82M')
sr = 24000
gap = np.zeros(int(sr * req.get('pause', 0.3)), dtype=np.float32)
parts, segments, t = [], [], 0
for i, line in enumerate(req['lines']):
    chunks = []
    for r in pipe(line, voice=voice, speed=req.get('speed', 1.0)):
        a = r.audio if hasattr(r, 'audio') else r[2]
        if a is None:
            continue
        a = a.detach().cpu().numpy() if hasattr(a, 'detach') else np.asarray(a)
        chunks.append(a.astype(np.float32).reshape(-1))
    audio = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)
    if i:
        parts.append(gap)
        t += len(gap)
    segments.append([t / sr, (t + len(audio)) / sr])
    parts.append(audio)
    t += len(audio)
pcm = np.clip(np.concatenate(parts) if parts else np.zeros(1, dtype=np.float32), -1, 1)
with wave.open(req['out'], 'wb') as w:
    w.setnchannels(1)
    w.setsampwidth(2)
    w.setframerate(sr)
    w.writeframes((pcm * 32767).astype('<i2').tobytes())
print(json.dumps({'segments': segments, 'sampleRate': sr}))
`;

function missingCacheReason(cache, voice) {
  if (!cache.ready) return `Kokoro 模型尚未下载到本机缓存（${cache.repo}）`;
  const list = cache.voices.length ? `，本机已有音色：${cache.voices.join('、')}` : '';
  return `Kokoro 音色「${voice}」尚未下载到本机缓存${list}`;
}

function hasProxyEnv(env) {
  return PROXY_ENV_KEYS.some(k => Boolean(String(env?.[k] || '').trim()));
}

async function defaultProbeEndpoint(url, timeoutMs) {
  const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(timeoutMs) });
  if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
}

// Synthesise all lines into one WAV in `dir`; returns { file, segments: [[start, end], ...] }.
export async function kokoroSpeak({
  python,
  lines,
  voice,
  pause = 0.3,
  speed = 1,
  dir,
  env = process.env,
  home = os.homedir(),
  probeEndpoint = null
}) {
  const customBridge = Boolean(env.OB_NANO_KOKORO_BRIDGE);
  const bridge = env.OB_NANO_KOKORO_BRIDGE || path.join(dir, 'kokoro_bridge.py');
  const repo = String(env.OB_NANO_KOKORO_REPO || DEFAULT_KOKORO_REPO).trim() || DEFAULT_KOKORO_REPO;
  const endpoint = String(env.HF_ENDPOINT || 'https://huggingface.co').trim().replace(/\/+$/, '') || 'https://huggingface.co';
  const probeSecRaw = Number(env.OB_NANO_KOKORO_PROBE_SEC);
  const probeSec = Number.isFinite(probeSecRaw) && probeSecRaw > 0 ? Math.min(30, probeSecRaw) : DEFAULT_PROBE_SEC;

  let needsDownload = false;
  let cache = null;
  if (!customBridge) {
    cache = inspectKokoroCache({ env, home, repo });
    const voiceCached = String(voice).endsWith('.pt') ? isFileSafe(voice) : cache.voices.includes(voice);
    needsDownload = !(cache.ready && voiceCached);
    if (needsDownload) {
      const reason = missingCacheReason(cache, voice);
      const fix = `请设置 HF_ENDPOINT 镜像下载（或改用本机已有音色 / 其他 TTS 引擎）`;
      if (String(env.HF_HUB_OFFLINE || '').trim() === '1') {
        throw new NanoError('TOOL_FAILED', `${reason}，且当前处于离线模式（HF_HUB_OFFLINE=1）；${fix}`, {
          step: 'kokoro_tts', repo, voice, cachedVoices: cache.voices
        });
      }
      if (probeEndpoint || !hasProxyEnv(env)) {
        const probeUrl = `${endpoint}/api/models/${repo}`;
        try {
          await (probeEndpoint || defaultProbeEndpoint)(probeUrl, Math.round(probeSec * 1000));
        } catch (err) {
          throw new NanoError('TOOL_FAILED', `${reason}，且 ${probeSec} 秒内无法连接 ${endpoint}；${fix}`, {
            step: 'kokoro_tts', repo, voice, endpoint, cachedVoices: cache.voices, detail: String(err?.message || err).slice(-240)
          });
        }
      }
    }
    fs.writeFileSync(bridge, BRIDGE, 'utf8');
  }

  const file = path.join(dir, 'kokoro.wav');
  const reqFile = path.join(dir, 'kokoro_request.json');
  const rate = Number.isFinite(Number(speed)) && Number(speed) >= 0.5 && Number(speed) <= 2 ? Number(speed) : 1;
  fs.writeFileSync(reqFile, JSON.stringify({
    lines, voice, pause, speed: rate, out: file, repo: env.OB_NANO_KOKORO_REPO || null,
    needsDownload, probeSec
  }), 'utf8');

  const childEnv = {
    ...env,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    HF_HUB_DISABLE_TELEMETRY: env.HF_HUB_DISABLE_TELEMETRY || '1',
    ...(!customBridge && !needsDownload && env.HF_HUB_OFFLINE !== '0' ? { HF_HUB_OFFLINE: '1' } : {}),
    ...(needsDownload ? {
      HF_HUB_ETAG_TIMEOUT: env.HF_HUB_ETAG_TIMEOUT || String(probeSec),
      HF_HUB_DOWNLOAD_TIMEOUT: env.HF_HUB_DOWNLOAD_TIMEOUT || '30'
    } : {})
  };

  let stdout;
  try {
    ({ stdout } = await runBinary(python, [bridge, reqFile], {
      step: 'kokoro_tts', timeoutMs: 10 * 60_000, cwd: dir, env: childEnv
    }));
  } catch (err) {
    const rawMsg = String(err.message || err);
    if (cache && /OB_KOKORO_OFFLINE:/.test(rawMsg)) {
      const reason = missingCacheReason(cache, voice);
      throw new NanoError('TOOL_FAILED', `${reason}，且 ${probeSec} 秒内无法连接 ${endpoint}；请设置 HF_ENDPOINT 镜像下载（或改用本机已有音色 / 其他 TTS 引擎）`, {
        step: 'kokoro_tts', repo, voice, endpoint, cachedVoices: cache.voices, detail: rawMsg.slice(-300)
      });
    }
    const hint = /No module named|ModuleNotFoundError/.test(rawMsg)
      ? '：该 Python 未安装 kokoro / misaki[zh]（见 ob-nano-setup 的 Kokoro 一节）'
      : /huggingface|HTTPSConnection|SSL|resolve|LocalEntryNotFoundError/i.test(rawMsg)
        ? '：首次运行需下载模型，网络受限时设置 HF_ENDPOINT 镜像'
        : '';
    throw new NanoError('TOOL_FAILED', `Kokoro TTS 失败${hint}`, { step: 'kokoro_tts', detail: rawMsg.slice(-400) });
  }
  const last = String(stdout).split(/\r?\n/).filter(l => l.trim().startsWith('{')).at(-1);
  let parsed;
  try { parsed = JSON.parse(last); } catch { parsed = null; }
  if (!parsed || !Array.isArray(parsed.segments) || !fs.existsSync(file)) {
    throw new NanoError('TOOL_FAILED', 'Kokoro 桥接脚本没有返回音频', { step: 'kokoro_tts' });
  }
  return { file, segments: parsed.segments };
}
