---
name: ob-nano-short-drama
description: 5-step industrial AI short-drama pipeline using OB-Nano: workspace layout, 4-panel asset locking, wave concurrency, batch QC, and declarative final render.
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

## 5 Steps
No script yet, or weak characters or hooks? Read `ob-nano-screenwriting` (`ob-nano://skills/ob-nano-screenwriting`) first. Skip it when `shots.json` is already approved.
Use detail=compact for specific compiled rows, QC exceptions and file-backed edits. Read truncated reports by section. Treat delta as a receipt, never another edit command.
With a production budget, pass budgetPath per call. On use_handoff, transfer the returned path at a safe boundary and start a new run in the fresh session. Do not replay a finished operation.
For a fresh session, use `ob_compile({handoffPath})` once before reading any production history. Stop on stale and recheck the changed files. At a phase boundary (script, assets, first frames, video, edit) use `detail:"handoff"` and a short brief on the file-backed tool call, then continue in a new conversation: a long one re-sends its whole history on every request, and the video stage makes the most requests. Never replay an edit from a handoff.
Prefer `detail:"summary"` for compilation, inspection and file-based rendering. Read needed pages with `ob_compile(reportPath, section, offset, limit)` (compiled, waves, errors, items or clips). Use `finish:true` only on hosts with enough time for an entire render.

1. **Recall & Compile**: recall missing preferences only → write `epXX/shots.json` → `ob_compile(shotsPath, castPath, targetModel)`. Set `speaker` on every line in a multi-character shot (a name from `characters`, or `旁白` for voiceover). Pick clothes with `wear` when a character has `outfits`. Fix any `errors`, `SPEAKER_AMBIGUOUS`, `SPEAKER_NOT_IN_SHOT` and `OUTFIT_UNKNOWN`, and fill `MISSING_LOOK` / `MISSING_REF` before paying for video; inspect `waves` and `tier`. `MISSING_FILE` lists pictures and voices not on disk yet, which is normal until step 2 is done.
2. **Batch Assets & First Frames**: Generate 2x2 character/storyboard grids with your Agent platform's image tool, then slice cleanly with `ob_frame(mode="slice_grid", grid:{cols, rows, aspect:"9:16"})`. Image tools often ignore the requested size; on a shape warning regenerate the grid before using its panels as first frames. Reuse prior-episode voices via `ob_frame(mode="extract_audio")`.
3. **Wave-Parallel Video Generation**:
   - Compile once more first: no `MISSING_FILE` may remain. Without a voice sample, a character may sound different in every shot.
   - Try one shot with a face before submitting a batch. Some models reject realistic faces or need another upload route, and every shot would fail the same way.
   - After switching video model, run `ob_compile` again with the new `targetModel` and use its prompts and `refs` order. Do not rewrite prompts by hand.
   - Wave 1 independent shots: dispatch concurrently via your platform's native parallel tool/subagent calls.
   - `static_25d` / `html_motion` shots: render locally at zero API cost via `ob_synth`.
   - Wave 2+ `previous_tail` shots: extract predecessor tail PNG with `ob_frame(mode="tail")`, then generate I2V.
4. **Batch L1 Triage + Single-Sheet Review**:
   - Name takes after the shot id (`s01.mp4`, `s01_2.mp4`…; the highest version wins, `fixed/` before `takes/`). Call `ob_inspect({inputs:[{shotsPath, ids:[...]}], contactSheetOut})` once per wave (at most 24 shots); it finds the files and compares each spoken line with the script.
   - `LINE_MISMATCH` / `LINE_UNHEARD` → compare the two texts by meaning or listen, then retake or dub. ASR mishears names and may write Traditional characters, so this never changes the verdict. `lineCheck.unchecked` lines were not transcribed; `missing` shots have no file yet.
   - `hard_fail` → retake immediately (0 vision tokens).
   - `auto_trim` → rescue locally with `ob_fix(autoTrim=true)`.
   - `ok` → review the single contact sheet JPEG for acting, lip-sync, and cross-shot face/wardrobe continuity.
5. **Declarative Render & Log**:
   - Create the first cut with `ob_render({timelinePath:"epXX/timeline.json", ops:[{op:"from_shots", shotsPath:"shots.json"}]})`: script order, scripted lines as subtitles, speech levels matched. Do not write the clips by hand. Then review it with `ob_compile(timelinePath)`, add music and transitions with ops → validate with `ob_render(timelinePath, dryRun=true)` → draft with `ob_render(timelinePath, preview=true)` → final `ob_render(timelinePath)`. Resume only on `pending:true` with advancing progress. Stop on `phase:"review"`. For revisions, edit with `ob_render(timelinePath, ops=[...])` (e.g. `{op:"cut",start,end}`), lock approved shots with `{op:"set",clip,locked:true}`, and `undo` if a change is wrong.
   - Record key production lessons and model performance in `ob_wiki(action="write", category="productions", ...)`.
