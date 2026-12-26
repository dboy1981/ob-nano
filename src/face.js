// Optional local face comparison (same pattern as Kokoro / Whisper; never auto-installed).
// A Python with opencv-python-headless plus OpenCV's YuNet (finds faces) and SFace (tells them apart)
// in ~/.ob-nano/face is enough. An own command (OB_NANO_FACE_CMD, or check.py in that folder) that prints
// {"similarity":0..1} for --ref and --probe still works, for one frame per take.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cachedJson, fileFingerprint } from './cache.js';
import { killOnCancel } from './cancel.js';
import { runFfmpeg } from './ffmpeg.js';
import { FACE_SAMPLES, faceSimilarity } from './identity-core.js';
import { withTempDir } from './security.js';

// Prints one entry per picture: 128 numbers for its only clear, roughly frontal face, or null.
// Files are read by Python itself because OpenCV cannot open non-ASCII paths on Windows.
const SCRIPT = String.raw`import json, sys
import cv2
import numpy as np

req = json.load(open(sys.argv[1], encoding='utf-8'))
raw = lambda p: np.fromfile(p, dtype=np.uint8)
none = np.zeros(0, dtype=np.uint8)
cv2.setNumThreads(2)
finder = cv2.FaceDetectorYN.create('onnx', raw(req['detector']), none, (320, 320), 0.6)
reader = cv2.FaceRecognizerSF.create('onnx', raw(req['recognizer']), none)
unit = lambda v: v / max(1e-9, float(np.linalg.norm(v)))

def face(path):
    img = cv2.imdecode(raw(path), cv2.IMREAD_COLOR)
    if img is None:
        return None
    k = min(1.0, 640 / max(img.shape[:2]))
    small = cv2.resize(img, None, fx=k, fy=k, interpolation=cv2.INTER_AREA) if k < 1 else img
    finder.setInputSize((small.shape[1], small.shape[0]))
    found = finder.detect(small)[1]
    if found is None:
        return None
    found = sorted(found, key=lambda f: -f[2] * f[3])
    f = found[0]
    if req.get('boxes') and len(found) > 1:
        return None
    if len(found) > 1 and found[1][2] * found[1][3] > 0.35 * f[2] * f[3]:
        return None  # two people: no telling which one is meant
    if req.get('boxes'):
        h, w = small.shape[:2]
        return [float(f[0]/w), float(f[1]/h), float(f[2]/w), float(f[3]/h)] if f[14] >= 0.8 else None
    left, right = sorted((float(f[4]), float(f[6])))
    nose = (float(f[8]) - left) / max(1.0, right - left)
    if f[14] < 0.8 or f[2] < 36 or not 0.15 < nose < 0.85 or (right - left) / f[2] < 0.28:
        return None  # covered, tiny or seen from the side
    box = f.copy()
    box[:14] /= k
    crop = reader.alignCrop(img, box)
    v = unit(reader.feature(crop).flatten().copy()) + unit(reader.feature(cv2.flip(crop, 1)).flatten().copy())
    return [round(float(x), 5) for x in unit(v)]

print(json.dumps({'faces': [face(p) for p in req['images']]}))
`;

const isFile = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };

export function findFaceBridge({ env = process.env, platform = process.platform, homeDir = os.homedir() } = {}) {
  const rawCmd = String(env.OB_NANO_FACE_CMD || '').trim();
  if (rawCmd && isFile(path.resolve(rawCmd))) return { kind: 'cmd', bin: path.resolve(rawCmd), args: [] };
  const root = path.join(homeDir, '.ob-nano', 'face');
  const named = String(env.OB_NANO_FACE_PYTHON || '').trim();
  const python = named
    ? path.resolve(named)
    : (platform === 'win32' ? path.join(root, 'Scripts', 'python.exe') : path.join(root, 'bin', 'python3'));
  if (!isFile(python)) return null;
  const script = path.join(root, 'check.py');
  if (isFile(script)) return { kind: 'python', bin: python, args: [script] };
  let names = [];
  try { names = fs.readdirSync(root).sort().reverse(); } catch {}
  const model = start => names.find(n => n.startsWith(start) && n.endsWith('.onnx') && !n.includes('int8'));
  const [detector, recognizer] = [model('face_detection_yunet'), model('face_recognition_sface')];
  if (!detector || !recognizer) return null;
  return { kind: 'sface', bin: python, args: [], detector: path.join(root, detector), recognizer: path.join(root, recognizer) };
}

function run(bridge, args, timeoutMs) {
  return new Promise(resolve => {
    killOnCancel(execFile(bridge.bin, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null);
      try { resolve(JSON.parse(String(stdout || '').trim())); } catch { resolve(null); }
    }));
  });
}

