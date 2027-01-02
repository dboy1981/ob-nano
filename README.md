<h1 align="center">
  <img src="assets/logo.svg" width="64" height="64" alt=""><br>
  OpenBacklot Nano
</h1>

<p align="center"><strong>Stateless, zero-database, zero-console, zero-npm-dependency MCP video production engine + lightweight local <code>grep + LLM wiki</code> memory for any AI Agent platform.</strong></p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="https://github.com/dboy1981/ob-nano/releases/latest">Download</a> ·
  <a href="#get-started">Quick start</a> ·
  <a href="#8-atomic-mcp-tools">MCP tools</a> ·
  <a href="#long-productions-and-compact-replies">Long productions</a> ·
  <a href="#remake-a-reference-video">Remake a video</a> ·
  <a href="#connect-manually-over-stdio">Connect an agent</a>
</p>

![From chat to final cut. Illustration: an AI agent checks six clips with ob_inspect and renders a trailer with ob_render.](.github/readme/hero-en.webp)

<p align="center">
  <a href="LICENSE"><img src=".github/readme/license.svg" alt="MIT License"></a>
  <a href="#get-started"><img src=".github/readme/node.svg" alt="Node.js 22.13+"></a>
  <a href="#connect-manually-over-stdio"><img src=".github/readme/mcp.svg" alt="MCP · stdio"></a>
  <a href="https://glama.ai/mcp/servers/dboy1981/ob-nano"><img src="https://glama.ai/mcp/servers/dboy1981/ob-nano/badges/score.svg" alt="OpenBacklot Nano MCP server on Glama"></a>
</p>

OB-Nano hands dialogue, planning, concurrency, and external AI image/video APIs back to your Agent platform (Claude Code, Codex, Cursor, Antigravity, OpenCode, Cindy Desktop, DeepSeek Harness, or any standard MCP client) and focuses strictly on two things:
1. **Deterministic, cinema-grade, token-efficient media tooling** powered by Node.js 22+ and FFmpeg.
2. **A lightweight local `grep + LLM wiki` memory (`ob_wiki`)** with strict separation between the **packaged read-only System Wiki (`system-wiki/`)** and your **personal writable User/Project Wiki (`~/.ob-nano/wiki` + `.ob-wiki/`)** — shared across every Agent platform, visible, editable, forgettable, secret-guarded, and CI-verified so user/test data never leaks into releases.

## 8 Atomic MCP Tools

Every parameter and reply field is documented, and each tool declares MCP behaviour hints and an output schema. Names, descriptions and parameters take about 19 KB of context; `ob-nano host doctor` reports the full size including output schemas.

