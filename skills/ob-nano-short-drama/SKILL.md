---
name: ob-nano-short-drama
description: 5-step industrial AI short-drama pipeline using OB-Nano: workspace layout, 4-panel asset locking, wave concurrency, batch QC, and declarative final render. Not for standalone audio, subtitle, or trim edits on existing footage, talking-head explainers, or music videos.
---

# OB-Nano 5-Step Short-Drama Pipeline

## Recommended Workspace Layout (Plain Files, Git-Friendly)
```text
my-drama/
├── story.md          # Story card & current series state (one page)
├── cast.json         # Character looks, outfits, ref image paths, voice WAV paths, scenes
├── assets/           # Cross-episode portraits, scenes, voice samples
└── ep01/
    ├── shots.json    # Structured shot list
    ├── frames/       # First frames & extracted tail PNGs
    ├── takes/        # Raw generated takes (never overwritten)
    ├── fixed/        # ob_fix zero-cost rescues
    ├── qc/           # Wave contact sheets
    ├── timeline.json # Declarative edit timeline
    └── ep01_final.mp4 + ep01_final.srt
```

## Context Isolation (Subagent / Fresh Session)
A long conversation re-sends its entire history on every request, and video generation makes the most requests. Isolate heavy execution without fracturing creative continuity:
- **Hard trigger (`i2v >= 2`)**: As soon as `ob_compile` returns `nextHint:"ready_for_wave_handoff"` (i.e. `tierSummary.i2v >= 2`, even for a 30-second single episode), save a `detail:"handoff"` snapshot and delegate Steps 3–4 execution to a fresh-context subagent (or new session).
- **Keep in the main conversation**: story, characters, `shots.json`, asset/grid lock, paid-generation user approval, and final visual approval from the single wave contact sheet. Upstream work uses relatively few tokens, benefits from prompt caching, and needs continuous aesthetic judgment—do not split script or storyboard into separate subagents.
- **Delegate per episode (or per wave) to a fresh-context subagent**: Steps 3–4 (video generation + polling + `ob_inspect` L1 triage + `ob_fix` rescue) and multi-turn Step 5 renders. Never inherit or copy parent chat history into a subagent.
- **Standard Worker Brief (pass only these 4 items)**:
  1. `handoffPath` (worker calls `ob_compile({handoffPath})` first, reads `summary.wavePlan`, and pages only the needed `i2v` IDs via `ob_compile({reportPath, section:"compiled", id})` or `detail:"compact"`—never load full parent chat or full 60-shot prompts).
  2. **Explicit paid authorization & locked model parameters** approved by the user in the main thread (exact capability/model ID, aspect, resolution, audio mode, allowed shot IDs, and "never resubmit unknown jobs").
  3. **Target output paths** (`takes/`, `qc/waveN_sheet.jpg`, `budgetPath`).
  4. **5-line return contract**: return only `handoffPath` (post-QC), `contactSheetOut`, `counts` (`ok/review/auto_trim/hard_fail`), `flaggedIds` (with one-line reason), and `jobIds`—no raw JSON dumps or individual frames.
- **Prevent subagent blow-up**: inside the subagent, dispatch waves concurrently (avoid tight polling loops), keep `detail:"summary"` / `compact`, and review only the single wave `contactSheetOut` JPEG. For retakes after main-thread review, spawn a lightweight subagent for only the failed shot IDs.
- **Cross-platform fallback & mapping**: use the host's native fresh-context worker (`invoke_subagent` / Claude Code `Agent` / Codex subagent / Cindy `cindy_orca` worker). If the host has no isolated subagent (or cannot guarantee a fresh context), pass the same `handoffPath` + 4-item brief to a new conversation and start with `ob_compile({handoffPath})`.

## 5 Steps
No script yet, or weak characters or hooks? Read `ob-nano-screenwriting` (`ob-nano://skills/ob-nano-screenwriting`) first. Skip it when `shots.json` is already approved.
Use detail=compact for specific compiled rows, QC exceptions and file-backed edits. Read truncated reports by section. Treat delta as a receipt, never another edit command.
Place `.ob-budget.json` (e.g. `{"run":"ep01-a","maxCalls":12,"maxToolBytes":32768}`) in the project root so file-backed tools auto-meter, default to `detail:"summary"`, and trigger `use_handoff` at thresholds without repeating `budgetPath` on every call (or pass `budgetPath` explicitly). When `ob_compile` summary returns `nextHint:"ready_for_wave_handoff"` or `budget.action:"use_handoff"`, hand off via `handoffPath` to a fresh-context subagent or new session. Do not replay a finished operation.
For a fresh session or isolated subagent, call `ob_compile({handoffPath})` once before reading any production history. Stop on stale and recheck the changed files. At a phase boundary (script, assets, first frames, video, edit) use `detail:"handoff"` and a short brief on the file-backed tool call. Never replay an edit from a handoff.
Prefer `detail:"summary"` for compilation, inspection and file-based rendering. Read needed pages with `ob_compile(reportPath, section, offset, limit)` (compiled, waves, errors, items or clips). Use `finish:true` only on hosts with enough time for an entire render.

