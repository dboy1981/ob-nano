---
name: ob-nano-timeline
description: Full timeline.json reference for OB-Nano's ob_render — output, clips, transitions, framing (fit), push-in/pan keyframes, speed ramps, colour grade and LUTs, text layers, audio-only editing and mixing, subtitles, sound effects — plus the edit ops. Read before writing or changing a timeline. Not for writing scripts, designing image/video generation prompts, or installing OB-Nano.
---

# OB-Nano timeline.json Reference

`ob_render` renders a declarative `timeline.json`. Paths are relative to the timeline file. Unknown effect names are rejected before rendering.

A dry run (`ob_render(timelinePath, dryRun=true)`) encodes nothing and finds what would spoil the film: missing files (all at once), black bars, dead heads and tails, low resolution, lines too long for their clip, dubs that would be cut off, lines without a voice, takes with open QC findings. `suggestedOps` repairs whatever has one clear remedy; pass it to `ops`.

Prefer editing an existing timeline with `ob_render(timelinePath, ops=[...])` (see the end of this page) over rewriting the file.

## Audio only

Select audio by `output.path` ending in .mp3, .wav, .flac, .m4a or .aac. For a single recording or simple splice use `ob_fix` with the same output extensions. Both tools re-encode to 48 kHz stereo, protect all inputs and replace existing output after verification.

```json
{"timeline":{"output":{"path":"mix.mp3"},"clips":[{"src":"intro.wav"},{"src":"edit.mp3","speed":1.1}],"audio":{"bgm":{"src":"bed.mp3","volume":0.12},"fadeOut":1},"sfx":[{"src":"bell.wav","at":2}]}}
```

- Pass the example to `ob_render`. For file edits save the inner timeline object as JSON and use `timelinePath`. Use `dryRun:true` to check paths, audio streams and duration. Use `ops` for cuts, splits, moves and undo. Each clip needs a source audio stream. Set `trim:[start,end]` in source seconds and `speed` from 0.25 to 4. Omit trim for the full recording.
- Clip `audio` and timeline `audio` accept `volume` (linear 0–4, default 1), `denoise` (boolean), `fadeIn` and `fadeOut` (seconds after retiming). Set clip `audio.mode` to `mute` to keep its duration as silence. Timeline effects apply to the complete mix.
- `audio.bgm` loops with the music settings below. `sfx` entries play once at `at` output seconds. The main clips set the mix length. Lower gains when adding loud layers. Automatic loudness adjustment and micro-fades default to off for audio exports. Set `audio.loudnorm` to a LUFS target or `audio.crossfadeMs` to 0–100 to opt in.
- Use `output.maxSeconds` for a duration limit. Audio exports run in one call. Omit video preview, pipeline, picture effects, transitions, ramps, subtitles and video delivery settings.

## Skeleton

```json
{
  "output": { "path": "out/ep01.mp4", "aspect": "9:16", "resolution": "1080p", "fps": 24, "fit": "contain" },
  "clips": [
    { "src": "shots/s01.mp4", "trim": [0.4, 3.2] },
    { "src": "shots/s02.mp4", "transitionIn": { "type": "dissolve", "duration": 0.4 } }
  ],
  "look": { "grade": "natural_film" },
  "audio": { "bgm": { "src": "music/theme.m4a", "volume": 0.14 } },
  "subtitles": { "mode": "burn_in" }
}
```

## output

