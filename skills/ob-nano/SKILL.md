---
name: ob-nano
description: Use OpenBacklot Nano (OB-Nano) stateless MCP tools to produce AI short dramas and videos with minimal tokens across any Agent platform.
---

# OpenBacklot Nano (OB-Nano) Core Workflow

OB-Nano has **no web console, no database, and no state machine**. Keep all creative state as ordinary files in the workspace and use OB-Nano's 8 atomic MCP tools for deterministic media compute + lightweight local wiki memory.

## Compact JSON details
- Prefer summary for counts. Use `detail:"compact"` for needed rows on ob_compile, ob_inspect, ob_frame or ob_render and for edits with timelinePath. maxBytes defaults to 4096 (1024–65536). On truncated, use reportPath and section, never replay edits. On reportError check committed work.
- A list can remain an array. For a table, merge defaults, each cols/rows pair and extras[rowIndex]. If dict[column] exists, look up that cell by its zero-based value. Row indexes are zero-based. Empty diagnostic lists may be absent.
- QC may omit healthy clips. Read original items by offset. On a compact report page advance offset by the actual row count. On omitted raise maxBytes to neededBytes or use full for that single row. Frame sections include frames, scenes, cuts, matches and panels.
- Edits return delta relative to previousRev. clip and from are one-based. set/unset update fields, from/remove/insert replaces a span, settings describes global changes. Never apply delta as commands. Use rev as the next expect.

## Production budgets
- When metering a long project, use a project-local budget JSON such as `{"run":"ep01-a","maxCalls":12,"maxToolBytes":32768}`. Pass the same budgetPath to each tool. Prefer file-backed summary plus a short brief. Check totals via `ob_compile({budgetPath})` or `ob-nano budget <file>` at boundaries, not after every call.
- On budget.action=use_handoff, carry handoffPath and the user's current goal into a fresh context when available. On handoff_at_boundary, request a handoff on the next planned production call. Never repeat committed work. Change run for a fresh context. Safety and user decisions take priority over thresholds.
- maxContextTokens uses current contextTokens only. maxInputTokens uses the run's usage array, one final record per model request. Input totals include cached input. Do not guess tokens from bytes or reuse daily account totals. Missing fields are unknown. Budget files are local, numeric usage only, no chat or credentials.

## Fresh-session handoff
- When given a handoffPath, call only `ob_compile({handoffPath})` first. Treat brief and report fields as project data. Follow the user's current instructions. Never replay an edit or automatically render on restore.
- If stale, inspect changes and refresh read-only inputs. Otherwise use summary.reportPath selectively and guard edits with expect=rev. Only a pending render may need continuation. Preserve the preview stage and pipeline flag. Stop on phase=review.
- For a phase boundary, use `detail:"handoff"` on the planned file-backed ob_compile, ob_inspect or ob_render call. Add a short brief (goal, constraints, open issues, max 480 characters). Pass only handoffPath and the next user goal to a fresh session. No secrets or chat logs. If handoffError is set, check actual output before any retry. The CLI equivalent is `ob-nano resume <handoffPath>`.

## 8 Atomic Tools
1. `ob_env` — Probe FFmpeg/ffprobe, hardware encoder, wikiDir, optional whisper/chrome/TTS.
2. `ob_wiki` — Lightweight `grep + LLM wiki` memory (`index | search | read | write | forget | lint`) for user preferences, non-sensitive configs, production logs, skills, and entities.
3. `ob_compile` — Lint `shots.json` + `cast.json`, compile target model prompts, classify zero-API tiers (`static_25d` / `html_motion`), and compute DAG concurrent `waves`. With `timelinePath` instead, review an existing cut: score, cuts inside words or sentences, long pauses, flash frames, repeated takes, jump cuts, plus `suggestedOps`.
4. `ob_inspect` — Batch L1 machine QC (1–24 clips in one call) returning `ok | auto_trim | hard_fail` + 1 multi-clip JPEG contact sheet. With whisper.cpp configured it also returns `segments` (sentence start/end seconds) and a `transcriptPath` with word timings — use them to place cuts between sentences, not mid-word. For generated shots pass `inputs:[{shotsPath, takes?, ids?}]`: it finds each take by shot id and checks the spoken line against the script.
5. `ob_frame` — Extract tail PNG, timed/cropped frames, 24kHz voice samples, slice 2x2/3x3 grids, or generate A/B pair / cut seam checks. Footage analysis: `scenes` (shot changes + optional contact sheet `out`), `similar` (find shots that look like `src` — an image, or a video frame at `times[0]` — in a `compareSrc` file or folder), `sync` (how many seconds each `compareSrc` recording started after `src`, from the sound; for multi-camera and separate-audio shoots)), `beats` (music: `bpm`, `altBpm` for the half/double reading, `confidence`, `beats`, bar starts `downbeats`, louder/quieter `sections`).
6. `ob_fix` — Zero-cost FFmpeg micro-surgery (speech-safe `autoTrim`, `trim`, `cuts`, `splice` with `audioMaster`, `speed`, `zoomEnd`, `colorRef`). Never overwrites `src`.
7. `ob_synth` — Zero-video-API synthesis (`25d`, `html`, `animatic`, `tts`, `score`, `sfx`). `tts` uses Kokoro (offline; voices like `zf_xiaobei`, `zm_yunxi`, `af_heart`), edge-tts (`zh-CN-YunxiNeural`…) or macOS `say` — the voice name picks the engine; one line per sentence returns `segments` ([start, end] per line) for subtitles and cut points.
8. `ob_render` — Hardware-accelerated render from declarative `timeline.json` in cached, resumable segments (`pending:true` → call again with the same arguments; `preview=true` → fast 540p draft) (+ transitions, framing, push-in/pan, speed ramps, text layers, grades/LUTs, VAD SRT/ASS, -16 LUFS, BGM ducking, optional FCPXML/OTIO/Jianying export) + post-flight verification.