| Tool | Purpose |
|---|---|
| `ob_env` | Probe FFmpeg/ffprobe, verified hardware encoder (`h264_videotoolbox` / `h264_nvenc` / `libx264`), `wikiDir`, active `userPreferences` summaries, and optional Whisper / Chrome / TTS / local Jianying Pro draft folder |
| `ob_wiki` | Lightweight local `grep + LLM wiki` (`index \| search \| read \| write \| forget \| lint \| productions`) for preferences, non-sensitive config, auto-logged & scannable production records, skills, and entities |
| `ob_compile` | Pure-function storyboard lint, multi-model prompt compiler (`seedance`, `kling`, `veo`, `vidu`, `hailuo`) that names who speaks (`speaker`) and, for Seedance, what each reference image shows, switches character outfits per shot (`wear`), writes first- and last-frame prompts for shots with `lastVisual`, wires clay/motion blocking references (`previs` / `previsRoles` → `previsRef`, `previsSynth`, anti-clay-leak prompts and model warnings), flags characters without a look or reference image and files missing on disk, zero-API tiering, and DAG concurrent `waves`; with `timelinePath` it reviews the cut instead (score, cuts inside words, long pauses, fillers, stutters, restarted sentences, flash frames, repeated takes), returns the spoken `script` in output time and `suggestedOps` for `ob_render` |
| `ob_inspect` | Batch L1 deterministic QC (`-xerror`, black/strobing/subtle flicker `SUBTLE_FLICKER`/mid-motion frame drops `FRAME_STUTTER`/takes that hardly move/dead heads and tails/freezes/missing sound/overload/LUFS, character/seam drift + optional local face bridge, lip-sync & AV-offset detection `LIP_STATIC`/`AV_OFFSET`/`GHOST_LIP`) → `ok \| review \| auto_trim \| hard_fail` + 1 ref-adjacent JPEG contact sheet; optional local whisper.cpp transcript (cached in `.ob-cache/`); `inputs:[{shotsPath, castPath}]` resolves takes, character refs (`wear`), lines and lip-sync, and says when a new version repeats the fault of the last one; one broken file does not stop the rest, and unchanged files are not decoded again |
| `ob_frame` | Extract tail PNG, timed/cropped frames, 24kHz voice samples, 2×2/3×3 grid slicing, A/B & lookdev comparison pairs (returns quantitative `diff` for structural similarity, brightness/contrast delta, RGB shift, changed area & `changedBounds`; pass `regions:{edit?,protect?}` to verify targeted edits vs untouched areas; zoom into one area with `crop`; warns when a fix changed nothing or drifted outside), cut seam micro-clips, and per-character `cast_sheet` across an episode; analyse footage: shot changes, find similar shots across a folder, sync cameras and audio recorders by sound; analyse music: BPM, beats, bar starts and sections, plus every drum hit with its strength when `out` is a `.json` file |
| `ob_fix` | Zero-cost FFmpeg micro-surgery (speech-safe `autoTrim`, `trim`, `cuts`, cross-take `splice` with `audioMaster`, `speed`, `speedPad` short-clip slow-mo pad & restore with original audio, `zoomEnd`, `colorRef`, `redactions` solid/mosaic/blur masking for videos & screenshots, `audioShift` AV-offset fix, `dub` + `dubFit` speech-window alignment, plain-`backdrop` replacement with the floor shadow kept, and optional `OB_NANO_LIPSYNC_CMD` bridge) |
| `ob_synth` | Zero-video-API synthesis: 2.5D motion, headless Chrome HTML cards & frame-by-frame CDP transparent motion overlays (`.mov` ProRes 4444 / `.webm` VP9 alpha; driven by `__obSeek`, CSS or paused GSAP timelines on `__timelines`, with `params` injection into `window.__obParams`/`window.__obMeta` and portable `recipe.json` motion recipes, plus a warning when nothing moves; `times` gives a sheet of stills before rendering and names text that subtitles would cover, `scenes` renders many pages in one call, and `recipe:compare` / `recipe:zoom` / `recipe:callout` / `recipe:previs` ship with it), zero-dependency 3D clay previs & custom Three.js/WebGL scenes (no GPU needed), animatic, TTS (offline Kokoro, edge-tts or macOS `say`; supports per-line timings and `shotsPath` + `castPath` batch character dubbing that names lines longer than their shot), and timed SFX |
| `ob_render` | Declarative `timeline.json` hardware-accelerated render in cached, resumable segments (fast 540p `preview`; only edited segments re-render); declarative `anchors` & relative clip timing (`{clip, edge, offset}` / `{anchor, offset}`) keep SFX, titles, overlays and markers synced across edits; `ops` edits the timeline in place (cut/split/move/slip/retime…, `from_shots` builds the first cut from the storyboard, with its dubs and without dead heads and tails, `beats` snaps cuts to the music, locked clips, undo/redo); subtitles follow explicit `cues`/`srtPath` (`sync` moves them onto the voice), cached transcripts, or `dialogue`/`audio.voiceover` in the original or a translated language, timed by the spoken words or pauses, with custom `y`/`marginBottom`/`color`; `audio.voiceEnhance` cleans up dialogue and voiceover, `audio.levelMatch` evens out speech levels between shots (J/L-cut, 30+ transitions, contain/cover/blur framing, push-in/pan motion, speed ramps, horizontal or vertical titles/lower thirds/花字 text layers, grade presets + LUTs + per-clip colour, -16 LUFS + multi-track `audio.bgmTracks` ducking with start point and fades, VAD SRT/ASS, FCPXML/OTIO/named multi-track Jianying draft packages with optional `nleInstall` + `nleCover`) + post-flight verification. `dryRun` finds what would spoil the film before anything is encoded (all missing files, black bars, dead heads and tails, low resolution, lines too long for their clip, dubs that would be cut off, lines without a voice, missing Jianying subtitle tracks, open QC findings) and returns `suggestedOps` for whatever has one clear remedy. After a render it watches the finished film once more and lists black gaps, freezes, missing sound, strobing and overload in `qcWarnings`, with times and clip numbers. |

## Product photography and focus checks

Prepare transparent images with `ob_frame` mode `photo`. Pass `times:[0.5, 1.5, 3]` with a `.png`/`.jpg` output to `ob_synth` mode `product` to preview lighting and framing stills without Chrome before rendering the full `.mp4`. Pass an equal-sized front and back for a turntable shot. The side wall is estimated unless you provide an unwrapped edge texture.

