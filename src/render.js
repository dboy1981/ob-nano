// ob_render: Declarative timeline.json -> resumable segmented hardware-accelerated render + VAD subtitles + loudness + NLE export + post-flight verification.
import { detailOptions, scanDetail } from './detail-scan.js';
import { videoSettings, effectiveEncoding } from './video-settings.js';
import { audioEncoder } from './audio-edit.js';
import { mixAudioGraph } from './audio-mix.js';
import { soundOf } from './han-sounds.js';
import { denoiseDelay, measureVoiceSync, musicBelowVoice, noiseFloor, STEM_RATE, voiceChain } from './mix-check.js';
import { renderAudio } from './audio-only.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { editTimeline, isScriptedSilent, revisionOf } from './timeline-edit.js';
import { FIT_MODES, alignFilters, normalizeAlign, normalizeFocus, assertLook, assertTransition, fitGraph, gradeFilters, motionFilters, normalizeMotion, overlapDuration, xfadeName } from './effects.js';
import { readCachedTranscript, transcriptCues } from './transcribe.js';
import { clipTiming } from './timemap.js';
import { writeVarispeedWav } from './varispeed.js';
import { normalizeTexts, prewarmTextPngs, textBox, textHtml, textPng } from './text-layers.js';
import { cacheDir, cachedJson, contentDigest, fileFingerprint, hashKey, readJsonCache, writeJsonCache } from './cache.js';
import { throwIfCancelled } from './cancel.js';
import { BT709_TAGS, bt709Filter, callBudgetMs, detectHardwareEncoder, detectSubtitleFont, envNumber, hasFfmpegFilter, locateTools, probeMedia, runFfmpeg, videoCodecArgs, writeConcatList } from './ffmpeg.js';
import { captureHtmlBatch } from './html-motion.js';
import { buildAlertContactSheet } from './contact-sheet.js';
import { followFace } from './framing.js';
import { sampleFaceBoxes } from './face.js';
import { deliveryChecks } from './delivery.js';
import { overlayFlashes, overlayFlashText } from './overlay-flash.js';
import { analyzeFilm, measureFidelity, scanFilm } from './film-check.js';
import { takeTraits } from './inspect.js';
import { levelClips } from './loudness.js';
import { exportNle, installJianyingDraft } from './nle-export.js';
import { buildRenderPlan, parseWindowRange, planRenderWindows } from './render-plan.js';
import { resolveTimelineAnchors } from './timeline-anchors.js';
import { filterRedactionsInRange, normalizeRedactions, redactionGraph } from './redact.js';
import { activeBaseDir, NanoError, assertDistinctOutput, atomicWriteFile, commitTempOutput, need, readJsonFile, readTextFile, removeSafe, renameSafe, resolveSafePath, tempOutputSibling, withTempDir } from './security.js';
import { detectSpeechRanges, formatAss, formatSrt, parseSrt, wrapAvoidEdgePunctuation } from './subtitles.js';
import { alignLine, lineLimit, runsOn, settleWords, speechUnits, strayCues, syncCues } from './subtitle-align.js';
import { estimateSpeechSeconds } from './compile.js';
import { resolveCanvasSize } from './synth.js';
import { normalizePathKey } from './productions.js';
import { reviewLayout, repeatedRanges, reviewSafeZone, reviewSubtitleOverlap, subtitleBand } from './visual-review.js';
import { preflight } from './preflight.js';
import { clipSound, cutOffDubs, cutOffText } from './sound.js';
import { unresolvedTakeWarnings } from './take-findings.js';

export { planRenderWindows };

