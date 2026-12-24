// ob_synth: Zero-video-API local synthesis (2.5D motion, headless HTML motion, animatic, offline TTS, procedural score & SFX).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { locateTools, probeMedia, runBinary, runFfmpeg, runFfmpegWithCodecFallback, writeConcatList } from './ffmpeg.js';
import { captureHtmlStill, needsCdpPage, renderHtmlMotion, shouldAnimateHtml } from './html-motion.js';
import { KOKORO_VOICE, defaultKokoroVoice, kokoroSpeak } from './kokoro.js';
import { NanoError, assertDistinctOutput, commitTempOutput, need, readJsonFile, resolveSafePath, tempOutputSibling, withTempDir } from './security.js';
import { loadShots } from './takes.js';

export function resolveCanvasSize(aspect = '9:16', resolution = '1080p') {
  const shortSide = resolution === '540p' ? 540 : (resolution === '720p' ? 720 : 1080);
  if (aspect === '16:9') return { width: Math.round(shortSide * 16 / 9), height: shortSide };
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
  const expr = [
    `0.24*sin(2*PI*${notes[0]}*t)*(0.6+0.4*sin(2*PI*t/${(beat * 4).toFixed(3)}))`,
    `0.18*sin(2*PI*${notes[1]}*t)*exp(-1.5*mod(t,${(beat * 2).toFixed(3)}))`,
    `0.14*sin(2*PI*${notes[2]}*t)*exp(-2.2*mod(t+${beat.toFixed(3)},${(beat * 2).toFixed(3)}))`,
    `0.10*sin(2*PI*${notes[3]}*t)*(0.5+0.5*cos(2*PI*t/${(beat * 8).toFixed(3)}))`
  ].join('+');
  return `aevalsrc='${expr}':s=48000:d=${d},lowpass=f=2400,afade=t=in:st=0:d=0.6,afade=t=out:st=${Math.max(0, d - 1.0).toFixed(2)}:d=1.0`;
}

const TTS_PAUSE = 0.3;