```json
{"mode":"product","image":"front.png","product":{"preset":"turntable","back":"back.png","light":"raking"},"duration":3,"out":"flip.mp4"}
```

Use `projectDir` for relative media paths, `sound.events` for timed stereo cues, `ob_inspect` with `hasPerson:false` and `sharpness.roi` for local detail, and `ob_fix` with `detailFilter` for mild denoising or sharpening. In `ob_render`, choose `output.quality:"detail"` or an explicit CPU `output.crf`, then check `encoding`. Use clip `trim:[in,out]`. Read the [shooting guide](skills/ob-nano-product-cinematography/SKILL.md) via `ob-nano skills read ob-nano-product-cinematography`.

## Edit MP3 and other audio

Pass this JSON to `ob_fix`, or save it as `args.json` and run `node bin/ob-nano.js call ob_fix args.json`. Keep seconds 10–50 and remove seconds 20–25 of the original recording. The fades apply once to the resulting 35 seconds.

```json
{"src":"talk.mp3","trim":[10,50],"cuts":[[20,25]],"audio":{"denoise":true,"volume":0.9,"fadeIn":0.5,"fadeOut":1},"out":"edit.mp3"}
```

For conversion alone, supply `src` and `out`. To join recordings, replace `src`, `trim` and `cuts` with `"splice":[{"src":"a.mp3","start":2,"end":8},{"src":"b.wav"}]`. Set `speed` to change tempo while preserving pitch (0.25–4×).

For background music or timed layers, pass the following to `ob_render`. Add top-level `"dryRun":true` to check inputs and duration first.

```json
{"timeline":{"output":{"path":"mix.mp3"},"clips":[{"src":"intro.wav"},{"src":"edit.mp3","speed":1.1}],"audio":{"bgm":{"src":"bed.mp3","volume":0.12},"fadeOut":1},"sfx":[{"src":"bell.wav","at":2}]}}
```

Both tools select the encoder by output extension. MP3, WAV, FLAC, M4A and AAC exports are re-encoded at 48 kHz stereo. Source files are protected. A verified export replaces an existing destination. See the [audio timeline reference](skills/ob-nano-timeline/SKILL.md).

## Make a vocal performance or dance video

Save these arguments as `plan.json` and run `ob-nano call ob_frame plan.json`, or pass them to `ob_frame` over MCP.

```json
{"mode":"music_video","src":"song.wav","out":"shots.json","range":[2,18],"mv":{"beatsPerShot":8,"performer":"Lead","style":"Silver stage"}}
```

Use at least four seconds of audio. Omit `range` for a whole track of up to 600 seconds. The board follows beats and energy changes, with timed movement prompts, absolute song windows (`dubRange`), shot-local seconds (`danceBeats`) and a `timeline` template with a continuous master track. Compile it with `ob_compile` and supply filmed or externally generated takes by shot ID. The host supplies any performance or singing model.

For a singer, set `mv` to `{"performance":"singing","aspect":"16:9","vocalRange":[3,15]}`. The optional vocal window uses absolute song seconds within `range` and defaults to the whole selection. Allow at least 0.5 s for the vocal and each nonempty intro or outro. The defaults remain `dance` and `9:16`. Other supported shapes are `16:9`, `21:9`, `1:1` and `4:5`.

When supported, give the authorized external model the actual audio reference. Keep native lip motion. Each shot has a `songRange` in singing mode. Only sung shots have a `dubRange` and automatic lip checks. Pass `inputs:[{"shotsPath":"shots.json"}]` to `ob_inspect` to review by shot. Singing boards prefer `takes` over `fixed` unless explicitly overridden. Test an external `ob_fix` lip repair on a short problem shot before replacing any take. See the [music video workflow](skills/ob-nano-music-video/SKILL.md) or `ob-nano://skills/ob-nano-music-video`.

## Deliver a short clip

Use the same JSON over stdio MCP or `ob-nano call <tool> -`. For a long recording, `ob_frame` with `{"mode":"strip","src":"talk.mp4","out":"strip.png"}` draws a time-labelled overview. Inspect the original frames at interesting times.

Save this as `timeline.json`, then call `ob_render` with `{"timelinePath":"timeline.json"}`.

```json
{
  "output": { "path": "short.mp4", "aspect": "9:16", "maxSeconds": 30, "maxMB": 20, "maxTruePeakDb": -1 },
  "audio": { "loudnorm": -14 },
  "clips": [{ "src": "talk.mp4", "fit": "cover", "focus": { "x": 0.25, "y": 0.5 } }]
}
```

