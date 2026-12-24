---
name: ob-nano-ppt
description: Build editable .pptx decks, interactive .html slides, and narrated .mp4 / timeline.json presentation videos with ob_synth(mode="ppt") — for both general business/work reporting and film/short-drama pitch & storyboard decks.
---

# OB-Nano PPT & Presentation Workflow

Use `ob_synth(mode="ppt")` to turn **one structured `deck.json`** (or `shots.json` + `cast.json`, or an existing `.pptx`) into:

- **Editable `.pptx`** — native PowerPoint / Keynote / WPS shapes, tables, KPI cards, images and speaker notes (pure Node.js, zero external dependencies).
- **Interactive `.html`** — single-file browser slide deck (arrow keys, presenter notes with `N`, fullscreen with `F`, print-to-PDF ready).
- **Narrated `.mp4`** — slide visuals rendered locally + automatic per-slide TTS narration from `notes`, stitched with fade transitions.
- **Editable `timeline.json` (`.json`)** — generates per-slide video clips in `<stem>_slides/` plus a ready-to-render `timeline.json` so you can add BGM, transitions, burn-in subtitles, overlays, or Jianying draft export via `ob_render`.

## 1. Choose the Right Workflow

### A. General Business & Work Reporting (季度汇报 / 项目复盘 / 商业计划书 / 方案评审 / 产品发布)
1. **Clarify audience & goal** (1 sentence): who is reading/watching, what decision they should make, and whether they need `.pptx`, `.html`, `.mp4`, or all three.
2. **Structure by Pyramid Principle (结论先行)**:
   - **Work report / QBR**: `cover` → executive summary (`metrics` + 3 takeaways) → progress & results (`bars` or `table`) → problem & solution (`two_col`) → next quarter plan (`timeline`) → `closing`.
   - **Business plan / Pitch**: `cover` → problem (`bullets` + `callout`) → solution & product (`cards` / `image`) → traction & KPIs (`metrics`) → market / competition (`table` or `two_col`) → roadmap (`timeline`) → ask / `closing`.
   - **Project retrospective**: `cover` → goal vs actual (`two_col`) → key data (`bars` / `metrics`) → root causes (`cards`) → action items (`table`) → `closing`.
3. **Write `deck.json`** in the project folder with crisp slide titles (action-oriented conclusions, not vague labels like "背景") and concise `notes` on every slide for presenter cues or TTS voiceover.
4. **Deliver**:
   - Editable deck: `ob_synth({ mode: "ppt", deckPath: "deck.json", out: "report.pptx" })`
   - Browser preview: `ob_synth({ mode: "ppt", deckPath: "deck.json", out: "report.html" })`
   - Narrated video: `ob_synth({ mode: "ppt", deckPath: "deck.json", out: "report.mp4", voice: "zf_xiaobei" })`
   - Or polish with BGM & subtitles: `ob_synth({ mode: "ppt", deckPath: "deck.json", out: "report.timeline.json" })` → `ob_render({ timelinePath: "report.timeline.json" })`

### B. Film & Short-Drama Decks (影视提案 / 角色设定表 / 分镜汇报 / 审片复盘)
- **Fast path from existing storyboard**: pass `shotsPath` (and optional `castPath`) directly to `ob_synth(mode="ppt")` — OB-Nano auto-builds a `cinema`-themed deck (cover + cast cards + 4-panel storyboard slides + dialogue/action notes):
  ```json
  { "mode": "ppt", "shotsPath": "shots.json", "castPath": "cast.json", "out": "pitch.pptx" }
  ```
- **Custom pitch deck**: write `deck.json` with `theme: "cinema"`, combining `cover` (key art), `bullets` + `callout` (logline & hook), `cards` (character sheets with `ref` portraits), `image` (moodboard / contact sheet), `timeline` (episode beats / shooting schedule), and `table` (budget / deliverables).

### C. Turn an Existing `.pptx` Into HTML or Narrated Video
- Pass the existing `.pptx` as `deckPath`:
  ```json
  { "mode": "ppt", "deckPath": "slides.pptx", "out": "slides.mp4" }
  ```
- OB-Nano extracts titles, bullets, tables, embedded images and speaker notes from the `.pptx` without modifying the source file.

## 2. `deck.json` Schema Reference

