// Optional Kokoro (open-weight 82M TTS) engine. Never bundled or installed by OB-Nano: the user
// points OB_NANO_KOKORO_PYTHON at a Python that has `kokoro` (+ `misaki[zh]` for Chinese), or
// creates a venv at ~/.ob-nano/kokoro. A tiny bridge script is written to the job's temp dir.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NanoError } from './security.js';
import { runBinary } from './ffmpeg.js';

export const KOKORO_VOICE = /^[abefhijpz][fm]_[a-z0-9]+$/;
const CJK = /[\u3400-\u9fff]/;

// Python of the user's Kokoro install; the venv layout differs on Windows.
export function findKokoroPython({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const explicit = env.OB_NANO_KOKORO_PYTHON;
  if (explicit) {
    try { if (fs.statSync(explicit).isFile()) return explicit; } catch {}
    return null;
  }
  const venv = path.join(home, '.ob-nano', 'kokoro');
  const candidates = platform === 'win32'
    ? [path.join(venv, 'Scripts', 'python.exe')]
    : [path.join(venv, 'bin', 'python3'), path.join(venv, 'bin', 'python')];
  return candidates.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

export function defaultKokoroVoice(text) {
  return CJK.test(text) ? 'zf_xiaobei' : 'af_heart';
}

const BRIDGE = String.raw`import json, sys, wave
import numpy as np
from kokoro import KPipeline

req = json.load(open(sys.argv[1], encoding='utf-8'))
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

// Synthesise all lines into one WAV in `dir`; returns { file, segments: [[start, end], ...] }.
export async function kokoroSpeak({ python, lines, voice, pause = 0.3, dir, env = process.env }) {
  const bridge = env.OB_NANO_KOKORO_BRIDGE || path.join(dir, 'kokoro_bridge.py');
  if (!env.OB_NANO_KOKORO_BRIDGE) fs.writeFileSync(bridge, BRIDGE, 'utf8');
  const file = path.join(dir, 'kokoro.wav');
  const reqFile = path.join(dir, 'kokoro_request.json');
  fs.writeFileSync(reqFile, JSON.stringify({ lines, voice, pause, out: file, repo: env.OB_NANO_KOKORO_REPO || null }), 'utf8');
  let stdout;
  try {
    ({ stdout } = await runBinary(python, [bridge, reqFile], {
      step: 'kokoro_tts', timeoutMs: 10 * 60_000, cwd: dir,
      env: { ...env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
    }));
  } catch (err) {
    const hint = /No module named|ModuleNotFoundError/.test(err.message)
      ? '：该 Python 未安装 kokoro / misaki[zh]（见 ob-nano-setup 的 Kokoro 一节）'
      : /huggingface|HTTPSConnection|SSL|resolve/i.test(err.message)
        ? '：首次运行需下载模型，网络受限时设置 HF_ENDPOINT 镜像'
        : '';
    throw new NanoError('TOOL_FAILED', `Kokoro TTS 失败${hint}`, { step: 'kokoro_tts', detail: String(err.message).slice(-400) });
  }
  const last = String(stdout).split(/\r?\n/).filter(l => l.trim().startsWith('{')).at(-1);
  let parsed;
  try { parsed = JSON.parse(last); } catch { parsed = null; }
  if (!parsed || !Array.isArray(parsed.segments) || !fs.existsSync(file)) {
    throw new NanoError('TOOL_FAILED', 'Kokoro 桥接脚本没有返回音频', { step: 'kokoro_tts' });
  }
  return { file, segments: parsed.segments };
}
