---
title: Video Model Dialect Reference
category: config
tags: [models, seedance, kling, veo, vidu, hailuo, prompt]
summary: Non-sensitive prompt dialect rules compiled automatically by ob_compile across major video models.
updated: 2026-12-25
---

## Supported Dialects (`ob_compile`)
- **seedance**: Anchors reference images with `@图1` / `@图2`, says which character or scene each one shows (upload in `refs` order), wraps spoken lines in `{dialogue}`, keeps camera motion leading and physics concise.
- **veo**: Maps Chinese framing/camera cues into standard English cinematography terms with explicit quoted spoken dialogue and SFX notes.
- **kling**: Locks subject appearance and lighting to the first frame, emphasizing smooth continuous motion and forbidding embedded subtitles or watermarks.
- **vidu / hailuo / generic**: Structured framing, camera movement, kinetic action, dialogue, and sound cues.

## Who Speaks
- Every dialect names the speaker and keeps the other characters silent. With one character, `speaker` can be omitted.
- Several characters without `speaker` → `SPEAKER_AMBIGUOUS`, and no `voiceRef` is guessed.
- `speaker: "旁白"`, or a name outside `characters`, compiles as off-screen voiceover.

## Motion
- `visual` describes the first frame and `action` the movement. `MISSING_ACTION` lists silent video shots with characters but no `action`: their whole `visual`, movement included, goes into both prompts.

## First and Last Frame
- `lastVisual` (optional) describes the last frame as a still picture. The shot then compiles to `firstFramePrompt`, `lastFramePrompt` and a `videoPrompt` that moves from one to the other, in every dialect, and always counts as `i2v` unless `tier` says otherwise.
- `refs` is empty for these shots and the pictures are listed in `frameRefs`, for drawing the two frames. Seedance and Hailuo H3 do not accept reference pictures or voices together with first and last frames.
- `LAST_FRAME_MODEL`: the chosen family has versions without last-frame support (Hailuo 2.3), or the model is unknown (`generic`). `LAST_FRAME_VOICE`: a spoken line cannot use its voice sample. `LAST_FRAME_UNUSED`: the shot is made locally.

## Characters and Outfits
- `cast.<name>.look` holds what never changes. `cast.<name>.outfits.<outfit>` is `{look, ref, refs}` or a plain description, chosen per shot with `wear: {"<name>": "<outfit>"}`.
- The outfit's look is added to the base look. Its pictures, if any, replace the base pictures.
- `OUTFIT_UNKNOWN` flags a wrong outfit or character in `wear`. `MISSING_LOOK` and `MISSING_REF` appear once per character. `MISSING_FILE` lists the pictures and voices of these shots that are not on disk (only with `castPath` / `scenesPath`).
- Other cast fields such as `story` never enter a prompt.

## Cost Tier Routing
- Core acting, dialogue, and kinetic combat → `i2v`.
- Establishing / empty / still atmosphere shots → `static_25d` via `ob_synth` (zero video API cost).
- Title cards and graphic callouts → `html_motion` via `ob_synth(mode="html")`.

See also: [[skills/short-drama-sop]] · [[skills/ffmpeg-rescue-recipes]]
