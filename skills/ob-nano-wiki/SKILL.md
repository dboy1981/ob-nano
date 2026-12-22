---
name: ob-nano-wiki
description: Maintain and query OB-Nano's lightweight local grep + LLM wiki memory across Agent platforms (preferences, non-sensitive config, production logs, skills, entities).
---

# OB-Nano Grep + LLM Wiki Memory

OB-Nano stores auxiliary memory as plain Markdown files with YAML frontmatter in `~/.ob-nano/wiki` (or `OB_WIKI_DIR`) plus optional project-local `<projectDir>/.ob-wiki`. It works identically across every Agent platform and is directly human-editable.

## 5 Categories
- `preferences`: User style & workflow defaults (aspect ratio, default model, subtitle/BGM rules). **Defaults only — always visible, editable, and forgettable.**
- `config`: Non-sensitive environment mappings (tool paths, resolution presets). **Never store API keys, tokens, or passwords** (automatically blocked by `SECRET_BLOCKED`).
- `productions`: Episode production logs, render settings, model hit-rates, and lessons learned.
- `skills`: Reusable custom prompt patterns, genre recipes, or domain craft notes.
- `entities`: Cross-episode character bibles, locations, and voice references linked via `[[category/slug]]`.

## Best Practices
1. Call `ob_wiki(action="index")` at task start for a compact overview without reading full files.
2. Use `ob_wiki(action="search", query="...", includeWorkspace=true)` for fast line-numbered grep snippets across both wiki and project files.
3. Use `ob_wiki(action="read", key="category/slug", section="...")` to pull only the section needed.
4. When the user says "remember X" or corrects a reusable default, save via `ob_wiki(action="write", ...)` with a crisp one-line `summary`.
5. When the user says "forget X" or a note is superseded, remove it via `ob_wiki(action="forget", ...)` and periodically run `ob_wiki(action="lint")` to fix broken `[[wikilink]]`s and sync `INDEX.md`.
