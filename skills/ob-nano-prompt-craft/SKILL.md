---
name: ob-nano-prompt-craft
description: On-demand prompt craft guidelines for AI video generation models (Seedance, Kling, Veo, Vidu, Hailuo) covering film-reference style translation, AI-safe drama directing & stop rules, composition, physics-first action, dialogue pacing, character/prop view sheets (角色三视图, 道具三视图), and failure triage. Not for timeline editing ops, audio-only mixing, or writing a story bible from scratch (use ob-nano-screenwriting).
---

# OB-Nano Prompt Craft Quick Reference

- **Narrated explainers and presenters**: use `ob-nano://skills/ob-nano-visual-director` first. Derive the shot from the claim and evidence. Reserve a clear region for annotations and keep text, data and UI in editable layers.
- **First-Frame vs Video Split**: Keep `visual` strictly static (subject placement, foreground/midground/background depth, lighting, gaze headroom). Put kinetic motion and beats into `action`; without it the motion text also lands in the first-frame prompt (`ob_compile` warns `MISSING_ACTION`).
- **Physics Over Literature**: Rewrite abstract literary moves ("凌空一剑") into clear body-silhouette mechanics ("steps forward, pivots hips, slashes diagonally from upper-right to lower-left, coat hem whips back").
- **Complex Moves**: When blocking or camera path decides the shot (fights, chases, orbits), build a zero-dependency clay previs with `ob_synth({mode:"html", htmlPath:"recipe:previs", ...})` (or a custom Three.js/Blender render), attach it via `shot.previs` + `previsRoles` in `shots.json`, and let `ob_compile` emit `previsRef` and anti-clay-leak prompts: `ob-nano-playbooks` recipe 11.
- **Weight and Load**: One or two main actions per shot. For each, write the push-off, the contact and the recovery ("last step stamps down, one hand on the crate, lands with bent knees, stumbles half a step, accelerates"), and what lags behind (coat, backpack, water).
- **First and Last Frame**: Add `lastVisual` to a shot when its end picture matters: a reveal, a transformation, day to night, or landing exactly on the next shot's opening. Describe a still picture, and name the framing if it changed. In `action`, write how the first picture becomes the last.
  - `ob_compile` then returns `lastFramePrompt`, empties `refs` and moves the portraits to `frameRefs`: Seedance and Hailuo H3 refuse reference pictures or voices together with two frames. Use `frameRefs` only to draw the two frames.
  - Leave it out for ordinary dialogue and for shots that need a voice sample (`LAST_FRAME_VOICE`). Two pictures that differ too much for the duration come out as a morph: shorten the change or cut into two shots.
  - Checked December 2026: Kling 4.5 Preview, Seedance 2.0/2.5/2.6, Veo 3.1, Vidu Q2/Q3, Hailuo H3 and Hailuo 02 take both frames; Hailuo 2.3 takes only the first. Vidu needs two pictures of similar size, so draw both frames at the same size.
- **Dialogue Pacing**: Target ≤ 5 Chinese characters/sec (or ≤ 14 English chars/sec) with 0.35s breath buffer; `ob_compile` automatically flags cramped lines (`DIALOGUE_PACE`).
- **Model Dialects**:
  - `seedance`: Uses `@图1` reference anchors labelled with the character or scene they show (upload images in `refs` order), `{curly brace}` spoken dialogue, and native sound cues.
  - `veo`: Clean English camera/framing terminology + explicit spoken quote + SFX.
  - `kling` / `vidu` / `hailuo`: Lead with framing + camera motion, keep wardrobe/lighting locked to first frame, explicitly forbid baked-in subtitles/watermarks.
- **Codeability-First Rendering Router (Code2Video vs Video Model)**: Route each shot by how cleanly code describes it—avoid paying video tokens where deterministic rendering wins, and pick model tiers by shot difficulty:

| Shot character | Recommended route | Tier / tool | Model tier & fallback |
|---|---|---|---|
| Titles, UI/data cards, callouts, side-by-side comparisons, hard-surface macro moves | **Pure Code2Video** (zero rerolls, exact layout) | `html_motion` (`ob_synth(mode="html")`, `recipe:compare/zoom/callout`) or `static_25d` (`mode="product"/"25d"`) or external Blender | No video API needed |
| Fights, chases, multi-actor crossing, long orbits/tracking | **Code Skeleton → Video Renderer** | `i2v` + `shot.previs` (`recipe:previs` or Blender clay) | Mid/fast video-ref tier first to verify motion; if model lacks video-ref (`PREVIS_MODEL`), export previs keyframes via `times` and switch to `lastVisual` |
| Close-up acting, micro-expressions, natural textures, spoken lip-sync | **First-Frame → Video Renderer** | `i2v` (locked camera or gentle push) | Flagship tier for lead hero close-ups; fast/flash tier for inserts, cutaways, and short bridges |