| Field | Values |
| --- | --- |
| `path` | Output file (required). `preview=true` writes `<name>.preview.mp4` at 540p next to it. |
| `aspect` | `9:16` (default), `16:9`, `3:4`, `4:3`, `21:9`, `1:1`, `4:5` |
| `resolution` | `1080p` (default), `720p`, `540p` (short side) |
| `fps` | 12–60, default 24 |
| `fit` | Default framing for every clip: `contain`, `cover`, `blur` (see Framing) |
| `quality` | compact, standard (default) or detail. CPU CRF 24/19/15, VideoToolbox 3.5/6/14 Mbps. |
| `crf` | Explicit integer 1–51 uses libx264. Omit quality. Preview uses draft settings. A maxMB re-encode changes rate control. Check encoding on the final reply. |
| `sharpness` | true or {roi,threshold,ignore,reference} to check the export. See ob-nano://skills/ob-nano-product-cinematography. |
| `visualReview` | Set to `true` for timed visual review hints. Off by default. See Visual review below. |
| `verifySheet` | `true` makes a JPEG only when there are alerts; giving an explicit output image path always writes a contact sheet (alerts first up to 12 tiles, or per-clip midpoint frames when zero alerts). |
| `maxSeconds` | Positive limit in seconds. When the planned duration exceeds it, a final render returns `phase:"review"`, `needsChoice:true` without writing the video. Dry run warns. Check the measured duration too. |
| `maxMB` | Hard cap on the final MP4, decimal MB. Over budget, retry video at a lower bitrate up to three times with the original mixed audio and dimensions. `SIZE_LIMIT` leaves prior output intact. Preview ignores the byte cap. |
| `maxTruePeakDb` | Check the finished track against this true peak ceiling in dBTP. This is a measurement target, not a limiter setting. |
| `hwAccel` | `auto` (default), `none`/`cpu` for libx264 |
| `exportNle` | `fcpxml`, `otio` or `jianying`: also writes an editable project, next to a preview too. `ob_render` with `draftOnly:true` writes only the project, without rendering a film. `jianying` writes a ready-to-open `<stem>_jianying_draft/` multi-track package with semantic track names (main video, overlays/PiP, dub/voiceover, SFX, BGM, rich text/花字, native editable subtitles, transitions, `draft_info.json`, `draft_content.json`, `draft_meta_info.json`, `Resources/`, `subtitles.srt`). Keep base clips clean and declare titles in `texts` + captions in `subtitles` so one render delivers both the final MP4 and editable Jianying tracks. `fit:"cover"`, `focus`, `motion` and music `ducking` become clip settings and editable keyframes (linear: eased moves keep their start and end). Colour grades and speed curves are not carried over; `qcWarnings` names what to redo. |
| `nleCopyMedia` | `true` copies referenced media into `Resources/` with portable draft path placeholders (recommended for macOS Jianying sandbox or sharing; auto-enabled when `nleInstall` is set); default `false` references local paths |
| `nleInstall` | For `exportNle: "jianying"`: `true` copies the draft into the detected local Jianying Pro library (macOS modern `~/Movies/JianyingPro/User Data/Projects/com.lveditor.draft` or legacy `~/Movies/JianyingPro Drafts`, Windows `%LOCALAPPDATA%\JianyingPro\User Data\Projects\com.lveditor.draft`, or `OB_JIANYING_DRAFT_DIR`), resolves placeholders and atomically registers `root_meta_info.json`; or pass a custom folder path. Exporting the same project again updates the draft it installed before, as long as nobody changed it in Jianying; a changed one is kept and a new draft added, with a warning. Other drafts are never touched, and previews do not install |
| `nleReplace` | `true`: also replace the installed draft when it was changed in Jianying. The old one moves to `<draft>_replaced_<time>/` beside the project's draft. Ask the user first |
| `nleCover` | Optional cover image path copied into the Jianying draft as `draft_cover.jpg` |
| `nleDraftName` | Optional display name when installing into the local Jianying draft library |

## clips[]

Use `trim:[in,out]` in source seconds. Top-level clip start/end trigger a dry-run warning and block rendering. Edit operations have their own timing fields.

