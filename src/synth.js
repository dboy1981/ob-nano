// ob_synth: Zero-video-API local synthesis (2.5D motion, headless HTML motion, animatic, offline TTS, procedural score & SFX).
import { cueTrack, isMaterial } from './sound-design.js';
import { shootProduct } from './product.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BT709_TAGS, bt709Filter, locateTools, probeMedia, runBinary, runFfmpeg, runFfmpegWithCodecFallback, synthTag, writeConcatList } from './ffmpeg.js';
import { captureHtmlStill, htmlWithLinkedScripts, looksAnimated, needsCdpPage, renderHtmlMotion, shouldAnimateHtml } from './html-motion.js';
import { KOKORO_VOICE, defaultKokoroVoice, kokoroSpeak } from './kokoro.js';
import { resolveRecipeParams, validateMotionRecipe } from './motion-recipe.js';
import { buildPptxBuffer, deckFromShots, normalizeDeck, parsePptxBuffer, renderDeckContactSheetHtml, renderDeckHtml, renderSlideHtml } from './pptx.js';
import { NanoError, assertDistinctOutput, atomicWriteFile, commitTempOutput, need, readJsonFile, removeSafe, resolveSafePath, tempOutputSibling, withTempDir } from './security.js';
import { LAST_BREATH, measureDub } from './sound.js';
import { formatSrt } from './subtitles.js';
import { fileNameOf, loadShots } from './takes.js';
import { transcribeMedia } from './transcribe.js';

export function resolveCanvasSize(aspect = '9:16', resolution = '1080p') {
  const shortSide = resolution === '540p' ? 540 : (resolution === '720p' ? 720 : 1080);
  if (aspect === '16:9') return { width: Math.round(shortSide * 16 / 9), height: shortSide };
  if (aspect === '3:4') return { width: shortSide, height: Math.round(shortSide * 4 / 3 / 2) * 2 };
  if (aspect === '4:3') return { width: Math.round(shortSide * 4 / 3 / 2) * 2, height: shortSide };
  if (aspect === '21:9') return { width: Math.round(shortSide * 21 / 9 / 2) * 2, height: shortSide };
  if (aspect === '1:1') return { width: shortSide, height: shortSide };
  if (aspect === '4:5') return { width: shortSide, height: Math.round(shortSide * 5 / 4 / 2) * 2 };
  return { width: shortSide, height: Math.round(shortSide * 16 / 9) };
}

function zoompanExpr(motion, totalFrames, w, h, fps) {
  const n = Math.max(2, totalFrames);
  const f = `on/${n}`;
  if (motion === 'zoom_out') {
    return `zoompan=z='max(1.0,1.12-0.12*${f})':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${w}x${h}:fps=${fps}`;
  }
  if (motion === 'pan_left') {
    return `zoompan=z='1.12':d=1:x='(iw-iw/zoom)*(1-${f})':y='ih/2-(ih/zoom/2)':s=${w}x${h}:fps=${fps}`;
  }
  if (motion === 'pan_right') {
    return `zoompan=z='1.12':d=1:x='(iw-iw/zoom)*${f}':y='ih/2-(ih/zoom/2)':s=${w}x${h}:fps=${fps}`;
  }
  if (motion === 'breathe') {
    return `zoompan=z='1.04+0.03*sin(2*PI*${f})':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${w}x${h}:fps=${fps}`;
  }
  // zoom_in / auto
  return `zoompan=z='min(1.14,1.0+0.12*${f})':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${w}x${h}:fps=${fps}`;
}

function buildSfxExpr(kind, dur) {
  const d = Math.max(0.2, Math.min(30, dur));
  if (kind === 'heartbeat') {
    return `aevalsrc='(sin(2*PI*52*t)*exp(-14*mod(t,0.85))+0.6*sin(2*PI*46*t)*exp(-16*mod(t+0.62,0.85)))*0.7':s=48000:d=${d}`;
  }
  if (kind === 'whoosh') {
    return `anoisesrc=color=pink:a=0.5:r=48000:d=${d},bandpass=f=650:width_type=h:w=500,afade=t=in:st=0:d=${(d * 0.4).toFixed(2)},afade=t=out:st=${(d * 0.5).toFixed(2)}:d=${(d * 0.5).toFixed(2)}`;
  }
  if (kind === 'impact') {
    return `aevalsrc='(sin(2*PI*(95*exp(-6*t)+32)*t)*exp(-5.5*t)+0.25*sin(2*PI*180*t)*exp(-12*t))*0.9':s=48000:d=${d}`;
  }
  if (kind === 'chime') {
    return `aevalsrc='(0.5*sin(2*PI*880*t)+0.3*sin(2*PI*1320*t)+0.2*sin(2*PI*1760*t))*exp(-2.8*t)':s=48000:d=${d}`;
  }
  // rain / ambience
  return `anoisesrc=color=brown:a=0.18:r=48000:d=${d},lowpass=f=1800,highpass=f=140,afade=t=in:st=0:d=0.3,afade=t=out:st=${Math.max(0, d - 0.3).toFixed(2)}:d=0.3`;
}

function soundCodec(ext) {
  if (ext === '.m4a' || ext === '.aac') return ['-c:a','aac','-b:a','160k'];
  if (ext === '.mp3') return ['-c:a','libmp3lame','-b:a','192k'];
  return ['-c:a','pcm_s16le'];
}

function buildScoreExpr(style, dur, bpm = 96) {
  const d = Math.max(1, Math.min(180, dur));
  const beat = 60 / Math.max(50, Math.min(180, Number(bpm) || 96));
  const chords = {
    suspense: [110, 130.81, 155.56, 207.65],
    guofeng: [146.83, 164.81, 220, 293.66],
    cinematic: [130.81, 196, 246.94, 261.63],
    lofi: [174.61, 220, 261.63, 329.63],
    piano: [261.63, 329.63, 392, 523.25]
  };
  const notes = chords[style] || chords.cinematic;
  const sub = (notes[0] / 2).toFixed(2);
  const terms = [
    `0.22*sin(2*PI*${notes[0]}*t)*(0.6+0.4*sin(2*PI*t/${(beat * 4).toFixed(3)}))`,
    `0.16*sin(2*PI*${notes[1]}*t)*exp(-1.5*mod(t,${(beat * 2).toFixed(3)}))`,
    `0.13*sin(2*PI*${notes[2]}*t)*exp(-2.2*mod(t+${beat.toFixed(3)},${(beat * 2).toFixed(3)}))`,
    `0.10*sin(2*PI*${notes[3]}*t)*(0.5+0.5*cos(2*PI*t/${(beat * 8).toFixed(3)}))`
  ];
  if (style === 'guofeng' || style === 'cinematic' || style === 'suspense') {
    // Low bowed drone + gentle fifth overtone gives documentary warmth without external samples.
    terms.push(
      `0.16*sin(2*PI*${sub}*t+0.07*sin(2*PI*4.6*t))*(0.55+0.45*sin(2*PI*t/${(beat * 12).toFixed(3)}))`,
      `0.07*sin(2*PI*${(notes[0] * 1.5).toFixed(2)}*t+0.05*sin(2*PI*4.8*t))*(0.5+0.5*sin(2*PI*t/${(beat * 10).toFixed(3)}))`
    );
  }
  const expr = terms.join('+');
  return `aevalsrc='${expr}':s=48000:d=${d},lowpass=f=2400,afade=t=in:st=0:d=0.6,afade=t=out:st=${Math.max(0, d - 1.0).toFixed(2)}:d=1.0`;
}

