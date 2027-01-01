---
name: ob-nano-wiki
description: Maintain and query OB-Nano's lightweight local grep + LLM wiki memory across Agent platforms (preferences, non-sensitive config, production logs, skills, entities). Not for storing API keys/secrets or editing video/audio timelines.
---

# OB-Nano Grep + LLM Wiki Memory

OB-Nano strictly separates **3 Markdown Wiki layers** (all plain Markdown + YAML frontmatter, zero database, shared across every Agent platform):
1. `system` (`<package>/system-wiki/`): **Packaged, read-only** built-in reference skills & non-sensitive configs. Never mutated at runtime and never stores personal/test data.
2. `user` (`~/.ob-nano/wiki`, or `OB_USER_WIKI_DIR` / `OB_WIKI_DIR`): **Your personal read/write wiki** (preferences, non-sensitive config, production logs, custom skills, entities). Never packaged or released.
3. `project` (`<projectDir>/.ob-wiki/`): **Optional per-project read/write overlay** (gitignored, never packaged).

On `index` / `search` / `read` with `scope="all"`, priority is **`project` > `user` > `system`**. Writing or forgetting defaults to `scope="user"` and refuses `scope="system"`.

## 5 Categories
- `preferences`: User style & workflow defaults (aspect ratio, default model, subtitle/BGM rules). **Defaults only — always visible, editable, and forgettable.**
- `config`: Non-sensitive environment mappings (tool paths, resolution presets). **Never store API keys, tokens, or passwords** (automatically blocked by `SECRET_BLOCKED`).
- `productions`: Episode production logs, render settings, model hit-rates, and lessons learned.
- `skills`: Reusable custom prompt patterns, genre recipes, or domain craft notes. Video templates live here as `template-<name>` pages tagged `template`; manage them with `ob-nano-templates`.
- `entities`: Cross-episode character bibles, locations, and voice references linked via `[[category/slug]]`.

## Best Practices
1. Call `ob_wiki(action="productions", query="...")` first when resuming a series or checking recent shoots: it returns recorded productions sorted by most recent update with `projectDir`, live `exists` check, `storyPath`/`castPath`, per-episode progress, and latest `handoffPath`. Pass `scanDirs` (or set `OB_PROJECTS_DIR`) to discover older local projects not yet logged in the wiki.
2. `ob_compile` (file-backed `shotsPath` / `timelinePath`), `ob_render` (committed edits, previews, and final renders), and `detail="handoff"` automatically update the user's `productions/<slug>.md` page (preserving any manual `## 制作备注` notes, skipping system temp directories, and respecting `OB_AUTO_LOG=0`).
3. Call `ob_wiki(action="index")` at task start for a compact overview without reading full files.
4. Use `ob_wiki(action="search", query="...", includeWorkspace=true)` for fast line-numbered grep snippets across both wiki and project files.
5. Use `ob_wiki(action="read", key="category/slug", section="...")` to pull only the section needed.
6. When the user says "remember X" or corrects a reusable default, save via `ob_wiki(action="write", ...)` with a crisp one-line `summary`.
7. When the user says "forget X" or a note is superseded, remove it via `ob_wiki(action="forget", ...)` and periodically run `ob_wiki(action="lint")` to fix broken `[[wikilink]]`s and sync `INDEX.md`.

## Hygiene & Anti-Poisoning
- **Keep notes durable, not chatty**: Prefer updating one concise page over adding near-duplicate notes; never dump verbose trial logs or session transcripts into `skills/` or `config/`.
- **Expire temporary workarounds**: When saving model-version workarounds or short-lived constraints, pass `expires: "YYYY-MM-DD"`. Expired pages are automatically hidden from default `search` (and `ob_env` preferences) so stale tips never poison future runs, while remaining visible in `index`, `read`, and `lint`.
- **Prune with `lint`**: Check `expired`, `stale` (>90 days), `oversized` (>16 KB), and `duplicateTitles` in `ob_wiki(action="lint")`, then refresh or `forget` outdated entries. Rules proven across projects belong in deterministic code or concise `skills/`, not an unbounded prose log.