// engine (CLI/back-compat) > voice naming (zf_xiaobei = Kokoro, zh-CN-…Neural = Edge) > the
// best installed engine: Kokoro (offline, open weights) > edge-tts (online) > macOS say.
export function pickTtsEngine(input, tools) {
  const wanted = input.engine && input.engine !== 'auto' ? input.engine
    : KOKORO_VOICE.test(input.voice || '') ? 'kokoro'
      : /^[a-z]{2,3}-[A-Z]{2,3}-/.test(input.voice || '') ? 'edge-tts'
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

export async function synthesizeLocal(input = {}) {
  const mode = String(input.mode || '').trim().toLowerCase();
  const valid = ['25d', 'html', 'animatic', 'tts', 'score', 'sfx'];
  need(valid.includes(mode), `mode 须为 ${valid.join(' / ')}`);
  need(input.out, 'out 输出路径必填');
  const out = resolveSafePath(input.out);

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
        const args = ['-nostdin', '-v', 'error', '-y', '-loop', '1', '-i', img];
        if (audio) {
          args.push('-i', audio);
          args.push('-vf', vf, '-map', '0:v:0', '-map', '1:a:0', ...codec, '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-t', duration.toFixed(3), '-movflags', '+faststart', tmp);
        } else {
          // Gentle room tone so downstream NLE/render always has a valid stereo audio track.
          args.push('-f', 'lavfi', '-t', duration.toFixed(3), '-i', `anoisesrc=color=brown:a=0.002:r=48000:d=${duration.toFixed(3)}`);
          args.push('-vf', vf, '-map', '0:v:0', '-map', '1:a:0', ...codec, '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-t', duration.toFixed(3), '-movflags', '+faststart', tmp);
        }
        return args;
      }, { hwAccel: input.hwAccel ?? 'auto', step: 'synth_25d', timeoutMs: 120_000 });
      commitTempOutput(tmp, out);
      const outInfo = await probeMedia(out);
      return { mode: '25d', out, motion, duration: Number((outInfo.duration || duration).toFixed(3)), res: `${width}x${height}`, zeroPaidVideoCall: true };
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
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
        await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', tmp], { step: 'animatic_concat', timeoutMs: 60_000 });
      });
      commitTempOutput(tmp, out);
      const outInfo = await probeMedia(out);
      return { mode: 'animatic', out, slideCount: resolvedSlides.length, duration: Number((outInfo.duration || 0).toFixed(3)), res: `${width}x${height}` };
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      throw err;
    }
  }

  if (mode === 'html') {
    const { chrome } = locateTools();
    if (!chrome) {
      throw new NanoError('TOOL_MISSING', 'html 模式需要本机 Chrome / Chromium（可设置 OB_NANO_CHROME 环境变量）', { tool: 'chrome' });
    }
    // A page file is opened where it is, so the images and scripts beside it load by relative path.
    const htmlFile = !input.html && input.htmlPath ? resolveSafePath(input.htmlPath, { mustExist: true }) : null;
    const htmlContent = input.html || (htmlFile ? fs.readFileSync(htmlFile, 'utf8') : null);
    need(htmlContent, 'html 模式需要提供 html 字符串或 htmlPath');
    const duration = Math.max(0.5, Math.min(30, Number(input.duration) || 3));
    const fps = Math.max(12, Math.min(60, Number(input.fps) || 24));
    const { width, height } = resolveCanvasSize(input.aspect || '9:16', input.resolution || '1080p');
    const transparent = Boolean(input.transparent);
    const outExt = path.extname(out).toLowerCase();
    const tmpExt = transparent ? (outExt === '.webm' ? '.webm' : '.mov') : '.mp4';
    const tmp = tempOutputSibling(out, tmpExt);
    const animated = shouldAnimateHtml(htmlContent, input.animate);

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
          ext: tmpExt
        });
        commitTempOutput(tmp, out);
        return { mode: 'html', out, duration, transparent, animated: true, frames: res.frames, res: `${width}x${height}`, ...(res.warnings.length ? { warnings: res.warnings } : {}) };
      }

      let warnings = [];
      await withTempDir('html', async dir => {
        const pngFile = path.join(dir, 'card.png');
        if (needsCdpPage(htmlContent)) {
          ({ warnings } = await captureHtmlStill({ htmlContent, htmlFile, pngPath: pngFile, width, height, transparent }));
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

        if (transparent && tmpExt === '.webm') {
          await runFfmpeg([
            '-nostdin', '-v', 'error', '-y', '-loop', '1', '-t', duration.toFixed(3), '-i', pngFile,
            '-vf', `fps=${fps},fade=t=in:st=0:d=0.25:alpha=1,fade=t=out:st=${Math.max(0, duration - 0.25).toFixed(3)}:d=0.25:alpha=1`,
            '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '24', '-auto-alt-ref', '0', tmp
          ], { step: 'html_alpha_webm', timeoutMs: 60_000 });
        } else if (transparent) {
          await runFfmpeg([
            '-nostdin', '-v', 'error', '-y', '-loop', '1', '-t', duration.toFixed(3), '-i', pngFile,
            '-vf', `fps=${fps},fade=t=in:st=0:d=0.25:alpha=1,fade=t=out:st=${Math.max(0, duration - 0.25).toFixed(3)}:d=0.25:alpha=1`,
            '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', tmp
          ], { step: 'html_alpha_mov', timeoutMs: 60_000 });
        } else {
          await runFfmpegWithCodecFallback(codec => [
            '-nostdin', '-v', 'error', '-y', '-loop', '1', '-t', duration.toFixed(3), '-i', pngFile,
            '-f', 'lavfi', '-t', duration.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo',
            '-vf', `fps=${fps},fade=t=in:st=0:d=0.25,fade=t=out:st=${Math.max(0, duration - 0.25).toFixed(3)}:d=0.25`,
            '-map', '0:v:0', '-map', '1:a:0', ...codec, '-c:a', 'aac', '-t', duration.toFixed(3), '-movflags', '+faststart', tmp
          ], { hwAccel: input.hwAccel ?? 'auto', step: 'html_mp4', timeoutMs: 60_000 });
        }
      });
      commitTempOutput(tmp, out);
      return { mode: 'html', out, duration, transparent, animated: false, res: `${width}x${height}`, ...(warnings.length ? { warnings } : {}) };
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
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

      const clips = [];
      let lastEngine = null;
      for (const shot of speaking) {
        const line = String(shot.line).trim();
        const { speaker, voice: wantedVoice } = pickVoiceFor(shot);
        const eng = pickTtsEngine({ voice: wantedVoice }, tools);
        lastEngine = eng;
        const safeId = String(shot.id).replace(/[^a-zA-Z0-9_-]+/g, '_');
        const clipOut = path.join(outDir, `${safeId}${ext}`);
        const tmp = tempOutputSibling(clipOut, ext);
        let usedVoice = wantedVoice;
        try {
          await withTempDir('tts_shot', async dir => {
            let rawAudio;
            if (eng === 'kokoro') {
              usedVoice = wantedVoice || defaultKokoroVoice(line);
              const r = await kokoroSpeak({ python: tools.kokoro, lines: [line], voice: usedVoice, pause: TTS_PAUSE, dir });
              rawAudio = r.file;
            } else {
              rawAudio = await speakLine(eng, tools, line, wantedVoice, dir, 0);
            }
            const args = ['-nostdin', '-v', 'error', '-y', '-i', rawAudio, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ac', '1', '-ar', '24000'];
            if (ext === '.m4a' || ext === '.aac') args.push('-c:a', 'aac', '-b:a', '128k');
            else if (ext === '.mp3') args.push('-c:a', 'libmp3lame', '-b:a', '128k');
            else args.push('-c:a', 'pcm_s16le');
            args.push(tmp);
            await runFfmpeg(args, { step: 'tts_shot_norm', timeoutMs: 60_000 });
          });
          commitTempOutput(tmp, clipOut);
          const info = await probeMedia(clipOut);
          clips.push({
            id: shot.id,
            ...(speaker ? { speaker } : {}),
            ...(usedVoice ? { voice: usedVoice } : {}),
            path: clipOut,
            duration: Number((info.duration || 0).toFixed(3))
          });
        } catch (err) {
          try { fs.rmSync(tmp, { force: true }); } catch {}
          throw err;
        }
      }
      return {
        mode: 'tts',
        out: outDir,
        engine: lastEngine,
        duration: Number(clips.reduce((a, c) => a + c.duration, 0).toFixed(3)),
        clips
      };
    }

    need(typeof input.text === 'string' && input.text.trim().length > 0, 'tts 模式需要 text 文案或 shotsPath');
    const lines = input.text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    need(lines.length <= 200, 'tts 一次最多 200 行');
    const engine = pickTtsEngine(input, tools);
    const ext = path.extname(out).toLowerCase() || '.wav';
    const tmp = tempOutputSibling(out, ext);
    let segments = null;
    let voice = input.voice;
    try {
      await withTempDir('tts', async dir => {
        let rawAudio;
        if (engine === 'kokoro') {
          voice = input.voice || defaultKokoroVoice(input.text);
          const r = await kokoroSpeak({ python: tools.kokoro, lines, voice, pause: TTS_PAUSE, dir });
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
        }
        const args = ['-nostdin', '-v', 'error', '-y', '-i', rawAudio, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ac', '1', '-ar', '24000'];
        if (ext === '.m4a' || ext === '.aac') args.push('-c:a', 'aac', '-b:a', '128k');
        else if (ext === '.mp3') args.push('-c:a', 'libmp3lame', '-b:a', '128k');
        else args.push('-c:a', 'pcm_s16le');
        args.push(tmp);
        await runFfmpeg(args, { step: 'tts_normalize', timeoutMs: 60_000 });
      });
      commitTempOutput(tmp, out);
      const outInfo = await probeMedia(out);
      return {
        mode: 'tts', out, engine, ...(voice ? { voice } : {}),
        duration: Number((outInfo.duration || 0).toFixed(3)),
        ...(segments && lines.length > 1 ? { segments: segments.map(([a, b]) => [Number(a.toFixed(3)), Number(b.toFixed(3))]) } : {})
      };
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      throw err;
    }
  }

  if (mode === 'sfx') {
    const duration = Math.max(0.2, Math.min(30, Number(input.duration) || 1.2));
    const kind = String(input.sfxKind || 'impact').toLowerCase();
    const ext = path.extname(out).toLowerCase() || '.wav';
    const tmp = tempOutputSibling(out, ext);
    try {
      const expr = buildSfxExpr(kind, duration);
      const args = ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', expr, '-ac', '2', '-ar', '48000'];
      if (ext === '.m4a' || ext === '.aac') args.push('-c:a', 'aac', '-b:a', '160k');
      else args.push('-c:a', 'pcm_s16le');
      args.push(tmp);
      await runFfmpeg(args, { step: 'synth_sfx', timeoutMs: 30_000 });
      commitTempOutput(tmp, out);
      return { mode: 'sfx', sfxKind: kind, out, duration };
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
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
    if (ext === '.m4a' || ext === '.aac') args.push('-c:a', 'aac', '-b:a', '160k');
    else args.push('-c:a', 'pcm_s16le');
    args.push(tmp);
    await runFfmpeg(args, { step: 'synth_score', timeoutMs: 60_000 });
    commitTempOutput(tmp, out);
    return { mode: 'score', style, bpm, out, duration };
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw err;
  }
}
