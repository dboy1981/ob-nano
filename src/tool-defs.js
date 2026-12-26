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

const budgetPath = str('Usage budget JSON path; logs call size locally');
const detail = oneOf(['full', 'summary', 'handoff', 'compact'],
  'full (default), summary + reportPath, compact (byte cap), handoff + handoffPath');
const maxBytes = int('Reply byte cap for compact, 1024-65536 (default 4096)');
const brief = { ...str('Goal and open issues to store in a handoff'), maxLength: 480 };

const reportPath = str('Saved full result; page it with ob_compile');
const saved = {
  reportPath,
  handoffPath: str('Resume file for ob_compile in a new session'),
  budget: obj('Present when a budget limit is reached; action says how to hand off')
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
      roots: any('Only folders allowed, or null'),
      optional: obj('whisper, whisperModel, chrome, tts, faceCheck, lipSync, subtitleFont'),
      missingHint: any('How to install FFmpeg, or null')
    }),
    annotations: hints(false, true)
  },
  {
    name: 'ob_wiki',
    title: 'Search and edit local notes',
    description: 'Search, read and edit local Markdown notes (preferences, config, productions, skills, entities). ' +
      'Use productions to list/find recorded or local projects across sessions (compile/render log automatically); use index/search for notes and write to save lasting ones. ' +
      'read/write/forget need category + slug (read also accepts key); write needs body (mode=append keeps existing text), forget deletes permanently. ' +
      'Reads merge project > user > read-only system. Secret-like text is blocked.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        action: oneOf(['index', 'search', 'read', 'write', 'forget', 'lint', 'productions'], 'index lists pages; productions lists projects; lint checks links & rebuilds INDEX.md'),
        category: oneOf([...WIKI_CATEGORIES], 'Page category; a filter for index and search'),
        slug: str('Page name: lowercase letters, digits, - or _ (max 64)'),
        key: str('For read: "category/slug" instead of both fields'),
        query: str('Search words (any may match), or a pattern when regex=true; empty lists all'),
        regex: bool('Treat query as a case-insensitive regular expression'),
        tags: list('Tags to store, or tags a search result must all have', 'string'),
        scope: oneOf(['all', 'user', 'global', 'project', 'system'], 'Layer. Default all for reading, user for write/forget/lint; project needs projectDir; global is an old name for user'),
        projectDir: str('Project folder that holds .ob-wiki'),
        scanDirs: list('productions: extra folders to scan (depth 2)', 'string'),
        includeWorkspace: bool('Also search text files in projectDir'),
        section: str('For read: return only this heading'),
        title: str('Page title (default: slug)'),
        summary: str('One-line summary, cut at 140 characters (default: first body line)'),
        body: str('Markdown to write; the page may be up to 24 KB'),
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
      stale: list('lint: pages not updated for 90 days')
    }),
    annotations: hints(true, false)
  },
  {
    name: 'ob_compile',
    title: 'Compile storyboard or review cut',
    description: 'Turn a storyboard into per-shot prompts for a video model, or review an edited timeline. Calls no model, never changes inputs. Pass one of these:\n' +
      '- shots or shotsPath: checks them and returns prompts, warnings and waves (shots to generate in parallel). Use before generating footage.\n' +
      '- timelinePath or timeline: scores the cut, finds clipped words, long pauses and repeated takes, and returns suggestedOps to apply with ob_render. Speech checks need an earlier ob_inspect with Whisper.\n' +
      '- reportPath + section: reads rows from a saved report. Long results from files return counts + reportPath.\n' +
      '- handoffPath alone resumes earlier work; budgetPath alone returns usage totals.\n' +
      'Raw clips: ob_inspect. Edit or export: ob_render. Reports and caches go to .ob-cache.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath, detail: { ...detail, description: detail.description.replace('(default)', '(default to 16 KB)') }, maxBytes, brief,
        reportPath: str('Report to read, from an earlier reply'),
        handoffPath: str('Handoff file to resume; pass no other argument'),
        section: str('Report list: compiled, waves, errors, warnings, items, issues, script, suggestedOps, clips, checks, deliveryChecks, qcWarnings, scenes, matches...'),
        id: str('Only report rows with this id'),
        offset: int('First report row, from 0'),
        limit: int('Report rows, 1-24 (default 1)'),
        shots: list('Up to 200 shots: {id, duration (s), visual or action, lastVisual (end frame), characters:[name], line, speaker, scene, camera, framing, wear:{name:outfit}, dependsOn}', 'object'),
        shotsPath: str('JSON file: shots array or {shots:[...]}'),
        timelinePath: str('timeline.json to review'),
        timeline: obj('Inline timeline to review'),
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
      errors: any('Problems to fix: id, code, msg; a count in summary'),
      warnings: any('Risks: id, code, msg; a count in summary'),
      score: num('Review: 0-100, higher is cleaner'),
      issues: any('Review: severity, code, clip, time and message'),
      suggestedOps: any('Review: edits to pass to ob_render ops; a count in summary'),
      script: any('Numbered lines in output seconds. Pass rev and scriptRev to keep_sentences'),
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
    description: 'Check 1–24 video/image/audio files for decode errors, black, flicker, frozen takes, dead heads/tails, bad audio, length, identity/seam drift, lines and lip-sync. ' +
      'Returns ok, review (look or listen), auto_trim (safe trim: from_shots applies it, or ob_fix) or hard_fail (retake). contactSheetOut: one review JPEG (+ refs). If pending=true, repeat the same call. ' +
      'Never changes sources; caches results in .ob-cache and replaces contactSheetOut.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath, detail, maxBytes, brief,
        inputs: list('Files: [{path, id, expectedDuration, expectedLine, ref, hasPerson (if no ref), still (meant to hold), silent (nobody speaks)}], or [{shotsPath, castPath, takes, ids}] to match takes, refs, seams, lines', 'object'),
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
      items: any('Per file: id, verdict, issues, duration, res, lufs, identity, lipSync, suggestedFix, transcript, segments, lineMatch. compact may omit healthy files'),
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
    description: 'Extract still frames or audio from one media file, or analyse its shots, sync and beats.\n' +
      'Modes that write files to out:\n' +
      '- tail: last frame, e.g. to start the next shot\n' +
      '- times: frames at given seconds\n' +
      '- extract_audio: voice sample, mono 24 kHz, at most 12 s\n' +
      '- slice_grid: split a grid image into panels\n' +
      '- pair: src and compareSrc side by side\n' +
      '- seam: short clip across the cut from src to compareSrc with a continuity check, or a window of src alone\n' +
      '- cast_sheet: per-character [ref | episode shot frames] grid from shotsPath (src) + castPath (compareSrc)\n' +
      'Modes that return data:\n' +
      '- scenes: shot changes (optional sheet); strip: time bands to out (.jpg/.png)\n' +
      '- similar: shots in compareSrc that look like src (contact sheet if out is set)\n' +
      '- sync: time offset of compareSrc recordings, by sound\n' +
      '- beats: music BPM and bars\n' +
      'Existing output files are replaced; src never is. For fault checks or transcripts use ob_inspect; to change a clip use ob_fix.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        detail: oneOf(['full', 'compact'], 'compact limits the reply to maxBytes (default full)'), maxBytes,
        mode: oneOf(['tail', 'times', 'extract_audio', 'slice_grid', 'pair', 'seam', 'cast_sheet', 'scenes', 'strip', 'similar', 'sync', 'beats'], 'What to extract or analyse'),
        src: str('Source file (for cast_sheet: shots.json; for sync: reference recording)'),
        out: str('Output file. Several images get _01, _02... before the extension'),
        outPaths: list('One output per time or grid panel, instead of out', 'string'),
        times: list('Seconds. times: frames to take (default [0]); similar: frame of src; pair: [src, compareSrc]', 'number'),
        crop: list('tail/times/pair: [x, y, width, height] in source pixels', 'number'),
        range: list('strip/scenes/extract_audio: [start, end] seconds', 'number'),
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
      warnings: any('slice_grid: wrong panel shape; pair: nothing changed'),
      seamMetric: any('seam: meanAbsDiff (0-255) and seamless'),
      characters: any('cast_sheet: per-character ref and shot drift metrics'),
      scenes: any('scenes: start and end per shot'),
      matches: any('similar: src, at, from, to and score (0-1), best first'),
      results: any('sync: src, offset (s after the reference started), confidence, ok'),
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
    description: 'Audio output: trim, cuts, splice, speed, effects or convert. For layers use ob_render. Video to MP4: trim, cuts, speed, zoom, colorRef, audioShift (fix AV offset), dub + dubFit (align/tempo-fit dubbing) or optional external lipSync bridge. splice instead joins parts of takes. ' +
      'For multi-clip edits use ob_render; for new clips or TTS ob_synth. trim overrides autoTrim; times are source seconds. Source is never changed; existing out is replaced.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        src: str('Clip to repair; required unless splice is used'),
        out: str('New .mp4 or audio-only .mp3/.wav/.flac/.m4a/.aac file, distinct from sources'),
        audio: obj('Audio output only: {volume:0–4, denoise:true, fadeIn, fadeOut} on the joined result, fades in seconds'),
        autoTrim: bool('Cut a frozen or black head and tail without cutting speech'),
        trim: list('Keep only [start, end]', 'number'),
        cuts: { ...list('Ranges to remove: [[start, end], ...]'), items: { type: 'array', items: { type: 'number' } } },
        splice: list('Parts to join: [{src, start, end}], audioMaster only for video', 'object'),
        speed: num('0.25-4, keeps voice pitch'),
        zoomEnd: num('Final zoom of a slow push-in, 1-1.6'),
        colorRef: str('Image or video to match in brightness'),
        audioShift: num('Shift audio by -5..5 s (+ delays it)'),
        dub: str('Local audio file to replace clip sound'),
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
    title: 'Create clips, PPT, voice and sound',
    description: 'Create clips, PPT decks or sound locally without a paid video model:\n' +
      '- 25d: camera move over image. animatic: slideshow (slides).\n' +
      '- html: web card, alpha motion or WebGL previs (html/htmlPath + Chrome).\n' +
      '- ppt: .pptx, .html, contact sheet .jpg/.png, narrated .mp4 or timeline.json (deck/deckPath/shotsPath).\n' +
      '- tts: speech from text or batch dubs (shotsPath + castPath). score/sfx: music or SFX.\n' +
      'Repair clips with ob_fix; assemble with ob_render. Existing out is replaced.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        mode: oneOf(['25d', 'html', 'animatic', 'ppt', 'tts', 'score', 'sfx'], 'What to create'),
        out: str('Output file (.mp4/.mov/.webm/.pptx/.html/.json/.wav/.m4a/.mp3), or folder for tts batch'),
        image: str('25d: source image'),
        audio: str('25d: sound to add'),
        motion: oneOf(['auto', 'zoom_in', 'zoom_out', 'pan_left', 'pan_right', 'breathe'], '25d: camera move (auto = zoom_in)'),
        duration: num('Seconds: 25d/html 0.5-30, ppt per-slide default 4.5, sfx 0.2-30, score 1-180'),
        fps: int('25d/html/ppt: 12-60 (default 24)'),
        aspect: oneOf(['9:16', '16:9', '4:3', '21:9', '1:1', '4:5'], 'Frame shape (default 9:16; ppt 16:9)'),
        resolution: oneOf(['720p', '1080p'], 'Short side (default 1080p; animatic 720p)'),
        html: str('html: page source'),
        htmlPath: str('html: page file; may use sibling files'),
        transparent: bool('html: alpha (.mov ProRes 4444 or .webm VP9)'),
        animate: bool('html: frame-by-frame motion (auto on with __obSeek or __timelines)'),
        slides: list('animatic: [{image, audio, duration (0.5-20 s)}]', 'object'),
        deckPath: str('ppt: deck.json, shots.json, or .pptx'),
        deck: obj('ppt: inline {title, theme, aspect, slides:[...]}'),
        text: str('tts: text, one sentence per line (max 200)'),
        shotsPath: str('tts/ppt: shots.json for batch dubs or storyboard deck'),
        castPath: str('tts/ppt: cast.json for voices or cast sheet'),
        voice: str('tts/ppt: voice, e.g. zf_xiaobei or zh-CN-YunxiNeural'),
        style: oneOf(['suspense', 'guofeng', 'cinematic', 'lofi', 'piano'], 'score: mood (default cinematic)'),
        bpm: num('score: tempo, 50-180 (default 96)'),
        sfxKind: oneOf(['heartbeat', 'whoosh', 'impact', 'chime', 'rain'], 'sfx: sound (default impact)')
      },
      required: ['mode', 'out']
    },
    outputSchema: reply({
      mode: str('Mode performed'),
      format: str('ppt: pptx, html, contact_sheet, mp4 or timeline'),
      out: str('File written'),
      slideCount: int('animatic/ppt: slide count'),
      duration: num('Length in seconds'),
      res: str('Canvas size, e.g. 1920x1080'),
      engine: str('tts/ppt: TTS engine used'),
      warnings: list('Non-fatal warnings', 'string'),
      segments: list('tts: [start, end] seconds per line')
    }),
    annotations: hints(true, true, true)
  },
  {
    name: 'ob_render',
    title: 'Edit and render timeline',
    description: 'Edit or render video or audio (.mp3/.wav/.flac/.m4a/.aac). Pass timelinePath or timeline, then:\n' +
      '- ops: edit without rendering (preview and dryRun are ignored). The batch is all-or-nothing and saved to timelinePath; undo reverts it. ops=[] only reads the clips and rev; from_shots builds a first cut from a storyboard. Never repeat an edit that succeeded.\n' +
      '- dryRun=true: list faults before rendering (bars, dead edges, missing voice, open QC) and suggestedOps. preview=true: quick 540p draft beside the final file. Neither: final render, replacing output.path.\n' +
      'If a render returns pending=true, call again with the same arguments until done=true; finished segments are reused. phase=review: see blocked checks or needsChoice (maxSeconds). ' +
      'To find what to edit, review the cut with ob_compile; repair single clips with ob_fix. Source clips are never changed. ' +
      'Timeline fields and ops: resource ob-nano://skills/ob-nano-timeline.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        timelinePath: str('timeline.json; paths inside are relative to it. Only from_shots can create it'),
        timeline: obj('Inline {output:{path,maxMB?,maxSeconds?}, clips:[{src,trim?,fit?,focus?}]}. Audio output: clips with speed/audio, audio.bgm and sfx. Edits returned unsaved'),
        detail, maxBytes, brief,
        pipeline: list('Check and trim raw clips first; must be exactly ["inspect","safe_fix","reinspect","render","verify"]. Not with ops or dryRun', 'string'),
        finish: bool('Render to the end in one long call'),
        dryRun: bool('Check only, no media written'),
        preview: bool('Render <name>.preview.mp4 at 540p'),
        ops: list('Edits in order; clips count from 1, times are output seconds: {op:"cut",start,end}, {op:"split",at}, {op:"move",clip,to}, {op:"copy"|"remove",clip}, {op:"insert",clip:{src},to}, {op:"set",clip,start,end,...clip fields} (source seconds), {op:"set_all",...fields}, {op:"slip",clip,delta}, {op:"retime",factor}, {op:"settings",audio|look|output|subtitles:{}}, {op:"beats",every}, {op:"keep_sentences",ids,scriptRev} alone with expect=rev, {op:"from_shots",shotsPath,takes,dubs,partial,replace} first in the batch; {op:"undo"} or {op:"redo"} alone', 'object'),
        expect: str('rev from the last read; the edit fails if the file has changed since')
      }
    },
    outputSchema: reply({
      done: bool('Render is finished'),
      pending: bool('Call again with the same arguments'),
      ok: bool('No failure, output tracks checked when done'),
      phase: str('Current step; review means a clip needs a decision'),
      progress: obj('Segments or files done, and total'),
      outputPath: str('Video or audio file'),
      srtPath: any('Subtitle file, or null'),
      nlePath: any('Exported editor project, or null'),
      duration: num('Length in seconds'),
      delivery: obj('Final spec result, failed and unmeasured fields; page deliveryChecks'),
      qcWarnings: any('Problems in the finished video, and takes used with open QC findings; a count in summary'),
      blockedClip: int('Pipeline: first blocked clip, from 1'),
      checks: any('Pipeline: result per clip; blocked says why'),
      suggestedOps: any('Dry run/pipeline: edits to pass to ops; a count in summary'),
      rev: str('Edit: new timeline version, for expect'),
      changed: bool('Edit: the timeline was changed'),
      fromShots: obj('from_shots: clips built; missing, picked, trimmed, dubbed shots'),
      clips: any('Edit: clip numbers with output times'),
      delta: any('Edit with compact: changed fields only'),
      ...saved
    }),
    annotations: hints(true, false)
  }
]);
