---
title: Render & Audio Delivery Presets
category: config
tags: [render, audio, subtitles, nle, loudness]
summary: Standard declarative timeline.json defaults for aspect ratio, film look, -16 LUFS audio, VAD subtitles, and NLE export.
updated: 2026-12-26
---

## Output & Encoding
- Supported aspects: `9:16` (vertical short drama), `16:9` (landscape), `21:9` (cinemascope), `1:1`, `4:5`.
- Hardware encoding (`hwAccel: "auto"`) probes `h264_videotoolbox` / `h264_nvenc` and falls back seamlessly to `libx264`.

## Look & Audio Standards
- Look presets: `natural_film`, `noir`, `warm_drama`, `teal_orange`, `vivid`, `bleach`, `none`, plus optional `lut` (`.cube`/`.3dl`), `adjust` (exposure, contrast, saturation, gamma, temperature in K), `grain` (1–20) and `vignette`. Clips take their own `look` (grade, LUT, adjust) to match cameras before the timeline look.
- Framing: `output.fit` / `clips[].fit` = `contain` (black bars), `cover` (crop to fill) or `blur` (picture over a blurred copy; the default choice for landscape footage in 9:16).
- Transitions: `transitionIn.type` = `dissolve`, `dipblack`, `dipwhite`, wipes/slides/smooth (`left`/`right`/`up`/`down`), `circleopen`, `circleclose`, `radial`, `zoomin`, `pixelize`, `hblur`, and more (overlapping, ≤ 40% of the clip); `fadeblack` fades in without overlap. Hard cuts for dialogue; dissolve for time passing; dip to black between scenes.
- Motion: `clips[].motion = { from: {zoom,x,y}, to: {zoom,x,y}, ease }` for push-ins (1 → 1.12), pull-outs and pans across video clips (convert still images via `ob_synth(mode="25d")` before adding them to `clips`, or place stills in `overlays`).
- Speed ramps: `clips[].ramp = [[sourceSec, speed], ...]`, frame-exact, audio varispeed (pitch follows speed). Normal → 0.25 on the hit → 1.5–2 out.
- Text layers: top-level `texts` with styles `title`, `subtitle`, `lower_third`, `tag`, `huazi`, `plain`; fade or slide-up; rendered by Chrome, above the grade and below subtitles. Full syntax: skill `ob-nano-timeline`.
- Audio master: EBU R128 loudness normalization at `-16 LUFS` (`-1.5 dBTP`), `20ms` inter-clip micro-fades, optional sidechain BGM ducking. `audio.voiceEnhance: true` adds a rumble high-pass, FFT denoise and gentle compression to dialogue clips.
- Subtitles: `soft_srt`, `burn_in`, `ass_karaoke`, or `none`; edge-punctuation-safe line wrapping by default. Text comes from each clip's `dialogue` (VAD-aligned), or, when a clip has none, from its cached `ob_inspect` transcript with word timings. `subtitles.source`: `auto` (default), `dialogue` (written lines only) or `transcript` (always the transcript).
- NLE exports: `fcpxml` (1.9), `otio`, or `jianying` draft JSON.

See also: [[skills/short-drama-sop]]