1. **Recall & Compile**: When continuing an existing series (e.g. "start episode 2"), call `ob_wiki(action="productions", query="<title>")` first to locate `projectDir`, `story.md`, `cast.json`, prior episodes, and the latest `handoffPath` (pass `scanDirs` or configure `OB_PROJECTS_DIR` if the project predates auto-logging). Recall missing preferences only → write `epXX/shots.json` → `ob_compile(shotsPath, castPath, targetModel)`. Set `speaker` on every line in a multi-character shot (a name from `characters`, or `旁白` for voiceover). Pick clothes with `wear` when a character has `outfits`. Fix any `errors`, `SPEAKER_AMBIGUOUS`, `SPEAKER_NOT_IN_SHOT` and `OUTFIT_UNKNOWN`, and fill `MISSING_LOOK` / `MISSING_REF` before paying for video; inspect `waves` and `tier`. `MISSING_FILE` lists pictures and voices not on disk yet, which is normal until step 2 is done.
2. **Batch Assets & First Frames**: Generate 2x2 character/storyboard grids with your Agent platform's image tool, then slice cleanly with `ob_frame(mode="slice_grid", grid:{cols, rows, aspect:"9:16"})`. For a lead seen from behind, in profile or turning around, make the front/side/back sheet in `ob-nano-prompt-craft` (Character Views). Image tools often ignore the requested size; on a shape warning regenerate the grid before using its panels as first frames. Reuse prior-episode voices via `ob_frame(mode="extract_audio")`. Before paying for video, compare the first frames with their portraits in one call: `ob_inspect({inputs:[{path:"<first frame>", ref:"<portrait>"}], contactSheetOut})`. A wrong face or costume is cheapest to redo here. For shots with a `lastFramePrompt`, draw the last frame too: give the image tool `frameRefs` plus the finished first frame, same size, and check it the same way.
3. **Wave-Parallel Video Generation**:
   - Compile once more first: no `MISSING_FILE` may remain. Without a voice sample, a character may sound different in every shot.
   - Dubbing with TTS? Make the voices first: `ob_synth({mode:"tts", shotsPath, castPath, out:"epXX/dubs"})`. Its `warnings` name lines longer than their shot while the shot can still be made longer.
   - Try one shot with a face before submitting a batch. Some models reject realistic faces or need another upload route, and every shot would fail the same way.
   - After switching video model, run `ob_compile` again with the new `targetModel` and use its prompts and `refs` order. Do not rewrite prompts by hand.
   - Wave 1 independent shots: dispatch concurrently via your platform's native parallel tool/subagent calls.
   - `static_25d` / `html_motion` shots: render locally at zero API cost via `ob_synth`.
   - Shots with `lastVisual`: submit the first and last frame in the model's first/last-frame mode, without reference pictures or voices (`refs` is empty on purpose). On `LAST_FRAME_MODEL` check first that the exact model version takes a last frame. To see whether a take landed on it, compare with `ob_frame({mode:"pair", src:"<last frame>", compareSrc:"<take>", times:[0, <duration - 0.1>], out})`.
   - Wave 2+ `previous_tail` shots: extract predecessor tail PNG with `ob_frame(mode="tail")`, then generate I2V.