| Field | Meaning |
| --- | --- |
| `src` | Video file (required); turn stills into clips with `ob_synth` first |
| `trim` | `[in, out]` in source seconds; default the whole file |
| `speed` | 0.25–4, constant; audio is pitch-preserved. Multiplies `ramp` when both are set |
| `ramp` | Speed curve (see Speed ramps) |
| `id`, `note` | Free labels; `locked: true` protects the clip from edit ops |
| `transitionIn` | `{ "type", "duration" }` into this clip (see Transitions) |
| `fit` | Overrides `output.fit` for this clip |
| `focus` | Original-image point, timed points or `"auto"` for cover (below). Jianying drafts carry it as position keyframes; FCPXML and OTIO omit it. |
| `motion` | Push-in / pan keyframes (see Motion) |
| `align` | Starts the clip lined up with the one before, then eases back (see Joining overlapping takes) |
| `look` | Per-clip colour (see Colour); applied before the timeline look |
| `redactions` | `[{ "rect": [0.12, 0.03, 0.65, 0.06], "start": 2, "end": 8, "mode": "solid", "color": "#000000", "strength": 16 }]` — masks sensitive areas in **source normalized coordinates (`0–1`) and source seconds** (stays locked across `trim`, `split`, `cover`/`focus` and `motion`). `mode`: `solid` (default, safest for URLs/passwords/QR codes), `mosaic`, or `blur`; `strength` 4–64 controls mosaic block size / blur radius. Omit `start`/`end` to mask the whole clip. NLE drafts do not carry `redactions`; bake via `ob_fix` first when exporting to Jianying. |
| `dialogue` | Subtitle text for this clip, in any language: the original line or its translation. Without it, subtitles come from the cached `ob_inspect` transcript. `""` = nobody speaks in this clip's own sound: no subtitles, no speech checks, no level matching (a `dub` file still counts) |
| `audio` | `{ "mode": "original" \| "dub" \| "mute", "dubSrc", "jCutSec", "lCutSec", "levelMatch" }` — `levelMatch: false` keeps this clip out of level matching (a whisper, a shout). `jCutSec` starts the sound that many seconds before the picture, `lCutSec` lets it run on over the next clips. The take's own sound stays in step with the picture, so it can only give what lies outside `trim`. A `dub` starts with its clip and is cut off where the clip ends, unless `lCutSec` carries it on |
| `overlays` | `[{ "src": "logo.png", "start": 0, "end": 2, "x": "W-w-40", "y": "40" }]`, times in clip seconds, x/y as FFmpeg expressions (default centred). Images stay up from `start` to `end`; a video overlay plays from its first frame at `start` and ends when it runs out. Optional `widthRatio` (number >0 to 1) scales either kind proportionally to that fraction of canvas width, rounded to even pixels. Omit for native size. Use `x:"W*0.94-w",y:"H*0.12"` to anchor against the scaled size. Tall overlays can extend beyond the frame. Check preview. |

## Film overlays

Put a graphic that runs on across cuts in the top-level `overlays`, next to `clips`: `"overlays":[{"src":"chart.mp4","start":12,"end":18.4,"widthRatio":1,"x":"0","y":"0"}]`. Times are film seconds, snapped to whole frames. Leave out `end` to stay until the film ends. The other fields and playback work as in clip `overlays`. Film overlays sit above clip overlays, below texts and subtitles, and their own sound is not played. Edits by `ops` move and shorten them like `texts`. A shortened video overlay still starts from its first frame, so check its timing. Jianying drafts carry them on their own tracks. FCPXML and OTIO omit them.

A full-screen overlay that ends a few frames before a cut, or runs out of picture early, lets the clip below flash up. Dry run, draft and render warn about this with the time and number of frames. Extend the overlay to the cut or make its source longer.

## Transitions

`transitionIn.type` (duration default 0.25 s, at most 40% of the clip):

- Overlapping the previous clip (shortens the timeline by the duration): `dissolve` (also `crossfade`), `dipblack`, `dipwhite`, `fadewhite`, `wipeleft`, `wiperight`, `wipeup`, `wipedown`, `slideleft`, `slideright`, `slideup`, `slidedown`, `smoothleft`, `smoothright`, `smoothup`, `smoothdown`, `circleopen`, `circleclose`, `radial`, `zoomin`, `pixelize`, `hblur`, `distance`, `squeezeh`, `squeezev`, `diagtl`, `diagbr`, `hlslice`, `hrslice`.
- Not overlapping: `fadeblack` (this clip fades in from black), `cut` (same as no transition).

