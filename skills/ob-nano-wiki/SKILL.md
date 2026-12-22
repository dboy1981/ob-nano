---
name: ob-nano-wiki
description: Maintain and query OB-Nano's lightweight local grep + LLM wiki memory across Agent platforms (preferences, non-sensitive config, production logs, skills, entities).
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
- `skills`: Reusable custom prompt patterns, genre recipes, or domain craft notes.
- `entities`: Cross-episode character bibles, locations, and voice references linked via `[[category/slug]]`.

## Best Practices
1. Call `ob_wiki(action="index")` at task start for a compact overview without reading full files.
2. Use `ob_wiki(action="search", query="...", includeWorkspace=true)` for fast line-numbered grep snippets across both wiki and project files.
3. Use `ob_wiki(action="read", key="category/slug", section="...")` to pull only the section needed.
4. When the user says "remember X" or corrects a reusable default, save via `ob_wiki(action="write", ...)` with a crisp one-line `summary`.
5. When the user says "forget X" or a note is superseded, remove it via `ob_wiki(action="forget", ...)` and periodically run `ob_wiki(action="lint")` to fix broken `[[wikilink]]`s and sync `INDEX.md`.
