---
title: Music, Beat Sync and Voiceover Recipes
category: skills
tags: [music, beats, bgm, tts, kokoro, voiceover, montage]
summary: Cutting to music with ob_frame beats and the beats edit op, BGM start point and fades, and TTS engines with per-line timings.
updated: 2027-01-02
---

## Cut to music
- Analyse once: `ob_frame(mode="beats", src=music)` returns `bpm`, `altBpm`, `confidence`, `downbeats` (bar starts) and `sections`. Results are cached in `.ob-cache/` next to the music.
- Single drum hits: add `out="hits.json"` for every beat plus `hits` (`t`, `strength` 0–1, `low` for kicks). Use them to trigger lights, titles or effects; see recipe 13 of `ob-nano-playbooks`.
- Snap the cut: `ob_render(timelinePath, ops=[{op:"beats", every:4}])`. Use `every` 4 for bars, 2 for half bars and 1 for beats. Set `clips:[a,b]` to change the pace per section.
- Start the music where it matters: `audio.bgm.from` = the first downbeat of a strong section. Keep `fadeOut` about 1–2 s and turn off `ducking` when there is no dialogue.
- Low `confidence` (< 0.5) usually means syncopation or a free tempo. Preview, or try the other tempo via `altBpm`.

## Voiceover
- Engines: Kokoro (offline, `zf_xiaobei` / `zm_yunxi` / `af_heart`) > edge-tts (online, `zh-CN-YunxiNeural`) > macOS `say`. The voice name picks the engine.
- Write one sentence per line. Pass `srtOut` to write a timed `.srt` alongside the audio (and use `cues` or `subtitles.srtPath` directly in `timeline.json`). Put full-film narration in `timeline.audio.voiceover` (not `sfx`) so BGM ducking, subtitle alignment and NLE dub tracks work automatically.
- For Chinese scripts with polyphonic words (多音字), pass `verifyTranscript: true` to cross-check pronunciation via local Whisper and rewrite ambiguous phrases when flagged.
- A dub is cut off where its clip ends. `audio.lCutSec` carries it on over the next clips; `ob_render(dryRun=true)` names dubs that would be cut off and suggests the value.
- Storyboards: `ob_synth(mode="tts", shotsPath, castPath, out="dubs")` writes one file per shot and names lines longer than their shot. `{op:"from_shots", shotsPath, dubs:"dubs"}` puts every voice on its shot.
- See the `ob-nano-playbooks` skill for full montage, promo and voiceover recipes.
