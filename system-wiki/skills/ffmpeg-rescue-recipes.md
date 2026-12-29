---
title: L1 Triage & Zero-Cost FFmpeg Rescue Recipes
category: skills
tags: [qc, triage, ffmpeg, auto-trim, splice]
summary: How to turn ob_inspect L1 findings into zero-cost local rescues via ob_fix before spending retake budget.
updated: 2026-12-29
---

## Deterministic Triage (`ob_inspect`)
- `hard_fail`: Decode error, ≥50% black frames, or strobing (brightness swings of 38+ back and forth three times within 1.25 s; a normal dark-to-bright cut does not count). Excluded from contact sheet; retake immediately with 0 vision tokens.
- `auto_trim`: Leading/trailing black frames or a frozen head/tail (`>= 0.75s`) outside speech. `from_shots` applies the trim; for other clips use `suggestedFix.keep` as `trim`, or `ob_fix(autoTrim=true)`.
- `review`: The file is sound but needs a look or a listen. `FROZEN_TAKE`: at least 80% of the take holds still, retake or use it as a moving still. `DEAD_EDGE`: black or frozen head/tail with sound over it. `BLACK_BARS`: baked-in letterbox or pillarbox black bars (common when prompts include `anamorphic`/`cinematic`), rescue locally with `ob_fix(cropBars=true)`. `SAME_AGAIN`: the previous version failed the same way, so change the prompt or first frame instead of repeating.
- `ok`: Included in the wave's single contact sheet JPEG for rapid visual continuity review.

## Local Micro-Surgery (`ob_fix`)
- **Tail freeze / dead air**: `autoTrim: true` (protects non-silent speech ranges automatically).
- **Hidden letterbox / pillarbox bars (`BLACK_BARS`)**: `cropBars: true` (strips black bars and refills the frame proportionally with `setsar=1`).
- **Mid-clip glitch**: `cuts: [[badStart, badEnd]]`.
- **Good audio on take A, better video on take B**: `splice` with `audioMaster: true` on the clean voice take.
- **Exposure drift between adjacent shots**: pass `colorRef` pointing to the predecessor's extracted tail PNG.

See also: [[skills/short-drama-sop]]