- Focus is in the original picture. Use keyframes or `"auto"` with the optional local face detector for a single speaker. Uncertain detection falls back to `blur`.
- Over the time limit, the final render stops with `needsChoice`. Run `ob_inspect` with Whisper, review the timeline with `ob_compile`, then pass `expect` equal to its `rev` and one op `{"op":"keep_sentences","ids":[1,3],"scriptRev":"<from review>"}` to `ob_render`. This edits the timeline. Render again to export.
- The final MP4 must fit the decimal MB cap or the previous output is preserved. Look at `delivery.result` and `deliveryChecks` for measured targets, separately from track and decode status (`verified`). See the [timeline reference](skills/ob-nano-timeline/SKILL.md).

## Cut a talking head to its script

Give the agent the raw recordings and the teleprompter text, and say "cut this to the script". It uses `ob_compile({timelinePath, script:"script.txt"})` and the `follow_script` edit in the reply:

- Every line gets its last complete read-through. Misreadings, restarts and long pauses go, and the subtitles use the wording of the script. The original recordings are not changed.
- The reply lists lines nobody read (`missing`), speech that is not in the script (`extras`), and cuts worth a listen (`listen`). Choose another read-through with `takes`, keep an aside with `keep`.
- After a preview, `ob_inspect` with `expectedLine` set to the script names words left out or said twice, with the second. Whisper sometimes swallows a repeat in raw footage, so check again after cutting.
- `ob_render` reports how far the voice is above the music (`balance`) and whether voice and picture are in step (`voiceSync`). Changing only the sound or the output name reuses the rendered picture.

