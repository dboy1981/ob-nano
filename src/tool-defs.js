// Public contract of the 8 MCP tools: descriptions, input/output schemas and behaviour hints.
// Written for agents choosing and filling in a call, so every parameter is documented.
// Rules that keep it safe to edit:
// - outputSchema is validated by MCP clients on every reply. Keep it open (no required or
//   additionalProperties) and give a property a type only if every reply form uses that type.
//   summary turns lists into counts and compact may turn them into tables.
// - Hints must match what the code does. "destructive" covers replacing an existing file at `out`.
import { WIKI_CATEGORIES } from './wiki.js';

const str = description => ({ type: 'string', description });
const int = description => ({ type: 'integer', description });
const num = description => ({ type: 'number', description });
const bool = description => ({ type: 'boolean', description });
const obj = description => ({ type: 'object', description });
const list = (description, items) => ({ type: 'array', ...(items && { items: { type: items } }), description });
const oneOf = (values, description) => ({ enum: values, description });
const any = description => ({ description });
const reply = properties => ({ type: 'object', properties });
const hints = (destructiveHint, idempotentHint, openWorldHint = false) =>
  ({ readOnlyHint: false, destructiveHint, idempotentHint, openWorldHint });

const projectDir = str('Base for relative paths');
const budgetPath = str('Usage log JSON');
const detail = oneOf(['full', 'summary', 'handoff', 'compact'],
  'full (default), summary + reportPath, compact (byte cap), handoff + handoffPath');
const maxBytes = int('Compact bytes 1024–65536 (4096)');
const brief = { ...str('Handoff: goal and open issues'), maxLength: 480 };

const reportPath = str('Full result; page it with ob_compile');
const saved = {
  reportPath,
  handoffPath: str('Resume in a new session with ob_compile'),
  budget: obj('At a budget limit; action says what to do')
};