```json
{
  "title": "Q4 产品增长复盘与 Q1 规划",
  "subtitle": "核心指标达成 128%，下一阶段聚焦留存与自动化",
  "author": "产品团队",
  "date": "2026-12",
  "theme": "business",
  "aspect": "16:9",
  "footer": "Q4 Review · Confidential",
  "showSlideNumbers": true,
  "defaultDuration": 4.5,
  "slides": [ ... ]
}
```

- **`aspect`**: `"16:9"` (default widescreen), `"4:3"` (classic), `"9:16"` (vertical mobile/short-drama).
- **`theme`**: `"business"` (clean light, default), `"cinema"` (dark + gold, ideal for film & keynotes), `"editorial"` (warm paper + terracotta), `"tech"` (midnight slate + cyan), or a custom object `{ "base": "business", "bg": "#...", "surface": "#...", "text": "#...", "muted": "#...", "accent": "#...", "accent2": "#...", "font": "...", "eastAsianFont": "..." }`.
- **Per-slide common fields**: `layout`, `eyebrow`, `title`, `subtitle`, `notes` (speaker notes & TTS narration), `duration` (minimum seconds in video), `bg` (per-slide background override), `transition` (for `timeline.json`, default `"dissolve"`).

### Supported Layouts (11)

| Layout | Aliases | Key Fields | Best For |
| --- | --- | --- | --- |
| `cover` | `title` | `eyebrow`, `title`, `subtitle`, `meta`, `image` | Opening cover slide |
| `section` | `divider`, `chapter` | `number`, `title`, `subtitle` | Chapter break |
| `bullets` | `content`, `list` | `bullets: ["...", {title, text}]`, optional `image` or `callout: {title, text}` | Core arguments & takeaways |
| `two_col` | `compare` | `left: {title, text, bullets, image}`, `right: {...}` (or `columns: [...]`) | Before/After, Pros/Cons, Plan vs Actual |
| `metrics` | `kpi`, `stats` | `metrics: [{label, value, delta, note}]` (2–4), optional `bullets` | Executive KPI summary |
| `bars` | `chart` | `bars: [{label, value, max, display}]` (up to 8), optional `bullets` | Ranked comparisons, conversion funnels, progress |
| `table` | — | `table: {headers: [...], rows: [[...]]}` (or top-level `headers`/`rows`), `note` | Schedules, pricing, specs, action items |
| `cards` | `grid` | `cards: [{tag, title, text, items, image}]` (2–6) | Feature pillars, cast sheets, storyboard grids |
| `image` | `gallery` | `image` + `caption`, or `images: [{src, caption, fit}]` (1–4) | Screenshots, diagrams, keyframe review |
| `timeline` | `roadmap` | `steps: [{time, title, desc}]` (3–6) | Roadmaps, milestones, episode beat arcs |
| `closing` | `quote`, `end` | `title` or `quote`, `subtitle`, `meta` | Pull quote, CTA, Q&A closing |

## 3. Anti-Overflow & Visual Quality Rules

1. **One takeaway per slide**: keep titles under ~22 Chinese characters (or ~10 English words) and state the conclusion directly.
2. **Respect density caps**:
   - `bullets`: 3–5 points per slide, ≤ 30 Chinese chars per bullet; use `{title, text}` lead-ins so readers can scan in 3 seconds.
   - `metrics`: 3–4 KPI cards; keep `value` punchy (`+42%`, `1.8M`, `0.6s`).
   - `table`: ≤ 5 columns × 6 rows per slide; split dense tables across two slides.
   - `cards`: 3, 4, or 6 cards for balanced grids; keep each card description to 1–2 short lines.
   - `timeline`: 3–5 steps with concise labels.
3. **Vary layouts**: avoid more than two consecutive `bullets` slides — alternate with `metrics`, `bars`, `two_col`, `cards`, `table`, or `image`.
4. **Narration pacing**: for `.mp4` / `timeline.json`, write spoken-style `notes` (40–90 Chinese characters per slide ≈ 10–20 s of natural speech). Set `"narrate": false` on the deck if you want a silent timed video.
5. **Image formats**: prefer PNG or JPEG for `.pptx` embedding (native PowerPoint support without distortion). Paths inside `deck.json` resolve relative to `deck.json`.
