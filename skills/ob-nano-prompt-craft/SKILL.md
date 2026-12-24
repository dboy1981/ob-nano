---
name: ob-nano-prompt-craft
description: On-demand prompt craft guidelines for AI video generation models (Seedance, Kling, Veo, Vidu, Hailuo) covering composition, physics-first action, and dialogue pacing.
---

# OB-Nano Prompt Craft Quick Reference

- **First-Frame vs Video Split**: Keep `visual` strictly static (subject placement, foreground/midground/background depth, lighting, gaze headroom). Put kinetic motion and beats into `action`.
- **Physics Over Literature**: Rewrite abstract literary moves ("凌空一剑") into clear body-silhouette mechanics ("steps forward, pivots hips, slashes diagonally from upper-right to lower-left, coat hem whips back").
- **Complex Moves**: When blocking or camera path decides the shot (fights, chases, orbits), make a 3D clay previs first and use it as a motion reference: `ob-nano-playbooks` recipe 11.
- **Dialogue Pacing**: Target ≤ 5 Chinese characters/sec (or ≤ 14 English chars/sec) with 0.35s breath buffer; `ob_compile` automatically flags cramped lines (`DIALOGUE_PACE`).
- **Model Dialects**:
  - `seedance`: Uses `@图1` reference anchors labelled with the character or scene they show (upload images in `refs` order), `{curly brace}` spoken dialogue, and native sound cues.
  - `veo`: Clean English camera/framing terminology + explicit spoken quote + SFX.
  - `kling` / `vidu` / `hailuo`: Lead with framing + camera motion, keep wardrobe/lighting locked to first frame, explicitly forbid baked-in subtitles/watermarks.
- **Cost Discipline**: Reserve I2V budget for character acting, dialogue, and kinetic combat; route establishing/empty/title shots to `ob_synth(mode="25d"|"html")`.