Use transitions sparingly: hard cuts for dialogue, `dissolve` for time passing, `dipblack` between scenes, wipes and slides for montage or promo pacing.

## Framing (fit)

- `contain` (default): whole picture, black bars where the aspect differs.
- `cover`: fill the frame, cropping the overflow from the centre.
- `blur`: whole picture over a blurred, slightly darkened copy of itself — the usual way to put landscape footage in a vertical video.

For `cover`, specify `focus:{"x":0.25,"y":0.5}` to centre the original quarter-width point as closely as the edges allow. Both coordinates are 0–1. For a moving subject, use up to 64 points such as `[{"at":0,"x":0.2,"y":0.5},{"at":3,"x":0.7,"y":0.5}]`. Times are increasing clip-local output seconds. The frame holds outside the points and interpolates between them. Recheck after trimming or retiming.

For one continuous talking-head shot use `focus:"auto"` without motion. The optional local YuNet/SFace setup samples up to 64 images per clip. Ambiguous, missing or oversized faces cause a full-picture blur fit and warning. `framing` reports the fit, sample count and missed clip seconds. Sampling cannot certify every frame or tell who is speaking. Split at scene changes and check a preview.

## Visual review

For designed speech videos follow `ob-nano://skills/ob-nano-visual-director`. Enable `output.visualReview:true` on video timelines. Full `ob_render` replies include `visualIssues` with output seconds and 1-based layer or clip numbers. Summary returns a count. Read rows with `ob_compile({reportPath,section:"visualIssues",limit:12})`. These are review cues. They do not change edits, delivery checks or the speech score. `SUBTITLE_OVERLAP` names a text layer under burnt-in subtitles (`html` layers and text inside clips are not measured: check pages with `ob_synth` `times` + `subtitles` before rendering them).

- Dry run, preview and final check the plan. `REUSED_RANGE` repeats a source and exact trim even if the grade or overlays differ. `TEXT_ANCHOR` flags simultaneous text layers sharing an anchor. `TEXT_STACK` calls attention to three or more simultaneous layers. Only the first three active layers are listed. `OVERLAY_GAP` is the clip below showing for a few frames beside a full-screen overlay, and `OVERLAY_BLINK` is such an overlay on screen for only a few frames. A short cover at the very start is not flagged. `TEXT_LOAD` means more than three lines, over 32 units, or over eight units per second with an eight-unit allowance for short labels. Non-whitespace ASCII counts half, other code points one. These estimates exclude HTML content, subtitles and text baked into footage. Verify actual spacing by eye.
- Preview and final also sample the existing film scan twice per second. `LOW_CHANGE` marks at least six seconds within six mean absolute luma levels of the anchor on a 64×64 grid. Colour-only changes and quick events may be missed. Check whether the hold is purposeful. `FLASH_FRAMES` marks a picture of less than about 0.2 s between two hard cuts. `UNMEASURED` means the film scan was unavailable. `verifySheet` adds HOLD, REUSE, FLASH or TEXT tiles when there is room.

## Delivery checks

`verified` covers tracks and decode. `delivery.result` is `pass`, `fail` or `unmeasured`. Review `failed` and `unmeasured` lists, then `deliveryChecks` for targets and actuals (also a report section). Resolution, fps (±0.05), duration (one frame plus 60 ms) and explicit limits are checked. Numeric `audio.loudnorm` requests an integrated loudness check within 1 LU. A silent mix has no measurable loudness. An intact file can miss its targets.

## Motion (push-in / pan)

```json
"motion": { "from": { "zoom": 1, "x": 0.5, "y": 0.5 }, "to": { "zoom": 1.25, "x": 0.4, "y": 0.35 }, "ease": "inout" }
```

- `zoom` 1–3 (1 = framed as `fit` gives it); `x`/`y` 0–1 is the point the frame drifts towards (0 = left/top edge).
- Runs over the whole clip; `ease` is `inout` (default) or `linear`. Zoom 1 → 1 means no motion.
- Good defaults: slow push-in `1 → 1.12` on emotional beats, `1.2 → 1` pull-out to reveal, same zoom with `x` 0.3 → 0.7 for a pan across stills.

