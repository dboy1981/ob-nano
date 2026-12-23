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

const budgetPath = str('Path of a usage budget file containing e.g. {"run":"ep01","maxCalls":12}; the size of this call is logged under .ob-cache next to it');
const detail = oneOf(['full', 'summary', 'handoff', 'compact'],
  'Reply form: full (default); summary = counts + reportPath; compact = size-limited rows; handoff = summary + handoffPath for a new session');
const maxBytes = int('Reply limit for detail=compact, 1024-65536 (default 4096)');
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
    description: 'Check which local video tools this machine has: FFmpeg/ffprobe, a working hardware encoder, Whisper, Chrome and TTS engines, plus the wiki folders. ' +
      'Use it once before the first media job, or after a TOOL_MISSING error. It does not look at media files; use ob_inspect for those. ' +
      'It installs and changes nothing, except that passing budgetPath logs the call; when FFmpeg is missing it returns an install hint.',
    inputSchema: { type: 'object', properties: { budgetPath } },
    outputSchema: reply({
      ready: bool('FFmpeg and ffprobe were both found'),
      ffmpeg: any('FFmpeg path, or null'),
      ffprobe: any('ffprobe path, or null'),
      hwEncoder: any('Encoder that renders will use'),
      userWikiDir: str('Writable user wiki folder'),
      optional: obj('whisper, whisperModel, chrome, and tts engine names'),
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
    description: 'Turn a storyboard into per-shot prompts for a video model, or review an edited timeline. It calls no video model and never changes the storyboard or timeline. Pass one of these:\n' +
      '- shots or shotsPath: checks the shots and returns prompts, warnings and waves (shots that can be generated in parallel). Use before generating footage.\n' +
      '- timelinePath or timeline: scores the cut, finds clipped words, long pauses and repeated takes, and returns suggestedOps to apply with ob_render. For the speech checks, first run ob_inspect on the clips with Whisper set up.\n' +
      '- reportPath + section: reads rows from a report saved by any tool.\n' +
      '- handoffPath alone resumes earlier work; budgetPath alone returns usage totals.\n' +
      'To check raw clips use ob_inspect; to edit or export use ob_render. Reports and caches go to .ob-cache.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath, detail, maxBytes, brief,
        reportPath: str('Report to read, from an earlier reply'),
        handoffPath: str('Handoff file to resume; pass no other argument'),
        section: str('Report list: compiled, waves, errors, warnings, items, issues, script, suggestedOps, clips, checks, qcWarnings, scenes, matches...'),
        id: str('Only report rows with this id'),
        offset: int('First report row, from 0'),
        limit: int('Report rows, 1-24 (default 1)'),
        shots: list('Up to 200 shots: {id, duration (s), visual or action, characters:[name], line, speaker, scene, camera, framing, wear:{name:outfit}, dependsOn}', 'object'),
        shotsPath: str('JSON file with the shots array, or {shots:[...]}'),
        timelinePath: str('timeline.json to review'),
        timeline: obj('Inline timeline to review'),
        cast: obj('Characters by name: {look, ref (image), voice, outfits}'),
        castPath: str('JSON file with cast'),
        scenes: obj('Scenes by name, each with an optional ref image'),
        scenesPath: str('JSON file with scenes'),
        targetModel: oneOf(['seedance', 'kling', 'veo', 'hailuo', 'vidu', 'generic'], 'Prompt dialect (default generic)'),
        aspect: oneOf(['9:16', '16:9', '21:9', '1:1', '4:5', '3:4'], 'Frame shape (default 9:16)'),
        style: str('Visual style added to every prompt')
      }
    },
    outputSchema: reply({
      ok: bool('Storyboard has no errors'),
      compiled: any('Per shot: id, tier (i2v, static_25d or html_motion), firstFramePrompt, videoPrompt, refs, dependsOn'),
      waves: any('Shot ids grouped by generation round'),
      errors: any('Problems to fix: id, code, msg; a count in summary'),
      warnings: any('Risks: id, code, msg; a count in summary'),
      score: num('Review: 0-100, higher is cleaner'),
      issues: any('Review: severity, code, clip, time and message'),
      suggestedOps: any('Review: edits to pass to ob_render ops; a count in summary'),
      script: any('Review: spoken lines with output times'),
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
    description: 'Check one file (path) or up to 24 (inputs) for technical faults in video, images or audio: decode errors, black frames, flicker, frozen heads or tails, very low sound and unexpected length. ' +
      'Each file gets a verdict: ok, auto_trim (repair with ob_fix) or hard_fail (generate or shoot again). ' +
      'Use it on new footage before editing, or to get a transcript. It does not judge content: set contactSheetOut and look at the sheet, or watch the clip. ' +
      'To review an edited timeline use ob_compile; to pull frames or find shot changes use ob_frame. ' +
      'Sources are never changed. Transcripts are cached in .ob-cache, and an existing file at contactSheetOut is replaced.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath, detail, maxBytes, brief,
        inputs: list('Files: [{path, id, expectedDuration (s), expectedLine (script to compare with the speech)}], or [{shotsPath, takes (folder), ids:[shot id]}] to find takes named after their shot id beside shots.json and check their lines', 'object'),
        path: str('Single file, instead of inputs'),
        id: str('Label for path'),
        contactSheetOut: str('JPEG to write with sample frames of every clip that did not hard_fail'),
        framesPerClip: int('Frames per clip on the sheet, 1-8 (default 4)'),
        tileWidth: int('Width of each sheet frame in pixels (default 320)'),
        transcribe: oneOf(['auto', 'true', 'false'], 'auto (default) transcribes when Whisper is set up; true also adds an issue if Whisper is missing; false skips it')
      }
    },
    outputSchema: reply({
      summary: obj('Number of files per verdict'),
      items: any('Per file: id, verdict, issues, duration, res, lufs, suggestedFix, transcript, segments, lineMatch (0-1). compact may omit healthy files'),
      lineCheck: obj('Script lines checked, flagged and unchecked (not transcribed)'),
      missing: list('Shot ids without a file', 'string'),
      picked: list('Shots with several takes, and the one used', 'string'),
      flagged: list('summary: positions in items that need attention, from 0', 'integer'),
      contactSheet: any('Contact sheet path, or null'),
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
      'Modes that return data:\n' +
      '- scenes: shot changes (contact sheet if out is set)\n' +
      '- similar: shots in compareSrc that look like src (contact sheet if out is set)\n' +
      '- sync: time offset of compareSrc recordings, by sound\n' +
      '- beats: music BPM and bars\n' +
      'Existing output files are replaced; src never is. For fault checks or transcripts use ob_inspect; to change a clip use ob_fix.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        detail: oneOf(['full', 'compact'], 'compact limits the reply to maxBytes (default full)'), maxBytes,
        mode: oneOf(['tail', 'times', 'extract_audio', 'slice_grid', 'pair', 'seam', 'scenes', 'similar', 'sync', 'beats'], 'What to extract or analyse'),
        src: str('Source file; for sync, the reference recording'),
        out: str('Output file. Several images get _01, _02... before the extension'),
        outPaths: list('One output per time or grid panel, instead of out', 'string'),
        times: list('Seconds. times: frames to take (default [0]); similar: frame of src; pair: [src, compareSrc]', 'number'),
        crop: list('tail/times: [x, y, width, height] in source pixels', 'number'),
        range: list('scenes/extract_audio: [start, end] seconds', 'number'),
        grid: obj('slice_grid: {cols, rows (1-6, default 2), trimBorder (px), aspect (e.g. "9:16": warn if panels differ)}'),
        compareSrc: str('Second file for pair and seam; file or folder for similar and sync'),
        window: list('seam without compareSrc: [start, end] seconds of src', 'number'),
        width: int('tail/times/pair: output width in pixels, keeps proportions')
      },
      required: ['mode', 'src']
    },
    outputSchema: reply({
      mode: str('Mode performed'),
      out: str('File written'),
      frames: any('times: time and path per image'),
      panels: any('slice_grid: row, col and path per panel'),
      warnings: any('slice_grid: panels do not have the shape in grid.aspect'),
      seamMetric: any('seam: meanAbsDiff (0-255) and seamless'),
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
    title: 'Repair one clip',
    description: 'Repair one video clip and save it as a new MP4: trim, remove ranges, change speed, zoom in slowly or match brightness. splice instead joins parts of several takes. ' +
      'Use it on a clip that ob_inspect marked auto_trim, or for one known fault. ' +
      'For a multi-clip edit, transitions, titles or music use ob_render; to make a clip from an image use ob_synth. ' +
      'Give src and any mix of repairs; with splice, src and the other repairs are ignored. trim takes priority over autoTrim, and all times are source seconds. ' +
      'The video is re-encoded. The source is never changed, but an existing file at out is replaced.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        src: str('Clip to repair; required unless splice is used'),
        out: str('New .mp4 file; must differ from every source'),
        autoTrim: bool('Cut a frozen or black head and tail without cutting speech'),
        trim: list('Keep only [start, end]', 'number'),
        cuts: { ...list('Ranges to remove: [[start, end], ...]'), items: { type: 'array', items: { type: 'number' } } },
        splice: list('Parts to join in order: [{src, start, end, audioMaster}]. audioMaster=true uses that take\'s sound throughout', 'object'),
        speed: num('0.25-4, where 2 is twice as fast; keeps voice pitch'),
        zoomEnd: num('Final zoom of a slow push-in, 1-1.6'),
        colorRef: str('Image or video whose brightness to match'),
        hwAccel: oneOf(['auto', 'none', 'cpu'], 'auto (default) falls back to CPU; none and cpu force it')
      },
      required: ['out']
    },
    outputSchema: reply({
      out: str('File written'),
      duration: num('New length in seconds'),
      appliedOps: list('Repairs made; copy_reencode means nothing needed changing', 'string'),
      verified: bool('The result has a readable video track')
    }),
    annotations: hints(true, true)
  },
  {
    name: 'ob_synth',
    title: 'Create clips, voice and sound',
    description: 'Create a new clip or sound on this computer without a paid video model. Choose a mode:\n' +
      '- 25d: camera move over one image (needs image). animatic: slideshow of storyboard images (needs slides).\n' +
      '- html: web card or CDP motion overlay (needs html/htmlPath and Chrome). animate=true or window.__obSeek plays CSS/JS motion.\n' +
      '- tts: speech from text (needs text). score: simple background music. sfx: one sound effect.\n' +
      'Use it for static shots, cards, narration and placeholder sound; it cannot create acting or new footage. To repair existing footage use ob_fix; to assemble the film use ob_render. ' +
      'Without voice, tts uses the first engine installed: Kokoro (offline), edge-tts (sends the text to an online service), then macOS say (offline). An existing file at out is replaced.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        mode: oneOf(['25d', 'html', 'animatic', 'tts', 'score', 'sfx'], 'What to create'),
        out: str('Output: .mp4 (.mov/.webm if transparent), .wav/.m4a (tts also .mp3)'),
        image: str('25d: source image'),
        audio: str('25d: sound to add'),
        motion: oneOf(['auto', 'zoom_in', 'zoom_out', 'pan_left', 'pan_right', 'breathe'], '25d: camera move (auto = zoom_in)'),
        duration: num('Seconds: 25d 0.5-30 (default 3.5), html 0.5-30 (3), sfx 0.2-30 (1.2), score 1-180 (15)'),
        fps: int('25d/html: 12-60 fps (default 24)'),
        aspect: oneOf(['9:16', '16:9', '21:9', '1:1', '4:5'], 'Frame shape (default 9:16)'),
        resolution: oneOf(['720p', '1080p'], 'Short side (default 1080p; animatic 720p)'),
        html: str('html: page source'),
        htmlPath: str('html: page file, instead of html'),
        transparent: bool('html: alpha channel (.mov ProRes 4444 or .webm VP9)'),
        animate: bool('html: CDP frame-by-frame motion (auto on with __obSeek)'),
        slides: list('animatic: [{image, audio, duration (0.5-20 s, default 3)}]', 'object'),
        text: str('tts: text to speak, one sentence per line for per-line timings (max 200 lines)'),
        voice: str('tts: voice name, which also picks the engine, e.g. zf_xiaobei (Kokoro) or zh-CN-YunxiNeural (edge-tts)'),
        style: oneOf(['suspense', 'guofeng', 'cinematic', 'lofi', 'piano'], 'score: mood (default cinematic)'),
        bpm: num('score: tempo, 50-180 (default 96)'),
        sfxKind: oneOf(['heartbeat', 'whoosh', 'impact', 'chime', 'rain'], 'sfx: sound (default impact)')
      },
      required: ['mode', 'out']
    },
    outputSchema: reply({
      mode: str('Mode performed'),
      out: str('File written'),
      duration: num('Length in seconds'),
      res: str('Video size, e.g. 1080x1920'),
      engine: str('tts: engine used'),
      segments: list('tts: [start, end] seconds per line, when text has several lines')
    }),
    annotations: hints(true, true, true)
  },
  {
    name: 'ob_render',
    title: 'Edit and render timeline',
    description: 'Edit a multi-clip timeline, or render it to a finished video with transitions, titles, subtitles and mixed sound. Pass timelinePath (preferred) or timeline, then:\n' +
      '- ops: edit without rendering (preview and dryRun are ignored). The batch is all-or-nothing and saved to timelinePath; undo reverts it. ops=[] only reads the clips and rev; from_shots builds a first cut from a storyboard. Never repeat an edit that succeeded.\n' +
      '- dryRun=true: check the timeline and its length. preview=true: quick 540p draft beside the final file. Neither flag: final render to output.path, replacing an existing file.\n' +
      'If a render returns pending=true, call again with the same arguments until done=true; finished segments are reused. phase=review means a pipeline check stopped on blockedClip. ' +
      'To find what to edit, review the cut with ob_compile; to repair a single clip use ob_fix. Source clips are never changed. ' +
      'Timeline fields and ops are documented in the resource ob-nano://skills/ob-nano-timeline.',
    inputSchema: {
      type: 'object',
      properties: {
        budgetPath,
        timelinePath: str('timeline.json; paths inside are relative to it. Only from_shots can create it'),
        timeline: obj('Inline timeline {output:{path}, clips:[{src, trim:[in, out]}], ...}; edits to it are returned, not saved'),
        detail, maxBytes, brief,
        pipeline: list('Check raw clips and trim faults before rendering; must be exactly ["inspect","safe_fix","reinspect","render","verify"]. Not with ops or dryRun', 'string'),
        finish: bool('Render to the end in one long call instead of returning pending'),
        dryRun: bool('Validate only; write no video'),
        preview: bool('Render <name>.preview.mp4 at 540p'),
        ops: list('Edits in order; clips count from 1, times are output seconds: {op:"cut",start,end}, {op:"split",at}, {op:"move",clip,to}, {op:"copy"|"remove",clip}, {op:"insert",clip:{src},to}, {op:"set",clip,start,end,...clip fields} (source seconds), {op:"set_all",...fields}, {op:"slip",clip,delta}, {op:"retime",factor}, {op:"settings",audio|look|output|subtitles:{}}, {op:"beats",every}, {op:"from_shots",shotsPath,takes,partial,replace} first in the batch; {op:"undo"} or {op:"redo"} alone', 'object'),
        expect: str('rev from the last read; the edit fails if the file has changed since')
      }
    },
    outputSchema: reply({
      done: bool('Video is finished'),
      pending: bool('Call again with the same arguments'),
      ok: bool('No failure; with done=true, the video has picture and sound'),
      phase: str('Current step; review means a clip needs a decision'),
      progress: obj('segmentsDone and segmentsTotal'),
      outputPath: str('Video file'),
      srtPath: any('Subtitle file, or null'),
      nlePath: any('Exported editor project, or null'),
      duration: num('Length in seconds'),
      qcWarnings: any('Problems found in the finished video; a count in summary'),
      blockedClip: int('Pipeline: clip that stopped the render, from 1'),
      checks: any('Pipeline: result per clip'),
      rev: str('Edit: new timeline version, for expect'),
      changed: bool('Edit: the timeline was changed'),
      fromShots: obj('from_shots: clips built, missing shots and takes picked'),
      clips: any('Edit: clip numbers with output times'),
      delta: any('Edit with compact: changed fields only'),
      ...saved
    }),
    annotations: hints(true, false)
  }
]);