## Character Views (front, side, back)

Make these for a lead who is seen from behind or in profile, turns around, fights, or wears something distinctive on the back. With only a front portrait the video model has to guess the rest. Supporting roles and mostly face-on dialogue need one clear front picture, nothing more.

1. **Lock the front portrait first**, then give it to the image tool as the reference and ask for one 2x2 sheet at the largest size it offers. Fill in the brackets from `look` and the outfit:

   > 参考图中的同一个人，2×2 四宫格角色设定图，整图画幅 9:16，四格大小相等，无边框、无间隙。左上：正面半身，平视镜头，表情自然；右上：正面全身，双臂自然下垂；左下：正侧面全身，朝向画面左侧；右下：背面全身，看不到脸。四格是同一个人：[外貌]，穿同一套衣服：[服装]，发型、配饰、身材比例完全一致。纯浅灰背景，均匀柔光，无道具，无文字、标签和水印。[画风]

2. **Slice it**, one file per view (order: top left, top right, bottom left, bottom right):

   ```json
   { "mode": "slice_grid", "src": "assets/lin-sheet.png", "grid": { "cols": 2, "rows": 2, "aspect": "9:16" },
     "outPaths": ["assets/lin-front.png", "assets/lin-full.png", "assets/lin-side.png", "assets/lin-back.png"] }
   ```

3. **Look at all four before using them**: same face, hair, clothes and marks, nothing cut off at the panel edge. Redo the sheet if one differs; a wrong view is worse than none. Judge the side and back by eye, since `ob_inspect` compares with a front picture.
4. **Register them in `cast.json`**. `ref` is always the front view, because `ob_inspect` checks takes against `ref` only. The others go in `refs`:

   ```json
   { "林晚": { "look": "26岁女性，黑长直发，左眉尾有痣，白衬衫、灰西裤", "ref": "assets/lin-front.png",
     "refs": ["assets/lin-full.png", "assets/lin-side.png", "assets/lin-back.png"] } }
   ```

   An outfit's pictures replace the base ones, so an outfit that needs these views needs its own sheet, with `ref` and `refs` inside that outfit.
5. **Too many pictures for the model?** Keep the front, then the side or back that the shots need. Shorten `refs` in `cast.json` and run `ob_compile` again. Do not drop a picture from a compiled shot: the `@图N` numbers would point at the wrong ones.

**Expressions** go on a separate sheet, and only for a lead with many emotional close-ups. Same prompt, with the four panels replaced by: 四格均为正面头肩特写，依次为平静、微笑、愤怒、含泪. Use a panel to draw that shot's first frame. Keep it out of `refs`, or that expression can leak into other shots.

## Hero Props & Uniform Views

Text alone cannot hold a hero prop (weapon, relic, device) or recurring squad armour/helmet steady through motion; the model collapses it into a generic shape.

- Isolate the object on a neutral dark-gray studio backdrop (`#2B2D30`), front + side + 3/4 views, sharp softbox light, exact materials, no neon and no text:
  > 工业级道具/装备三视图设定图，纯深灰棚拍背景（#2B2D30），正视、侧视与 45° 立体视角：[道具或头盔/制服的几何轮廓、材质、磨损与局部结构]，比例与细节三视角完全一致，柔和棚拍光，无背景道具，无霓虹反光，无文字标签。