This needs [speech transcription](#optional-speech-transcription). Matching is built for Chinese and works by sound, so homophones and traditional characters do not matter.

## Direct the visuals of a spoken video

For talking heads, digital presenters and narrated explainers, read [Visual direction](skills/ob-nano-visual-director/SKILL.md) (`ob-nano://skills/ob-nano-visual-director`). Plan around claims and evidence, try key frames, watch a muted preview, then check timing against speech. Keep the original design for cleanup-only edits.

Use `ob-nano skills read ob-nano-visual-director` in the CLI. Tool-only clients can read the same guide via `ob_wiki` with `{"action":"read","key":"ob-nano://skills/ob-nano-visual-director","maxChars":16000}`.

Set `"visualReview":true` in video `output`. Run `ob_render` with `dryRun:true` for crowded text and reused ranges. Preview and final renders also flag low visual change lasting at least six seconds. Add `"verifySheet":true` for alert frames. Read `visualIssues` directly or page the summary count via `ob_compile` with that section name. These hints leave the edit and score unchanged.

Add `{"src":"proof.mp4","start":2,"end":5,"widthRatio":0.46,"x":"W*0.94-w","y":"H*0.12"}` to a clip’s `overlays`. For a graphic that runs across cuts, use the top-level `overlays` with film seconds. Images and video scale with canvas width across preview and final. Omit the ratio for native pixels. See the [timeline reference](skills/ob-nano-timeline/SKILL.md).

## Long productions and compact replies

Use `detail:"summary"` with `ob_compile`, `ob_inspect` and `ob_render`. Omit it or use `"full"` for the full response. The exception is a long storyboard compiled from a file: without `detail`, an `ob_compile` result over 16 KB comes back as a summary, and `next` says how to read the rows (pass `"full"` for everything, or set `OB_AUTO_SUMMARY_BYTES=0` to turn this off). Prefer file paths. Summaries carry counts, exception positions or deliverable paths. Detailed snapshots live under the project's `.ob-cache/reports/`.

1. Call `ob_compile` with `{"shotsPath":"shots.json","detail":"summary"}`.
2. Use `ob_compile` to read a report from any of these tools. Substitute the returned path in `{"reportPath":"…","section":"compiled","id":"s17"}`. QC returns zero-based `flagged` offsets for `section:"items"`. Pages default to one item, with a maximum `limit` of 24. See the [workflow](skills/ob-nano/SKILL.md) for sections.
3. Use `timelinePath` with `expect` to guard edits. Inline edits require full replies. On `reportError`, check the result before retrying any operation that may already have committed.

Save these arguments in `render-args.json` and pass them to `ob_render` or the foreground CLI. Relative tool arguments use the process working directory. Relative assets inside a timeline use its directory.

```json
{"timelinePath":"timeline.json","detail":"summary","pipeline":["inspect","safe_fix","reinspect","render","verify"]}
```

```sh
node bin/ob-nano.js call ob_render render-args.json --finish
```

Use `-` instead of a file to pipe the JSON in. Windows PowerShell 5.1 garbles non-ASCII text in pipes; use a file there.

```sh
echo '{"timelinePath":"timeline.json","dryRun":true}' | node bin/ob-nano.js call ob_render -
```

See what a tool accepts with `help <tool>`, dump machine-readable JSON schemas with `schema [tool]`, browse Skills with `skills list|read <name>`, and pass `--json` (or `OB_CLI_JSON_ERRORS=1`) for structured JSON errors:

```sh
node bin/ob-nano.js help ob_render
node bin/ob-nano.js schema ob_render
node bin/ob-nano.js skills list
node bin/ob-nano.js skills read ob-nano
```

This fixed sequence checks entire sources and trims black or frozen heads and tails, never into speech. After checking a temporary copy, the renderer applies the trim in memory and preserves the originals and timeline. Texts, sound effects, written subtitles (including `srtPath`) and the points where music enters or stops move along with the picture; `realigned` counts them. It leaves the decision to you when a clip is locked, retimed, has a transition, overlays, or its own `trim`, `focus` or `audio`, when more than half of the clip would go, or when the trim would damage narration, a sound effect or a subtitle, which `affects` in `checks` names. It also stops when a dub is longer than its picture and would be cut off. If any clip needs attention, rendering stops with `phase:"review"`: `checks` marks every such clip with `blocked`, and `suggestedOps` holds the edits to pass to `ops` before calling again. Omit `pipeline` to render an already checked timeline directly.

To finish a cut by hand without waiting for a film, pass `draftOnly:true`. It renders no video and only writes the editor project (`output.exportNle`, default `jianying`), installed into the local Jianying library when `output.nleInstall` is set. Exporting again updates that draft unless it was changed in Jianying; `output.nleReplace` replaces a changed one and keeps a backup. Push-ins, framing points and music ducking arrive as editable Jianying keyframes. There is no check of a finished film here, so watch the draft yourself. `preview:true` writes the project as well, without installing it.

```json
{"timelinePath":"timeline.json","draftOnly":true}
```

Resume only on `pending:true`, which `ob_inspect` and `ob_render` return after about 80 seconds of work. A host with a fixed call limit can state it in `OB_CALL_LIMIT_SEC`; then `finish:true` returns in time as well (both plugins do this). When the host cancels a call (`notifications/cancelled`) or stops the server, the running FFmpeg stops too. Finished render segments are kept, so calling again continues. Resuming reuses the check results and the rendered segments. Use `--finish` or MCP `finish:true` on hosts allowing long calls to bypass segment yields. Host and FFmpeg timeouts still apply. Keep local reports private as they may contain speech and paths. Measure actual cost with host usage data.

### Compact details

Use `detail:"compact"` with `ob_compile`, `ob_inspect`, `ob_frame` or `ob_render`. For example, call ob_compile with `{"shotsPath":"shots.json","detail":"compact","maxBytes":4096}`. Prefer summary for counts alone.

- Short lists remain object arrays. When a table saves bytes, pair `cols` with each row in `rows`, merge shared `defaults` and `extras[rowIndex]`, and look up coded cells in `dict[columnName]` if present. Row and dictionary indexes start at zero. Absent empty error, warning, issue and suggestion lists mean no entries.
- QC retains counts and exceptions. When normal items are omitted, use the remaining items' original offsets with the saved report. Edits require timelinePath and return rev and actual delta. One-based clip changes have set/unset fields. One-based from/remove/insert replaces a range. Global changes appear under settings. Never execute the returned delta.
- One result defaults to 4096 UTF-8 bytes. Set maxBytes from 1024 to 65536. On overflow check truncated, reportPath or reportError. Read report sections via ob_compile, including delta, clips, compiled, items, scenes, cuts, matches, frames and panels. Compact pages may shrink. Advance offset by rows actually received. On omitted, raise the limit to neededBytes or fetch that item with full. Do not replay the original operation.
- The [optional tokenizer benchmark](test/bench-compact.py) uses tiktoken in a separate Python environment. Runtime and offline regression tests need no tokenizer.

### Continue in a fresh session

On the final `ob_compile`, `ob_inspect` or `ob_render` call of a stage, use `detail:"handoff"` with file-backed inputs. Optionally add a `brief` of up to 480 characters describing the goal, constraints and open questions. Leave out credentials and chat history.

```json
{"timelinePath":"ep01/timeline.json","detail":"handoff","brief":"30-second teaser. Keep the closing line. Review cuts next."}
```

The original operation still runs and returns a separate `handoffPath`. Use the example above with `ob_compile` for a read-only cut review. In a fresh session with access to the same files, call only `ob_compile({"handoffPath":"<returned path>"})` or run `node bin/ob-nano.js resume "<returned path>"`. Reading a handoff never replays edits or starts a render.

- With `stale:false`, consult `next` and `summary`. Page through `summary.reportPath` as needed. Use the returned `rev` as `expect` for edits. Consider resuming only a pending render, preserving preview and pipeline choices.
- With `stale:true`, check `changes` and refresh the inputs, report or output. The old revision and action hints are withheld. CLI exit code is 2. On `handoffError`, verify any committed operation before retrying.
- Handoffs live under `.ob-cache/reports/` and use local paths. JSON inputs are checked by content, media by size and modification time. Restore replies are limited to 8 KiB. The host controls session switching and compaction. OB-Nano never reads or clears the chat.
- On hosts with isolated subagents (fresh context without parent chat history), the main conversation can pass `handoffPath` directly to a per-episode or per-wave production subagent for video generation, `ob_inspect` and `ob_fix`, returning only a brief summary, contact-sheet path and failed shot IDs; keep story, storyboard and visual approval in the main conversation. Hosts without isolated subagents use the same `handoffPath` in a new session.

### Automatic handoff recommendations

Save `.ob-budget.json` in the project root (or pass any budget file via `budgetPath`), for example `{"run":"ep01-a","maxCalls":12,"maxToolBytes":32768}`. Give each fresh context a different run. File-backed calls automatically discover `.ob-budget.json` up to 3 parent folders within `OB_ROOTS` (disable with `OB_AUTO_BUDGET=0`), so you do not have to repeat `budgetPath` on every call. Without a budget file nothing is metered (set `OB_AUTO_SUMMARY_BYTES` to a byte count to turn oversized compile, inspect and render replies into summaries).

- An explicit `budgetPath` or auto-discovered `.ob-budget.json` defaults file-backed production calls to summary. At any threshold, eligible summary or compact calls create a handoff in the same operation. On `budget.action:"use_handoff"`, open handoffPath in a fresh context. On `handoff_at_boundary`, use the next appropriate production call. Never repeat a committed edit. Explicit full keeps details. When all refs are ready for ≥2 `i2v` shots, `ob_compile` summary also emits `nextHint:"ready_for_wave_handoff"` to signal a clean subagent/session boundary. To meter through `OB_BUDGET_PATH`, select summary or compact explicitly for automatic handoff.
- Read counters via `ob_compile({"budgetPath":"budget.json"})` or `node bin/ob-nano.js budget budget.json`. Defaults are 12 calls or 32 KiB of combined compact UTF-8 argument and reply JSON, counting one copy. Thresholds are advisory. Concurrent calls may cross a threshold before the next check.
- Optional `maxContextTokens` checks current host-supplied `contextTokens`. `maxInputTokens` checks the sum of the run's `usage` array. Supply one final usage object per request, for example `{"id":"req-1","inputTokens":100,"outputTokens":10,"cacheReadTokens":60,"cacheWriteTokens":5}` (illustrative, total input includes reads and writes). Use only actual run data. Missing totals are null. Neither bytes nor account-wide totals measure project billing.
- Counters under `.ob-cache/usage/` beside the budget file are grouped by directory and run. Each sample contains only tool name, failure flag and byte counts. Use a new run after 4096 samples. On budgetError, verify committed changes before retrying.

## Remake a reference video

Give your agent a local video file and say "remake this with my product". The `ob-nano-remake` skill (`ob-nano://skills/ob-nano-remake`) guides it through shot detection, frames, transcript and music beats, a new shot list with prompts, and a cut that is checked against the reference.

- **Keep the structure**: same shots, timing and rhythm, with new people, product and copy.
- **Adapt the idea**: same hook and story beats, rewritten for a new topic.

OB-Nano does not generate footage or download videos from links: your agent platform's video tools or your own camera supply the shots, and the agent needs to be able to view images. If you already have a [rea-video](https://github.com/JuneYaooo/rea-video) breakdown, the skill can read its `VIDEO.md`; it is optional. Only reuse footage, music, faces and brands you have the rights to.

## Make a character dance like the video

Give your agent a dance video and a character, and say "make this character do this dance". The `ob-nano-dance` skill (`ob-nano://skills/ob-nano-dance`) guides it through checking the dance, approving the character picture, cutting overlapping motion clips, a test of about 5 seconds, and joining the takes on the original music.

- **You approve first**: the agent shows the character picture and a face close-up, and states the number of paid submissions and the files to upload before anything is generated. It does not retry on its own.
- **You need a motion-transfer model**: OB-Nano does not generate the performance. Your agent platform must offer a video model that takes a character picture and a motion video. One that also accepts a second picture can use the face close-up.
- **Face close-up included**: full-body shots leave few pixels for the face. If you do not supply a close-up, the agent makes one from the character picture with your platform's image tool.
- **Joining the takes**: `ob_frame` `join` finds the best cut in the overlap by the dancer's outline, and the `align` it returns lines up size, position and colour in `ob_render`, then eases back. It works for one person on a plain backdrop. Otherwise it says why and leaves the choice to you.
- **Best input**: one dancer, whole body in frame, one continuous shot. Use choreography, music and likenesses only with the right to do so.

### Change the backdrop

A clip of one subject on a plain backdrop can move to another scene without generating the video again. Say "put her in this courtyard", or call `ob_fix`:

```json
{ "src": "takes/dance.mp4", "out": "qc/look.png", "trim": [5, 6], "backdrop": { "src": "courtyard.png" } }
```

A `.png` `out` gives one still to approve. Change `out` to `.mp4` and drop `trim` for the whole clip, up to 60 seconds per call. Sound is kept. `backdrop.src` is a picture or a video, which loops. `shadow` (0–1, default 0.6) sets how dark the original floor shadow falls on the new floor, and `match` (0–1, default 0.4) how far the subject takes on the light of the scene.

It runs on your computer on macOS, Windows and Linux, with no model to install. It needs an even, not too dark backdrop and a camera that stands still. Choose a backdrop colour that is not in the clothes, hair or skin. Real locations and busy backdrops are refused with the reason.

## Save the videos you make often as templates

Once you have finished two or more videos of the same kind, your agent can turn what stays the same, what changes each time, the steps and the checks into a template for the next one. You can also just say "make a template from these videos".

- **You are always told**: when a template is used, the agent says which one and what it decides.
- **You stay in control**: say "skip the template this time", "raise the subtitles for this one", "change the template", "pause it", "delete the template" or "list my templates". Deleting a template never deletes finished videos.
- **Local only**: templates are plain Markdown in your user wiki (`~/.ob-nano/wiki/skills/template-*.md`), shared by all your agent platforms and never included in a release package.

See the `ob-nano-templates` skill (`ob-nano://skills/ob-nano-templates`) for the full rules.

## Get started

Choose a client on the computer where you keep your footage. Every option needs **FFmpeg / ffprobe** installed on that computer.

| Client | How to get started |
|---|---|
| Cindy Desktop | Import the [`.cindy` file](https://github.com/dboy1981/ob-nano/releases/latest) under **Plugins** and enable OpenBacklot Nano. Cindy runs the bundled worker itself: no clone or MCP config needed. |
| DeepSeek Harness | Extract the [plugin ZIP](https://github.com/dboy1981/ob-nano/releases/latest) to a permanent folder. Under **Plugins → Add plugin → Install third-party plugin**, pick the `dsh-plugin-ob-nano` folder containing `package.json` and enable it. |
| Other MCP clients (Claude Code, Codex, Cursor, Antigravity, OpenCode, …) | Install the setup skill via `npx skills add dboy1981/ob-nano --skill ob-nano-setup` and ask your agent to install and connect OB-Nano, or [connect manually over stdio](#connect-manually-over-stdio). |

The `ob-nano-setup` skill checks Node.js and FFmpeg, clones OB-Nano into `~/.ob-nano/app`, runs `host doctor`, registers the MCP server with your client (backing up its config first), and tells you when to restart. It also handles updating and uninstalling. To add the production workflow skills as well (including `ob-nano-timeline`, the full `timeline.json` reference, `ob-nano-playbooks`, end-to-end recipes for talking-head, beat-synced montage, multi-camera, vertical cut-downs, promos and voiceover, `ob-nano-ppt`, for business/work reporting & film pitch `.pptx`/`.html`/narrated video decks, `ob-nano-screenwriting`, for short-drama stories, characters and dialogue, and `ob-nano-remake`, for remaking a reference video), run `npx skills add dboy1981/ob-nano`.

### Connect manually over stdio

Prerequisites: **Node.js 22.13+** and **FFmpeg / ffprobe**. No `npm install` needed.

```sh
git clone https://github.com/dboy1981/ob-nano.git
cd ob-nano

# Check local runtime, FFmpeg, hardware encoder, and MCP schema budget
node bin/ob-nano.js host doctor

# Print ready-to-use MCP config for your Agent platform
# (claude-code | codex | cursor | antigravity | opencode | claude-desktop | generic)
node bin/ob-nano.js host config claude-code

# Or safely merge into your client config (creates a backup first)
node bin/ob-nano.js host setup claude-code   # add --roots "<folder>" to limit file access to it
```

Any other stdio MCP client can run `node --no-warnings /absolute/path/to/ob-nano/bin/ob-nano.js mcp`; `host config generic` prints the matching `mcpServers` entry. Restart your client afterwards so it loads the 8 tools.

### Optional: speech transcription

`ob_inspect` can transcribe dialogue locally with [whisper.cpp](https://github.com/ggml-org/whisper.cpp) and return sentence timestamps, with word timings in a cached JSON file. Sound notes such as `(Bell)` or `♪` are not treated as speech, and `dialogue: ""` on a timeline clip means nobody speaks in it. Install `whisper-cli` (macOS: `brew install whisper-cpp`; Windows: unpack `whisper-bin-x64.zip` from the [whisper.cpp releases](https://github.com/ggml-org/whisper.cpp/releases) and copy `whisper-cli.exe` with all its `.dll` files into `%USERPROFILE%\.ob-nano\bin\`) and put a multilingual ggml model in `~/.ob-nano/models/` (or set `OB_NANO_WHISPER_MODEL`). For Chinese speech take `ggml-large-v3-turbo-q5_0.bin` (547 MB); `ggml-base.bin` gets many words wrong. The `ob-nano-setup` skill lists a source that works in mainland China and the checksum. `OB_NANO_WHISPER_LANG` sets the language (default `auto`). Without them, everything else works and transcription is skipped.

Results are cached in `.ob-cache/` next to the media (render segments next to `timeline.json`). The folder can be deleted at any time and is never committed or packaged.

### Optional: Kokoro voices

`ob_synth` TTS uses [Kokoro](https://github.com/hexgrad/kokoro) when it finds a Python with `kokoro` and `misaki[zh]` installed: a venv at `~/.ob-nano/kokoro`, or any Python named by `OB_NANO_KOKORO_PYTHON`. OB-Nano never installs it. Kokoro needs PyTorch (1–2 GB) and Python 3.10–3.12, and downloads its model from Hugging Face on first use (set `HF_ENDPOINT` to use a mirror). Pick a voice by name (`zf_xiaobei`, `zm_yunxi`, `af_heart`…). Without Kokoro, edge-tts and macOS `say` still work. The `ob-nano-setup` skill has the exact commands.

### Optional: face comparison

Once installed, `ob_inspect` also catches a face that turns into someone else while hair and clothes stay the same (`IDENTITY_DRIFT`), and a person who is not the one in the portrait (`FACE_MISMATCH`). It uses OpenCV's [YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) and [SFace](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface) from `~/.ob-nano/face` and runs entirely on your computer. The download is about 75 MB; OB-Nano never installs it. Side views, covered or tiny faces and two people in frame are skipped. With a storyboard, shots that list characters are compared automatically; for a single file pass `ref` (a portrait, more accurate) or, without one, `hasPerson:true`. `faceCheck` in the reply says how many takes were compared and why the others were not. The `ob-nano-setup` skill has the exact commands.

### Direct CLI Access to Local Wiki Memory

`ob_compile` and `ob_render` automatically log non-temporary project progress, episode paths, outputs, and handoffs to `~/.ob-nano/wiki/productions/` (preserving manual notes; set `OB_AUTO_LOG=0` to disable, or `OB_PROJECTS_DIR` to scan extra folders for unlogged projects):

```sh
node bin/ob-nano.js wiki write --category preferences --slug video-style --title "Default Video Style" --tags video,aspect --body "Default to 9:16 portrait, Seedance 2.5, original audio without extra BGM."
node bin/ob-nano.js wiki productions --query "my-drama" --scan ~/Movies
node bin/ob-nano.js wiki index
node bin/ob-nano.js wiki search "Seedance"
node bin/ob-nano.js wiki lint
```

### Thin Platform Plugins (Cindy & DeepSeek Harness)

Every feature works identically via standard MCP stdio. Thin packaging wrappers for Cindy Desktop (`ob-nano-<ver>.cindy`) and DeepSeek Harness (`dsh-plugin-ob-nano-<ver>.zip`) are built from the exact same core:

```sh
npm run build:cindy -- --no-bump
npm run build:deepseek
npm test -- --test-concurrency=2
```

## License

[MIT](LICENSE)