4. **Batch L1 Triage + Single-Sheet Review**:
   - Name takes after the shot id (`s01.mp4`, `s01_2.mp4`…; the highest version wins unless its last check was `hard_fail`, `fixed/` before `takes/`). Call `ob_inspect({inputs:[{shotsPath, castPath, ids:[...]}], contactSheetOut})` once per wave (at most 24 shots); it finds takes, resolves character refs (including `wear`), checks lines, flags `IDENTITY_DRIFT` / `REF_DRIFT` / `SEAM_MISMATCH` (plus `FACE_MISMATCH` when the optional face comparison is installed), and places each character's reference portrait beside the shot's frames on the contact sheet.
   - To audit one character's consistency across an entire episode at a glance, run `ob_frame({mode:"cast_sheet", src:"epXX/shots.json", compareSrc:"cast.json", out:"epXX/qc/cast_sheet.jpg"})`.
   - `IDENTITY_DRIFT` with a time → at that second the person may have become someone else, or changed hair or clothes: compare the frames, then retake or keep the good part with `ob_fix`. Walking in or out of frame can also trigger it. A new face with the same hair and clothes is only seen when the optional face comparison is installed (`ob_env` → `optional.faceCheck`, setup in `ob-nano-setup`); then `identity.faceKept` compares the start with the end (below 0.75 is reported). `faceCheck` says how many takes were compared; for each entry in `gaps`, do what `why` says instead of reporting the faces as checked. It skips side views, covered or tiny faces and two people in frame, and very similar faces are close to the limit: check those, and one person changing in a group, on the contact sheet.
   - `LINE_MISMATCH` / `LINE_UNHEARD` → compare the two texts by meaning or listen, then retake or dub. ASR mishears names and may write Traditional characters, so the verdict is `review`, never `hard_fail`. `lineCheck.unchecked` lines were not transcribed; `missing` shots have no file yet.
   - `LIP_STATIC` / `AV_OFFSET` / `GHOST_LIP` → when `AV_OFFSET` comes with a `suggestedFix.audioShift`, rescue it locally at zero cost with `ob_fix({src, out, audioShift})`; without one the size is uncertain or the mouth may be closed, so look and listen first. A closed mouth behind a waving hand or a turning head can pass unnoticed: check the lips yourself on key close-ups; for local dubbing, batch-generate per-character lines (step 3) and fit each dub to the clip's speaking window via `ob_fix({src, dub, dubFit:true, out})`; narration and takes without a moving mouth need no fitting, step 5 puts their dubs in place (pixel-level lip repainting uses optional `OB_NANO_LIPSYNC_CMD` or an external lip-sync service / OpenBacklot).
   - `BLACK_GAP` / `FREEZE_MID` / `SOUND_GAP` → cut the range out with `ob_fix({cuts})` or retake; a deliberate hold or silence may stay. `LOUD_AUDIO` → listen for distortion; turning it down does not repair it. `LUMA_JUMP` → normal at a cut, an exposure pop inside one shot.
   - `FROZEN_TAKE` → the model returned a picture that hardly moves. With a line, retake; without one, retake or give the clip a `motion` push-in. `DEAD_EDGE` → the head or tail is black or frozen but has sound over it: trim it if that sound can go, else retake.
   - `SAME_AGAIN` → the previous version failed the same way. Do not send the same request a third time: change the prompt, the first frame or the shot itself.
   - `hard_fail` → retake immediately (0 vision tokens).
   - `auto_trim` → nothing to do for storyboard shots, `from_shots` cuts the dead head or tail. For other clips use `suggestedFix.keep` as `trim`, or `ob_fix(autoTrim=true)`.
   - `review` → the file is sound but something needs a look or a listen: read its `issues` before using it. Flagged takes used unchanged also lower the `ob_compile(timelinePath)` score (`TAKE_REJECTED`, `TAKE_FLAGGED`, `LINE_MISMATCH`) and are listed in the `qcWarnings` of the finished render. `verified:true` only means the file is intact and decodes. `qcWarnings` also lists faults seen in the finished film itself (black, frozen, silent, strobing, overloaded) with times and clip numbers: look at each, and name these shots when you hand over the film.
   - `ok` → review the single contact sheet JPEG for acting, lip-sync, and cross-shot face/wardrobe continuity.
5. **Declarative Render & Log**:
   - Create the first cut with `ob_render({timelinePath:"epXX/timeline.json", ops:[{op:"from_shots", shotsPath:"shots.json"}]})`: script order, scripted lines as subtitles, speech levels matched, dead heads and tails trimmed. Add `dubs:"dubs"` to put the voice files of step 3 on their shots. Do not write the clips by hand. `warnings` names shots whose check is still open: settle them first. Then review the cut with `ob_compile(timelinePath)`, add music and transitions with ops → `ob_render(timelinePath, dryRun=true)` and apply its `suggestedOps` → draft with `ob_render(timelinePath, preview=true)` → final `ob_render(timelinePath)`. Resume only on `pending:true` with advancing progress. On `phase:"review"` repair every clip marked `blocked` in `checks`, then call again. For revisions, edit with `ob_render(timelinePath, ops=[...])` (e.g. `{op:"cut",start,end}`), lock approved shots with `{op:"set",clip,locked:true}`, and `undo` if a change is wrong.
   - `ob_compile` and `ob_render` automatically log episode progress, paths, and outputs into `productions/<slug>.md` in the user wiki (preserving manual notes; set `OB_AUTO_LOG=0` to disable). Add reusable lessons or model notes via `ob_wiki(action="write", category="productions", mode="append", ...)`.
