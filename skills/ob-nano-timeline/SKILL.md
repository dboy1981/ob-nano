---
name: ob-nano-timeline
description: Full timeline.json reference for OB-Nano's ob_render — output, clips, transitions, framing (fit), push-in/pan keyframes, colour grade and LUTs, audio, subtitles, sound effects — plus the edit ops. Read before writing or changing a timeline.
---

# OB-Nano timeline.json Reference

`ob_render` renders a declarative `timeline.json`. Paths are relative to the timeline file. Unknown effect names are rejected before rendering, so a dry run (`ob_render(timelinePath, dryRun=true)`) is a cheap syntax check.

Prefer editing an existing timeline with `ob_render(timelinePath, ops=[...])` (see the end of this page) over rewriting the file.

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
| `aspect` | `9:16` (default), `16:9`, `21:9`, `1:1`, `4:5` |
| `resolution` | `1080p` (default), `720p`, `540p` (short side) |
| `fps` | 12–60, default 24 |
| `fit` | Default framing for every clip: `contain`, `cover`, `blur` (see Framing) |
| `hwAccel` | `auto` (default), `none`/`cpu` for libx264 |
| `exportNle` | `fcpxml`, `otio` or `jianying`: also writes an editable project (not for previews) |

## clips[]

| Field | Meaning |
| --- | --- |
| `src` | Video file (required); turn stills into clips with `ob_synth` first |
| `trim` | `[in, out]` in source seconds; default the whole file |
| `speed` | 0.25–4, constant; audio is pitch-preserved |
| `id`, `note` | Free labels; `locked: true` protects the clip from edit ops |
| `transitionIn` | `{ "type", "duration" }` into this clip (see Transitions) |
| `fit` | Overrides `output.fit` for this clip |
| `motion` | Push-in / pan keyframes (see Motion) |
| `look` | Per-clip colour (see Colour); applied before the timeline look |
| `dialogue` | Subtitle text for this clip; without it, subtitles come from the cached `ob_inspect` transcript |
| `audio` | `{ "mode": "original" \| "dub" \| "mute", "dubSrc", "jCutSec", "lCutSec" }` — J-cut starts the audio early, L-cut lets it run over the next clip |
| `overlays` | `[{ "src": "logo.png", "start": 0, "end": 2, "x": "W-w-40", "y": "40" }]`, times in clip seconds, x/y as FFmpeg expressions (default centred) |

## Transitions

`transitionIn.type` (duration default 0.25 s, at most 40% of the clip):

- Overlapping the previous clip (shortens the timeline by the duration): `dissolve` (also `crossfade`), `dipblack`, `dipwhite`, `fadewhite`, `wipeleft`, `wiperight`, `wipeup`, `wipedown`, `slideleft`, `slideright`, `slideup`, `slidedown`, `smoothleft`, `smoothright`, `smoothup`, `smoothdown`, `circleopen`, `circleclose`, `radial`, `zoomin`, `pixelize`, `hblur`, `distance`, `squeezeh`, `squeezev`, `diagtl`, `diagbr`, `hlslice`, `hrslice`.
- Not overlapping: `fadeblack` (this clip fades in from black), `cut` (same as no transition).

Use transitions sparingly: hard cuts for dialogue, `dissolve` for time passing, `dipblack` between scenes, wipes and slides for montage or promo pacing.

## Framing (fit)

- `contain` (default): whole picture, black bars where the aspect differs.
- `cover`: fill the frame, cropping the overflow from the centre.
- `blur`: whole picture over a blurred, slightly darkened copy of itself — the usual way to put landscape footage in a vertical video.

## Motion (push-in / pan)

```json
"motion": { "from": { "zoom": 1, "x": 0.5, "y": 0.5 }, "to": { "zoom": 1.25, "x": 0.4, "y": 0.35 }, "ease": "inout" }
```

- `zoom` 1–3 (1 = framed as `fit` gives it); `x`/`y` 0–1 is the point the frame drifts towards (0 = left/top edge).
- Runs over the whole clip; `ease` is `inout` (default) or `linear`. Zoom 1 → 1 means no motion.
- Good defaults: slow push-in `1 → 1.12` on emotional beats, `1.2 → 1` pull-out to reveal, same zoom with `x` 0.3 → 0.7 for a pan across stills.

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

## audio (timeline)

| Field | Meaning |
| --- | --- |
| `bgm` | `{ "src", "volume": 0.14, "ducking": true }` — loops to length; ducks under dialogue |
| `voiceEnhance` | `true`: high-pass, denoise and gentle compression on dialogue clips |
| `loudnorm` | Target LUFS, default −16; `false` to skip |
| `crossfadeMs` | Micro-fade at every audio cut, default 20 (max 100) |
| `roomTone` | `quiet_room` or `night_wind` bed under everything |

`sfx` (top level): `[{ "src": "sfx/whoosh.wav", "at": 3.2, "volume": 0.7 }]`, `at` in output seconds.

## subtitles

| Field | Meaning |
| --- | --- |
| `mode` | `soft_srt` (default, writes .srt), `burn_in`, `ass_karaoke`, `none` |
| `source` | `auto` (default: `dialogue`, else transcript), `dialogue`, `transcript` |
| `fontSize` | Pixels; default scales with the frame |
| `vadAlign` | `false` to spread `dialogue` evenly instead of over detected speech |
| `avoidEdgePunctuation` | `false` to allow punctuation at line starts |

## Edit ops (no render)

`ob_render(timelinePath, ops=[...], expect=<rev>)` applies a batch atomically, saves a version, and returns clip times plus a new `rev`. Times are output seconds; `clip` is 1-based.

- `{ "op": "cut", "start", "end" }` remove a range (splits clips, moves later sfx)
- `{ "op": "split", "at" }`, `{ "op": "move", "clip", "to" }`, `{ "op": "copy", "clip" }`, `{ "op": "remove", "clip" }`
- `{ "op": "insert", "clip": { "src", ... }, "to" }`
- `{ "op": "set", "clip", <any clip field>, "start", "end" }` (`start`/`end` = new trim in source seconds; `null` removes a field)
- `{ "op": "set_all", "src"?, "speed" | "transitionIn" | "audio" | "locked" | "fit" | "motion" | "look" }` on every unlocked clip (optionally only those from `src`)
- `{ "op": "slip", "clip", "delta" | "start" }` move the trim window, keeping length
- `{ "op": "retime", "factor" }` multiply every unlocked clip's speed
- `{ "op": "settings", "output" | "look" | "audio" | "subtitles" | "sfx": {...} }` merge project settings
- `{ "op": "undo" }`, `{ "op": "redo" }` (alone in a batch)

`ops: []` just reads the timeline. `ob_compile(timelinePath)` reviews the cut and returns `suggestedOps` in this format.