export const TOOLS = Object.freeze([
  {
    name: 'ob_env',
    title: 'Check local video tools',
    description: 'Check which local video tools this machine has: FFmpeg/ffprobe, hardware encoder, Whisper, Chrome and TTS, plus the wiki folders. ' +
      'Use it once before the first media job, or after a TOOL_MISSING error. For media files use ob_inspect. ' +
      'It installs nothing; missingHint says how to get FFmpeg.',
    inputSchema: { type: 'object', properties: { budgetPath } },
    outputSchema: reply({
      ready: bool('FFmpeg and ffprobe were both found'),
      ffmpeg: any('FFmpeg path, or null'),
      ffprobe: any('ffprobe path, or null'),
      hwEncoder: any('Encoder that renders will use'),
      userWikiDir: str('Writable user wiki folder'),
      userPreferences: list('Active user wiki preference summaries [{key, title, summary}]', 'object'),
      roots: any('Only folders allowed, or null'),
      optional: obj('whisper, whisperModel, chrome, tts, faceCheck, lipSync, subtitleFont, jianyingDraftRoot'),
      missingHint: any('How to install FFmpeg, or null')
    }),
    annotations: hints(false, true)
  },
  {
    name: 'ob_wiki',
    title: 'Search and edit local notes',
    description: 'Search, read and edit local Markdown notes (preferences, config, productions, skills, entities). ' +
      'productions lists local projects across sessions. index/search finds notes. ' +
      'read/write/forget need category + slug (read also accepts key); write needs body (mode=append keeps existing text), forget deletes permanently. ' +
      'Reads merge project > user > read-only system. Secret-like text is blocked.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        action: oneOf(['index', 'search', 'read', 'write', 'forget', 'lint', 'productions'], 'index lists pages; productions lists projects; lint checks links & rebuilds INDEX.md'),
        category: oneOf([...WIKI_CATEGORIES], 'Page category; a filter for index and search'),
        slug: str('Page name: lowercase letters, digits, - or _ (max 64)'),
        key: str('Read category/slug or ob-nano://skills/<name>'),
        query: str('Search words (any may match), or a pattern when regex=true; empty lists all'),
        regex: bool('Treat query as a case-insensitive regular expression'),
        tags: list('Tags to store, or tags a search result must all have', 'string'),
        scope: oneOf(['all', 'user', 'global', 'project', 'system'], 'Layer. Default all for reading, user for write/forget/lint; project needs projectDir; global is an old name for user'),
        projectDir: str('Project folder that holds .ob-wiki'),
        scanDirs: list('productions: extra folders to scan (depth 2)', 'string'),
        includeWorkspace: bool('Also search text files in projectDir'),
        section: str('For read: return only this heading'),
        title: str('Page title (default: slug)'),
        summary: str('One-line summary, max 140 chars (default: first line)'),
        expires: str('write: YYYY-MM-DD expiry; expired notes hide from search'),
        includeExpired: bool('search: include expired'),
        body: str('Markdown body, up to 24 KB'),
        mode: oneOf(['replace', 'append'], 'For write (default replace)'),
        maxResults: int('Search results, 1-25 (default 8)'),
        maxChars: int('Characters returned by read, 200-32000 (default 4000)')
      },
      required: ['action']
    },
    outputSchema: reply({
      action: str('Action performed'),
      pages: list('index: key, scope, title, tags and summary per page'),
      productions: list('productions: projects with projectDir, exists, status, episodes'),
      results: list('search: best first, with key or path, score and matching lines'),
      totalMatches: int('search: hits before maxResults'),
      body: str('read: page text'),
      truncated: bool('read: body was cut at maxChars'),
      key: str('Page read, written or deleted'),
      path: str('File read or written'),
      brokenLinks: list('lint: links to missing pages'),
      stale: list('lint: pages not updated for 90 days'),
      expired: list('lint: expired pages', 'object'),
      duplicateTitles: list('lint: duplicate titles', 'object')
    }),
    annotations: hints(true, false)
  },
  {
    name: 'ob_compile',
    title: 'Compile storyboard or review cut',
    description: 'Turn a storyboard into per-shot prompts for a video model, or review an edited timeline. Calls no model, never changes inputs. Pass one of these:\n' +
      '- shots or shotsPath: checks them and returns prompts, warnings and waves (shots to generate in parallel). Use before generating footage.\n' +
      '- timelinePath or timeline: scores the cut, finds clipped words, long pauses and repeated takes, and returns suggestedOps for ob_render. With script: last full take of each line. Speech needs an earlier ob_inspect with Whisper.\n' +
      '- reportPath + section: reads rows from a saved report. Long results from files return counts + reportPath.\n' +
      '- handoffPath alone resumes earlier work; budgetPath alone returns usage totals.\n' +
      'Raw clips: ob_inspect. Edit or export: ob_render. Reports and caches go to .ob-cache.',
    inputSchema: {
      type: 'object',
      properties: {
        projectDir, budgetPath, detail: { ...detail, description: detail.description.replace('(default)', '(default to 16 KB)') }, maxBytes, brief,
        reportPath: str('Report to read, from an earlier reply'),
        handoffPath: str('Handoff file to resume; pass no other argument'),
        section: str('Report list: compiled, waves, errors, warnings, items, issues, script, suggestedOps, clips, checks, qcWarnings, scenes...'),
        id: str('Only report rows with this id'),
        offset: int('First report row, from 0'),
        limit: int('Report rows, 1-24 (default 1)'),
        shots: list('Up to 200 shots: {id, duration (s), visual or action, lastVisual (end frame), characters:[name], line, speaker, scene, camera, framing, wear:{name:outfit}, dependsOn}', 'object'),
        shotsPath: str('JSON file: shots array or {shots:[...]}'),
        timelinePath: str('timeline.json to review'),
        timeline: obj('Inline timeline to review'),
        script: str('Script text or .txt/.md path to cut takes by'),
        cast: obj('Characters by name: {look, ref (image), voice, outfits}'),
        castPath: str('JSON file with cast'),
        scenes: obj('Scenes by name: {desc, ref (image)}'),
        scenesPath: str('JSON file with scenes'),
        targetModel: oneOf(['seedance', 'kling', 'veo', 'hailuo', 'vidu', 'generic'], 'Prompt dialect (default generic)'),
        aspect: oneOf(['9:16', '16:9', '21:9', '1:1', '4:5', '3:4'], 'Frame shape (default 9:16)'),
        style: str('Visual style added to every prompt')
      }
    },
    outputSchema: reply({
      ok: bool('Storyboard has no errors'),
      compiled: any('Per shot: id, tier (i2v, static_25d or html_motion), firstFramePrompt, lastFramePrompt, videoPrompt, refs, frameRefs (to draw frames only), dependsOn'),
      waves: any('Shot ids per generation round'),
      errors: any('To fix: id, code, msg; a count in summary'),
      warnings: any('Risks: id, code, msg; a count in summary'),
      score: num('Review: 0-100, higher is cleaner'),
      issues: any('Review: severity, code, clip, time and message'),
      suggestedOps: any('Review: edits to pass to ob_render ops; a count in summary'),
      script: any('Numbered lines in output seconds for keep_sentences; with script: take used'),
      extras: any('Speech not in script, for keep'),
      items: any('Report rows'),
      more: bool('More report rows follow'),
      stale: bool('Handoff: inputs changed since it was saved'),
      ...saved
    }),
    annotations: hints(false, true)
  },
  {
    name: 'ob_inspect',
    title: 'Check media quality',
    description: 'QC 1–24 files for decode, freezes, focus, sound, identity or lip-sync. Returns ok/review/auto_trim (ob_fix)/hard_fail. Retry pending=true. Never changes sources. Caches locally and replaces contactSheetOut.',
    inputSchema: {
      type: 'object',
      properties: {
        projectDir, budgetPath, detail, maxBytes, brief,
        hasPerson: bool('false skips face QC'),
        sharpness: any('bool or {roi,reference,threshold,ignore}'),
        inputs: list('[{path,id,expectedDuration,expectedLine,ref,hasPerson,still,silent,danceBeats (shot seconds for motion + lip QC)}] or [{shotsPath,castPath,takes,ids}] for scripted QC', 'object'),
        path: str('Single file, instead of inputs'),
        id: str('Label for path'),
        contactSheetOut: str('JPEG of all but hard_fail clips'),
        framesPerClip: int('Frames per clip, 1-8 (default 4)'),
        tileWidth: int('Tile width in pixels (default 320)'),
        lipSync: bool('Check lip-sync even without expectedLine'),
        transcribe: oneOf(['auto', 'true', 'false'], 'auto (default): Whisper if set up; true flags if missing')
      }
    },
    outputSchema: reply({
      pending: bool('No verdicts yet: call again'),
      summary: obj('Number of files per verdict'),
      items: any('Per file: id, verdict, issues, duration, res, lufs, identity, lipSync, dance, suggestedFix, transcript, segments, lineMatch, scriptCheck (missing, repeated). compact may omit healthy files'),
      lineCheck: obj('Script lines checked, flagged, unchecked (no transcript)'),
      faceCheck: obj('Faces compared, and why not'),
      missing: list('Shot ids without a file', 'string'),
      picked: list('Shots with several takes, and the one used', 'string'),
      flagged: list('summary: positions in items that need attention, from 0', 'integer'),
      contactSheet: any('Path or null'),
      ...saved
    }),
    annotations: hints(true, true)
  },
  {
    name: 'ob_frame',
    title: 'Extract frames and analyse footage',
    description: 'Extract frames, grids, audio or strips. Analyse seams, shots, sync, beats and similar takes. music_video builds a storyboard. photo prepares RGBA for ob_synth. For QC use ob_inspect. Existing out is replaced, never src.',
    inputSchema: {
      type: 'object',
      properties: {
        projectDir, budgetPath,
        detail: oneOf(['full', 'compact'], 'compact limits the reply to maxBytes (default full)'), maxBytes,
        mode: oneOf(['photo', 'tail', 'times', 'extract_audio', 'slice_grid', 'pair', 'seam', 'cast_sheet', 'scenes', 'strip', 'similar', 'sync', 'beats', 'music_video'], 'What to extract or analyse'),
        photo: obj('key,isolateSubject,mask,polygon,holes,quad,upright,depthOut,alignBack,tolerance,feather,trim,merge,blend,gains,targetWidth'),
        src: str('Source file (for cast_sheet: shots.json; for sync: reference recording)'),
        out: str('Output file. Several images get _01, _02... before the extension'),
        outPaths: list('One output per time or grid panel, instead of out', 'string'),
        times: list('Seconds. times: frames to take (default [0]); similar: frame of src; pair: [src, compareSrc]', 'number'),
        crop: list('tail/times/pair: [x, y, width, height] in source pixels', 'number'),
        mv: obj('music_video: {beatsPerShot:4|8|16, performer, style, aspect, performance:dance|singing, vocalRange:[start,end] absolute song seconds for singing}'),
        range: list('music_video/strip/scenes/extract_audio: [start, end] seconds', 'number'),
        grid: obj('slice_grid: {cols, rows (1-6, default 2), trimBorder (px), aspect (e.g. "9:16": warn if panels differ)}'),
        compareSrc: str('Second file for pair/seam; cast.json for cast_sheet; file/folder for similar/sync'),
        window: list('seam without compareSrc: [start, end] seconds of src', 'number'),
        width: int('tail/times/pair/cast_sheet: output width in pixels, keeps proportions')
      },
      required: ['mode', 'src']
    },
    outputSchema: reply({
      mode: str('Mode performed'),
      out: str('File written'),
      frames: any('times: time and path per image'),
      panels: any('slice_grid: row, col and path per panel'),
      warnings: any('slice_grid/pair warnings'),
      diff: obj('pair: lookdev diff {similarity,meanAbsDiff,lumaDelta,contrastRatio,rgbShift,changedRatio,hints?}'),
      seamMetric: any('seam: meanAbsDiff, seamless'),
      characters: any('cast_sheet: per-character ref and shot drift metrics'),
      scenes: any('scenes: start and end per shot'),
      matches: any('similar: src, at, from, to and score (0-1), best first'),
      results: any('sync: src, offset (s after the reference started), confidence, ok'),
      shotCount: int('music_video: shots in out'),
      bpm: num('beats: tempo; altBpm is the half or double reading'),
      confidence: num('beats: below 0.5 is unreliable'),
      downbeats: any('beats: bar starts in seconds'),
      sheetPath: str('Contact sheet written'),
      reportPath
    }),
    annotations: hints(true, true)
  },
  {
    name: 'ob_fix',
    title: 'Edit audio or repair video',
    description: 'Repair one MP4 or audio file, or splice parts. For layers use ob_render, for synthesis ob_synth. trim overrides autoTrim. Times in source seconds. Existing out is replaced. Sources stay intact. Optional external lipSync bridge.',
    inputSchema: {
      type: 'object',
      properties: {
        projectDir, budgetPath,
        src: str('Clip to repair; required unless splice is used'),
        out: str('New .mp4, audio-only .mp3/.wav/.flac/.m4a/.aac, or image (.png/.jpg/.webp with redactions), distinct from sources'),
        audio: obj('Audio output only: {volume:0–4, denoise:true, fadeIn, fadeOut} on the joined result, fades in seconds'),
        detailFilter: obj('Video: sharpen, denoise (0–1)'),
        redactions: list('Mask rects [{rect:[x,y,w,h] 0-1, start?, end?, mode:solid|mosaic|blur, color?, strength?}] in source coords/s', 'object'),
        cropBars: bool('Remove letterbox/pillarbox black bars and refill frame'),
        autoTrim: bool('Cut a frozen or black head and tail without cutting speech'),
        trim: list('Keep only [start, end]', 'number'),
        cuts: { ...list('Ranges to remove: [[start, end], ...]'), items: { type: 'array', items: { type: 'number' } } },
        splice: list('Parts to join: [{src, start, end}], audioMaster only for video', 'object'),
        speed: num('0.25-4, keeps voice pitch'),
        zoomEnd: num('Final zoom of a slow push-in, 1-1.6'),
        colorRef: str('Image or video to match in brightness'),
        audioShift: num('Shift audio by -5..5 s (+ delays it)'),
        dub: str('Local audio file to replace clip sound'),
        dubRange: list('lipSync + dub: vocal [start,end] in song seconds, 0.5-30 s', 'number'),
        dubFit: bool('Align dub to speech/motion, tempo 0.88-1.15x (default true)'),
        lipSync: bool('Run the external OB_NANO_LIPSYNC_CMD bridge on src + dub'),
        hwAccel: oneOf(['auto', 'none', 'cpu'], 'auto (default) falls back to CPU; none and cpu force it')
      },
      required: ['out']
    },
    outputSchema: reply({
      out: str('File written'),
      duration: num('New length in seconds'),
      appliedOps: list('Repairs made; copy_reencode means nothing needed changing', 'string'),
      dubFit: obj('dub: offsetSec, tempo, fittedDur, overflowSec'),
      verified: bool('The output track is readable')
    }),
    annotations: hints(true, true)
  },
  {
    name: 'ob_synth',
    title: 'Create clips, voice and sound effects',
    description: 'Local creation. product: relief camera, flip and lighting. 25d: flat move. html: Chrome animation. animatic: slides. tts: voice. sfx: timed sound effects. Assemble with ob_render, where music comes from your own file (audio.bgm). Existing out is replaced.',
    inputSchema: {
      type: 'object',
      properties: {
        projectDir, budgetPath,
        mode: oneOf(['product', '25d', 'html', 'animatic', 'tts', 'sfx'], 'What to create'),
        out: str('Output file (.mp4/.mov/.webm/.wav/.m4a/.mp3), or folder for tts batch'),
        image: str('25d/product source'),
        product: obj('preset or keys,back,edge,depth,light,thickness,relief,background(path or museum_dark/obsidian/warm_slate),color,particles,beam,reflection,vignette,bottomScrim,topScrim. See ob-nano://skills/ob-nano-product-cinematography'),
        sound: obj('sfx: events[{at,kind,pan,gain,frequency,decay}],room,delay'),
        hwAccel: oneOf(['auto','cpu','none'],'product encoder'),
        audio: str('25d/product audio'),
        motion: oneOf(['auto', 'zoom_in', 'zoom_out', 'pan_left', 'pan_right', 'breathe'], '25d: camera move (auto = zoom_in)'),
        duration: num('Seconds: 25d/product/html 0.5-30, sfx 0.2-180'),
        fps: int('25d/product/html: 12-60 (default 24)'),
        aspect: oneOf(['9:16', '16:9', '4:3', '3:4', '21:9', '1:1', '4:5'], 'Frame shape (default 9:16)'),
        resolution: oneOf(['540p', '720p', '1080p'], 'Short side (default 1080p; animatic 720p)'),
        html: str('html: source'),
        htmlPath: str('html: .html or recipe.json'),
        params: obj('html: __obParams JSON'),
        transparent: bool('html: alpha (.mov/.webm)'),
        animate: bool('html: frame motion (auto for __obSeek/__timelines)'),
        slides: list('animatic: [{image,audio,duration}]', 'object'),
        text: str('tts: 1 line/sentence (max 200)'),
        speed: num('tts: rate 0.5-2 (1)'),
        srtOut: str('tts: timed .srt path'),
        verifyTranscript: bool('tts: check pronunciation via Whisper'),
        shotsPath: str('tts: shots.json batch'),
        castPath: str('tts: cast.json voices'),
        voice: str('tts: voice id'),
        sfxKind: oneOf(['metal','jade','stone','wood','drum','pluck','guqin','bow','heartbeat', 'whoosh', 'impact', 'chime', 'rain'], 'sfx: kind (impact)')
      },
      required: ['mode', 'out']
    },
    outputSchema: reply({
      mode: str('Mode'),
      out: str('Output path'),
      slideCount: int('animatic: slides'),
      duration: num('Duration (s)'),
      res: str('Canvas WxH'),
      recipe: str('html: recipe name'),
      engine: str('tts: engine'),
      warnings: list('Warnings', 'string'),
      segments: list('tts: [start,end] per line')
    }),
    annotations: hints(true, true, true)
  },
  {
    name: 'ob_render',
    title: 'Edit and render timeline',
    description: 'Edit timelinePath or inline timeline. ops=[] reads rev. Other ops save atomically to timelinePath or return inline edits. Never repeat successful edits. dryRun checks, preview drafts, render replaces output.path. Repeat pending calls until done. See ob-nano://skills/ob-nano-timeline and ob_wiki key=ob-nano://skills/ob-nano-visual-director.',
    inputSchema: {
      type: 'object',
      properties: {
        projectDir, budgetPath,
        timelinePath: str('timeline.json; paths relative to it. Only from_shots/from_nle create it'),
        timeline: obj('Inline {output:{path,quality?,crf?,maxMB?,maxSeconds?,platformSafeZone?,proxy?}, clips:[{src,trim?,fit?,focus?}], overlays?:[{src,start,end}] film seconds, across cuts}'),
        detail, maxBytes, brief,
        pipeline: list('Check/trim raw clips first: ["inspect","safe_fix","reinspect","render","verify"]. Not with ops/dryRun', 'string'),
        finish: bool('Render to end in one call'),
        dryRun: bool('Check + renderPlan only'),
        preview: bool('540p draft <name>.preview.mp4'),
        draftOnly: bool('Write only editor project (exportNle, default jianying)'),
        windowRange: any('[from,to] window slice for parallel chunk render'),
        ops: list('Edits in order (1-based clips, output s): cut/split/move/copy/remove/insert/set/set_all/slip/retime/settings/beats, keep_sentences(ids,scriptRev)+expect, follow_script(script,scriptRev,takes,keep,maxPause) alone, from_shots/from_nle first, merge(fragments,strategy), undo/redo alone', 'object'),
        expect: str('Last rev; fails if changed')
      }
    },
    outputSchema: reply({
      done: bool('Render is finished'),
      pending: bool('Call again with the same arguments'),
      ok: bool('No failure, output tracks checked when done'),
      phase: str('Current step; review: a clip needs a decision'),
      progress: obj('Segments or files done, and total'),
      outputPath: str('Video or audio file'),
      srtPath: any('Subtitles or null'),
      nlePath: any('Editor project or null'),
      duration: num('Length in seconds'),
      delivery: obj('Spec result, failed/unmeasured'),
      balance: obj('Voice over music, dB'),
      voiceSync: obj('Voice vs picture, ms'),
      renderPlan: obj('dryRun/chunk: deterministic window plan'),
      manifest: obj('Finish: output digest, inputs, rev, fidelity'),
      visualIssues: any('output.visualReview/platformSafeZone hints; summary count'),
      qcWarnings: any('Film and open take warnings; summary count'),
      blockedClip: int('Pipeline: first blocked clip, from 1'),
      checks: any('Pipeline: per clip; blocked says why'),
      suggestedOps: any('Edits for ops; summary count'),
      rev: str('Edit: new timeline rev, for expect'),
      changed: bool('Edit: timeline changed'),
      fromShots: obj('from_shots: clips built and missing/picked shots'),
      fromNle: obj('from_nle: imported NLE counts'),
      merged: obj('merge: combined clips and settings'),
      clips: any('Edit: clip numbers with output times'),
      delta: any('Edit with compact: changed fields only'),
      ...saved
    }),
    annotations: hints(true, false)
  }
]);