function normalizeVerifyText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function charEditDistance(a, b) {
  const xs = [...a];
  const ys = [...b];
  if (!xs.length) return ys.length;
  if (!ys.length) return xs.length;
  let prev = Array.from({ length: ys.length + 1 }, (_, j) => j);
  for (let i = 1; i <= xs.length; i++) {
    const cur = [i];
    for (let j = 1; j <= ys.length; j++) {
      const cost = xs[i - 1] === ys[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[ys.length];
}

const TTS_PAUSE = 0.3;

// engine (CLI/back-compat) > voice naming (zf_xiaobei = Kokoro, zh-CN-…Neural = Edge) > the
// best installed engine: Kokoro (offline, open weights) > edge-tts (online) > macOS say.
export function pickTtsEngine(input, tools) {
  const wanted = input.engine && input.engine !== 'auto' ? input.engine
    : KOKORO_VOICE.test(input.voice || '') ? 'kokoro'
      : /^[a-z]{2,3}-[A-Z]{2,3}-/.test(input.voice || '') ? 'edge-tts'
        : input.voice && tools.say ? 'macos-say' // any other name (Tingting) is a system voice
          : null;
  const have = { kokoro: tools.kokoro, 'edge-tts': tools.edgeTts, 'macos-say': tools.say };
  if (wanted) {
    need(Object.hasOwn(have, wanted), `未知 TTS 引擎：${wanted}（可用：kokoro, edge-tts, macos-say）`);
    if (!have[wanted]) {
      throw new NanoError('TOOL_MISSING', wanted === 'kokoro'
        ? '未配置 Kokoro：设置 OB_NANO_KOKORO_PYTHON 指向已安装 kokoro 的 Python，或建立 ~/.ob-nano/kokoro 虚拟环境'
        : `本机未检测到 ${wanted}`, { tool: wanted });
    }
    return wanted;
  }
  const found = ['kokoro', 'edge-tts', 'macos-say'].find(e => have[e]);
  if (!found) throw new NanoError('TOOL_MISSING', '本机未检测到可用 TTS（Kokoro、edge-tts 或 macOS say）', { tool: 'tts' });
  return found;
}

async function speakLine(engine, tools, text, voice, dir, i) {
  if (engine === 'edge-tts') {
    const file = path.join(dir, `edge_${i}.mp3`);
    await runBinary(tools.edgeTts, ['--voice', voice || 'zh-CN-YunxiNeural', '--text', text, '--write-media', file],
      { step: 'edge_tts', timeoutMs: 60_000 });
    return file;
  }
  const file = path.join(dir, `say_${i}.aiff`);
  const args = ['-o', file];
  if (voice) args.push('-v', voice);
  args.push(text);
  await runBinary(tools.say, args, { step: 'macos_say', timeoutMs: 60_000 });
  return file;
}

// Concatenate per-line takes with a short pause; inputs are referenced by name only (cwd = dir).
async function joinLines(files, dir) {
  const segments = [];
  let t = 0;
  for (let i = 0; i < files.length; i++) {
    const d = (await probeMedia(files[i])).audio?.duration || 0;
    if (i) t += TTS_PAUSE;
    segments.push([t, t + d]);
    t += d;
  }
  const graph = files.map((_, i) => `[${i}:a]aresample=24000,aformat=sample_fmts=fltp:channel_layouts=mono,atrim=duration=${segments[i][1] - segments[i][0]}${i < files.length - 1 ? `,apad=pad_dur=${TTS_PAUSE}` : ''}[l${i}]`).join(';') +
    ';' + files.map((_, i) => `[l${i}]`).join('') + `concat=n=${files.length}:v=0:a=1[out]`;
  const file = 'lines.wav';
  await runFfmpeg(['-nostdin', '-v', 'error', '-y', ...files.flatMap(f => ['-i', path.basename(f)]),
    '-filter_complex', graph, '-map', '[out]', '-c:a', 'pcm_s16le', file], { step: 'tts_join', timeoutMs: 120_000, cwd: dir });
  return { file: path.join(dir, file), segments };
}

function readOptionalCast(castPath, baseDir) {
  const candidates = castPath
    ? [resolveSafePath(castPath, { cwd: baseDir, mustExist: true })]
    : [path.join(baseDir, 'cast.json'), path.join(path.dirname(baseDir), 'cast.json')];
  for (const cf of candidates) {
    if (!fs.existsSync(cf)) continue;
    try {
      const raw = readJsonFile(cf);
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        return { path: cf, data: raw };
      }
    } catch {}
  }
  return { path: null, data: null };
}

function collectDeckImageRefs(deck) {
  const refs = [];
  const push = v => {
    if (!v) return;
    const s = typeof v === 'object' ? (v.src || v.path) : v;
    if (typeof s === 'string' && s.trim() && !/^(data:|https?:)/i.test(s.trim())) refs.push(s.trim());
  };
  for (const s of (deck.slides || [])) {
    push(s.image);
    for (const it of (s.images || [])) push(it);
    for (const c of (s.cards || [])) push(c?.image);
    push(s.left?.image);
    push(s.right?.image);
    for (const col of (s.columns || [])) push(col?.image);
  }
  return refs;
}

async function synthPptDeck(input, out) {
  const ext = path.extname(out).toLowerCase();
  const validExts = ['.pptx', '.html', '.htm', '.mp4', '.json', '.jpg', '.jpeg', '.png'];
  need(validExts.includes(ext), `ppt 模式输出扩展名须为 ${validExts.join(' / ')}`);

  const inputPaths = [];
  let baseDir = process.cwd();
  let rawDeck = null;
  let cleanupDir = null;

  try {
    if (input.deck && typeof input.deck === 'object') {
      rawDeck = input.deck;
    } else if (input.deckPath) {
      const srcPath = resolveSafePath(input.deckPath, { mustExist: true });
      inputPaths.push(srcPath);
      baseDir = path.dirname(srcPath);
      const srcExt = path.extname(srcPath).toLowerCase();
      if (srcExt === '.pptx') {
        cleanupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-ppt-in-'));
        rawDeck = parsePptxBuffer(fs.readFileSync(srcPath), { extractMediaDir: cleanupDir });
      } else {
        const parsed = readJsonFile(srcPath);
        if (Array.isArray(parsed) || (parsed && Array.isArray(parsed.shots) && !Array.isArray(parsed.slides))) {
          const cast = readOptionalCast(input.castPath, baseDir);
          if (cast.path) inputPaths.push(cast.path);
          rawDeck = deckFromShots(parsed, cast.data, { aspect: input.aspect });
        } else {
          rawDeck = parsed;
        }
      }
    } else if (input.shotsPath) {
      const shotsFile = resolveSafePath(input.shotsPath, { mustExist: true });
      inputPaths.push(shotsFile);
      baseDir = path.dirname(shotsFile);
      const parsed = readJsonFile(shotsFile);
      const cast = readOptionalCast(input.castPath, baseDir);
      if (cast.path) inputPaths.push(cast.path);
      rawDeck = deckFromShots(parsed, cast.data, { aspect: input.aspect });
    } else {
      need(false, 'ppt 模式需要提供 deck、deckPath（deck.json / shots.json / .pptx）或 shotsPath');
    }

    const mergedDeck = {
      ...rawDeck,
      ...(input.aspect ? { aspect: input.aspect } : {}),
      ...(Number(input.duration) > 0 ? { defaultDuration: Number(input.duration) } : {})
    };
    let deck;
    try {
      deck = normalizeDeck(mergedDeck);
    } catch (err) {
      throw new NanoError('INVALID', err.message);
    }

    const extraRoots = cleanupDir ? [cleanupDir] : [];
    const resolveImage = (imgStr, dir) => resolveSafePath(imgStr, { cwd: dir || baseDir, extraAllowedRoots: extraRoots });
    for (const ref of collectDeckImageRefs(deck)) {
      inputPaths.push(resolveImage(ref, baseDir));
    }
    assertDistinctOutput(out, inputPaths);

    if (ext === '.pptx') {
      const built = buildPptxBuffer(deck, { baseDir, resolveImage });
      const tmp = tempOutputSibling(out, '.pptx');
      try {
        fs.writeFileSync(tmp, built.buffer);
        commitTempOutput(tmp, out);
      } catch (err) {
        try { removeSafe(tmp); } catch {}
        throw err;
      }
      return {
        mode: 'ppt',
        format: 'pptx',
        out,
        slideCount: built.slideCount,
        res: `${deck.aspectInfo.pxW}x${deck.aspectInfo.pxH}`,
        ...(built.warnings.length ? { warnings: built.warnings } : {})
      };
    }

    if (ext === '.html' || ext === '.htm') {
      const html = renderDeckHtml(deck, { baseDir, embedImages: true, resolveImage });
      const tmp = tempOutputSibling(out, ext);
      try {
        fs.writeFileSync(tmp, html, 'utf8');
        commitTempOutput(tmp, out);
      } catch (err) {
        try { removeSafe(tmp); } catch {}
        throw err;
      }
      return {
        mode: 'ppt',
        format: 'html',
        out,
        slideCount: deck.slides.length,
        res: `${deck.aspectInfo.pxW}x${deck.aspectInfo.pxH}`
      };
    }

    if (ext === '.jpg' || ext === '.jpeg' || ext === '.png') {
      const tools = locateTools();
      const warnings = [];
      const sheet = renderDeckContactSheetHtml(deck, { baseDir, resolveImage });
      const tmp = tempOutputSibling(out, ext);
      try {
        await withTempDir('ppt_sheet', async dir => {
          const pngFile = path.join(dir, 'sheet.png');
          if (tools.chrome) {
            const htmlFile = path.join(dir, 'sheet.html');
            fs.writeFileSync(htmlFile, sheet.html, 'utf8');
            await runBinary(tools.chrome, [
              '--headless=new',
              '--disable-gpu',
              '--hide-scrollbars',
              `--window-size=${sheet.width},${sheet.height}`,
              `--screenshot=${pngFile}`,
              pathToFileURL(htmlFile).href
            ], { step: 'ppt_contact_sheet', timeoutMs: 60_000 });
            need(fs.existsSync(pngFile), 'Chrome 未生成 PPT 联系表截图');
          } else {
            warnings.push('未检测到 Chrome，已回退 FFmpeg 占位联系表');
            await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x111827:s=${sheet.width}x${sheet.height}:d=0.1`, '-frames:v', '1', pngFile],
              { step: 'ppt_sheet_fallback', timeoutMs: 30_000 });
          }
          if (ext === '.png') {
            fs.copyFileSync(pngFile, tmp);
          } else {
            await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-i', pngFile, '-q:v', '3', tmp],
              { step: 'ppt_sheet_jpg', timeoutMs: 30_000 });
          }
        });
        commitTempOutput(tmp, out);
      } catch (err) {
        try { removeSafe(tmp); } catch {}
        throw err;
      }
      return {
        mode: 'ppt',
        format: 'contact_sheet',
        out,
        slideCount: deck.slides.length,
        res: `${sheet.width}x${sheet.height}`,
        ...(warnings.length ? { warnings } : {})
      };
    }

    // Video (.mp4) or editable timeline (.json)
    const tools = locateTools();
    const fps = Math.max(12, Math.min(30, Number(input.fps) || 24));
    const { width, height } = resolveCanvasSize(deck.aspect || '16:9', input.resolution || '1080p');
    const warnings = [];
    const wantNarration = rawDeck.narrate !== false && deck.slides.some(s => s.notes);
    let ttsEngine = null;
    if (wantNarration) {
      try {
        ttsEngine = pickTtsEngine({ voice: input.voice }, tools);
      } catch (err) {
        if (input.voice) throw err;
        warnings.push('未检测到可用 TTS，已按默认时长静默生成幻灯片视频');
      }
    }
    if (!tools.chrome) {
      warnings.push('未检测到 Chrome，已回退 FFmpeg 基础画布渲染');
    }

    const renderSlideToPng = async (slideIdx, dir) => {
      const pngFile = path.join(dir, `slide_${String(slideIdx + 1).padStart(2, '0')}.png`);
      if (tools.chrome) {
        const htmlFile = path.join(dir, `slide_${String(slideIdx + 1).padStart(2, '0')}.html`);
        fs.writeFileSync(htmlFile, renderSlideHtml(deck, slideIdx, { baseDir, width, height, resolveImage }), 'utf8');
        await runBinary(tools.chrome, [
          '--headless=new',
          '--disable-gpu',
          '--hide-scrollbars',
          `--window-size=${width},${height}`,
          `--screenshot=${pngFile}`,
          pathToFileURL(htmlFile).href
        ], { step: 'ppt_chrome_slide', timeoutMs: 45_000 });
        need(fs.existsSync(pngFile), `Chrome 未生成第 ${slideIdx + 1} 页截图`);
        return pngFile;
      }
      // Headless fallback without Chrome: themed canvas (or primary slide image scaled onto themed canvas).
      const bgHex = '0x' + String(deck.slides[slideIdx].bg || deck.theme.bg).replace(/^#/, '');
      const slideImgRef = deck.slides[slideIdx].image || deck.slides[slideIdx].images?.[0]?.src || deck.slides[slideIdx].images?.[0];
      const slideImgPath = slideImgRef ? resolveImage(typeof slideImgRef === 'object' ? slideImgRef.src : slideImgRef, baseDir) : null;
      if (slideImgPath && fs.existsSync(slideImgPath)) {
        const vf = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:${bgHex}`;
        await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-i', slideImgPath, '-vf', vf, '-frames:v', '1', pngFile],
          { step: 'ppt_fallback_img', timeoutMs: 30_000 });
      } else {
        await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${bgHex}:s=${width}x${height}:d=0.1`, '-frames:v', '1', pngFile],
          { step: 'ppt_fallback_bg', timeoutMs: 30_000 });
      }
      return pngFile;
    };

    const synthSlideAudio = async (notes, dir, idx) => {
      if (!ttsEngine || !notes) return null;
      const lines = notes.split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(0, 40);
      if (!lines.length) return null;
      let rawAudio;
      if (ttsEngine === 'kokoro') {
        const v = input.voice || defaultKokoroVoice(notes);
        rawAudio = (await kokoroSpeak({ python: tools.kokoro, lines, voice: v, pause: TTS_PAUSE, dir })).file;
      } else {
        const files = [];
        for (let k = 0; k < lines.length; k++) {
          files.push(await speakLine(ttsEngine, tools, lines[k], input.voice, dir, idx * 100 + k));
        }
        rawAudio = files.length === 1 ? files[0] : (await joinLines(files, dir)).file;
      }
      const norm = path.join(dir, `voice_${String(idx + 1).padStart(2, '0')}.wav`);
      await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-i', rawAudio, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', norm],
        { step: 'ppt_tts_norm', timeoutMs: 60_000 });
      const info = await probeMedia(norm);
      return { file: norm, duration: info.audio?.duration || info.duration || 0 };
    };

    if (ext === '.json') {
      const outDir = path.dirname(out);
      const stem = path.basename(out, ext);
      const assetsFolderName = `${stem}_slides`;
      const assetsDir = path.join(outDir, assetsFolderName);
      fs.mkdirSync(assetsDir, { recursive: true });
      const timelineClips = [];
      let totalDuration = 0;

      await withTempDir('ppt_timeline', async dir => {
        for (let i = 0; i < deck.slides.length; i++) {
          const slide = deck.slides[i];
          const num = String(i + 1).padStart(2, '0');
          const png = await renderSlideToPng(i, dir);
          const voiceRes = await synthSlideAudio(slide.notes, dir, i);
          const dur = Number(Math.max(
            slide.duration || deck.defaultDuration,
            voiceRes ? voiceRes.duration + 0.6 : 0
          ).toFixed(3));
          const clipName = `slide_${num}.mp4`;
          const clipOut = path.join(assetsDir, clipName);
          const tmpClip = tempOutputSibling(clipOut, '.mp4');
          const vf = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,fps=${fps}`;
          try {
            await runFfmpegWithCodecFallback(codec => {
              const args = ['-nostdin', '-v', 'error', '-y', '-loop', '1', '-t', dur.toFixed(3), '-i', path.basename(png)];
              if (voiceRes) {
                args.push('-i', path.basename(voiceRes.file));
                args.push('-filter_complex', `[0:v]${vf}[v];[1:a]adelay=250|250,apad=whole_dur=${dur.toFixed(3)}[a]`, '-map', '[v]', '-map', '[a]');
              } else {
                // Gentle room tone prevents loudnorm NaNs in downstream ob_render audio mix.
                args.push('-f', 'lavfi', '-t', dur.toFixed(3), '-i', `anoisesrc=color=brown:a=0.002:r=48000:d=${dur.toFixed(3)}`, '-vf', vf, '-map', '0:v:0', '-map', '1:a:0');
              }
              args.push(...codec, '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-t', dur.toFixed(3), '-movflags', '+faststart', ...synthTag('ppt'), tmpClip);
              return args;
            }, { hwAccel: input.hwAccel ?? 'auto', step: 'ppt_timeline_clip', timeoutMs: 60_000, cwd: dir });
            commitTempOutput(tmpClip, clipOut);
          } catch (err) {
            try { removeSafe(tmpClip); } catch {}
            throw err;
          }
          totalDuration += dur;
          timelineClips.push({
            id: `slide_${num}`,
            src: `${assetsFolderName}/${clipName}`,
            ...(slide.title ? { note: slide.title } : {}),
            ...(slide.notes ? { dialogue: slide.notes } : { dialogue: '' }),
            ...(i > 0 ? { transitionIn: { type: slide.transition || 'dissolve', duration: Math.min(0.35, Number((dur * 0.25).toFixed(2))) } } : {})
          });
        }
      });

      const timeline = {
        output: {
          path: `${stem}.mp4`,
          aspect: deck.aspect,
          resolution: input.resolution || '1080p',
          fps,
          fit: 'contain'
        },
        clips: timelineClips,
        subtitles: { mode: deck.slides.some(s => s.notes) ? 'burn_in' : 'none' }
      };
      const tmpJson = tempOutputSibling(out, '.json');
      try {
        fs.writeFileSync(tmpJson, JSON.stringify(timeline, null, 2) + '\n', 'utf8');
        commitTempOutput(tmpJson, out);
      } catch (err) {
        try { removeSafe(tmpJson); } catch {}
        throw err;
      }
      return {
        mode: 'ppt',
        format: 'timeline',
        out,
        slideCount: deck.slides.length,
        duration: Number(totalDuration.toFixed(3)),
        res: `${width}x${height}`,
        ...(ttsEngine ? { engine: ttsEngine } : {}),
        ...(warnings.length ? { warnings } : {})
      };
    }

    // Direct .mp4 output
    const tmp = tempOutputSibling(out, '.mp4');
    try {
      await withTempDir('ppt_mp4', async dir => {
        const parts = [];
        for (let i = 0; i < deck.slides.length; i++) {
          const slide = deck.slides[i];
          const png = await renderSlideToPng(i, dir);
          const voiceRes = await synthSlideAudio(slide.notes, dir, i);
          const dur = Number(Math.max(
            slide.duration || deck.defaultDuration,
            voiceRes ? voiceRes.duration + 0.6 : 0
          ).toFixed(3));
          const partName = `part_${String(i + 1).padStart(2, '0')}.mp4`;
          const fadeOutStart = Math.max(0, dur - 0.2).toFixed(3);
          const vf = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,fps=${fps},fade=t=in:st=0:d=0.2,fade=t=out:st=${fadeOutStart}:d=0.2`;
          await runFfmpegWithCodecFallback(codec => {
            const args = ['-nostdin', '-v', 'error', '-y', '-loop', '1', '-t', dur.toFixed(3), '-i', path.basename(png)];
            if (voiceRes) {
              args.push('-i', path.basename(voiceRes.file));
              args.push('-filter_complex', `[0:v]${vf}[v];[1:a]adelay=250|250,apad=whole_dur=${dur.toFixed(3)}[a]`, '-map', '[v]', '-map', '[a]');
            } else {
              args.push('-f', 'lavfi', '-t', dur.toFixed(3), '-i', `anoisesrc=color=brown:a=0.002:r=48000:d=${dur.toFixed(3)}`, '-vf', vf, '-map', '0:v:0', '-map', '1:a:0');
            }
            args.push(...codec, '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-t', dur.toFixed(3), partName);
            return args;
          }, { hwAccel: input.hwAccel ?? 'auto', step: 'ppt_mp4_slide', timeoutMs: 60_000, cwd: dir });
          parts.push(path.join(dir, partName));
        }
        const listFile = path.join(dir, 'list.txt');
        writeConcatList(listFile, parts);
        await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', '-movflags', '+faststart', ...synthTag('ppt'), tmp],
          { step: 'ppt_mp4_concat', timeoutMs: 60_000, cwd: dir });
      });
      commitTempOutput(tmp, out);
      const outInfo = await probeMedia(out);
      return {
        mode: 'ppt',
        format: 'mp4',
        out,
        slideCount: deck.slides.length,
        duration: Number((outInfo.duration || 0).toFixed(3)),
        res: `${width}x${height}`,
        ...(ttsEngine ? { engine: ttsEngine } : {}),
        ...(warnings.length ? { warnings } : {})
      };
    } catch (err) {
      try { removeSafe(tmp); } catch {}
      throw err;
    }
  } finally {
    if (cleanupDir) {
      try { removeSafe(cleanupDir, { recursive: true }); } catch {}
    }
  }
}

export async function synthesizeLocal(input = {}) {
  const mode = String(input.mode || '').trim().toLowerCase();
  const valid = ['25d', 'product', 'html', 'animatic', 'ppt', 'tts', 'score', 'sfx'];
  need(valid.includes(mode), `mode 须为 ${valid.join(' / ')}`);
  need(input.out, 'out 输出路径必填');
  const out = resolveSafePath(input.out);

  need(input.product == null || mode === 'product', 'product 选项仅用于 product 模式');
  need(input.sound == null || mode === 'sfx' || mode === 'score', 'sound 选项仅用于 sfx 或 score 模式');
  if (mode === 'product') return shootProduct(input, out, resolveCanvasSize(input.aspect, input.resolution));
  if (mode === 'ppt') return synthPptDeck(input, out);

  if (mode === '25d') {
    need(input.image, '25d 模式需要 image 输入路径');
    const img = resolveSafePath(input.image, { mustExist: true });
    const audio = input.audio ? resolveSafePath(input.audio, { mustExist: true }) : null;
    assertDistinctOutput(out, [img, audio]);

    const duration = Math.max(0.5, Math.min(30, Number(input.duration) || 3.5));
    const fps = Math.max(12, Math.min(60, Number(input.fps) || 24));
    const { width, height } = resolveCanvasSize(input.aspect || '9:16', input.resolution || '1080p');
    const motion = input.motion || 'auto';
    const totalFrames = Math.max(2, Math.round(duration * fps));
    const zp = zoompanExpr(motion, totalFrames, width, height, fps);
    const vf = `scale=${width * 2}:${height * 2}:force_original_aspect_ratio=increase,crop=${width * 2}:${height * 2},${zp},trim=duration=${duration.toFixed(3)},setpts=PTS-STARTPTS`;

    const tmp = tempOutputSibling(out, '.mp4');
    try {
      await runFfmpegWithCodecFallback(codec => {
        // Gentle room tone so downstream NLE/render always has a valid stereo audio track.
        const sound = audio ? ['-i', audio]
          : ['-f', 'lavfi', '-t', duration.toFixed(3), '-i', `anoisesrc=color=brown:a=0.002:r=48000:d=${duration.toFixed(3)}`];
        return ['-nostdin', '-v', 'error', '-y', '-loop', '1', '-i', img, ...sound, '-vf', vf, '-map', '0:v:0', '-map', '1:a:0', ...codec,
          '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-t', duration.toFixed(3), '-movflags', '+faststart', ...synthTag('25d'), tmp];
      }, { hwAccel: input.hwAccel ?? 'auto', step: 'synth_25d', timeoutMs: 120_000 });
      commitTempOutput(tmp, out);
      const outInfo = await probeMedia(out);
      return { mode: '25d', out, motion, duration: Number((outInfo.duration || duration).toFixed(3)), res: `${width}x${height}`, zeroPaidVideoCall: true };
    } catch (err) {
      try { removeSafe(tmp); } catch {}
      throw err;
    }
  }

  if (mode === 'animatic') {
    need(Array.isArray(input.slides) && input.slides.length > 0, 'animatic 模式需要 slides 数组');
    const fps = Math.max(12, Math.min(30, Number(input.fps) || 24));
    const { width, height } = resolveCanvasSize(input.aspect || '9:16', input.resolution || '720p');
    const resolvedSlides = input.slides.map((s, idx) => {
      need(s && s.image, `slides[${idx}].image 必填`);
      return {
        image: resolveSafePath(s.image, { mustExist: true }),
        audio: s.audio ? resolveSafePath(s.audio, { mustExist: true }) : null,
        duration: Math.max(0.5, Math.min(20, Number(s.duration) || 3))
      };
    });
    assertDistinctOutput(out, resolvedSlides.flatMap(s => [s.image, s.audio]));

    const tmp = tempOutputSibling(out, '.mp4');
    try {
      await withTempDir('animatic', async dir => {
        const parts = [];
        for (let i = 0; i < resolvedSlides.length; i++) {
          const s = resolvedSlides[i];
          const part = path.join(dir, `slide_${i}.mp4`);
          const vf = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,fps=${fps}`;
          await runFfmpegWithCodecFallback(codec => {
            const args = ['-nostdin', '-v', 'error', '-y', '-loop', '1', '-t', s.duration.toFixed(3), '-i', s.image];
            if (s.audio) args.push('-i', s.audio);
            else args.push('-f', 'lavfi', '-t', s.duration.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo');
            args.push('-vf', vf, '-map', '0:v:0', '-map', '1:a:0', ...codec, '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-t', s.duration.toFixed(3), part);
            return args;
          }, { hwAccel: input.hwAccel ?? 'auto', step: 'animatic_slide', timeoutMs: 60_000 });
          parts.push(part);
        }
        const listFile = path.join(dir, 'list.txt');
        writeConcatList(listFile, parts);
        await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', ...synthTag('animatic'), tmp], { step: 'animatic_concat', timeoutMs: 60_000 });
      });
      commitTempOutput(tmp, out);
      const outInfo = await probeMedia(out);
      return { mode: 'animatic', out, slideCount: resolvedSlides.length, duration: Number((outInfo.duration || 0).toFixed(3)), res: `${width}x${height}` };
    } catch (err) {
      try { removeSafe(tmp); } catch {}
      throw err;
    }
  }

  if (mode === 'html') {
    const { chrome } = locateTools();
    if (!chrome) {
      throw new NanoError('TOOL_MISSING', 'html 模式需要本机 Chrome / Chromium（可设置 OB_NANO_CHROME 环境变量）', { tool: 'chrome' });
    }
    // A page file is opened where it is, so the images and scripts beside it load by relative path.
    // htmlPath may also point to a portable recipe.json manifest whose entry resolves relative to itself.
    let rawPath = !input.html && input.htmlPath ? resolveSafePath(input.htmlPath, { mustExist: true }) : null;
    let htmlFile = rawPath;
    let recipe = null;
    let resolvedParams = null;
    try {
      if (rawPath && path.extname(rawPath).toLowerCase() === '.json') {
        recipe = validateMotionRecipe(readJsonFile(rawPath));
        need(recipe.kind === 'html', `html 模式仅支持 kind:"html" 的动效配方（当前 ${recipe.kind}）`);
        htmlFile = resolveSafePath(recipe.entry, { cwd: path.dirname(rawPath), mustExist: true });
        resolvedParams = resolveRecipeParams(recipe.paramsSchema, recipe.defaults, input.params);
      } else if (input.params != null) {
        resolvedParams = resolveRecipeParams(null, null, input.params);
      }
    } catch (err) {
      if (err instanceof NanoError) throw err;
      throw new NanoError('INVALID_INPUT', err.message);
    }
    assertDistinctOutput(out, [rawPath, htmlFile].filter(Boolean));
    const htmlContent = input.html || (htmlFile ? fs.readFileSync(htmlFile, 'utf8') : null);
    need(htmlContent, 'html 模式需要提供 html 字符串或 htmlPath');
    const duration = Math.max(0.5, Math.min(30, Number(input.duration ?? recipe?.duration) || 3));
    const fps = Math.max(12, Math.min(60, Number(input.fps ?? recipe?.fps) || 24));
    const { width, height } = resolveCanvasSize(input.aspect ?? recipe?.aspect ?? '9:16', input.resolution ?? recipe?.resolution ?? '1080p');
    const transparent = input.transparent != null ? Boolean(input.transparent) : Boolean(recipe?.transparent);
    const outExt = path.extname(out).toLowerCase();
    const tmpExt = transparent ? (outExt === '.webm' ? '.webm' : '.mov') : '.mp4';
    const tmp = tempOutputSibling(out, tmpExt);
    const explicitAnimate = input.animate != null ? input.animate : recipe?.animate;
    const motionSource = htmlWithLinkedScripts(htmlContent, htmlFile);
    const animated = shouldAnimateHtml(motionSource, explicitAnimate);
    const hasParams = Boolean(resolvedParams && Object.keys(resolvedParams).length);

    try {
      if (animated) {
        const res = await renderHtmlMotion({
          htmlContent,
          htmlFile,
          outPath: tmp,
          width,
          height,
          fps,
          duration,
          transparent,
          params: resolvedParams,
          ext: tmpExt
        });
        commitTempOutput(tmp, out);
        return {
          mode: 'html',
          out,
          duration,
          transparent,
          animated: true,
          frames: res.frames,
          res: `${width}x${height}`,
          ...(recipe ? { recipe: recipe.name } : {}),
          ...(res.warnings.length ? { warnings: res.warnings } : {})
        };
      }

      let warnings = [];
      await withTempDir('html', async dir => {
        const pngFile = path.join(dir, 'card.png');
        if (needsCdpPage(htmlContent) || hasParams) {
          ({ warnings } = await captureHtmlStill({ htmlContent, htmlFile, pngPath: pngFile, width, height, transparent, params: resolvedParams, duration, fps }));
        } else {
          let cardFile = htmlFile;
          if (!cardFile) {
            cardFile = path.join(dir, 'card.html');
            fs.writeFileSync(cardFile, htmlContent, 'utf8');
          }
          await runBinary(chrome, [
            '--headless=new',
            '--disable-gpu',
            '--hide-scrollbars',
            `--window-size=${width},${height}`,
            ...(transparent ? ['--default-background-color=00000000'] : []),
            `--screenshot=${pngFile}`,
            pathToFileURL(cardFile).href
          ], { step: 'chrome_screenshot', timeoutMs: 45_000 });
        }
        need(fs.existsSync(pngFile), 'Chrome 未生成截图');
        if (explicitAnimate == null && looksAnimated(motionSource)) {
          warnings = [...warnings, '页面里有动画代码，但没有找到 __obSeek 或 __timelines，已按静态画面输出；需要逐帧动效请传 animate:true'];
        }

        if (transparent && tmpExt === '.webm') {
          await runFfmpeg([
            '-nostdin', '-v', 'error', '-y', '-loop', '1', '-t', duration.toFixed(3), '-i', pngFile,
            '-vf', `fps=${fps},fade=t=in:st=0:d=0.25:alpha=1,fade=t=out:st=${Math.max(0, duration - 0.25).toFixed(3)}:d=0.25:alpha=1,${bt709Filter('yuva420p')}`,
            '-c:v', 'libvpx-vp9', ...BT709_TAGS, '-b:v', '0', '-crf', '24', '-auto-alt-ref', '0', ...synthTag('html'), tmp
          ], { step: 'html_alpha_webm', timeoutMs: 60_000 });
        } else if (transparent) {
          await runFfmpeg([
            '-nostdin', '-v', 'error', '-y', '-loop', '1', '-t', duration.toFixed(3), '-i', pngFile,
            '-vf', `fps=${fps},fade=t=in:st=0:d=0.25:alpha=1,fade=t=out:st=${Math.max(0, duration - 0.25).toFixed(3)}:d=0.25:alpha=1,${bt709Filter('yuva444p10le')}`,
            '-c:v', 'prores_ks', '-profile:v', '4444', ...BT709_TAGS, ...synthTag('html'), tmp
          ], { step: 'html_alpha_mov', timeoutMs: 60_000 });
        } else {
          await runFfmpegWithCodecFallback(codec => [
            '-nostdin', '-v', 'error', '-y', '-loop', '1', '-t', duration.toFixed(3), '-i', pngFile,
            '-f', 'lavfi', '-t', duration.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo',
            '-vf', `fps=${fps},fade=t=in:st=0:d=0.25,fade=t=out:st=${Math.max(0, duration - 0.25).toFixed(3)}:d=0.25,${bt709Filter()}`,
            '-map', '0:v:0', '-map', '1:a:0', ...codec, ...BT709_TAGS, '-c:a', 'aac', '-t', duration.toFixed(3), '-movflags', '+faststart', ...synthTag('html'), tmp
          ], { hwAccel: input.hwAccel ?? 'auto', step: 'html_mp4', timeoutMs: 60_000 });
        }
      });
      commitTempOutput(tmp, out);
      return {
        mode: 'html',
        out,
        duration,
        transparent,
        animated: false,
        res: `${width}x${height}`,
        ...(recipe ? { recipe: recipe.name } : {}),
        ...(warnings.length ? { warnings } : {})
      };
    } catch (err) {
      try { removeSafe(tmp); } catch {}
      throw err;
    }
  }

  if (mode === 'tts') {
    const tools = locateTools();
    // Batch per-shot dubbing directly from shots.json + cast.json (maps speaker -> character TTS voice).
    if (input.shotsPath) {
      const board = loadShots(input.shotsPath);
      const castCandidates = input.castPath
        ? [resolveSafePath(input.castPath, { cwd: board.dir, mustExist: true })]
        : [path.join(board.dir, 'cast.json'), path.join(path.dirname(board.dir), 'cast.json')];
      let castDict = {};
      for (const cf of castCandidates) {
        if (!fs.existsSync(cf)) continue;
        try {
          const raw = readJsonFile(cf);
          if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            castDict = (raw.characters && typeof raw.characters === 'object' && !Array.isArray(raw.characters)) ? raw.characters : raw;
            break;
          }
        } catch {}
      }
      const speaking = board.shots.filter(s => String(s.line || '').trim().length > 0);
      need(speaking.length > 0, 'shotsPath 中没有带台词（line）的镜头');
      need(speaking.length <= 200, '批量配音一次最多 200 镜');

      const rawExt = path.extname(out).toLowerCase();
      const isAudioExt = ['.wav', '.m4a', '.aac', '.mp3'].includes(rawExt);
      const outDir = isAudioExt ? path.dirname(out) : out;
      const ext = isAudioExt ? rawExt : '.wav';
      fs.mkdirSync(outDir, { recursive: true });

      const AUDIO_FILE_RE = /\.(wav|mp3|m4a|aac|flac|ogg)$/i;
      const pickVoiceFor = shot => {
        const sp = String(shot.speaker || (Array.isArray(shot.characters) && shot.characters.length === 1 ? shot.characters[0] : '') || '').trim();
        const info = sp ? castDict[sp] : null;
        if (info && typeof info === 'object') {
          if (typeof info.ttsVoice === 'string' && info.ttsVoice.trim()) return { speaker: sp, voice: info.ttsVoice.trim() };
          if (typeof info.voice === 'string' && info.voice.trim() && !AUDIO_FILE_RE.test(info.voice.trim()) && !/[\\/]/.test(info.voice)) {
            return { speaker: sp, voice: info.voice.trim() };
          }
        }
        return { speaker: sp || null, voice: input.voice || null };
      };

      const speed = input.speed == null ? 1 : Number(input.speed);
      need(Number.isFinite(speed) && speed >= 0.5 && speed <= 2, 'tts speed 须在 0.5–2 之间');
      const clips = [];
      const tooLong = [];
      let lastEngine = null;
      for (const shot of speaking) {
        const line = String(shot.line).trim();
        const { speaker, voice: wantedVoice } = pickVoiceFor(shot);
        const eng = pickTtsEngine({ voice: wantedVoice }, tools);
        lastEngine = eng;
        const clipOut = path.join(outDir, `${fileNameOf(shot.id)}${ext}`);
        const tmp = tempOutputSibling(clipOut, ext);
        let usedVoice = wantedVoice;
        try {
          await withTempDir('tts_shot', async dir => {
            let rawAudio;
            let needAtempo = false;
            if (eng === 'kokoro') {
              usedVoice = wantedVoice || defaultKokoroVoice(line);
              const r = await kokoroSpeak({ python: tools.kokoro, lines: [line], voice: usedVoice, pause: TTS_PAUSE, speed, dir });
              rawAudio = r.file;
            } else {
              rawAudio = await speakLine(eng, tools, line, wantedVoice, dir, 0);
              needAtempo = Math.abs(speed - 1) > 1e-3;
            }
            const af = needAtempo
              ? `atempo=${speed.toFixed(4)},loudnorm=I=-16:TP=-1.5:LRA=11`
              : 'loudnorm=I=-16:TP=-1.5:LRA=11';
            const args = ['-nostdin', '-v', 'error', '-y', '-i', rawAudio, '-af', af, '-ac', '1', '-ar', '24000'];
            if (ext === '.m4a' || ext === '.aac') args.push('-c:a', 'aac', '-b:a', '128k');
            else if (ext === '.mp3') args.push('-c:a', 'libmp3lame', '-b:a', '128k');
            else args.push('-c:a', 'pcm_s16le');
            args.push(tmp);
            await runFfmpeg(args, { step: 'tts_shot_norm', timeoutMs: 60_000 });
          });
          commitTempOutput(tmp, clipOut);
          const { duration, speech } = await measureDub(clipOut, board.dir);
          const spoken = speech.at(-1)?.[1] ?? 0;
          if (spoken > Number(shot.duration) + LAST_BREATH) tooLong.push(`${shot.id} 要说 ${spoken.toFixed(1)} 秒（镜头 ${shot.duration} 秒）`);
          clips.push({
            id: shot.id,
            ...(speaker ? { speaker } : {}),
            ...(usedVoice ? { voice: usedVoice } : {}),
            path: clipOut,
            duration: Number((duration || 0).toFixed(3))
          });
        } catch (err) {
          try { removeSafe(tmp); } catch {}
          throw err;
        }
      }
      return {
        mode: 'tts',
        out: outDir,
        engine: lastEngine,
        duration: Number(clips.reduce((a, c) => a + c.duration, 0).toFixed(3)),
        ...(tooLong.length ? { warnings: [`配音比镜头长：${tooLong.join('、')}。请加长镜头或缩短台词，最好在生成视频之前`] } : {}),
        clips
      };
    }

    need(typeof input.text === 'string' && input.text.trim().length > 0, 'tts 模式需要 text 文案或 shotsPath');
    const lines = input.text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    need(lines.length <= 200, 'tts 一次最多 200 行');
    const speed = input.speed == null ? 1 : Number(input.speed);
    need(Number.isFinite(speed) && speed >= 0.5 && speed <= 2, 'tts speed 须在 0.5–2 之间');
    const engine = pickTtsEngine(input, tools);
    const ext = path.extname(out).toLowerCase() || '.wav';
    const tmp = tempOutputSibling(out, ext);
    let segments = null;
    let voice = input.voice;
    try {
      await withTempDir('tts', async dir => {
        let rawAudio;
        let needAtempo = false;
        if (engine === 'kokoro') {
          voice = input.voice || defaultKokoroVoice(input.text);
          const r = await kokoroSpeak({ python: tools.kokoro, lines, voice, pause: TTS_PAUSE, speed, dir });
          rawAudio = r.file;
          segments = r.segments;
        } else {
          // One call per line so every line gets exact timings; pauses are added between lines.
          const files = [];
          for (let i = 0; i < lines.length; i++) {
            files.push(await speakLine(engine, tools, lines[i], input.voice, dir, i));
          }
          if (files.length === 1) rawAudio = files[0];
          else ({ file: rawAudio, segments } = await joinLines(files, dir));
          needAtempo = Math.abs(speed - 1) > 1e-3;
          if (needAtempo && segments) {
            segments = segments.map(([a, b]) => [a / speed, b / speed]);
          }
        }
        const af = needAtempo
          ? `atempo=${speed.toFixed(4)},loudnorm=I=-16:TP=-1.5:LRA=11`
          : 'loudnorm=I=-16:TP=-1.5:LRA=11';
        const args = ['-nostdin', '-v', 'error', '-y', '-i', rawAudio, '-af', af, '-ac', '1', '-ar', '24000'];
        if (ext === '.m4a' || ext === '.aac') args.push('-c:a', 'aac', '-b:a', '128k');
        else if (ext === '.mp3') args.push('-c:a', 'libmp3lame', '-b:a', '128k');
        else args.push('-c:a', 'pcm_s16le');
        args.push(tmp);
        await runFfmpeg(args, { step: 'tts_normalize', timeoutMs: 60_000 });
      });
      commitTempOutput(tmp, out);
      const outInfo = await probeMedia(out);
      const duration = Number((outInfo.duration || 0).toFixed(3));
      const cues = segments && segments.length === lines.length
        ? segments.map(([a, b], idx) => ({ start: Number(a.toFixed(3)), end: Number(b.toFixed(3)), text: lines[idx] }))
        : (lines.length === 1 && duration > 0 ? [{ start: 0, end: duration, text: lines[0] }] : []);
      let srtOut = null;
      if (input.srtOut && cues.length) {
        srtOut = resolveSafePath(input.srtOut);
        assertDistinctOutput(srtOut, [out]);
        atomicWriteFile(srtOut, formatSrt(cues));
      }
      let transcriptCheck = null;
      const warnings = [];
      if (input.verifyTranscript === true) {
        try {
          const tr = await transcribeMedia(out, { duration });
          const heard = (tr?.segments || []).map(s => s.text || '').join('').trim();
          const expectedNorm = normalizeVerifyText(lines.join(''));
          const heardNorm = normalizeVerifyText(heard);
          const dist = charEditDistance(expectedNorm, heardNorm);
          const diffRatio = expectedNorm.length ? Number((dist / expectedNorm.length).toFixed(3)) : 0;
          transcriptCheck = {
            ok: diffRatio <= 0.15,
            heard,
            diffRatio,
            mismatchChars: dist
          };
          if (!transcriptCheck.ok) {
            warnings.push(`语音回读与原稿差异较大（约 ${(diffRatio * 100).toFixed(0)}%），请检查多音字或生僻词读音`);
          }
        } catch (err) {
          warnings.push(`未执行语音回读校验：${err.message}`);
        }
      }
      return {
        mode: 'tts', out, engine, ...(voice ? { voice } : {}),
        duration,
        ...(segments && lines.length > 1 ? { segments: segments.map(([a, b]) => [Number(a.toFixed(3)), Number(b.toFixed(3))]) } : {}),
        ...(cues.length ? { cues } : {}),
        ...(srtOut ? { srtOut } : {}),
        ...(transcriptCheck ? { transcriptCheck } : {}),
        ...(warnings.length ? { warnings } : {})
      };
    } catch (err) {
      try { removeSafe(tmp); } catch {}
      throw err;
    }
  }

  if (input.sound != null || (mode === 'sfx' && isMaterial(input.sfxKind))) {
    const score = mode === 'score';
    if (score && input.bpm != null) need(Number.isFinite(input.bpm) && input.bpm >= 50 && input.bpm <= 180, 'bpm 须在 50–180 之间');
    const duration = input.duration ?? (score ? 15 : 1.5);
    need(Number.isFinite(duration) && duration >= (score ? 1 : .2) && duration <= 180, '音轨时长无效');
    need(!input.sound || !input.sfxKind, 'sound 与 sfxKind 只能指定一个');
    const sound = input.sound ?? { events: [{ at: 0, kind: input.sfxKind }] };
    need(score || sound.bed == null, 'bed 仅用于 score');
    let pcm;
    try { pcm = cueTrack(sound, duration); } catch (err) { need(false, err.message); }
    const ext = path.extname(out).toLowerCase();
    need(['.wav','.m4a','.aac','.mp3'].includes(ext), '音轨格式应为 WAV、M4A、AAC 或 MP3');
    const tmp = tempOutputSibling(out, ext);
    try {
      const args = ['-nostdin','-v','error','-y','-f','s16le','-ar','48000','-ac','2','-i','pipe:0'];
      if (score) {
        const expr = buildScoreExpr(input.style || 'cinematic', duration, input.bpm);
        args.push('-f','lavfi','-i',expr,'-filter_complex',
          '[1:a]volume=' + (sound.bed ?? .42) + '[bed];[0:a][bed]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.94:latency=1');
      }
      args.push('-ar','48000','-ac','2', ...soundCodec(ext), tmp);
      await runFfmpeg(args, { input: pcm, step: 'synth_cues' });
      commitTempOutput(tmp, out);
      return { mode, out, duration, events: sound.events.length };
    } finally { removeSafe(tmp); }
  }

  if (mode === 'sfx') {
    const duration = Math.max(0.2, Math.min(180, Number(input.duration) || 1.2));
    const kind = String(input.sfxKind || 'impact').toLowerCase();
    const ext = path.extname(out).toLowerCase() || '.wav';
    const tmp = tempOutputSibling(out, ext);
    try {
      const expr = buildSfxExpr(kind, duration);
      const args = ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', expr, '-ac', '2', '-ar', '48000'];
      args.push(...soundCodec(ext), tmp);
      await runFfmpeg(args, { step: 'synth_sfx', timeoutMs: 30_000 });
      commitTempOutput(tmp, out);
      return { mode: 'sfx', sfxKind: kind, out, duration };
    } catch (err) {
      try { removeSafe(tmp); } catch {}
      throw err;
    }
  }

  // mode === 'score'
  const duration = Math.max(1, Math.min(180, Number(input.duration) || 15));
  const style = String(input.style || 'cinematic').toLowerCase();
  const bpm = Number(input.bpm) || 96;
  const ext = path.extname(out).toLowerCase() || '.wav';
  const tmp = tempOutputSibling(out, ext);
  try {
    const expr = buildScoreExpr(style, duration, bpm);
    const args = ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', expr, '-af', 'loudnorm=I=-18:TP=-2:LRA=11', '-ac', '2', '-ar', '48000'];
    args.push(...soundCodec(ext), tmp);
    await runFfmpeg(args, { step: 'synth_score', timeoutMs: 60_000 });
    commitTempOutput(tmp, out);
    return { mode: 'score', style, bpm, out, duration };
  } catch (err) {
    try { removeSafe(tmp); } catch {}
    throw err;
  }
}
