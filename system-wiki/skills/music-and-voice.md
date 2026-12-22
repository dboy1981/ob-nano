---
title: Music, Beat Sync and Voiceover Recipes
category: skills
tags: [music, beats, bgm, tts, kokoro, voiceover, montage]
summary: Cutting to music with ob_frame beats and the beats edit op, BGM start point and fades, and TTS engines with per-line timings.
updated: 2026-12-22
---

## Cut to music
- Analyse once: `ob_frame(mode="beats", src=music)` returns `bpm`, `altBpm`, `confidence`, `downbeats` (bar starts) and `sections`. Results are cached in `.ob-cache/` next to the music.
- Snap the cut: `ob_render(timelinePath, ops=[{op:"beats", every:4}])`. Use `every` 4 for bars, 2 for half bars and 1 for beats. Set `clips:[a,b]` to change the pace per section.
- Start the music where it matters: `audio.bgm.from` = the first downbeat of a strong section. Keep `fadeOut` about 1–2 s and turn off `ducking` when there is no dialogue.
- Low `confidence` (< 0.5) usually means syncopation or a free tempo. Preview, or try the other tempo via `altBpm`.

## Voiceover
- Engines: Kokoro (offline, `zf_xiaobei` / `zm_yunxi` / `af_heart`) > edge-tts (online, `zh-CN-YunxiNeural`) > macOS `say`. The voice name picks the engine.
- Write one sentence per line. The reply's `segments` give `[start, end]` per line for subtitles and shot lengths.
- See the `ob-nano-playbooks` skill for full montage, promo and voiceover recipes.