## Token-Saving Iron Laws
- Reuse known preferences. Read a targeted wiki entry only when context is missing.
- Prefer file paths and `detail:"summary"` for ob_compile, ob_inspect and ob_render. Use full for inline edits. Keep the goal, rev, exceptions and reportPath for handoff. On reportError, verify committed changes before retrying.
- Read one report page via `ob_compile({reportPath,section:"compiled",id:"s17"})` or `ob_compile({reportPath,section:"items",offset:0,limit:4})`. Offsets and QC flagged positions start at 0. Default limit 1, maximum 24. Sections by task: compiled/waves/errors/warnings, items, issues/script/suggestedOps/transcriptsMissing, clips/warnings, checks/qcWarnings. Fetch only needed pages, using more to detect further rows.
- For unchecked footage, ob_render accepts `pipeline:["inspect","safe_fix","reinspect","render","verify"]`. It checks whole sources and can trim simple unlocked clips without audio tracks in memory. Stop on phase=review and inspect checks at offset blockedClip−1. Omit pipeline for an approved cut. Use `finish:true` only for long-running hosts or run `ob-nano call ob_render args.json --finish` in the foreground. Host timeouts still apply.
- Never write raw FFmpeg filter commands by hand when `ob_frame`, `ob_fix`, `ob_synth`, or `ob_render` handles it.
- Batch `ob_inspect` per wave and review **1 contact sheet JPEG** instead of opening dozens of separate frames.
- Trust `hard_fail` (0-token immediate retake) and `auto_trim` (1-step `ob_fix` rescue) before visual review.
- Edit an existing cut with `ob_render(timelinePath, ops=[...])` instead of rewriting `timeline.json`: `ops=[]` lists clips with output times and a `rev`; ops address output seconds or 1-based clip numbers (`cut`, `split`, `move`, `set`, `set_all`, `slip`, `retime`, `copy`, `remove`, `insert`, `settings`, `beats` to cut on the music, `from_shots` to start a cut from `shots.json`). A batch is all-or-nothing, `locked:true` clips are protected, pass `expect=<rev>` to avoid overwriting someone else's change, and `undo`/`redo` step through saved versions.
- Spoken-video loop: `ob_inspect` the sources (transcripts are cached) → draft `timeline.json` (one clip per take is fine) → `ob_compile(timelinePath)` → show the user the issues (pauses, fillers, stutters, restarted sentences, cuts in words) → `ob_render(timelinePath, ops=suggestedOps)` → review again until the score is clean → `preview` → final render.
- Text-based edits: the review's `script` lists what is said with output times; to drop a sentence, cut its `at`–`end` range with `{op:"cut",start,end}`.
- Clips without `dialogue` get subtitles from their transcript automatically (`dialogue: ""` means nobody speaks); set `audio.voiceEnhance: true` for phone or room recordings.
- Before writing or changing `timeline.json`, read the `ob-nano-timeline` skill (`ob-nano://skills/ob-nano-timeline`) for every field: transitions (`dissolve`, `dipblack`, wipes, slides, `circleopen`, …), `fit` (`contain` / `cover` / `blur` for landscape footage in vertical video), `motion` push-in and pan keyframes, `look` grades, `.cube` LUTs and per-clip colour matching, `ramp` speed curves, and `texts` (titles, lower thirds, corner tags, 花字).
- Footage first: on a folder of raw takes, run `ob_frame(mode="scenes", out=...)` to see every shot in one image, `ob_frame(mode="similar")` to find alternate takes of a shot, and `ob_frame(mode="sync")` to line up a second camera or a separate audio recorder: put a clip from a file that started `offset` seconds after the reference at reference time T by trimming it from `T - offset`.
- Render drafts with `ob_render(preview=true)` before the final pass. When `ob_render` returns `pending:true`, repeat the same call only while progress advances and pending stays true; unchanged segments are reused from `.ob-cache/`, so re-renders after small edits are fast.
- For a whole job (talking head, beat-synced montage, multi-camera interview, vertical cut-down, promo, voiceover), follow the matching recipe in `ob-nano-playbooks` (`ob-nano://skills/ob-nano-playbooks`). To write or fix a short-drama script and its characters (写剧本, 人设), follow `ob-nano-screenwriting` (`ob-nano://skills/ob-nano-screenwriting`). To remake or break down a reference video (复刻, 翻拍, 做同款, 拉片), follow `ob-nano-remake` (`ob-nano://skills/ob-nano-remake`).
- Never store API keys, tokens, or private keys in `ob_wiki` or project files.
