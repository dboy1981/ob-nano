---
title: Short-Drama 5-Step Production SOP
category: skills
tags: [workflow, short-drama, low-token, waves, handoff]
summary: Token-efficient 5-step AI short-drama production workflow using OB-Nano stateless MCP tools.
updated: 2026-12-26
---

## 5-Step Flow
1. **Recall Defaults & Prior Shoots**: When resuming a series, call `ob_wiki(action="productions", query="<title>")` to locate `projectDir`, `cast.json`, prior episodes, and the latest `handoffPath`. Call `ob_wiki(action="index")` to read user preferences and non-sensitive configs without re-asking.
2. **Compile & Schedule**: Write `shots.json` and `cast.json`, then call `ob_compile` to validate dialogue pacing, classify `static_25d` / `html_motion` zero-API shots, and obtain parallel `waves`. See [[config/model-dialects]].
3. **Batch Assets**: Generate 2x2 grids via your Agent platform's image tool and split with `ob_frame(mode="slice_grid")`, passing `grid.aspect` to catch panels of the wrong shape; reuse prior voice samples with `ob_frame(mode="extract_audio")`.
4. **Wave Execution & Batch QC**: Whenever `ob_compile` returns `nextHint:"ready_for_wave_handoff"` (`i2v >= 2`, including single 30s episodes), save `detail:"handoff"` (carries compact `wavePlan`) and delegate video execution + `ob_inspect` to a fresh-context subagent (never inheriting parent chat history), or a new session if unsupported; pass only `handoffPath`, explicit user-approved paid scope/model params, target output paths, and a 5-line return contract (`handoffPath`, `contactSheetOut`, counts, `flaggedIds`, `jobIds`). Keep script, storyboard, paid approval, and contact-sheet sign-off in the main conversation. Compile again until no `MISSING_FILE` remains, try one shot with a face before a batch, and recompile with the new `targetModel` after switching model. Run independent waves concurrently; chain `previous_tail` shots via `ob_frame(mode="tail")`. Call `ob_inspect(inputs=[{shotsPath, ids}])` once per wave to check lines against the script and triage `hard_fail` (0-token retake), `auto_trim` (applied by `from_shots`), and review one combined contact sheet JPEG (mark visually verified clips `reviewed:true`). See [[skills/ffmpeg-rescue-recipes]].
5. **One-Pass Render & Log**: Build the first cut with `ob_render(timelinePath, ops=[{op:"from_shots", shotsPath}])` (add `dubs` for separate voice files), run `ob_render(timelinePath, dryRun=true)` and apply its `suggestedOps`, then full render (see [[config/render-presets]]), and log durable lessons to the user's personal wiki (`scope="global"` or `scope="project"`).