- Lock key first frames with the prop sheet first, then pass the locked frame plus the prop sheet into the video model (trim less critical character angles if approaching the model's reference-image limit).

## Film Reference to Executable Style

Reference films are the fastest way to align visual taste with a user, without maintaining a static film database.

1. **Align first**: propose **2–3 distinct reference directions** tailored to the genre, aspect ratio and audience (one sentence each: what to take, what to skip), or accept the user's named film; in unattended runs, pick one and state why. Avoid defaulting to the same two sci-fi titles — draw across varied cinema (e.g. *Dune*, *Blade Runner 2049*, *Alien*, *Mad Max: Fury Road*, *Hero*, *The Grandmaster*, *In the Mood for Love*, *Parasite*, *The Grand Budapest Hotel*, *Spider-Verse*).
2. **De-brand into 5 hard constraints** for `shots.json`'s top-level `style` (never put film titles, director names, or trademarked looks into prompts — they cause IP leakage and policy refusals):
   - **Palette cap**: ≤3 main colours + saturation level.
   - **Materials & bans**: required surface textures + explicit exclusions (e.g. no neon glow, no glossy chrome, no floating HUDs — subtraction beats adjectives).
   - **Aspect-adapted scale & full-bleed**: re-translate widescreen cinema for `9:16` vertical framing when needed; state full-bleed with no letterbox bars, and avoid casual `anamorphic`/`cinematic` keywords that trigger baked-in black bars.
   - **Lighting & camera restraint**: primary light direction/hardness and disciplined camera pace.
   - **Post-production boundary**: keep HUDs, titles and subtitles out of generation prompts (add them via `ob_render` text layers or `ob_synth(mode="html")`); unify cross-shot colour drift in grading/grain rather than retrying prompts.
3. **Orthogonal mixing only**: if blending references, **one** film owns the visual look (palette, materials, lighting); at most **one** other owns editing rhythm, camera motion, or sound design. Never mix two competing visual looks.
4. **Still-frame gate**: generate 2–3 representative stills (opening, hardest beat, climax) and confirm visual direction before spending video budget.

## 3-Second Failure Triage

When a take fails, fix the exact layer instead of blindly re-rolling video:

| Symptom | Stop doing | Fix this layer |
|---|---|---|
| Prop / helmet / armour morphs in motion | Re-rolling video with longer text | Make a `#2B2D30` gray-backdrop turnaround sheet and re-lock the first frame |
| Face blurs in medium-wide or action | Switching models immediately | Tighten framing (50mm/85mm MCU) and slow camera travel |
| Mid-shot teleport or stutter | Fixing with frame interpolation | Cut secondary actions; keep one continuous physical intent (prep → weight shift → contact → follow-through) |
| Letterbox / pillarbox black bars (`BLACK_BARS`) | Regenerating the whole shot | Crop locally with `ob_fix({ cropBars: true })`; drop `anamorphic` from prompts |
| Colour temperature jumps across takes | Fighting colour consistency in text prompts | Match exposure with `ob_fix({ colorRef })` or unify grade + subtle grain in `ob_render` |
| Garbled text or floating HUD | Re-prompting the video model to spell better | Remove all text/HUD from generation prompts; composite in `ob_render` or `ob_synth(mode="html")` |

## AI-Safe Drama Directing & Stop Rules

Design dramatic tension around what AI video models execute cleanly instead of copying live-action blocking that causes face drift, axis jumps, or wasted retakes:

1. **Reaction & prop beats ping-pong coverage**: At a turn, lie, or betrayal, hold a silent MCU/CU on the listener or cut to a hands/object insert (ring, contract, teacup, door lock) while the speaker's line runs underneath (`audio.lCutSec` / `audio.jCutSec` in `ob_render`). One-subject shots keep faces sharper and cheaper than two-shot dialogue swaps.
2. **Keep power & eyelines legible**: Establish spatial distance once in a wider shot (or a zero-API `static_25d` beat via `ob_synth`), then lock screen-left vs screen-right eyelines across singles. Show status shifts via height, foreground obstruction, or who stops moving—not rapid 180° axis crosses.
3. **Sound-led tension before extra shots**: Use `ob_render` `audio.jCutSec` (next room's sound or breath enters 0.3–0.6s early) for scene bridges, replace wall-to-wall `audio.bgm` with room tone or a single `sfx` (clock tick, chair scrape, phone buzz) during confrontations, and leave a 0.5–1s silent beat before a reveal.
4. **Verify taste with blind viewing**: When comparing directing passes, run `node eval/agent/blind.js old.mp4 new.mp4 pair01 --drama` rather than judging from prompts alone.

### Failure Modes & Hard Stop Rules (When NOT to Use a Technique)

| Technique | Failure mode (stop using when…) | Safer replacement / stop rule |
|---|---|---|
| Camera push / orbit / handheld | Face is in MCU/CU or spoken line > 2s (triggers face drift and lip jitter) | Lock the camera (`固定镜头`) and let acting, eyes, or lighting carry the beat |
| Multi-character blocking | ≥2 characters walk, turn, or hand off props in one take (morphing & limb swap) | Split into single-character coverage + prop close-up; match entrance/exit direction |
| `transitionIn` (dissolve / wipe / glitch) | Two clips share the same continuous scene and time | Hard cut on motion or use `jCutSec`/`lCutSec`; reserve dissolves for time/location jumps |
| Continuous `audio.bgm` | Dialogue climax, confrontation, or twist needs weight | Fade `bgm` out (`fadeOut`) 1–2s early or split `bgmTracks`; let silence or one `sfx` carry the turn |
| `lastVisual` two-frame chaining | Start and end poses differ too much for clip duration (causes rubber morph) | Cut into two shots or narrow the motion to one single beat |
| Blindly re-rolling I2V takes | Same defect repeats across 2 takes on the same prompt | **Hard stop**: tighten framing, split the action, add a turnaround sheet, or rescue locally via `ob_fix` / `ob_synth` |