// One entry per picture (a unit vector or null), or null when the comparison did not run.
export async function readFaces(bridge, images, { timeoutMs = 90_000, boxes = false } = {}) {
  if (bridge?.kind !== 'sface' || !images.length) return null;
  return withTempDir('faces', async dir => {
    const script = path.join(dir, 'faces.py');
    const request = path.join(dir, 'request.json');
    fs.writeFileSync(script, SCRIPT, 'utf8');
    fs.writeFileSync(request, JSON.stringify({ detector: bridge.detector, recognizer: bridge.recognizer, images, boxes }), 'utf8');
    const faces = (await run(bridge, [...bridge.args, script, request], timeoutMs))?.faces;
    return Array.isArray(faces) && faces.length === images.length ? faces : null;
  });
}

// Compare two pictures: { similarity } or null.
export async function runFaceBridge(bridge, refPath, probePath, { timeoutMs = 30_000 } = {}) {
  if (!bridge || !refPath || !probePath) return null;
  if (bridge.kind === 'sface') {
    const [a, b] = await readFaces(bridge, [refPath, probePath], { timeoutMs }) || [];
    return a && b ? { similarity: faceSimilarity(a, b) } : null;
  }
  const res = await run(bridge, [...bridge.args, '--ref', refPath, '--probe', probePath], timeoutMs);
  const sim = Number(res?.similarity);
  if (res?.similarity == null || !Number.isFinite(sim)) return null;
  return {
    similarity: Number(Math.max(0, Math.min(1, sim)).toFixed(3)),
    ...(Number.isFinite(Number(res.faces)) ? { faces: Number(res.faces) } : {})
  };
}

// The faces of one take at FACE_SAMPLES evenly spaced moments, and of its reference portrait.
export async function readTakeFaces(bridge, file, { duration, refPath = null }) {
  if (bridge?.kind !== 'sface' || !(duration >= 1)) return null;
  const key = { kind: 'faces', v: 1, file: fileFingerprint(file), ref: refPath ? fileFingerprint(refPath) : null,
    models: [bridge.detector, bridge.recognizer].map(p => path.basename(p)) };
  return cachedJson(path.dirname(file), 'analysis', key, () => withTempDir('face_frames', async dir => {
    await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-threads', '2', '-i', file, '-an', '-map', '0:v:0',
      '-vf', `fps=${(FACE_SAMPLES / duration).toFixed(5)},scale='min(iw,1280)':'min(ih,1280)':force_original_aspect_ratio=decrease`,
      '-frames:v', String(FACE_SAMPLES), '-q:v', '2', path.join(dir, 'f%03d.jpg')], { step: 'face_frames', timeoutMs: 60_000 });
    const frames = fs.readdirSync(dir).filter(n => /^f\d+\.jpg$/.test(n)).sort().map(n => path.join(dir, n));
    const faces = await readFaces(bridge, refPath ? [refPath, ...frames] : frames);
    if (!faces) return null;
    return { ref: refPath ? faces[0] : null, faces: refPath ? faces.slice(1) : faces, step: duration / FACE_SAMPLES };
  }), { keep: Boolean });
}

// Only the optional local YuNet installation yields geometry. A similarity
// score from an external identity bridge cannot tell us where a person is.
export async function sampleFaceBoxes(file, from, to, projectDir) {
  const bridge = findFaceBridge();
  if (bridge?.kind !== 'sface') return [];
  const count = Math.min(64, Math.max(1, Math.ceil((to - from) * 2)));
  const key = { kind: 'framing', v: 1, file: fileFingerprint(file), from, to, detector: fileFingerprint(bridge.detector) };
  return cachedJson(projectDir, 'analysis', key, () => withTempDir('focus', async dir => {
    await runFfmpeg(['-nostdin', '-v', 'error', '-ss', String(from), '-t', String(to - from), '-i', file,
      '-map', '0:V:0', '-vf', `fps=${count / (to - from)},scale='min(iw,640)':'min(ih,640)':force_original_aspect_ratio=decrease`,
      '-frames:v', String(count), '-q:v', '2', path.join(dir, 'f%03d.jpg')], { step: 'focus_samples', timeoutMs: 90_000 });
    const frames = fs.readdirSync(dir).filter(n => /^f\d+\.jpg$/.test(n)).sort().map(n => path.join(dir, n));
    const boxes = await readFaces(bridge, frames, { boxes: true });
    return boxes?.length === count ? boxes : [];
  }), { keep: boxes => boxes.length > 0 });
}
