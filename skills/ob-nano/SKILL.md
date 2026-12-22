---
name: ob-nano
description: Use OpenBacklot Nano (OB-Nano) stateless MCP tools to produce AI short dramas and videos with minimal tokens across any Agent platform.
---

# OpenBacklot Nano (OB-Nano) Core Workflow

OB-Nano has **no web console, no database, and no state machine**. Keep all creative state as ordinary files in the workspace and use OB-Nano's 8 atomic MCP tools for deterministic media compute + lightweight local wiki memory.

## 8 Atomic Tools
1. `ob_env` — Probe FFmpeg/ffprobe, hardware encoder, wikiDir, optional whisper/chrome/TTS.
2. `ob_wiki` — Lightweight `grep + LLM wiki` memory (`index | search | read | write | forget | lint`) for user preferences, non-sensitive configs, production logs, skills, and entities.
3. `ob_compile` — Lint `shots.json` + `cast.json`, compile target model prompts, classify zero-API tiers (`static_25d` / `html_motion`), and compute DAG concurrent `waves`. With `timelinePath` instead, review an existing cut: score, cuts inside words or sentences, long pauses, flash frames, repeated takes, jump cuts, plus `suggestedOps`.
4. `ob_inspect` — Batch L1 machine QC (1–12 clips in one call) returning `ok | auto_trim | hard_fail` + 1 multi-clip JPEG contact sheet. With whisper.cpp configured it also returns `segments` (sentence start/end seconds) and a `transcriptPath` with word timings — use them to place cuts between sentences, not mid-word.
5. `ob_frame` — Extract tail PNG, timed/cropped frames, 24kHz voice samples, slice 2x2/3x3 grids, or generate A/B pair / cut seam checks. Footage analysis: `scenes` (shot changes + optional contact sheet `out`), `similar` (find shots that look like `src` — an image, or a video frame at `times[0]` — in a `compareSrc` file or folder), `sync` (how many seconds each `compareSrc` recording started after `src`, from the sound; for multi-camera and separate-audio shoots).
6. `ob_fix` — Zero-cost FFmpeg micro-surgery (speech-safe `autoTrim`, `trim`, `cuts`, `splice` with `audioMaster`, `speed`, `zoomEnd`, `colorRef`). Never overwrites `src`.
7. `ob_synth` — Zero-video-API synthesis (`25d`, `html`, `animatic`, `tts`, `score`, `sfx`).
8. `ob_render` — Hardware-accelerated render from declarative `timeline.json` in cached, resumable segments (`done:false` → call again with the same arguments; `preview=true` → fast 540p draft) (+ transitions, framing, push-in/pan, speed ramps, text layers, grades/LUTs, VAD SRT/ASS, -16 LUFS, BGM ducking, optional FCPXML/OTIO/Jianying export) + post-flight verification.

## Token-Saving Iron Laws
- Start sessions with `ob_wiki(action="index")` (1 tiny call) to recall user defaults instead of re-asking.
- Never write raw FFmpeg filter commands by hand when `ob_frame`, `ob_fix`, `ob_synth`, or `ob_render` handles it.
- Batch `ob_inspect` per wave and review **1 contact sheet JPEG** instead of opening dozens of separate frames.
- Trust `hard_fail` (0-token immediate retake) and `auto_trim` (1-step `ob_fix` rescue) before visual review.
- Edit an existing cut with `ob_render(timelinePath, ops=[...])` instead of rewriting `timeline.json`: `ops=[]` lists clips with output times and a `rev`; ops address output seconds or 1-based clip numbers (`cut`, `split`, `move`, `set`, `set_all`, `slip`, `retime`, `copy`, `remove`, `insert`, `settings`). A batch is all-or-nothing, `locked:true` clips are protected, pass `expect=<rev>` to avoid overwriting someone else's change, and `undo`/`redo` step through saved versions.
- Spoken-video loop: `ob_inspect` the sources (transcripts are cached) → draft `timeline.json` (one clip per take is fine) → `ob_compile(timelinePath)` → show the user the issues (pauses, fillers, stutters, restarted sentences, cuts in words) → `ob_render(timelinePath, ops=suggestedOps)` → review again until the score is clean → `preview` → final render.
- Text-based edits: the review's `script` lists what is said with output times; to drop a sentence, cut its `at`–`end` range with `{op:"cut",start,end}`.
- Clips without `dialogue` get subtitles from their transcript automatically; set `audio.voiceEnhance: true` for phone or room recordings.
- Before writing or changing `timeline.json`, read the `ob-nano-timeline` skill (`ob-nano://skills/ob-nano-timeline`) for every field: transitions (`dissolve`, `dipblack`, wipes, slides, `circleopen`, …), `fit` (`contain` / `cover` / `blur` for landscape footage in vertical video), `motion` push-in and pan keyframes, `look` grades, `.cube` LUTs and per-clip colour matching, `ramp` speed curves, and `texts` (titles, lower thirds, corner tags, 花字).
- Footage first: on a folder of raw takes, run `ob_frame(mode="scenes", out=...)` to see every shot in one image, `ob_frame(mode="similar")` to find alternate takes of a shot, and `ob_frame(mode="sync")` to line up a second camera or a separate audio recorder: put a clip from a file that started `offset` seconds after the reference at reference time T by trimming it from `T - offset`.
- Render drafts with `ob_render(preview=true)` before the final pass. When `ob_render` returns `done:false`, call it again with the same arguments until `done:true`; unchanged segments are reused from `.ob-cache/`, so re-renders after small edits are fast.
- Never store API keys, tokens, or private keys in `ob_wiki` or project files.
