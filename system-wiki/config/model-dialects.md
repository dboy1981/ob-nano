---
title: Video Model Dialect Reference
category: config
tags: [models, seedance, kling, veo, vidu, hailuo, prompt]
summary: Non-sensitive prompt dialect rules compiled automatically by ob_compile across major video models.
updated: 2026-12-22
---

## Supported Dialects (`ob_compile`)
- **seedance**: Anchors reference images with `@图1` / `@图2`, wraps spoken lines in `{dialogue}`, keeps camera motion leading and physics concise.
- **veo**: Maps Chinese framing/camera cues into standard English cinematography terms with explicit quoted spoken dialogue and SFX notes.
- **kling**: Locks subject appearance and lighting to the first frame, emphasizing smooth continuous motion and forbidding embedded subtitles or watermarks.
- **vidu / hailuo / generic**: Structured framing, camera movement, kinetic action, dialogue, and sound cues.

## Cost Tier Routing
- Core acting, dialogue, and kinetic combat → `i2v`.
- Establishing / empty / still atmosphere shots → `static_25d` via `ob_synth` (zero video API cost).
- Title cards and graphic callouts → `html_motion` via `ob_synth(mode="html")`.

See also: [[skills/short-drama-sop]] · [[skills/ffmpeg-rescue-recipes]]