## Joining overlapping takes

For one long action generated in parts, with about 1 s of overlap. `ob_frame({mode:"join", src:"a.mp4", compareSrc:"b.mp4", times:[9.1], out:"seam.jpg"})`, where `b` starts at 9.1 s of `a`, returns up to three `joins`. End `a` at `cut[0]`, start `b` at `cut[1]`, and copy `align` into the clip of `b`:

```json
"align": { "zoom": 1.05, "x": -0.03, "y": -0.02, "brightness": 1.01, "cb": 0.5, "cr": -0.5, "ease": 2.5 }
```

- `zoom` 0.8–1.25 about the picture centre, then `x`/`y` shift by a fraction of the picture (right/down positive, up to 0.2). `brightness` is a factor, `cb`/`cr` are colour offsets in 8-bit levels. All ease back to neutral in `ease` seconds (0.2–10, default 2.5).
- The outermost pixels are repeated where the shift would show a gap. That is invisible on a plain backdrop only.
- Needs `fit:"cover"` when the aspect differs, and does not combine with `focus`. Splitting the clip keeps the move going (`at` = seconds already eased). Editor drafts do not carry it.
- Made for one person on a plain backdrop. Otherwise the reply has `reliable:false`, a reason in `warnings` and no `align`: choose by eye.

## Speed ramps

```json
"ramp": [[2.0, 1], [2.4, 0.25], [3.6, 0.25], [4.0, 2]]
```

- Points are `[source second, speed]` in the clip's source file (the same seconds `ob_inspect` reports), linear between points and constant before the first and after the last. Speed 0.1–10 after multiplying by `speed`.
- Because points use source seconds, `trim`, `split`, `cut` and `slip` keep the curve where it was.
- Every output frame shows the source frame at its exact mapped time, also across render segments.
- Audio follows the curve like tape: pitch drops in slow motion and rises when fast, and stays locked to the picture. For speech you want to keep natural, use a constant `speed`; or set `audio.mode` to `mute` and lay music or effects over the ramp.
- Typical: normal speed into the action, a short ramp down to 0.2–0.3 for the hit, ramp up to 1.5–2 out of it.
- NLE exports carry a ramped clip at its average speed.

## Colour (look)

Timeline-level `look` applies to the whole cut after per-clip looks:

```json
"look": { "grade": "teal_orange", "lut": "luts/film.cube", "adjust": { "exposure": 0.1, "contrast": 1.05, "saturation": 1.1, "gamma": 1, "temperature": 5600 }, "grain": 6, "vignette": true }
```

- `grade` presets: `natural_film`, `warm_drama`, `noir`, `teal_orange`, `vivid`, `bleach`, `none`.
- `lut`: `.cube`, `.3dl`, `.dat`, `.m3d` or `.csp` file, applied after the preset.
- `adjust`: `exposure` −1…1, `contrast` 0.5–2, `saturation` 0–3 (0 = black and white), `gamma` 0.5–2, `temperature` 2000–12000 K (lower is warmer).
- `grain` 1–20 and `vignette` exist only at timeline level.
- A clip's `look` takes `grade`, `lut` and `adjust`; use it to match shots from different cameras before the global grade.

## Text layers (texts)

Top-level `texts` place titles and graphics in output seconds, above the colour grade and below subtitles:

```json
"texts": [
  { "text": "第一集 · 重逢", "start": 0.3, "end": 2.8, "style": "title" },
  { "text": "三年后，她回来了", "start": 0.7, "end": 2.8, "style": "subtitle", "animation": "slide_up" },
  { "text": "林夏\n金牌律师", "start": 3, "end": 6, "style": "lower_third" },
  { "text": "独家", "start": 0, "end": 60, "style": "tag" },
  { "text": "太离谱了！", "start": 9.2, "end": 11, "style": "huazi", "x": 0.5, "y": 0.3 }
]
```