function htmlEscape(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function subtitlePngHtml(cueText, { width, height, fontSize, fontName, color = null, y = null, marginBottom = null, avoidEdgePunctuation, maxChars }) {
  const cleanFont = String(fontName || '').replace(/[\r\n;{}]+/g, ' ').trim();
  const cssFont = cleanFont ? `${JSON.stringify(cleanFont)},` : '';
  const safeColor = /^#[0-9a-f]{3,8}$/i.test(String(color || '').trim()) ? String(color).trim() : '#fff';
  const text = (avoidEdgePunctuation ? wrapAvoidEdgePunctuation(cueText, lineLimit(cueText, maxChars)) : cueText)
    .split(/\r?\n/)
    .map(htmlEscape)
    .join('<br>');
  const ratio = Number.isFinite(Number(y)) && y != null
    ? Math.max(0.02, Math.min(0.95, 1 - Number(y)))
    : (Number.isFinite(Number(marginBottom)) && marginBottom != null
      ? Math.max(0.02, Math.min(0.9, Number(marginBottom)))
      : 0.11);
  const marginBottomPx = Math.round(height * ratio);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;padding:0;width:${width}px;height:${height}px;background:transparent;overflow:hidden;}
      .wrap{position:absolute;left:36px;right:36px;bottom:${marginBottomPx}px;text-align:center;}
      .txt{display:inline-block;padding:8px 18px;border-radius:10px;background:rgba(0,0,0,0.42);
        color:${safeColor};font:700 ${fontSize}px/1.35 ${cssFont}"PingFang SC","Noto Sans CJK SC","Microsoft YaHei",sans-serif;
        text-shadow:0 2px 6px rgba(0,0,0,0.9);}
    </style></head><body><div class="wrap"><span class="txt">${text}</span></div></body></html>`;
}

function subtitlePngPath(html, width, height, dir) {
  return path.join(dir, `sub-${hashKey({ v: 1, html, width, height }, 16)}.png`);
}

// Render all uncached subtitle cue PNGs in one headless Chrome CDP session.
async function prewarmSubtitlePngs(cues, dir, opts) {
  if (!Array.isArray(cues) || cues.length === 0) return 0;
  const { chrome } = locateTools();
  if (!chrome) return 0;
  const { width, height } = opts;
  const pending = new Map();
  for (const c of cues) {
    const html = subtitlePngHtml(c.text, opts);
    const png = subtitlePngPath(html, width, height, dir);
    if (!fs.existsSync(png) && !pending.has(png)) pending.set(png, html);
  }
  if (pending.size === 0) return 0;
  fs.mkdirSync(dir, { recursive: true });
  const items = [...pending.entries()].map(([png, html]) => ({ png, html }));
  await captureHtmlBatch(items, {
    width,
    height,
    transparent: true,
    chromeBin: chrome,
    onCapture: (buf, i, item) => {
      const tmp = `${item.png}.${process.pid}.${i}.tmp.png`;
      try {
        fs.writeFileSync(tmp, buf);
        renameSafe(tmp, item.png);
      } finally {
        try { removeSafe(tmp); } catch {}
      }
    }
  });
  return items.length;
}

async function renderSubtitlePngsWithChrome(cues, workDir, opts, cacheSubDir = null) {
  const { chrome } = locateTools();
  if (!chrome) return null;
  const targetDir = cacheSubDir || workDir;
  await prewarmSubtitlePngs(cues, targetDir, opts);
  const overlays = [];
  for (const c of cues) {
    const html = subtitlePngHtml(c.text, opts);
    const pngPath = subtitlePngPath(html, opts.width, opts.height, targetDir);
    if (fs.existsSync(pngPath)) {
      overlays.push({ pngPath, start: c.start, end: c.end });
    }
  }
  return overlays;
}


export function loadTimeline(input) {
  if (input.timeline && typeof input.timeline === 'object') return input.timeline;
  if (input.timelinePath) {
    const safe = resolveSafePath(input.timelinePath, { mustExist: true });
    try {
      return readJsonFile(safe);
    } catch (err) {
      throw new NanoError('INVALID', `timelinePath 不是合法 JSON：${err.message}`, { path: input.timelinePath });
    }
  }
  throw new NanoError('INVALID', '必须提供 timeline 对象或 timelinePath');
}


// ---------------------------------------------------------------------------
// Resumable segmented render.
// Video is encoded in short windows cached under <projectDir>/.ob-cache/render/, keyed by
// a hash of everything that affects their pixels, so an edit only re-encodes the windows it
// touches. Each call works within a time budget and reports progress; calling again with the
// same arguments resumes. Audio is mixed in one fast audio-only pass, then muxed losslessly.
// ---------------------------------------------------------------------------

const NLE_FORMATS = ['jianying', 'fcpxml', 'otio'];
const RENDER_CACHE_VERSION = 5;
const SOUND_CACHE_VERSION = 7;
const MUSIC_TOO_CLOSE = 8;   // dB
const LIP_OFFSET_MS = 60;
const EPS = 1e-6;

// Generate or reuse a fast preview-only H.264 proxy when output.proxy is enabled (original media untouched).
async function ensurePreviewProxy(clip, targetWidth, targetHeight, projectDir) {
  if (!clip?.absSrc || clip.traits?.still) return null;
  if (clip.width <= targetWidth && clip.height <= targetHeight) return null;
  const digest = contentDigest(clip.absSrc);
  if (!digest) return null;
  const proxyDir = cacheDir(projectDir, 'proxies');
  const maxLong = Math.max(targetWidth, targetHeight);
  const proxyFile = path.join(proxyDir, `p-${hashKey([digest, maxLong], 16)}.mp4`);
  if (fs.existsSync(proxyFile)) return proxyFile;
  const tmp = path.join(proxyDir, `.tmp-${process.pid}-${hashKey([Date.now(), Math.random()], 6)}.mp4`);
  try {
    const scaleExpr = `scale='if(gte(iw,ih),min(iw,${maxLong}),-2)':'if(gte(iw,ih),-2,min(ih,${maxLong}))':flags=fast_bilinear`;
    await runFfmpeg([
      '-nostdin', '-v', 'error', '-y',
      '-i', clip.absSrc,
      '-vf', scaleExpr,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-pix_fmt', 'yuv420p',
      '-an', '-movflags', '+faststart',
      tmp
    ], { step: 'ob_render_proxy', timeoutMs: 120_000 });
    renameSafe(tmp, proxyFile);
    return proxyFile;
  } catch {
    try { removeSafe(tmp); } catch {}
    return null;
  }
}

// Pieces are counted in output frames: clip i owns frames [round(start*fps), round(end*fps)), and
// output frame j samples the source at the exact time j/fps maps to. Clips whose start falls between
// frames (after a 0.8 s transition, say) are then identical whether rendered in one window or many.
function piecesForWindow(win, clips, fps) {
  const q = t => Math.round(t * fps);
  const pieces = [];
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    const f0 = i === 0 ? 0 : q(c.timelineStart);
    const f1 = q(c.timelineStart + c.clipDuration);
    const a = Math.max(f0, win.startFrame);
    const b = Math.min(f1, win.endFrame);
    if (b <= a) continue;
    pieces.push({ clip: i, frames: b - a, starts: a === f0, localFrom: a / fps - c.timelineStart, winStart: (a - win.startFrame) / fps, end: b });
  }
  return pieces;
}

function pieceSource(p, c, fps) {
  return {
    from: Math.max(0, c.map.src(p.localFrom)),
    to: Math.min(c.trimEnd, c.map.src(p.localFrom + p.frames / fps))
  };
}

function windowTexts(texts, win) {
  return texts.filter(t => t.end > win.start + 1e-3 && t.start < win.end - 1e-3);
}

function windowCues(cues, win) {
  const out = [];
  for (const c of cues) {
    const s = Math.max(c.start, win.start);
    const e = Math.min(c.end, win.end);
    if (e - s <= 0.02) continue;
    out.push({ ...c, start: Number((s - win.start).toFixed(3)), end: Number((e - win.start).toFixed(3)) });
  }
  return out;
}

// Every piece is converted to BT.709 so all windows carry identical colour metadata:
// otherwise a window that starts on a BT.601-tagged source grades and concatenates differently.
const BT709 = `${bt709Filter()},setsar=1`;

function segmentCodecArgs(encoder, settings, { threads = 0 } = {}) {
  const codec = videoCodecArgs(encoder, settings);
  const threadArgs = encoder === 'libx264' && threads > 0 ? ['-threads', String(threads)] : [];
  return [...codec, ...threadArgs, ...BT709_TAGS];
}

// Decide how many video segments to encode concurrently.
export function planSegmentConcurrency({
  encoder = 'libx264',
  pendingCount = 1,
  budgetMs = Infinity,
  cpus = os.availableParallelism ? os.availableParallelism() : os.cpus().length,
  explicit = process.env.OB_RENDER_CONCURRENCY
} = {}) {
  const todo = Math.max(0, Math.floor(Number(pendingCount) || 0));
  if (todo <= 1) return 1;
  // Tight call budgets (e.g. OB_RENDER_BUDGET_SEC=0 or short host timeouts) render one
  // segment at a time so the call returns pending promptly.
  if (Number.isFinite(budgetMs) && budgetMs <= 5_000) return 1;
  if (explicit != null && String(explicit).trim() !== '') {
    const n = Math.floor(Number(explicit));
    if (Number.isFinite(n) && n >= 1) return Math.min(todo, 8, n);
  }
  const cores = Math.max(1, Math.floor(Number(cpus) || 1));
  if (encoder === 'libx264') {
    return Math.max(1, Math.min(todo, 4, Math.floor(cores / 2)));
  }
  // Hardware encoders share system-wide session limits (VideoToolbox ~32, consumer NVENC 2-5).
  const hwCap = encoder === 'h264_videotoolbox' ? 3 : 2;
  return Math.max(1, Math.min(todo, hwCap, cores));
}

// Bounded concurrent segment queue with budget pacing and adaptive hardware-session backoff:
// if a hardware encode fails while other segments are open, lower the active concurrency limit
// and retry once after a short pause before giving up on hardware acceleration.
export async function runAdaptiveSegmentQueue({
  indices,
  concurrency = 1,
  isHardware = false,
  budgetMs = Infinity,
  startedAt = Date.now(),
  encodeOne,
  retryDelayMs = 150,
  now = () => Date.now()
}) {
  const queue = [...indices];
  const retried = new Set();
  let activeLimit = Math.max(1, Math.floor(concurrency));
  let active = 0;
  let rendered = 0;
  let totalSegMs = 0;
  let budgetHit = false;
  let fallbackToCpu = false;
  let fatalError = null;
  let maxConcurrencyUsed = 0;

  if (queue.length === 0) {
    return { rendered: 0, budgetHit: false, fallbackToCpu: false, maxConcurrencyUsed: 0, finalLimit: activeLimit };
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let retryTimer = null;

    const finishIfIdle = () => {
      if (settled) return;
      if (active === 0 && (fatalError || fallbackToCpu || budgetHit || (queue.length === 0 && !retryTimer))) {
        settled = true;
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        if (fatalError) reject(fatalError);
        else resolve({ rendered, budgetHit, fallbackToCpu, maxConcurrencyUsed, finalLimit: activeLimit });
      }
    };

    const pump = () => {
      if (settled || fatalError || fallbackToCpu || budgetHit) {
        finishIfIdle();
        return;
      }
      while (!retryTimer && active < activeLimit && queue.length > 0) {
        if (rendered > 0) {
          const avgMs = totalSegMs / rendered;
          if ((now() - startedAt) + avgMs * 1.2 > budgetMs) {
            budgetHit = true;
            break;
          }
        }
        const idx = queue.shift();
        const concurrentAtLaunch = active + 1;
        active++;
        if (active > maxConcurrencyUsed) maxConcurrencyUsed = active;
        const t0 = now();
        Promise.resolve().then(() => encodeOne(idx, { activeLimit, concurrentAtLaunch })).then(
          () => {
            active--;
            rendered++;
            totalSegMs += Math.max(1, now() - t0);
            pump();
          },
          err => {
            active--;
            if (err?.code === 'CANCELLED') {
              fatalError ||= err;
            } else if (!isHardware) {
              fatalError ||= err;
            } else if ((concurrentAtLaunch > 1 || activeLimit > 1) && !retried.has(idx)) {
              retried.add(idx);
              activeLimit = Math.max(1, Math.min(activeLimit - 1, Math.max(1, concurrentAtLaunch - 1)));
              queue.unshift(idx);
              if (retryDelayMs > 0) {
                if (!retryTimer) {
                  retryTimer = setTimeout(() => {
                    retryTimer = null;
                    pump();
                  }, retryDelayMs);
                }
                return;
              }
            } else {
              fallbackToCpu = true;
            }
            pump();
          }
        );
      }
      finishIfIdle();
    };

    pump();
  });
}

// Size of the whole source picture once fitted into the frame.
function pictureSize(c, width, height) {
  const scale = (c.fit === 'cover' ? Math.max : Math.min)(width / c.width, height / c.height);
  return { pictureW: c.width * scale, pictureH: c.height * scale };
}

async function encodeWindow(win, ctx, encoder, outFile, { threads = 0 } = {}) {
  const { clips, width, height, fps, look, subtitle, cues, hasAssFilter } = ctx;
  const pieces = piecesForWindow(win, clips, fps);
  const winLen = win.end - win.start;
  const localCues = subtitle.burn ? windowCues(cues, win) : [];

  await withTempDir('render-seg', async workDir => {
    const inputs = [];
    const addInput = (file, extraArgs = []) => {
      inputs.push({ file, extraArgs });
      return inputs.length - 1;
    };
    const parts = [];
    const labels = [];
    // LUTs are copied next to the graph so their paths never need filtergraph escaping.
    const luts = new Map();
    const lutFile = abs => {
      if (!abs) return null;
      if (!luts.has(abs)) {
        const name = `lut${luts.size}${path.extname(abs).toLowerCase()}`;
        fs.copyFileSync(abs, path.join(workDir, name));
        luts.set(abs, name);
      }
      return luts.get(abs);
    };

    for (let k = 0; k < pieces.length; k++) {
      const p = pieces[k];
      const c = clips[p.clip];
      const { from: srcFrom, to: srcTo } = pieceSource(p, c, fps);
      const margin = 2 * Math.max(c.map.speedAt(srcFrom), c.map.speedAt(srcTo)) / fps;
      const vIn = addInput(c.proxySrc || c.absSrc);
      // Keep a frame of margin either side; timestamps are relative to the exact sample time, so
      // fps picks the source frame nearest to each output frame.
      const pieceTrimStart = Math.max(0, srcFrom - margin);
      const pieceTrimEnd = srcTo + margin;
      const segRedactions = filterRedactionsInRange(c.redactions, pieceTrimStart, pieceTrimEnd);
      if (segRedactions.length) {
        parts.push(`[${vIn}:v]trim=start=${pieceTrimStart.toFixed(4)}:end=${pieceTrimEnd.toFixed(4)}[raw${k}]`);
        parts.push(redactionGraph(segRedactions, {
          inLabel: `raw${k}`,
          outLabel: `rd${k}`,
          width: c.proxyWidth || c.width,
          height: c.proxyHeight || c.height,
          tag: `rd${k}`
        }));
        parts.push(`[rd${k}]setpts='${c.map.setpts(srcFrom)}'[pre${k}]`);
      } else {
        parts.push(`[${vIn}:v]trim=start=${pieceTrimStart.toFixed(4)}:end=${pieceTrimEnd.toFixed(4)},setpts='${c.map.setpts(srcFrom)}'[pre${k}]`);
      }
      parts.push(fitGraph(c.fit, `pre${k}`, `fit${k}`, width, height, `f${k}`, c.focus, p.localFrom));
      const vf = [
        `fps=${fps}:start_time=0`,
        ...alignFilters(c.align, { W: width, H: height, ...pictureSize(c, width, height), fps, localFrom: p.localFrom }),
        ...motionFilters(c.motion, { W: width, H: height, localFrom: p.localFrom, clipDuration: c.clipDuration }),
        ...gradeFilters(c.look, lutFile(c.look?.absLut)),
        BT709
      ];
      if (c.transitionIn?.type === 'fadeblack' && p.starts) {
        const fd = Math.min(c.clipDuration * 0.4, Math.max(0.1, Number(c.transitionIn.duration) || 0.25));
        vf.push(`fade=t=in:st=0:d=${fd.toFixed(3)}`);
      }
      vf.push('tpad=stop_mode=clone:stop_duration=1', `trim=end_frame=${p.frames}`);
      parts.push(`[fit${k}]${vf.join(',')}[p${k}]`);
      labels.push(`p${k}`);
    }

    // Stitch pieces: dissolve when a clip starts inside this window right after its predecessor.
    let cur = labels[0];
    const isXfade = k => {
      const p = pieces[k];
      const c = clips[p.clip];
      return c.dissolveDur > 0 && p.starts && pieces[k - 1]?.clip === p.clip - 1 && pieces[k - 1].end > p.end - p.frames;
    };
    if (pieces.length > 1) {
      if (!pieces.some((_, k) => k > 0 && isXfade(k))) {
        parts.push(`${labels.map(l => `[${l}]`).join('')}concat=n=${labels.length}:v=1:a=0[vstitch]`);
        cur = 'vstitch';
      } else {
        for (let k = 1; k < pieces.length; k++) {
          const next = `vx${k}`;
          if (isXfade(k)) {
            const d = (pieces[k - 1].end - (pieces[k].end - pieces[k].frames)) / fps;
            parts.push(`[${cur}][${labels[k]}]xfade=transition=${clips[pieces[k].clip].xfade || 'fade'}:duration=${d.toFixed(6)}:offset=${pieces[k].winStart.toFixed(6)}[${next}]`);
          } else {
            // concat switches to a microsecond timebase; xfade needs both inputs on the frame timebase.
            parts.push(`[${cur}][${labels[k]}]concat=n=2:v=1:a=0,settb=1/${fps}[${next}]`);
          }
          cur = next;
        }
      }
    }

    // Per-clip image overlays, re-timed to this window.
    // Film overlays follow: they run on programme time, across cuts, and keep to whole frames.
    let ovN = 0;
    const half = 0.5 / fps;
    const layers = [
      ...pieces.flatMap(p => clips[p.clip].overlays.map(ov => {
        const s = clips[p.clip].timelineStart + ov.start - win.start;
        const e = clips[p.clip].timelineStart + ov.end - win.start;
        return { ov, s, e, on: `${Math.max(0, s).toFixed(3)},${Math.min(winLen, e).toFixed(3)}` };
      })),
      ...ctx.overlays.map(ov => {
        const s = ov.start - win.start;
        const e = ov.end - win.start;
        return { ov, s, e, on: `${(s - half).toFixed(5)},${(e - half).toFixed(5)}`, skip: Math.round(-s * fps) };
      })
    ];
    for (const { ov, s, e, on, skip } of layers) {
      if (e <= half || s >= winLen - half) continue;
      const ovIn = addInput(ov.absSrc);
      const next = `vov${ovN}`;
      let ovLabel = `${ovIn}:v`;
      if (!ov.still) {
        // Play a video overlay from its own first frame at `start`; a later window picks up where the last
        // one stopped. Rounding the skip down to a frame keeps the first frame of the window covered.
        const skipFrames = Math.max(0, skip ?? Math.floor(-s * fps + 1e-3));
        parts.push(`[${ovLabel}]setpts=PTS-STARTPTS,fps=${fps}:start_time=0,trim=start_frame=${skipFrames},setpts=PTS-STARTPTS+${Math.max(0, s).toFixed(6)}/TB[ovs${ovN}]`);
        ovLabel = `ovs${ovN}`;
      }
      if (ov.displayWidth) {
        parts.push(`[${ovLabel}]scale=${ov.displayWidth}:-2,setsar=1[ovsize${ovN}]`);
        ovLabel = `ovsize${ovN}`;
      }
      ovN++;
      // A still image is a single frame: hold it until `end`. A video overlay disappears when it runs out.
      const eof = ov.still ? 'repeat' : 'pass';
      parts.push(`[${cur}][${ovLabel}]overlay=x=${ov.x}:y=${ov.y}:enable='between(t,${on})':eof_action=${eof}[${next}]`);
      cur = next;
    }

    const post = [];
    post.push(...gradeFilters(look, lutFile(look.absLut)));
    if (Number(look.grain) > 0) post.push(`noise=alls=${Math.max(1, Math.min(20, Math.round(Number(look.grain))))}:allf=t+u`);
    if (look.vignette) post.push('vignette=angle=PI/5');

    // Text layers sit above the grade (titles are not colour-graded) and below subtitles.
    const wTexts = windowTexts(ctx.texts, win);
    if (wTexts.length) {
      let tN = 0;
      for (const t of wTexts) {
        const png = await textPng(t, width, height, ctx.textDir, ctx.previewScale);
        if (!png) continue;
        if (post.length) {
          parts.push(`[${cur}]${post.join(',')}[vlook]`);
          cur = 'vlook';
          post.length = 0;
        }
        const dur = t.end - t.start;
        const s = t.start - win.start;
        const skip = Math.max(0, -s);
        const tIn = addInput(png, ['-loop', '1', '-framerate', String(fps), '-t', dur.toFixed(4)]);
        const fades = t.fade > 0
          ? `,fade=t=in:st=0:d=${t.fade.toFixed(3)}:alpha=1,fade=t=out:st=${(dur - t.fade).toFixed(3)}:d=${t.fade.toFixed(3)}:alpha=1`
          : '';
        parts.push(`[${tIn}:v]format=rgba${fades},trim=start=${skip.toFixed(4)},setpts=PTS-STARTPTS+${Math.max(0, s).toFixed(4)}/TB[tx${tN}]`);
        const rise = Math.round(Math.min(width, height) * 0.04);
        const y = t.animation === 'slide_up'
          ? `'if(lt(t,${(s + t.fade).toFixed(4)}),${rise}*(${(s + t.fade).toFixed(4)}-t)/${t.fade.toFixed(4)},0)'`
          : '0';
        const next = `vtx${tN}`;
        parts.push(`[${cur}][tx${tN}]overlay=x=0:y=${y}:eof_action=pass:enable='between(t,${Math.max(0, s).toFixed(4)},${(t.end - win.start).toFixed(4)})'[${next}]`);
        cur = next;
        tN++;
      }
    }

    if (localCues.length) {
      if (hasAssFilter) {
        fs.writeFileSync(path.join(workDir, 'sub.ass'), formatAss(localCues, subtitle.assOptions), 'utf8');
        post.push('ass=filename=sub.ass');
      } else {
        const pngs = await renderSubtitlePngsWithChrome(localCues, workDir, subtitle.pngOptions, ctx.subDir);
        if (pngs && pngs.length) {
          if (post.length) {
            parts.push(`[${cur}]${post.join(',')}[vlook]`);
            cur = 'vlook';
            post.length = 0;
          }
          pngs.forEach((s, k) => {
            const subIn = addInput(s.pngPath);
            parts.push(`[${cur}][${subIn}:v]overlay=0:0:enable='between(t,${s.start.toFixed(3)},${s.end.toFixed(3)})'[vsub${k}]`);
            cur = `vsub${k}`;
          });
        }
      }
    }
    // Guarantee exactly win.frames frames so concatenated windows never drift from the audio.
    post.push('tpad=stop_mode=clone:stop_duration=2');
    parts.push(`[${cur}]${post.join(',')}[vout]`);

    const args = ['-nostdin', '-v', 'error', '-y'];
    for (const inp of inputs) args.push(...inp.extraArgs, '-i', inp.file);
    args.push(
      '-filter_complex', parts.join(';'),
      '-map', '[vout]', '-an',
      ...segmentCodecArgs(encoder, ctx.settings, { threads }),
      '-frames:v', String(win.frames),
      outFile
    );
    await runFfmpeg(args, { step: `ob_render_segment_${win.index}`, cwd: workDir, timeoutMs: 10 * 60_000 });
  });
}

async function mixAudio(ctx, outFile) {
  // Ramped clips get their audio pre-computed (frame-locked varispeed), then mixed like any other clip.
  const rampWavs = {};
  try {
    for (const [i, c] of ctx.clips.entries()) {
      if (!c.ramp || c.audioMode !== 'original' || !c.hasAudio) continue;
      rampWavs[i] = await writeVarispeedWav({ absSrc: c.absSrc, trimStart: c.trimStart, trimEnd: c.trimEnd, map: c.map, duration: c.clipDuration },
        `${outFile}.ramp${i}.wav`);
    }
    await mixAudioGraph({ ...ctx, rampWavs }, outFile);
  } finally {
    for (const f of Object.values(rampWavs)) { try { removeSafe(f); } catch {} }
  }
}

// Name every missing file at once, not one per attempt.
export function assertAssets(tl, cwd) {
  const all = list => (Array.isArray(list) ? list : []).map(x => (typeof x === 'string' ? x : x?.src));
  const voRaw = tl.audio?.voiceover ?? tl.audio?.narration;
  const voFiles = Array.isArray(voRaw) ? all(voRaw) : (typeof voRaw === 'string' ? [voRaw] : [voRaw?.src]);
  const bgmRaw = tl.audio?.bgm;
  const bgmFiles = Array.isArray(bgmRaw) ? all(bgmRaw) : [bgmRaw?.src];
  const files = [
    ...all(tl.overlays),
    ...tl.clips.flatMap(c => [c?.src, c?.audio?.mode === 'dub' && c.audio.dubSrc, c?.look?.lut, ...all(c?.overlays)]),
    tl.look?.lut,
    ...voFiles,
    ...bgmFiles,
    ...all(tl.audio?.bgmTracks),
    ...all(tl.sfx),
    tl.subtitles?.srtPath,
    tl.output?.nleCover
  ];
  const missing = [...new Set(files)].filter(p => p && typeof p === 'string' && !fs.existsSync(resolveSafePath(p, { cwd })));
  if (missing.length > 1) throw new NanoError('NOT_FOUND', `找不到 ${missing.length} 个文件：${missing.slice(0, 20).join('、')}`, { missing });
  if (missing.length) resolveSafePath(missing[0], { cwd, mustExist: true });
}

// Only re-encode if the normal mux exceeds the hard byte cap. Retry from the
// same mux each time, preserve audio, and never replace a previous delivery on failure.
async function limitSize(file, audioFile, duration, maxMB) {
  const limit = Math.floor(maxMB * 1e6);
  if (fs.statSync(file).size <= limit) return false;
  const audioBytes = fs.statSync(audioFile).size;
  let bits = Math.floor((limit * 0.95 - audioBytes) * 8 / duration);
  const candidate = tempOutputSibling(file, '.mp4');
  try {
    for (let i = 0; i < 3 && bits >= 20000; i++) {
      await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-i', file, '-map', '0:v:0', '-map', '0:a:0',
        '-c:a', 'copy', '-c:v', 'libx264', '-preset', 'medium', '-b:v', String(bits),
        '-movflags', '+faststart', candidate], { step: 'ob_render_size', timeoutMs: 10 * 60_000 });
      const bytes = fs.statSync(candidate).size;
      if (bytes <= limit) {
        commitTempOutput(candidate, file);
        return bits;
      }
      bits = Math.floor(bits * 0.9 * (limit - audioBytes) / Math.max(1, bytes - audioBytes));
    }
    throw new NanoError('SIZE_LIMIT', `无法在保留音轨和分辨率时压到 ${maxMB} MB，请缩短片长或提高上限，原输出未替换`);
  } finally {
    removeSafe(candidate);
  }
}

export async function renderTimeline(input = {}, { finish = false, startedAt = Date.now() } = {}) {
  // ops: edit timeline.json in place (with undo history) instead of rendering.
  if (input.ops !== undefined) return editTimeline(input);
  let tl = loadTimeline(input);
  const dryRun = Boolean(input.dryRun);
  const preview = Boolean(input.preview);
  const draftOnly = Boolean(input.draftOnly);
  need(!draftOnly || (!preview && !dryRun), 'draftOnly 不能与 preview 或 dryRun 同用；预览会同时写出剪辑工程');
  const outSpec = tl.output || {};
  need(outSpec.path, 'timeline.output.path 必填');
  const nleFormat = String(outSpec.exportNle || (draftOnly ? 'jianying' : '')).toLowerCase();
  need(!draftOnly || NLE_FORMATS.includes(nleFormat), `output.exportNle 须为 ${NLE_FORMATS.join(' / ')}`);
  need(Array.isArray(tl.clips) && tl.clips.length > 0, 'timeline.clips 不能为空');

  const baseDir = input.timelinePath ? path.dirname(resolveSafePath(input.timelinePath)) : activeBaseDir();
  const resolveRel = (p, mustExist = true) => resolveSafePath(p, { cwd: baseDir, mustExist });

  const finalOutPath = resolveRel(outSpec.path, false);
  if (audioEncoder(finalOutPath)) {
    need(!draftOnly, '纯音频没有剪辑工程可导出，请直接渲染');
    need(!preview, '纯音频不支持视频 preview，请用 dryRun 检查');
    return renderAudio(tl, finalOutPath, { dryRun, cwd: baseDir, timelinePath: input.timelinePath });
  }
  const outPath = preview
    ? finalOutPath.slice(0, finalOutPath.length - path.extname(finalOutPath).length) + '.preview.mp4'
    : finalOutPath;
  const projectDir = input.timelinePath ? baseDir : path.dirname(finalOutPath);
  const aspect = outSpec.aspect || '9:16';
  const targetResolution = outSpec.resolution || '1080p';
  const resolution = preview ? '540p' : targetResolution;
  const fps = Math.max(12, Math.min(60, Number(outSpec.fps) || 24));
  const targetSize = resolveCanvasSize(aspect, targetResolution);
  const { width, height } = resolveCanvasSize(aspect, resolution);
  const previewScale = preview && targetSize.width > 0 ? width / targetSize.width : 1;
  const { maxMB, maxSeconds, maxTruePeakDb } = outSpec;
  for (const [key, value] of Object.entries({ maxMB, maxSeconds })) {
    if (value != null) need(Number.isFinite(value) && value > 0, `output.${key} 须为正数`);
  }
  if (maxTruePeakDb != null) need(Number.isFinite(maxTruePeakDb), 'output.maxTruePeakDb 须为数字');
  const visualReview = outSpec.visualReview === true;
  need(outSpec.visualReview == null || typeof outSpec.visualReview === 'boolean', 'output.visualReview 须为布尔值');
  const wide = aspect === '16:9' || aspect === '21:9';

  // Resolve and probe every input asset
  const resolvedClips = [];
  const framing = [];
  const allInputPaths = input.timelinePath ? [resolveSafePath(input.timelinePath)] : [];
  const warnings = [];
  const settings = videoSettings(tl, preview, dryRun, warnings);
  const detailCheck = detailOptions(outSpec.sharpness, baseDir);
  if (detailCheck?.reference) allInputPaths.push(detailCheck.reference);
  let cursor = 0;

  const resolveOverlay = async (ov, where, defaultEnd) => {
    const absOv = resolveRel(ov.src, true);
    allInputPaths.push(absOv);
    const ovInfo = await probeMedia(absOv);
    let displayWidth;
    if (ov.widthRatio != null) {
      need(Number.isFinite(ov.widthRatio) && ov.widthRatio > 0 && ov.widthRatio <= 1,
        `${where}.widthRatio 须大于 0 且不超过 1`);
      displayWidth = Math.max(2, Math.round(width * ov.widthRatio / 2) * 2);
      need(ovInfo.video?.width && ovInfo.video.height && displayWidth * ovInfo.video.height / ovInfo.video.width <= height * 4,
        '叠加素材尺寸无效或过高，请减小 widthRatio');
    } else if (preview && previewScale < 1 && ovInfo.video?.width && ovInfo.video?.height) {
      displayWidth = Math.max(2, Math.round((ovInfo.video.width * previewScale) / 2) * 2);
    }
    return {
      absSrc: absOv,
      ...(displayWidth && { displayWidth }),
      widthRatio: ov.widthRatio ?? null,
      still: ovInfo.kind === 'image',
      width: ovInfo.video?.width ?? null,
      height: ovInfo.video?.height ?? null,
      pixFmt: ovInfo.video?.pixFmt ?? null,
      duration: ovInfo.video?.duration ?? ovInfo.duration ?? null,
      hasAudio: Boolean(ovInfo.audio),
      start: Number(ov.start ?? 0),
      end: Number(ov.end ?? defaultEnd),
      x: ov.x ?? '(W-w)/2',
      y: ov.y ?? '(H-h)/2'
    };
  };

  assertAssets(tl, baseDir);
  for (let i = 0; i < tl.clips.length; i++) {
    const c = tl.clips[i];
    need(c && c.src, `clips[${i}].src 必填`);
    const absSrc = resolveRel(c.src, true);
    allInputPaths.push(absSrc);
    const info = await probeMedia(absSrc);
    need(info.kind !== 'image', `clips[${i}] 是静态图片（${c.src}），请先用 ob_synth(mode="25d") 转为视频后再加入 timeline，或通过 overlays 叠放`);
    need(info.video, `clips[${i}] 缺少视频轨：${c.src}`);

    const srcDur = info.video.duration ?? info.duration ?? 0;
    need(srcDur > 0.05, `clips[${i}] 时长无效`);
    const trimStart = Array.isArray(c.trim) ? Math.max(0, Number(c.trim[0]) || 0) : 0;
    const trimEnd = Array.isArray(c.trim) && c.trim[1] != null ? Math.min(srcDur, Number(c.trim[1])) : srcDur;
    need(trimEnd > trimStart + 0.05, `clips[${i}] trim 区间无效`);
    const { speed, ramp, map } = clipTiming(c, trimStart, trimEnd, `clips[${i}]`);
    const clipDuration = map.duration;

    const audioSpec = c.audio || {};
    const audioMode = audioSpec.mode || (info.audio ? 'original' : 'mute');
    const absDub = audioMode === 'dub' && audioSpec.dubSrc ? resolveRel(audioSpec.dubSrc, true) : null;
    if (absDub) allInputPaths.push(absDub);

    const trans = c.transitionIn || null;
    assertTransition(trans, `clips[${i}]`);
    const dissolveDur = overlapDuration(trans, clipDuration, i);
    let fit = c.fit || outSpec.fit || (c.focus != null ? 'cover' : 'contain');
    let focus = c.focus;
    if (focus === 'auto') {
      need(fit === 'cover' && !normalizeMotion(c.motion), '自动取景需要 cover，不能同时使用推拉运镜');
      let boxes = [];
      try { boxes = await sampleFaceBoxes(absSrc, trimStart, trimEnd, projectDir); }
      catch { throwIfCancelled(); }
      const { points, samples, missed } = followFace(boxes, info.video.width / info.video.height,
        width / height, fraction => map.out(trimStart + (trimEnd - trimStart) * fraction));
      focus = points.length ? points : null;
      if (!focus) {
        fit = 'blur';
        warnings.push(`第 ${i + 1} 段自动取景${samples ? '不能确保单人完整入画' : '未获得本地人脸检测结果'}，已用 blur 保留全画面`);
      }
      framing.push({ clip: i + 1, fit, samples, missed: missed.map(s => Number(s.toFixed(3))) });
    }
    need(FIT_MODES.includes(fit), `clips[${i}].fit 须为 ${FIT_MODES.join(' / ')}`);
    const align = normalizeAlign(c.align, `clips[${i}]`);
    if (align) {
      need(focus == null, `clips[${i}]：align 不能和 focus 同时使用`);
      const shape = info.video.width / info.video.height / (width / height);
      need(fit === 'cover' || Math.abs(shape - 1) < 0.02, `clips[${i}]：align 遇到黑边会一起移动，请用 fit:"cover"`);
    }
    assertLook(c.look, `clips[${i}]`);
    const clipLook = c.look ? { grade: c.look.grade, adjust: c.look.adjust, absLut: c.look.lut ? resolveRel(c.look.lut, true) : null } : null;
    if (clipLook?.absLut) allInputPaths.push(clipLook.absLut);
    let clipRedactions = [];
    if (c.redactions != null) {
      try { clipRedactions = normalizeRedactions(c.redactions, `clips[${i}].redactions`); }
      catch (err) { throw new NanoError('INVALID', err.message); }
    }
    if (dissolveDur > 0) cursor = Math.max(0, cursor - dissolveDur);

    const overlays = [];
    for (const ov of Array.isArray(c.overlays) ? c.overlays : []) {
      if (!ov?.src) continue;
      overlays.push(await resolveOverlay(ov, `clips[${i}].overlays`, clipDuration));
    }

    const sound = await clipSound({ a: trimStart, b: trimEnd, start: cursor, speed, ramp, sourceDuration: srcDur, hasAudio: Boolean(info.audio) },
      audioSpec, { dubFile: absDub, cacheBase: projectDir });

    resolvedClips.push({
      id: String(c.id || `c${i + 1}`),
      absSrc,
      width: info.video?.width ?? width,
      height: info.video?.height ?? height,
      hasAudio: Boolean(info.audio),
      traits: takeTraits({ absPath: absSrc }, info),
      sourceDuration: srcDur,
      trimStart,
      trimEnd,
      speed,
      ramp,
      map,
      clipDuration,
      timelineStart: Number(cursor.toFixed(3)),
      transitionIn: trans,
      dissolveDur,
      audioMode,
      absDub,
      ...sound,
      jCutSec: sound.lead,
      lCutSec: sound.tail,
      levelMatch: audioSpec.levelMatch,
      dialogue: c.dialogue ? String(c.dialogue).trim() : '',
      scriptedSilent: isScriptedSilent(c),
      xfade: dissolveDur > 0 ? xfadeName(trans) : null,
      fit,
      focus: normalizeFocus(focus, fit),
      motion: normalizeMotion(c.motion),
      align,
      look: clipLook,
      redactions: clipRedactions,
      overlays
    });
    cursor += clipDuration;
  }

  const totalDuration = Number(cursor.toFixed(3));
  let resolvedAnchors = {};
  try {
    const anchored = resolveTimelineAnchors(tl, resolvedClips, totalDuration);
    tl = anchored.timeline;
    resolvedAnchors = anchored.anchors;
    warnings.push(...anchored.warnings);
  } catch (err) {
    throw new NanoError('INVALID', err.message);
  }
  if (draftOnly && maxSeconds != null && totalDuration > maxSeconds) {
    warnings.push(`时间线 ${totalDuration}s，超过 ${maxSeconds}s 上限，请在剪辑软件里缩短`);
  } else if (!dryRun && !preview && maxSeconds != null && totalDuration > maxSeconds) {
    return { done: false, pending: false, ok: false, phase: 'review', reason: 'MAX_SECONDS',
      needsChoice: true, estimatedDuration: totalDuration, maxSeconds,
      next: '超出时长上限，先用 ob_compile 复查并按句选择，或缩短时间线' };
  }
  // Layers over the whole film, in programme seconds: a graphic can run on across cuts.
  need(tl.overlays == null || Array.isArray(tl.overlays), 'timeline.overlays 须为数组');
  const filmOverlays = [];
  for (const [i, ov] of (tl.overlays ?? []).entries()) {
    if (!ov?.src) continue;
    const o = await resolveOverlay(ov, `overlays[${i}]`, totalDuration);
    need(Number.isFinite(o.start) && Number.isFinite(o.end) && o.start >= 0 && o.end > o.start, `overlays[${i}] 的 start/end 须为成片秒数，且 end 大于 start`);
    const start = Math.round(o.start * fps) / fps;
    const end = Math.round(Math.min(o.end, totalDuration) * fps) / fps;
    if (end > start) filmOverlays.push({ ...o, start, end });
    else warnings.push(`overlays[${i}] 不在成片时间内，没有画面`);
  }
  const flashes = overlayFlashes({ clips: resolvedClips, overlays: filmOverlays, width, height, fps, totalDuration });
  if (flashes.length) warnings.push(overlayFlashText(flashes));

  const normBgm = item => item?.src ? {
    absSrc: resolveRel(item.src, true),
    name: item.name ? String(item.name) : null,
    volume: Math.max(0.01, Math.min(1.5, Number(item.volume ?? 0.14))),
    ducking: item.ducking !== false,
    from: Math.max(0, Number(item.from) || 0),
    start: Math.max(0, Math.min(totalDuration, Number(item.start ?? item.at ?? 0) || 0)),
    end: item.end != null ? Math.max(0, Math.min(totalDuration, Number(item.end))) : null,
    fadeIn: Math.max(0, Math.min(10, Number(item.fadeIn) || 0)),
    fadeOut: Math.max(0, Math.min(10, Number(item.fadeOut ?? 1) || 0))
  } : null;

  const rawBgmItems = [
    ...(Array.isArray(tl.audio?.bgm) ? tl.audio.bgm : (tl.audio?.bgm ? [tl.audio.bgm] : [])),
    ...(Array.isArray(tl.audio?.bgmTracks) ? tl.audio.bgmTracks : [])
  ];
  const bgmList = rawBgmItems.map(normBgm).filter(Boolean);
  const bgmSpec = bgmList[0] || null;
  for (const b of bgmList) allInputPaths.push(b.absSrc);

  const rawVo = tl.audio?.voiceover ?? tl.audio?.narration;
  const rawVoItems = Array.isArray(rawVo) ? rawVo : (rawVo ? [rawVo] : []);
  const voiceoverList = rawVoItems
    .map(item => (typeof item === 'string' ? { src: item } : item))
    .filter(item => item?.src)
    .map(item => ({
      absSrc: resolveRel(item.src, true),
      name: item.name ? String(item.name) : null,
      at: Math.max(0, Math.min(totalDuration, Number(item.at ?? item.start ?? 0) || 0)),
      volume: Math.max(0.05, Math.min(3.0, Number(item.volume ?? 1))),
      fadeIn: Math.max(0, Math.min(5, Number(item.fadeIn) || 0)),
      fadeOut: Math.max(0, Math.min(5, Number(item.fadeOut) || 0))
    }));
  for (const v of voiceoverList) allInputPaths.push(v.absSrc);

  const sfxList = [];
  for (const s of Array.isArray(tl.sfx) ? tl.sfx : []) {
    if (!s?.src) continue;
    const absSfx = resolveRel(s.src, true);
    allInputPaths.push(absSfx);
    sfxList.push({
      absSrc: absSfx,
      name: s.name || s.label || null,
      at: Math.max(0, Math.min(totalDuration, Number(s.at) || 0)),
      volume: Math.max(0.05, Math.min(2.0, Number(s.volume ?? 0.7)))
    });
  }

  const nleCoverAbs = outSpec.nleCover ? resolveRel(outSpec.nleCover, true) : null;
  if (nleCoverAbs) allInputPaths.push(nleCoverAbs);

  const texts = normalizeTexts(tl.texts, totalDuration);
  const visualIssues = visualReview ? reviewLayout(texts) : null;
  if (visualReview) {
    const ranges = resolvedClips.map(c => ({ ...c, sourceId: normalizePathKey(c.absSrc) }));
    visualIssues.push(...repeatedRanges(ranges), ...flashes);
  }

  assertDistinctOutput(outPath, allInputPaths);
  const windows = planRenderWindows(resolvedClips, totalDuration, fps, {
    targetSec: envNumber('OB_RENDER_SEGMENT_SEC', 10, 0.5, 600)
  });


  // Subtitle cues (explicit cues / SRT, voiceover transcript/VAD, or per-clip dialogue/VAD).
  const subSpec = tl.subtitles || {};
  const subMode = subSpec.mode || 'soft_srt';
  const maxChars = wide ? 24 : 16;
  const allCues = [];
  const subSource = subSpec.source || 'auto';
  let transcriptClips = 0;
  // Where the narration speaks, in programme seconds.
  let voSpeech = null;
  const voiceoverSpeech = async () => {
    if (voSpeech) return voSpeech;
    voSpeech = [];
    for (const vo of voiceoverList) {
      const { duration } = await probeMedia(vo.absSrc);
      const ranges = await cachedJson(projectDir, 'analysis', { kind: 'vad', v: 2, file: fileFingerprint(vo.absSrc), duration },
        () => detectSpeechRanges(vo.absSrc, duration));
      voSpeech.push(ranges.map(range => range.map(t => t + vo.at)));
    }
    return voSpeech;
  };
  // The part of the file that is heard with a clip, and where its seconds land in the clip.
  const heardIn = c => (c.absDub ? { file: c.absDub, from: 0, to: c.lead + c.clipDuration + c.tail, map: t => t - c.lead }
    : c.hasAudio ? { file: c.absSrc, from: c.trimStart - c.lead * c.speed, to: c.trimEnd + c.tail * c.speed, map: c.map.out } : null);
  // Where someone speaks, in seconds since the sound of the clip began.
  const speechIn = async (c, heard) => {
    const length = c.lead + c.clipDuration + c.tail;
    const ranges = c.dub?.speech ?? await cachedJson(projectDir, 'analysis', { kind: 'vad', v: 2, file: fileFingerprint(c.absSrc), duration: c.sourceDuration },
      () => detectSpeechRanges(c.absSrc, c.sourceDuration));
    return ranges
      .map(([s, e]) => [Math.max(0, c.lead + heard.map(Math.max(s, heard.from))), Math.min(length, c.lead + heard.map(Math.min(e, heard.to)))])
      .filter(([s, e]) => e > s + 0.08);
  };
  const isHeard = c => Boolean(c.absDub || (c.audioMode === 'original' && c.hasAudio && !c.scriptedSilent));
  // Words of a file with a transcript, in programme seconds.
  const wordsOf = (file, { from, to, map }, offset) => settleWords((readCachedTranscript(file)?.segments ?? []).flatMap(s => s.words || []))
    .filter(w => w.e > from + 0.02 && w.s < to - 0.02)
    .map(({ s, e, w }) => ({ w, s: offset + map(Math.max(from, s)), e: offset + map(Math.min(to, e)) }));
  const narration = async () => {
    const speech = await voiceoverSpeech();
    return voiceoverList.map((vo, i) => ({ words: wordsOf(vo.absSrc, { from: 0, to: totalDuration - vo.at, map: t => t }, vo.at), speech: speech[i] }));
  };
  // What is said during a clip, in programme seconds. A clip whose own sound is off follows the narration.
  const voiceOf = async c => {
    const start = c.timelineStart - c.lead;
    const end = c.timelineStart + c.clipDuration + c.tail;
    const heard = isHeard(c) || !voiceoverList.length ? heardIn(c) : null;
    if (heard) return { start, end, words: wordsOf(heard.file, heard, c.timelineStart), speech: (await speechIn(c, heard)).map(r => r.map(t => t + start)) };
    const voices = voiceoverList.length ? await narration() : [];
    return {
      start, end,
      words: voices.flatMap(v => v.words).filter(w => (w.s + w.e) / 2 > start && (w.s + w.e) / 2 < end),
      speech: voices.flatMap(v => v.speech).map(([s, e]) => [Math.max(start, s), Math.min(end, e)]).filter(([s, e]) => e > s + 0.08)
    };
  };
  // Music under a voice hides its pauses: one unbroken sound over the whole clip says nothing about when somebody speaks.
  const isMasked = (c, voice) => !c.absDub && isHeard(c) && !voice.words.length && voice.speech.length === 1
    && voice.end - voice.start > 4 && voice.speech[0][1] - voice.speech[0][0] > (voice.end - voice.start) * 0.95;
  // A take cut into pieces keeps its whole line on the first one: go on into the next pieces where it runs on.
  const voiceOfLine = async i => {
    const voice = await voiceOf(resolvedClips[i]);
    const { dialogue } = resolvedClips[i];
    const spoken = () => voice.speech.reduce((sum, [s, e]) => sum + e - s, 0);
    let last = i;
    for (let k = i + 1; k < resolvedClips.length; k++) {
      const [prev, next] = [resolvedClips[k - 1], resolvedClips[k]];
      if (tl.clips[k].dialogue != null || next.absSrc !== prev.absSrc || next.absDub || prev.absDub || !isHeard(prev) || !isHeard(next)
        || next.trimStart < prev.trimEnd - 0.05) break;
      const more = await voiceOf(next);
      if (!runsOn(dialogue, voice.words, more.words, { seconds: estimateSpeechSeconds(dialogue), spoken: spoken(), soundOf })) break;
      voice.words.push(...more.words);
      voice.speech.push(...more.speech);
      voice.end = more.end;
      last = k;
    }
    return { voice, last };
  };
  let cueSync = null;
  const cueOps = [];
  if (subMode !== 'none') {
    if (Array.isArray(subSpec.cues) && subSpec.cues.length) {
      for (const cue of subSpec.cues) {
        const text = String(cue?.text || '').trim();
        const start = Number(cue?.start);
        const end = Number(cue?.end);
        if (text && Number.isFinite(start) && Number.isFinite(end) && end > start) {
          allCues.push({ start: Math.max(0, start), end: Math.min(totalDuration, end), text });
        }
      }
    } else if (subSpec.srtPath) {
      const absSrt = resolveRel(subSpec.srtPath, true);
      allInputPaths.push(absSrt);
      allCues.push(...parseSrt(fs.readFileSync(absSrt, 'utf8')).filter(c => c.start < totalDuration));
    } else if (voiceoverList.length && (subSource === 'transcript' || !resolvedClips.some(c => c.dialogue))) {
      for (const vo of voiceoverList) {
        const tr = readCachedTranscript(vo.absSrc);
        if (!tr) continue;
        const words = settleWords(tr.segments.flatMap(s => s.words || []));
        const cues = transcriptCues(words, { file: vo.absSrc, from: 0, to: totalDuration - vo.at, map: t => t, offset: vo.at, maxChars });
        if (cues.length) transcriptClips++;
        allCues.push(...cues);
      }
    }
    const written = allCues.length > 0 && !transcriptClips;
    if (written) {
      // Times that came with the text: check them against the voices, or follow the voices when asked to.
      const clear = [];
      const masked = [];
      const voices = voiceoverList.length ? await narration() : [];
      for (const c of resolvedClips) {
        if (!isHeard(c)) continue;
        const voice = await voiceOf(c);
        (isMasked(c, voice) ? masked : voices).push(voice);
      }
      for (const v of voices) clear.push(...(v.words.length ? speechUnits(v.words) : v.speech.map(([start, end]) => ({ start, end, final: false }))));
      clear.sort((x, y) => x.start - y.start);
      const isClear = c => !masked.some(v => (c.start + c.end) / 2 > v.start && (c.start + c.end) / 2 < v.end);
      const known = allCues.filter(isClear);
      if (subSpec.sync === true && known.length && clear.length) {
        const words = voices.every(v => v.words.length) ? voices.flatMap(v => v.words).sort((x, y) => x.s - y.s) : [];
        const synced = syncCues(known, { units: clear, words, end: totalDuration, soundOf });
        const before = new Set(known.map(c => `${c.start.toFixed(2)} ${c.end.toFixed(2)} ${c.text}`));
        cueSync = { total: allCues.length, moved: synced.filter(c => !before.has(`${c.start.toFixed(2)} ${c.end.toFixed(2)} ${c.text}`)).length };
        allCues.splice(0, allCues.length, ...[...synced, ...allCues.filter(c => !isClear(c))].sort((x, y) => x.start - y.start));
      } else if (subSpec.sync == null) {
        const stray = strayCues(known, clear);
        if (stray.length >= 2 || (stray.length && stray.length >= known.length / 4)) {
          const at = stray.slice(0, 8).map(n => `${known[n - 1].start.toFixed(1)}s`).join('、');
          warnings.push(`${stray.length} 条字幕和说话时间对不上（${at}${stray.length > 8 ? ' 等' : ''}）。设 subtitles.sync=true 按人声重新对齐，确认时间无误则设为 false`);
          cueOps.push({ op: 'settings', subtitles: { sync: true } });
        }
      }
      if (subSpec.sync === true && masked.length) warnings.push(`有 ${masked.length} 段背景声盖住了说话的停顿，这些字幕保持原时间。先用 ob_inspect 转写这些素材再渲染，才能对齐`);
    }
    if (!allCues.length) {
      const unclear = [];
      for (let i = 0; i < resolvedClips.length; i++) {
        const c = resolvedClips[i];
        if (subSource !== 'dialogue' && (!c.dialogue || subSource === 'transcript')) {
          const heard = isHeard(c) ? heardIn(c) : null;
          const tr = heard ? readCachedTranscript(heard.file) : null;
          if (tr) {
            const words = settleWords(tr.segments.flatMap(s => s.words || []));
            const cues = transcriptCues(words, { ...heard, offset: c.timelineStart, maxChars });
            if (cues.length) transcriptClips++;
            allCues.push(...cues);
            continue;
          }
        }
        if (!c.dialogue) continue;
        const { voice, last } = subSpec.vadAlign === false
          ? { voice: { start: c.timelineStart - c.lead, end: c.timelineStart + c.clipDuration + c.tail }, last: i }
          : await voiceOfLine(i);
        if (voice.speech && isMasked(c, voice) && estimateSpeechSeconds(c.dialogue) < (voice.end - voice.start) * 0.6) unclear.push(i + 1);
        allCues.push(...alignLine(c.dialogue, { ...voice, maxChars, soundOf }));
        i = last;
      }
      if (unclear.length) warnings.push(`第 ${unclear.slice(0, 8).join('、')}${unclear.length > 8 ? ` 等 ${unclear.length}` : ''} 段的背景声盖住了说话的停顿，字幕时间只能估算。先用 ob_inspect 转写这些素材再渲染，字幕会按说话时间出现`);
    }
  }
  const hasSpokenAudio = Boolean(voiceoverList.length || resolvedClips.some(c => c.absDub || c.dialogue));
  if (nleFormat === 'jianying' && subMode === 'none' && hasSpokenAudio) {
    warnings.push('exportNle="jianying" 且 subtitles.mode="none"，剪映草稿将不包含独立可编辑字幕轨；如需在剪映逐句修改字幕，请使用 soft_srt 或传入 subtitles.cues / srtPath');
  }
  const pieces = resolvedClips.map((c, i) => ({
    clip: tl.clips[i], absSrc: c.absSrc, a: c.trimStart, b: c.trimEnd, sourceDuration: c.sourceDuration,
    map: c.map, start: c.timelineStart, end: c.timelineStart + c.clipDuration, dissolve: c.dissolveDur,
    dub: c.dub, lead: c.lead, tail: c.tail, voiced: Boolean(c.dub) || (c.audioMode === 'original' && c.hasAudio && !c.scriptedSilent)
  }));
  const burn = allCues.length > 0 && (subMode === 'burn_in' || subMode === 'ass_karaoke');
  const hasAssFilter = burn ? await hasFfmpegFilter('ass') : false;
  if (!locateTools().chrome) {
    if (texts.some(t => !draftOnly || t.text == null)) warnings.push('本机没有 Chrome / Chromium，texts 文字层未渲染（可设置 OB_NANO_CHROME）');
    if (burn && !draftOnly && !hasAssFilter) warnings.push('FFmpeg 不含 libass，本机也没有 Chrome，字幕没有烧进画面，只输出 SRT');
  }
  if (visualReview) {
    if (outSpec.platformSafeZone) {
      const subY = burn ? (subSpec.y ?? (subSpec.marginBottom != null ? 1 - Number(subSpec.marginBottom) : 0.88)) : null;
      visualIssues.push(...reviewSafeZone(texts, outSpec.platformSafeZone, { subtitleY: subY }));
    }
    if (burn) visualIssues.push(...reviewSubtitleOverlap(
      texts.map(t => ({ ...t, box: textBox(t, targetSize.width, targetSize.height) })).filter(t => t.box),
      allCues.map(c => {
        const lines = (subSpec.avoidEdgePunctuation !== false ? wrapAvoidEdgePunctuation(c.text, lineLimit(c.text, maxChars)) : c.text).split(/\r?\n/);
        const units = Math.max(...lines.map(l => [...l].reduce((n, ch) => n + (ch.codePointAt(0) < 128 ? 0.55 : 1), 0)));
        // A size in the timeline is in pixels of the film.
        return { ...c, box: subtitleBand({ ...subSpec, fontSize: subSpec.fontSize ?? (targetSize.height >= 1600 ? 52 : 42), lines: lines.length, units }, { ...targetSize, scale: 1 }) };
      })
    ));
  }
  if (dryRun) {
    if (maxSeconds != null && totalDuration > maxSeconds) {
      warnings.push(`预计 ${totalDuration}s，超过 ${maxSeconds}s，请先用 ob_compile 审片选句或缩短时间线`);
    }
    const found = preflight({ tl, clips: resolvedClips, pieces, width, height, preview, texts });
    return {
      dryRun: true,
      ...(visualReview && { visualIssues }),
      ok: true,
      outputPath: outPath,
      clipCount: resolvedClips.length,
      estimatedDuration: totalDuration,
      ...(framing.length && { framing }),
      targetRes: `${width}x${height}`,
      fps,
      segments: windows.length,
      renderPlan: {
        ...buildRenderPlan({ windows, width, height, fps, totalDuration, preview }),
        ...(Object.keys(resolvedAnchors).length ? { anchors: resolvedAnchors } : {})
      },
      hasBgm: Boolean(bgmSpec),
      sfxCount: sfxList.length,
      textCount: texts.length,
      dialogueClips: resolvedClips.filter(c => c.dialogue).length,
      transcriptClips,
      cueCount: allCues.length,
      ...(cueSync && { cueSync }),
      warnings: [...warnings, ...found.warnings],
      ...(found.suggestedOps.length || cueOps.length ? {
        suggestedOps: [...cueOps, ...found.suggestedOps],
        next: '确认后用 ob_render({timelinePath, ops: suggestedOps}) 一次应用，可用 undo 撤销'
      } : {})
    };
  }

  const cutOff = cutOffDubs(tl, pieces);
  if (cutOff.length) warnings.push(cutOffText(cutOff));
  const fontSize = subSpec.fontSize != null
    ? Math.max(12, Math.round(Number(subSpec.fontSize) * previewScale))
    : (height >= 1600 ? 52 : 42);
  const fontName = String(subSpec.fontName || '').trim() || detectSubtitleFont();
  const subtitleStyle = {
    ...(subSpec.color ? { color: String(subSpec.color) } : {}),
    ...(subSpec.fontSize != null ? { fontSize: Math.max(12, Math.round(Number(subSpec.fontSize))) } : {}),
    ...(subSpec.y != null ? { y: Number(subSpec.y) } : {}),
    ...(subSpec.marginBottom != null ? { marginBottom: Number(subSpec.marginBottom) } : {}),
    ...(subSpec.lineMaxWidth != null ? { lineMaxWidth: Number(subSpec.lineMaxWidth) } : {})
  };
  const subtitle = {
    mode: subMode,
    burn,
    assOptions: { width, height, fontSize, fontName, color: subSpec.color || null, y: subSpec.y ?? null, marginBottom: subSpec.marginBottom ?? null, karaoke: subMode === 'ass_karaoke', avoidEdgePunctuation: subSpec.avoidEdgePunctuation !== false, maxChars },
    pngOptions: { width, height, fontSize, fontName, color: subSpec.color || null, y: subSpec.y ?? null, marginBottom: subSpec.marginBottom ?? null, avoidEdgePunctuation: subSpec.avoidEdgePunctuation !== false, maxChars }
  };

  // Cache layout: shared content-addressed folder when OB_CACHE_DIR is set, else one directory per output file.
  const sharedCache = Boolean(String(process.env.OB_CACHE_DIR || '').trim());
  const renderDirOf = file => (sharedCache
    ? cacheDir(projectDir, 'render', 'shared')
    : cacheDir(projectDir, 'render', `${path.basename(file, path.extname(file)).replace(/[^\w.-]+/g, '_').slice(0, 40)}-${hashKey(file, 10)}`));
  const srtOptions = { avoidEdgePunctuation: subSpec.avoidEdgePunctuation !== false, maxChars };
  const writeSrt = () => {
    if (!allCues.length || subMode === 'none') return null;
    const file = `${outPath.slice(0, outPath.length - path.extname(outPath).length)}.srt`;
    atomicWriteFile(file, formatSrt(allCues, srtOptions));
    return file;
  };

  // Programme seconds in which the music has to make room for a voice.
  const spokenRanges = async () => {
    const out = [];
    for (const c of resolvedClips) {
      const heard = c.absDub || (c.audioMode === 'original' && !c.scriptedSilent) ? heardIn(c) : null;
      if (heard) out.push(...(await speechIn(c, heard)).map(range => range.map(t => t + c.timelineStart - c.lead)));
    }
    out.push(...(await voiceoverSpeech()).flat());
    return out;
  };

  // The editable project always describes the full-size film, also next to a small preview.
  async function exportProject() {
    const isJianying = nleFormat === 'jianying';
    const probeDur = async file => {
      try { return (await probeMedia(file)).duration ?? null; } catch { return null; }
    };
    const withDuration = list => Promise.all(list.map(async item => ({ ...item, duration: await probeDur(item.absSrc) })));
    const forProject = ({ displayWidth, ...ov }) => ({
      ...ov, ...(ov.widthRatio != null && { displayWidth: Math.max(2, Math.round(targetSize.width * ov.widthRatio / 2) * 2) })
    });
    const nleClips = resolvedClips.map(c => ({
      ...c,
      ...(c.dub && { dubDuration: c.dub.duration }),
      overlays: c.overlays.map(forProject)
    }));
    const nleVoiceover = voiceoverList.length ? await withDuration(voiceoverList) : null;
    const duckRanges = isJianying && bgmList.some(b => b.ducking) ? await spokenRanges() : [];
    const nleBgmTracks = bgmList.length
      ? (await withDuration(bgmList)).map(b => (b.ducking ? { ...b, duckRanges } : b))
      : null;
    let nleTexts = texts;
    if (isJianying && texts.some(t => t.text == null && t.html != null)) {
      const textDir = path.join(renderDirOf(finalOutPath), 'text');
      nleTexts = await Promise.all(texts.map(async t => (
        t.text == null && t.html != null ? { ...t, pngPath: await textPng(t, targetSize.width, targetSize.height, textDir) } : t
      )));
    }
    const nlePath = exportNle({
      format: nleFormat,
      baseOutputPath: finalOutPath,
      clips: nleClips,
      width: targetSize.width,
      height: targetSize.height,
      fps,
      totalDuration,
      voiceover: nleVoiceover,
      bgm: nleBgmTracks?.[0] || null,
      bgmTracks: nleBgmTracks,
      sfx: await withDuration(sfxList),
      texts: nleTexts,
      overlays: filmOverlays.map(forProject),
      cues: subMode !== 'none' ? allCues : [],
      markers: Array.isArray(tl.markers) ? tl.markers : [],
      subtitleStyle: Object.keys(subtitleStyle).length ? subtitleStyle : null,
      srtText: allCues.length && subMode !== 'none' ? formatSrt(allCues, srtOptions) : '',
      coverSrc: nleCoverAbs,
      copyMedia: Boolean(outSpec.nleCopyMedia || outSpec.nleInstall)
    });
    let nleInstalledPath = null;
    if (isJianying && nlePath && outSpec.nleInstall) {
      if (preview) {
        // Every install adds a draft to the library, and previews are made again and again.
        warnings.push('预览只把剪映草稿写在项目里，没有装进剪映；要直接在剪映里打开，请用 draftOnly 或正式渲染');
      } else {
        const targetRoot = typeof outSpec.nleInstall === 'string'
          ? resolveSafePath(outSpec.nleInstall, { cwd: baseDir })
          : null;
        const installed = installJianyingDraft(nlePath, {
          targetRoot,
          draftName: outSpec.nleDraftName ? String(outSpec.nleDraftName) : null,
          replace: outSpec.nleReplace === true
        });
        if (installed.installed) nleInstalledPath = installed.installedDir;
        warnings.push(...(installed.warnings ?? []));
      }
    }
    return { nlePath, nleInstalledPath };
  }

  // What the project files leave out, so that nobody expects the draft to look or sound exactly like the film.
  function missingInProject() {
    const isJianying = nleFormat === 'jianying';
    const looks = tl.look && Object.values(tl.look).some(v => v != null && v !== false && v !== 'none');
    const left = [
      ...(isJianying ? [] : [
        (texts.length || (allCues.length && subMode !== 'none')) && '文字和字幕',
        (filmOverlays.length || resolvedClips.some(c => c.overlays?.length)) && '叠加画面',
        resolvedClips.some(c => c.motion) && '推拉运镜',
        resolvedClips.some(c => c.focus) && '取景焦点'
      ]),
      resolvedClips.some(c => c.align) && '接缝对齐',
      (looks || resolvedClips.some(c => c.look)) && '调色',
      resolvedClips.some(c => c.redactions?.length) && '局部打码',
      resolvedClips.some(c => c.ramp) && '曲线变速（已换成平均速度）',
      draftOnly && (tl.audio?.voiceEnhance || tl.audio?.levelMatch) && '人声增强和响度拉齐'
    ].filter(Boolean);
    return left.length ? `剪辑工程没有带上${left.join('、')}，请在剪辑软件里补` : null;
  }

  if (draftOnly) {
    const srtPath = writeSrt();
    const project = await exportProject();
    const left = missingInProject();
    return {
      done: true,
      ok: Boolean(project.nlePath),
      draftOnly: true,
      nlePath: project.nlePath,
      ...(project.nleInstalledPath && { nleInstalledPath: project.nleInstalledPath }),
      srtPath,
      duration: totalDuration,
      res: `${width}x${height}`,
      fps,
      cueCount: allCues.length,
      ...(cueSync && { cueSync }),
      ...(framing.length && { framing }),
      qcWarnings: [...warnings, ...(left ? [left] : []), ...unresolvedTakeWarnings(pieces)],
      next: '没有渲染成片，也没有做成片检查。画面和声音请在剪辑软件里看一遍；需要成片时去掉 draftOnly 再调用'
    };
  }

  const renderDir = renderDirOf(outPath);
  const manifestPath = path.join(renderDir, 'render.json');
  const hwAccel = outSpec.crf != null && !preview ? 'cpu' : outSpec.hwAccel ?? 'auto';
  const manifest = readJsonCache(manifestPath);
  let encoder = hwAccel === 'none' || hwAccel === 'cpu'
    ? 'libx264'
    : (manifest?.hwAccel === hwAccel && manifest?.encoder) || (hwAccel === 'auto' ? await detectHardwareEncoder() : hwAccel);
  const saveManifest = () => writeJsonCache(manifestPath, { v: RENDER_CACHE_VERSION, hwAccel, encoder });
  saveManifest();

  assertLook(tl.look, 'timeline');
  const timelineLook = { ...(tl.look || {}), absLut: tl.look?.lut ? resolveRel(tl.look.lut, true) : null };
  const enhance = Boolean(tl.audio?.voiceEnhance);
  const denoise = enhance && await hasFfmpegFilter('afftdn');
  if (enhance && !denoise) warnings.push('当前 FFmpeg 不含 afftdn，人声增强只做了低切和压缩');
  const late = denoise ? await denoiseDelay() : 0;
  // Every recording has a room of its own, so each is cleaned by its own noise.
  const chainOf = async (file, duration, gain = 0) => (enhance && file
    ? voiceChain({ denoise, gain, late, noise: denoise ? await noiseFloor(file, duration, projectDir) : null }) : null);
  const ctx = {
    settings,
    clips: resolvedClips, tl, bgmSpec, bgmList, voiceoverList, sfxList, totalDuration, width, height, fps, preview, previewScale,
    look: timelineLook, subtitle, cues: allCues, hasAssFilter,
    overlays: filmOverlays, texts, textDir: path.join(renderDir, 'text'), subDir: path.join(renderDir, 'subs')
  };
  const fingerprints = new Map();
  const fp = file => {
    if (!fingerprints.has(file)) fingerprints.set(file, contentDigest(file) || fileFingerprint(file));
    return fingerprints.get(file);
  };
  let parsedWindowRange = null;
  if (input.windowRange !== undefined) {
    try {
      parsedWindowRange = parseWindowRange(input.windowRange, windows.length);
    } catch (err) {
      throw new NanoError('INVALID', err.message);
    }
  }
  const proxyActive = Boolean(preview && outSpec.proxy);
  const segKeys = windows.map(win => hashKey({
    v: RENDER_CACHE_VERSION, settings, encoder, preview, ...(proxyActive ? { proxy: 1 } : {}), width, height, fps, frames: win.frames,
    look: { ...ctx.look, absLut: undefined, lut: ctx.look.absLut ? fp(ctx.look.absLut) : null },
    pieces: piecesForWindow(win, resolvedClips, fps).map(p => {
      const c = resolvedClips[p.clip];
      const src = pieceSource(p, c, fps);
      return {
        src: fp(c.absSrc), from: Number(src.from.toFixed(6)), frames: p.frames, to: Number(src.to.toFixed(4)),
        speed: c.speed, ramp: c.ramp, at: Number(p.winStart.toFixed(4)), fade: c.transitionIn?.type === 'fadeblack' && p.starts ? c.transitionIn : null,
        dissolve: c.dissolveDur, xfade: c.xfade, fit: c.fit, focus: c.focus && [c.focus, c.focus.length > 1 ? p.localFrom : 0],
        motion: c.motion ? { ...c.motion, localFrom: Number(p.localFrom.toFixed(4)), d: c.clipDuration } : null,
        ...(c.align && { align: { ...c.align, localFrom: Number(p.localFrom.toFixed(4)) } }),
        look: c.look ? { grade: c.look.grade, adjust: c.look.adjust, lut: c.look.absLut ? fp(c.look.absLut) : null } : null,
        redactions: c.redactions.length ? c.redactions : null,
        overlays: c.overlays.map(o => ({ src: fp(o.absSrc), displayWidth: o.displayWidth, s: Number((c.timelineStart + o.start - win.start).toFixed(3)), e: Number((c.timelineStart + o.end - win.start).toFixed(3)), x: o.x, y: o.y, ...(o.still ? {} : { timing: 2 }) }))
      };
    }),
    ...(filmOverlays.length && { film: filmOverlays.filter(o => o.end > win.start && o.start < win.end)
      .map(o => ({ src: fp(o.absSrc), displayWidth: o.displayWidth, s: Number((o.start - win.start).toFixed(4)), e: Number((o.end - win.start).toFixed(4)), x: o.x, y: o.y })) }),
    cues: subtitle.burn ? windowCues(allCues, win).map(c => [c.start, c.end, c.text]) : [],
    texts: windowTexts(texts, win).map(t => ({ html: hashKey(textHtml(t, width, height), 16), s: Number((t.start - win.start).toFixed(4)), e: Number((t.end - win.start).toFixed(4)), a: t.animation, f: t.fade })),
    sub: subtitle.burn ? { mode: subMode, ass: hasAssFilter, opts: subtitle.assOptions } : null
  }));

  const budgetMs = callBudgetMs({ finish });
  const segFiles = segKeys.map(k => path.join(renderDir, `v-${k}.mp4`));
  let rendered = 0;
  const subtitleEngine = !subtitle.burn ? subMode
    : (hasAssFilter ? 'libass' : (locateTools().chrome ? 'chrome_png_overlay' : 'soft_srt_fallback'));
  const pending = phase => ({
    done: false,
    pending: true,
    ok: true,
    outputPath: outPath,
    phase,
    progress: {
      segmentsDone: segFiles.filter(f => fs.existsSync(f)).length,
      segmentsTotal: segFiles.length,
      renderedThisCall: rendered
    },
    next: 'Call ob_render again with the same arguments to continue; finished segments are reused.'
  });

  // The same segment or sound may be there from another output of this project (a copy under a new name, a version
  // with other music): take it from its folder.
  const borrow = file => {
    if (sharedCache || fs.existsSync(file)) return;
    const name = path.basename(file);
    for (const dir of siblingDirs) {
      const other = path.join(dir, name);
      if (!fs.existsSync(other)) continue;
      const tmp = path.join(renderDir, `.tmp-${process.pid}-${hashKey([Date.now(), Math.random()], 8)}-${name}`);
      try {
        try { fs.linkSync(other, tmp); } catch { fs.copyFileSync(other, tmp); }
        renameSafe(tmp, file);
        return;
      } catch {
        try { removeSafe(tmp); } catch {}
      }
    }
  };
  const siblingDirs = sharedCache ? [] : fs.readdirSync(path.dirname(renderDir), { withFileTypes: true })
    .filter(d => d.isDirectory()).map(d => path.join(path.dirname(renderDir), d.name)).filter(dir => dir !== renderDir);

  const rangeFrom = parsedWindowRange ? parsedWindowRange[0] : 0;
  const rangeTo = parsedWindowRange ? parsedWindowRange[1] : windows.length - 1;
  const missingIndices = [];
  for (let i = rangeFrom; i <= rangeTo; i++) {
    borrow(segFiles[i]);
    if (!fs.existsSync(segFiles[i])) missingIndices.push(i);
  }
  if (proxyActive && missingIndices.length > 0) {
    const proxyMemo = new Map();
    const proxyDims = new Map();
    for (const c of resolvedClips) {
      if (!proxyMemo.has(c.absSrc)) {
        proxyMemo.set(c.absSrc, await ensurePreviewProxy(c, width, height, projectDir));
      }
      const pFile = proxyMemo.get(c.absSrc);
      if (pFile) {
        c.proxySrc = pFile;
        if (c.redactions?.length) {
          if (!proxyDims.has(pFile)) {
            const pInfo = await probeMedia(pFile);
            proxyDims.set(pFile, pInfo.video?.width && pInfo.video?.height ? { w: pInfo.video.width, h: pInfo.video.height } : null);
          }
          const dims = proxyDims.get(pFile);
          if (dims) { c.proxyWidth = dims.w; c.proxyHeight = dims.h; }
        }
      }
    }
  }

  // Batch-render any uncached Chrome overlays (text layers & non-libass subtitles) in a single
  // headless Chrome session before parallel segment encoding starts, avoiding N cold starts.
  if (missingIndices.length > 0) {
    const neededTexts = new Set();
    const neededCues = [];
    for (const i of missingIndices) {
      for (const t of windowTexts(texts, windows[i])) neededTexts.add(t);
      if (subtitle.burn && !hasAssFilter) {
        neededCues.push(...windowCues(allCues, windows[i]));
      }
    }
    if (neededTexts.size > 0) {
      await prewarmTextPngs([...neededTexts], width, height, ctx.textDir, ctx.previewScale);
    }
    if (neededCues.length > 0) {
      await prewarmSubtitlePngs(neededCues, ctx.subDir, subtitle.pngOptions);
    }
  }

  const prepareAudio = async ({ checkBudget }) => {
    const { gains, warnings: levelWarnings } = await levelClips(resolvedClips, { match: tl.audio?.levelMatch, projectDir });
    const voiceChains = [];
    for (const [i, c] of resolvedClips.entries()) {
      voiceChains.push(await (c.absDub ? chainOf(c.absDub, c.dub.duration, gains[i])
        : chainOf(c.audioMode === 'original' && c.hasAudio ? c.absSrc : null, c.sourceDuration, gains[i])));
    }
    const voiceoverChains = [];
    if (enhance) for (const v of voiceoverList) voiceoverChains.push(await chainOf(v.absSrc, (await probeMedia(v.absSrc)).duration));
    const audioKey = hashKey({
      v: SOUND_CACHE_VERSION, total: totalDuration, ...(enhance && { voiceChains, voiceoverChains }),
      clips: resolvedClips.map(c => ({ src: c.hasAudio ? fp(c.absSrc) : null, dub: c.absDub ? fp(c.absDub) : null, mode: c.audioMode, a: c.trimStart, b: c.trimEnd, speed: c.speed, ramp: c.ramp, at: c.timelineStart, d: c.clipDuration, j: c.lead, l: c.tail, x: c.dissolveDur })),
      audio: tl.audio || null,
      ...(gains.some(Boolean) ? { gains } : {}),
      bgm: bgmList.map(b => ({ src: fp(b.absSrc), volume: b.volume, ducking: b.ducking,
        from: b.from, start: b.start, end: b.end, fadeIn: b.fadeIn, fadeOut: b.fadeOut })),
      voiceover: voiceoverList.map(v => ({ src: fp(v.absSrc), at: v.at, volume: v.volume, fadeIn: v.fadeIn, fadeOut: v.fadeOut })),
      sfx: sfxList.map(s => ({ src: fp(s.absSrc), at: s.at, volume: s.volume }))
    });
    const audioFile = path.join(renderDir, `a-${audioKey}.m4a`);
    const levelsFile = path.join(renderDir, `a-${audioKey}.json`);
    borrow(levelsFile);
    borrow(audioFile);
    if (!fs.existsSync(audioFile)) {
      if (checkBudget && rendered > 0 && Date.now() - startedAt > budgetMs) {
        return { pending: true, gains, levelWarnings, audioFile, levelsFile };
      }
      const tmpA = path.join(renderDir, `.tmp-${process.pid}-audio-${hashKey([Date.now(), Math.random()], 6)}.m4a`);
      const stems = { voice: `${tmpA}.voice.f32`, music: `${tmpA}.music.f32`, rate: STEM_RATE };
      try {
        await mixAudio({ ...ctx, gains, voiceChains, voiceoverChains, stems }, tmpA);
        const balance = stems.voice && fs.existsSync(stems.music)
          ? musicBelowVoice(...[stems.voice, stems.music].map(f => new Float32Array(new Uint8Array(fs.readFileSync(f)).buffer)), await spokenRanges()) : null;
        writeJsonCache(levelsFile, { balance });
        renameSafe(tmpA, audioFile);
      } finally {
        for (const f of [tmpA, stems.voice, stems.music]) { try { removeSafe(f); } catch {} }
      }
    }
    return { pending: false, gains, levelWarnings, audioFile, levelsFile };
  };

  // Overlap audio loudness + mix with video segment encoding when the call budget is ample (skip in chunk worker mode).
  const parallelAudioPromise = (!parsedWindowRange && missingIndices.length > 0 && (!Number.isFinite(budgetMs) || budgetMs >= 20_000))
    ? prepareAudio({ checkBudget: false })
    : null;
  if (parallelAudioPromise) parallelAudioPromise.catch(() => {});

  const concurrency = planSegmentConcurrency({
    encoder,
    pendingCount: missingIndices.length,
    budgetMs
  });
  const x264Threads = encoder === 'libx264' && concurrency > 1 ? 2 : 0;

  let segResult;
  try {
    segResult = await runAdaptiveSegmentQueue({
      indices: missingIndices,
      concurrency,
      isHardware: encoder !== 'libx264',
      budgetMs,
      startedAt,
      encodeOne: async i => {
        const tmp = path.join(renderDir, `.tmp-${process.pid}-${i}-${hashKey([Date.now(), Math.random()], 8)}.mp4`);
        try {
          await encodeWindow(windows[i], ctx, encoder, tmp, { threads: x264Threads });
          renameSafe(tmp, segFiles[i]);
        } finally {
          try { removeSafe(tmp); } catch {}
        }
      }
    });
  } catch (err) {
    if (parallelAudioPromise) await parallelAudioPromise.catch(() => {});
    throw err;
  }
  rendered = segResult.rendered;

  if (segResult.fallbackToCpu) {
    if (parallelAudioPromise) await parallelAudioPromise.catch(() => {});
    throwIfCancelled();
    // Hardware encoder failed even after lowering concurrency: switch the whole render to libx264 so every segment matches.
    encoder = 'libx264';
    saveManifest();
    return renderTimeline(input, { finish, startedAt });
  }
  if (segResult.budgetHit) {
    if (parallelAudioPromise) await parallelAudioPromise.catch(() => {});
    return pending('video');
  }
  if (parsedWindowRange) {
    return {
      done: false,
      pending: true,
      ok: true,
      outputPath: outPath,
      phase: 'window_chunk',
      windowRange: parsedWindowRange,
      progress: {
        segmentsDone: segFiles.filter(f => fs.existsSync(f)).length,
        segmentsTotal: segFiles.length,
        renderedThisCall: rendered
      },
      renderPlan: buildRenderPlan({ windows, keys: segKeys, width, height, fps, totalDuration, preview }),
      next: 'When all windows finish, call ob_render without windowRange to stitch and verify.'
    };
  }
  if (subtitle.burn && subtitleEngine === 'soft_srt_fallback') {
    warnings.push('当前 FFmpeg 未编译 libass 且本机无 Chrome，字幕已回退为外挂 SRT（.srt）');
  }

  const audioResult = parallelAudioPromise
    ? await parallelAudioPromise
    : await prepareAudio({ checkBudget: true });
  warnings.push(...audioResult.levelWarnings);
  ctx.gains = audioResult.gains;
  const { audioFile, levelsFile } = audioResult;
  if (audioResult.pending) return pending('audio');

  // Leave time to watch the result: about 1/10 of its length for 1080p.
  if (rendered > 0 && Date.now() - startedAt + totalDuration * 100 > budgetMs) return pending('check');

  // Mux: concat video segments without re-encoding, add the mixed audio. The list is opened by name from
  // its own folder: FFmpeg resolves entries against the list's path and drops everything after a '#' in it.
  let compressed = false;
  let fidelity = null;
  const tmpOut = tempOutputSibling(outPath, '.mp4');
  let preCompressRef = null;
  try {
    const listFile = path.join(renderDir, `.concat-${process.pid}.txt`);
    writeConcatList(listFile, segFiles);
    try {
      await runFfmpeg([
        '-nostdin', '-v', 'error', '-y',
        '-f', 'concat', '-safe', '0', '-i', path.basename(listFile),
        '-i', audioFile,
        '-map', '0:v:0', '-map', '1:a:0',
        '-c', 'copy',
        '-t', totalDuration.toFixed(3),
        '-movflags', '+faststart',
        tmpOut
      ], { step: 'ob_render_mux', timeoutMs: 10 * 60_000, cwd: renderDir });
    } finally {
      try { removeSafe(listFile); } catch {}
    }
    if (!preview && maxMB != null) {
      const limit = Math.floor(maxMB * 1e6);
      if (fs.statSync(tmpOut).size > limit) {
        preCompressRef = tempOutputSibling(outPath, '.pre.mp4');
        fs.copyFileSync(tmpOut, preCompressRef);
      }
      compressed = await limitSize(tmpOut, audioFile, totalDuration, maxMB);
      if (compressed && preCompressRef && fs.existsSync(preCompressRef)) {
        fidelity = await measureFidelity(preCompressRef, tmpOut, { vmaf: Boolean(outSpec.minVmaf) });
      }
    }
    commitTempOutput(tmpOut, outPath);
  } catch (err) {
    try { removeSafe(tmpOut); } catch {}
    throw err;
  } finally {
    if (preCompressRef) try { removeSafe(preCompressRef); } catch {}
  }

  // Keep only what the current timeline uses, so the cache stays bounded per output (never prune shared cache).
  if (!sharedCache) {
    const keep = new Set([...segFiles, audioFile, levelsFile, manifestPath].map(f => path.basename(f)).concat(['text', 'subs']));
    for (const name of fs.readdirSync(renderDir)) {
      if (!keep.has(name)) {
        try { removeSafe(path.join(renderDir, name)); } catch {}
      }
    }
  }

  const srtPath = writeSrt();
  const { nlePath, nleInstalledPath } = nleFormat ? await exportProject() : { nlePath: null, nleInstalledPath: null };

  // Post-flight verification
  const finalInfo = await probeMedia(outPath);
  const qcWarnings = [...warnings];
  if (compressed && (outSpec.quality || outSpec.crf != null)) qcWarnings.push('为满足 maxMB 已按码率重压，详见 encoding');
  if (!finalInfo.video || !finalInfo.audio) qcWarnings.push('成片缺少视频轨或音频轨');
  const left = nlePath ? missingInProject() : null;
  if (left) qcWarnings.push(left);
  if (Math.abs((finalInfo.duration || 0) - totalDuration) > 0.6) {
    qcWarnings.push(`成片实际时长 ${(finalInfo.duration || 0).toFixed(2)}s 与预期 ${totalDuration.toFixed(2)}s 存在偏差`);
  }
  let decodeOk = true;
  let filmAlerts = [];
  let measured;
  if (finalInfo.video) {
    try {
      // Same segments and sound: same film, so an unchanged re-render is not watched twice.
      const signals = await cachedJson(projectDir, 'analysis', { kind: 'film', v: 5, ...(visualReview && { visualReview: 1 }), compressed: compressed ? fileFingerprint(outPath) : false, parts: [...segFiles, audioFile].map(f => path.basename(f)) }, async () => {
        const seen = await scanFilm(outPath, { visualReview, timeoutMs: finish ? 15 * 60_000 : 90_000 });
        decodeOk = seen.decodeOk;
        need(decodeOk, seen.decodeError); // never cache a broken file
        return seen;
      });
      measured = signals;
      const analyzed = analyzeFilm(signals, {
        clips: resolvedClips.map(c => ({
          start: c.timelineStart, end: c.timelineStart + c.clipDuration, hasAudio: c.hasAudio, ...c.traits,
          mute: c.audioMode === 'mute', dipIn: c.transitionIn?.type === 'dipblack' || c.transitionIn?.type === 'fadeblack'
        })),
        texts,
        expectsAudio: Boolean(bgmList.length || voiceoverList.length || sfxList.length || resolvedClips.some(c => c.absDub || (c.hasAudio && c.audioMode !== 'mute')))
      });
      qcWarnings.push(...analyzed.warnings);
      filmAlerts = analyzed.alerts;
    } catch (err) {
      qcWarnings.push(decodeOk ? `成片复查没有完成，请自己看一遍：${err.message}` : `成片解码出错，请重新渲染：${err.message}`);
    }
  }
  // Is the voice as loud against the music, and as much in time with the picture, as it should be?
  const balance = readJsonCache(levelsFile)?.balance;
  if (balance && balance.voiceOverMusicDb < MUSIC_TOO_CLOSE) {
    qcWarnings.push(`说话时配乐只比人声低 ${balance.voiceOverMusicDb} dB，可能听不清，请调低 bgm.volume 或打开 ducking`);
  }
  let voiceSync = null;
  if (finalInfo.video && finalInfo.audio && decodeOk) {
    const own = resolvedClips.flatMap((c, i) => (c.audioMode === 'original' && c.hasAudio && !c.absDub && !c.ramp && !c.scriptedSilent && Math.abs(c.speed - 1) < 0.005
      ? [{ n: i + 1, file: c.absSrc, from: c.trimStart, to: c.trimEnd, at: c.timelineStart }] : []));
    try {
      if (own.length) {
        voiceSync = (await cachedJson(projectDir, 'analysis', { kind: 'voice_sync', v: 1, sound: path.basename(audioFile), compressed: Boolean(compressed), start: finalInfo.video.start, clips: own.map(c => [c.from, c.to, c.at]) },
          async () => ({ found: await measureVoiceSync(outPath, own, { pictureStart: finalInfo.video.start }) }))).found;
      }
    } catch (err) {
      throwIfCancelled();
      qcWarnings.push(`口型偏移没有测成：${err.message}`);
    }
    if (voiceSync && Math.abs(voiceSync.maxOffsetMs) > LIP_OFFSET_MS) {
      qcWarnings.push(`第 ${voiceSync.clip} 段的声音比画面${voiceSync.maxOffsetMs > 0 ? '晚' : '早'} ${Math.abs(voiceSync.maxOffsetMs)} 毫秒，口型会对不上`);
    }
  }
  let sharpness;
  if (detailCheck && finalInfo.video && decodeOk) {
    const detail = await scanDetail(outPath, finalInfo, detailCheck);
    sharpness = detail.sharpness;
    for (const issue of detail.issues) {
      qcWarnings.push(issue.code + ' ' + issue.msg);
      if (issue.range) {
        const [start,end] = issue.range;
        filmAlerts.push({ label:'FOCUS', start, end, at:(start+end)/2 });
      }
    }
  }
  if (visualReview) {
    // The plan already names what a gap between overlays shows.
    if (measured?.visualIssues) visualIssues.push(...measured.visualIssues.filter(m => m.code !== 'FLASH_FRAMES'
      || !flashes.some(f => f.start < m.end + 0.1 && f.end > m.start - 0.1)));
    else visualIssues.push({ code: 'UNMEASURED' });
    for (const issue of visualIssues) {
      if (issue.start == null) continue;
      filmAlerts.push({ label: issue.code === 'LOW_CHANGE' ? 'HOLD' : issue.code === 'REUSED_RANGE' ? 'REUSE'
        : ['OVERLAY_GAP', 'OVERLAY_BLINK', 'FLASH_FRAMES'].includes(issue.code) ? 'FLASH' : 'TEXT', start: issue.start, end: issue.end,
        at: (issue.start + issue.end) / 2 });
    }
  }
  let verifySheet = null;
  const explicitVerifySheet = typeof outSpec.verifySheet === 'string';
  const sheetMarks = filmAlerts.length
    ? filmAlerts
    : (explicitVerifySheet && resolvedClips.length
      ? (() => {
          const maxTiles = Math.min(12, resolvedClips.length);
          const endBound = Math.max(0.05, (finalInfo.duration || totalDuration) - 0.05);
          const picked = [];
          for (let i = 0; i < maxTiles; i++) {
            const idx = maxTiles === 1 ? 0 : Math.round((i * (resolvedClips.length - 1)) / (maxTiles - 1));
            const c = resolvedClips[idx];
            picked.push({
              label: String(c.id || `CLIP${idx + 1}`),
              at: Math.max(0, Math.min(endBound, c.timelineStart + c.clipDuration / 2))
            });
          }
          return picked;
        })()
      : []);
  if (outSpec.verifySheet && sheetMarks.length && finalInfo.video && decodeOk) {
    const sheetTarget = explicitVerifySheet
      ? resolveSafePath(outSpec.verifySheet, { cwd: projectDir })
      : resolveSafePath(`${outPath.slice(0, outPath.length - path.extname(outPath).length)}.alerts.jpg`, { cwd: projectDir });
    assertDistinctOutput(sheetTarget, [outPath, ...allInputPaths, ...[srtPath, nlePath].filter(Boolean)]);
    verifySheet = await buildAlertContactSheet(outPath, sheetMarks, sheetTarget, {
      width: finalInfo.video.width || width,
      height: finalInfo.video.height || height
    });
  }
  // The file can be intact while a take in it still waits for a look: say so, without blocking.
  qcWarnings.push(...unresolvedTakeWarnings(pieces));
  const minSsim = outSpec.minSsim != null ? Number(outSpec.minSsim) : (compressed ? 0.9 : null);
  const minVmaf = outSpec.minVmaf != null ? Number(outSpec.minVmaf) : null;
  const checks = deliveryChecks({
    width, height, fps: Number(outSpec.fps ?? fps), duration: totalDuration,
    maxSeconds, maxMB: preview ? null : maxMB, maxTruePeakDb,
    lufs: Number.isFinite(tl.audio?.loudnorm) ? tl.audio.loudnorm : null,
    minSsim, minVmaf
  }, finalInfo, { ...(measured || {}), ...(fidelity || {}) });
  for (const c of checks.deliveryChecks) {
    if (c.result === 'fail') qcWarnings.push(`交付未达标 ${c.name}：目标 ${c.target}，实测 ${c.actual}`);
    if (c.result === 'unmeasured') qcWarnings.push(`交付未测得 ${c.name}：目标 ${c.target}`);
  }
  const timelineRev = input.timelinePath
    ? revisionOf(readTextFile(resolveSafePath(input.timelinePath)))
    : revisionOf(JSON.stringify(tl));
  const deliveryManifest = {
    outputDigest: contentDigest(outPath),
    timelineRev,
    encoder: compressed ? 'libx264' : encoder,
    compressed: Boolean(compressed),
    inputs: [...new Set(resolvedClips.map(c => c.absSrc))].map(f => ({ file: path.basename(f), digest: fp(f) })),
    unresolvedMarkers: (Array.isArray(tl.markers) ? tl.markers : []).filter(m => m && !m.resolved).length,
    ...(fidelity ? { fidelity } : {})
  };

  return {
    done: true,
    ok: Boolean(finalInfo.video && finalInfo.audio && finalInfo.duration > 0 && decodeOk),
    preview,
    outputPath: outPath,
    srtPath,
    nlePath,
    ...(nleInstalledPath ? { nleInstalledPath } : {}),
    ...(verifySheet ? { verifySheet } : {}),
    ...(visualReview && { visualIssues }),
    duration: Number((finalInfo.duration || 0).toFixed(3)),
    res: finalInfo.video ? `${finalInfo.video.width}x${finalInfo.video.height}` : `${width}x${height}`,
    fps: finalInfo.video?.fps ?? fps,
    sizeBytes: finalInfo.sizeBytes,
    encoder: compressed ? 'libx264' : encoder,
    ...(sharpness && { sharpness }),
    ...(fidelity && { fidelity }),
    encoding: effectiveEncoding(encoder, settings, compressed),
    ...(compressed && { compressed: true }),
    ...checks,
    manifest: deliveryManifest,
    ...(framing.length && { framing }),
    subtitleEngine,
    cueCount: allCues.length,
    ...(cueSync && { cueSync }),
    ...(balance && { balance }),
    ...(voiceSync && { voiceSync }),
    segments: { total: segFiles.length, renderedThisCall: rendered, reused: segFiles.length - rendered },
    verified: Boolean(finalInfo.video && finalInfo.audio && measured?.decodeOk),
    qcWarnings
  };
}
