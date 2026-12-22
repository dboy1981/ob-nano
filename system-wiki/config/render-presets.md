---
title: Render & Audio Delivery Presets
category: config
tags: [render, audio, subtitles, nle, loudness]
summary: Standard declarative timeline.json defaults for aspect ratio, film look, -16 LUFS audio, VAD subtitles, and NLE export.
updated: 2026-12-22
---

## Output & Encoding
- Supported aspects: `9:16` (vertical short drama), `16:9` (landscape), `21:9` (cinemascope), `1:1`, `4:5`.
- Hardware encoding (`hwAccel: "auto"`) probes `h264_videotoolbox` / `h264_nvenc` and falls back seamlessly to `libx264`.

## Look & Audio Standards
- Look presets: `natural_film`, `noir`, `warm_drama`, `none`, with optional `grain` (1–20) and `vignette`.
- Audio master: EBU R128 loudness normalization at `-16 LUFS` (`-1.5 dBTP`), `20ms` inter-clip micro-fades, optional sidechain BGM ducking.
- Subtitles: `soft_srt`, `burn_in`, `ass_karaoke`, or `none`; VAD alignment + edge-punctuation-safe line wrapping enabled by default.
- NLE exports: `fcpxml` (1.9), `otio`, or `jianying` draft JSON.

See also: [[skills/short-drama-sop]]