| Field | Meaning |
| --- | --- |
| `text` | Text; `\n` starts a new line (in `lower_third` the first line is the name, the rest a smaller role line) |
| `start`, `end` | Output seconds; `end` defaults to `start + 3` |
| `style` | `title` (big centred), `subtitle` (line under a title), `lower_third` (name bar, bottom left), `tag` (corner badge, top right), `huazi` (bold stroked 花字), `plain` (default) |
| `position` | `center`, `top`, `bottom`, `top_left`, `top_right`, `bottom_left`, `bottom_right`; or `x`/`y` 0–1 for the centre point |
| `animation` | `fade` (default), `slide_up`, `none`; `fade` sets the seconds (default 0.3) |
| `size` | Font size in output pixels (default scales with the frame) |
| `color`, `bg`, `accent`, `font`, `rotate` | Text colour, box colour, accent (lower-third bar, 花字 shadow, tag box), font family, rotation −45–45° |
| `vertical`, `letterSpacing` | `vertical: true` sets vertical CJK layout (`writing-mode: vertical-rl` and line-per-char in Jianying); `letterSpacing` adds 0–80 px character tracking |
| `html` | Instead of `text`: your own HTML laid out on the full frame |

- Needs Chrome or Chromium (`ob_env` reports it; set `OB_NANO_CHROME` if it is installed elsewhere). Without it the render still finishes and warns that texts were skipped.
- Keep titles clear of the subtitle area (bottom 20%) and corner tags small; one `huazi` per beat is plenty.
- Clip edits (`cut`, `remove`, `insert`, `move`, `copy`, `set`, `set_all`, `retime`, `beats`) move and retime `texts` and `sfx` with their owning clips and warn when a deleted or trimmed clip drops or shortens them; replace them all with `{ "op": "settings", "texts": [...] }`.

## audio (timeline)

| Field | Meaning |
| --- | --- |
| `voiceover` (or `narration`) | Full-film narration file path, `{ "src", "at": 0, "volume": 1, "fadeIn": 0, "fadeOut": 0, "name": "旁白" }`, or array of them — mixed into the dialogue bus so BGM `ducking` responds automatically, used for subtitle VAD/transcript alignment, and exported as a dedicated dub/voiceover track in NLE projects |
| `bgm` | `{ "src", "volume": 0.14, "ducking": true, "from": 0, "fadeIn": 0, "fadeOut": 1, "name": "配乐" }` — loops to length; ducks under dialogue & voiceover; `from` starts that many seconds into the music; fades in/out in seconds (max 10, default 1 s fade-out at the end) |
| `bgmTracks` | Optional array of multiple layered music tracks (same fields as `bgm`, plus optional `start`/`end` in output seconds), each exported onto its own named NLE music track |
| `voiceEnhance` | `true`: high-pass, denoise and gentle compression on dialogue and voiceover. Each recording is cleaned by the noise measured in its own pauses |
| `levelMatch` | `true`: one constant gain per clip (up to +18 dB, never into clipping) brings speech to a common level before the final loudness pass. Only clips with `dialogue` or a cached transcript; ambience is left alone. Off by default: a spread above 8 dB is only reported in `qcWarnings`. Not carried into NLE exports |
| `loudnorm` | Target LUFS, default −16; `false` to skip |
| `crossfadeMs` | Micro-fade at every audio cut, default 20 (max 100) |
| `roomTone` | `quiet_room` or `night_wind` bed under everything |

`sfx` (top level): `[{ "src": "sfx/whoosh.wav", "at": 3.2, "volume": 0.7, "name": "金属音效" }]`, `at` in output seconds (or a relative anchor object).

## anchors (relative timing)

Bind sound effects, titles, overlays, markers, music, voiceover, or subtitle cues to clip boundaries or shared named events so edits to earlier clips keep everything aligned:

```json
{
  "anchors": {
    "hero_reveal": { "clip": "hero", "edge": "start", "offset": 0.4 },
    "flash_peak": { "anchor": "hero_reveal", "offset": 0.15 }
  },
  "sfx": [{ "src": "sfx/hit.wav", "at": { "anchor": "hero_reveal" } }],
  "texts": [{ "text": "SSR 登场", "start": { "anchor": "hero_reveal" }, "duration": 1.6, "style": "title" }],
  "overlays": [{ "src": "fx/flash.mov", "start": { "anchor": "flash_peak" }, "end": { "clip": "hero", "edge": "end" } }]
}
```

- Reference shape: `{ "clip": 1 | "clip_id", "edge"?: "start" | "end" | "mid", "offset"?: 0 }` or `{ "anchor": "name", "offset"?: 0 }`.
- `texts`, `overlays`, and `subtitles.cues` also accept `"duration"` when `"end"` is omitted.
- `dryRun: true` reports every resolved anchor timestamp under `renderPlan.anchors`; `ops: [{ "op": "settings", "anchors": { ... } }]` merges or removes (`null`) anchors, and numeric `{ "clip": n }` references remap automatically across clip inserts, moves and removals.

## subtitles

| Field | Meaning |
| --- | --- |
| `mode` | `soft_srt` (default, writes .srt), `burn_in`, `ass_karaoke`, `none` (warns if `exportNle: "jianying"` has speech/dialogue) |
| `source` | `auto` (default: `dialogue`, else transcript), `dialogue`, `transcript` |
| `cues` | Optional explicit `[{ "start", "end", "text" }]` array (e.g. from `ob_synth(mode="tts")` reply) |
| `srtPath` | Optional existing `.srt` file path to import directly for burn-in and Jianying native subtitle tracks |
| `fontSize`, `color`, `y`, `marginBottom` | Subtitle size (px), hex `#RRGGBB` colour, vertical position of the **bottom edge** of the last line, not its middle (`y` 0–1 top-to-bottom, or `marginBottom` 0–0.9 from the bottom; e.g. `y: 0.76` for the Douyin safe zone). Two lines at the default size reach about 0.075 further up on a 9:16 film, so keep other text above `y - 0.09`; applied consistently to burn-in and Jianying native subtitles |
| `sync` | For `cues` / `srtPath`: `true` moves them onto the speech that is heard, in order and with their text unchanged (`cueSync` counts the moved ones). Left out, the times are kept and a warning names cues that are not on screen when somebody speaks, with the edit that fixes them in `suggestedOps`. `false`: the times are meant that way |
| `vadAlign` | Default `true`: `dialogue` follows the speech that is heard (the clip's own sound or dub; top-level `voiceover` when the clip is muted). With a cached `ob_inspect` transcript it follows the spoken words, also under music, and a translation follows the original sentence by sentence. Without one it follows the pauses: 0.5 s or more at punctuation starts a new cue. `false` spreads it evenly |
| `avoidEdgePunctuation` | `false` to allow punctuation at line starts |

## Choosing sentences

Use `ob_compile({timelinePath})` after transcription. Each `script` row has a one-based id, clip, at, end, duration and text. Page a long script with `detail:"summary"` and section `script`. `speechCutSeconds` estimates the length when keeping all numbered sentences with short breaths. When `needsChoice` is true, choose content with the user or within their brief. Do not cut off the last word to meet a limit.

Submit `ob_render({timelinePath,expect:rev,ops:[{op:"keep_sentences",ids:[1,3],scriptRev}]})` using both values from the same review. Only the selected spoken sentences remain in source order, with up to 80 ms padding on each side. Clips without rows remain. This standalone, undoable edit requires current word timings, hard cuts and original speech. It rejects overlapping lines, locked changes, hand-written dialogue, dubs and J/L cuts. Re-review after any edit or transcript change.

## Cutting to a script

`ob_compile({timelinePath, script})` takes teleprompter text or a `.txt`/`.md` path and one clip per raw recording, already transcribed by `ob_inspect`. Words are matched by sound, so homophones and traditional characters do not matter. Reply: `script` rows `{id, text, takes, take, clip, start, end, missing?}` (`start`/`end` in seconds of the recording), `extras` (`n`, text; not in the script), `missing`, `listen` (output seconds of cuts without a silence beside them) and `suggestedOps`.

`{ "op": "follow_script", "script", "scriptRev", "takes"?: {"12": 1}, "keep"?: [1], "maxPause"?: 0.7 }` applies it: lines in script order, pauses above `maxPause` seconds shortened, the script as `dialogue` of each piece (existing `cues`/`srtPath` are dropped). `sfx`, `texts` and `overlays` stay on their moment, or go with a warning if it was cut. Submit it alone; it needs hard cuts and original sound, and `undo` takes it back.

## Edit ops (no render)

`ob_render(timelinePath, ops=[...], expect=<rev>)` applies a batch atomically, saves a version, and returns clip times plus a new `rev`. Times are output seconds; `clip` is 1-based.

- `{ "op": "cut", "start", "end" }` remove a range (splits clips; later `sfx`, `texts`, `overlays` and `subtitles.cues` move along)
- `{ "op": "split", "at" }`, `{ "op": "move", "clip", "to" }`, `{ "op": "copy", "clip" }`, `{ "op": "remove", "clip" }`
- `{ "op": "insert", "clip": { "src", ... }, "to" }`
- `{ "op": "set", "clip", <any clip field>, "start", "end" }` (`start`/`end` = new trim in source seconds; `null` removes a field)
- `{ "op": "set_all", "src"?, "speed" | "transitionIn" | "audio" | "locked" | "fit" | "motion" | "look" }` on every unlocked clip (optionally only those from `src`)
- `{ "op": "slip", "clip", "delta" | "start" }` move the trim window, keeping length
- `{ "op": "retime", "factor" }` multiply every unlocked clip's speed
- `{ "op": "settings", "output" | "look" | "audio" | "subtitles" | "anchors": {...} }` merge project settings (`null` removes an anchor key); `"sfx"` / `"texts"` / `"overlays"` / `"markers": [...]` replace the list
- `{ "op": "beats", "every": 4, "src"?, "from"?, "clips"?: [first, last], "tolerance"? }` cut to the music: moves each cut, and the end of the last clip, to the nearest beat grid point by trimming or extending the clip before it (within its source). Grid = every N beats counted from the first bar start (`4` ≈ one bar, `2` = half bar, `1` = every beat). Music defaults to `audio.bgm.src` with its `from`; `clips` limits the range; `tolerance` (seconds) leaves cuts that are further away alone. Locked clips and clips with `ramp` are skipped. Text layers and sfx move with their clip. The reply adds `beats: {bpm, every, confidence, snapped, skipped}`; below 0.5 confidence listen to a preview or try `every` for the other tempo (`altBpm` from `ob_frame` beats)
- `{ "op": "from_shots", "shotsPath", "takes"?, "dubs"?, "partial"?, "replace"? }` (first in a batch) build the clips from a storyboard: one per shot in order, `line` as `dialogue` (`""` for shots without a line). The only op that can create the timeline file. `shotsPath` is relative to the timeline, `takes` (folder or list, default `fixed` then `takes`) to `shots.json`; a shot's own `take` path wins. Missing shots fail the batch unless `partial: true`; an existing cut needs `replace: true` (settings stay, `undo` works). Results of `ob_inspect` are used: a dead head or tail is trimmed (`fromShots.trimmed`), a `hard_fail` version is skipped when another one is usable, and `warnings` names shots whose check is still open. `dubs` (folder, relative to `shots.json`) puts each voice file named after a shot id, as batch `tts` writes them, on its shot in place of the take's own sound (`fromShots.dubbed`). A line longer than its shot runs on over the next ones if nobody speaks there, else the shot shows as much more of the take as the line needs
- `{ "op": "undo" }`, `{ "op": "redo" }` (alone in a batch)

`ops: []` just reads the timeline. `ob_compile(timelinePath)` reviews the cut and returns `suggestedOps` in this format.
