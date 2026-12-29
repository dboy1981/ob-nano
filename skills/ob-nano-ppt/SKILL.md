---
name: ob-nano-ppt
description: Art-director PPT design system & visual QA workflow for ob_synth(mode="ppt"): anti-slop layout craft, 60-30-10 color rhythm, Bento/Hero Stat decks, image art direction, mandatory contact-sheet self-review, and multi-format export (.pptx / .html / .jpg / .mp4 / timeline.json). Not for editing raw camera footage, short-drama storyboards, or standalone audio files.
---

# OB-Nano PPT Art-Director & Production Guide

`ob_synth(mode="ppt")` turns **one structured `deck.json`** (or `shots.json` + `cast.json`, or an existing `.pptx`) into:

- **`.jpg` / `.png` Contact Sheet** — single-image full-deck grid with slide numbers for **mandatory visual self-review** before delivery.
- **`.pptx`** — native editable PowerPoint / Keynote / WPS deck (soft shadows, pill badges, dark/light pacing, tables, images, speaker notes).
- **`.html`** — portable interactive browser presentation (arrow keys, presenter notes `N`, fullscreen `F`, print-to-PDF).
- **`.mp4` / `.json`** — narrated presentation video (TTS from `notes`) or `timeline.json` for `ob_render`.

The `ppt` mode is not listed in the tool description, so some MCP clients refuse it. Then call it from the command line with the same arguments: `ob-nano call ob_synth args.json`. Fields: `mode:"ppt"`, `out`, one of `deck` (inline `{title, theme, aspect, slides:[...]}`), `deckPath` (`deck.json`, `shots.json` or `.pptx`) or `shotsPath` + `castPath`, and optional `voice`, `fps`, `duration` (per slide, default 4.5 s).

---

## 1. Anti-Slop Design System (How to Make Decks Look Designed, Never Generic)

Most AI decks look ugly for five reasons: **walls of bullets, monotonous layouts, flat gray boxes, no visual focal point, and never looking at the rendered slides.** Follow these non-negotiable rules:

### Rule 1 — Pick ONE Cohesive Visual Direction (60-30-10 Rule)
Never mix random colors. Pick a theme that matches the audience (60% calm canvas, 30% elevated surface contrast, 10% single saturated accent):

| Scenario | Theme | Vibe |
| --- | --- | --- |
| Executive QBR / Corporate Strategy / Board | `business` (`executive`) | Crisp alabaster + royal cobalt + midnight navy hero slides |
| Tech Product Launch / Engineering / AI | `tech` (`apple_dark`) | Pure obsidian + frosted zinc cards + luminous indigo/cyan |
| Consulting / Editorial / Annual Report | `editorial` (`editorial_pro`) | Warm ivory paper + deep emerald + charcoal contrast |
| Film / Short-Drama Pitch / Storyboard | `cinema` (`dark` / `pitch`) | Theater night black + cinema gold + widescreen framing |
| Modern SaaS / Growth / Startup | `mint_modern` (`saas`) | Clean crisp white + forest pine + fresh emerald |
| Consumer Brand / Marketing / Creative | `terracotta` (`brand`) | Soft warm cream + burnt sienna + deep espresso hero |
| **Personal Review / Work Diary / Lifestyle / Design** | **`diary`** (`scrapbook` / `pastel` / `work_diary`) | **Non-corporate handcraft**: pastel lavender canvas, ultra-rounded cream cards with solid offset shadows, tilted butter-yellow washi tape, mint/blush sticker tags, purple `01/02/03` hairline lists, light airy covers |
| **Warm Notebook / Education / Craft / Wellness** | **`matcha_diary`** (`cream` / `fresh` / `notebook`) | **Non-corporate notebook**: warm oat-cream paper, matcha green + apricot stickers, soft sand offset shadows, cozy light pacing |
| **Indie Zine / Anime / Gaming / Youth / Portfolio** | **`pop_zine`** (`zine` / `neo_brutal` / `playful`) | **Non-corporate risograph poster**: warm poster paper, crisp `2px` ink outlines, hard ink offset shadows, canary/mint/coral pop stickers |

> **Non-Corporate Craft Tips (`diary` / `matcha_diary` / `pop_zine`)**:
> - Set deck-level `"eyebrow": "2026 / WORK DIARY"` (renders as a quiet top-right label opposite the tilted washi tape) and `"footer": "主题 / 2026 年度述职"`.
> - On `two_col` cards, add `"tag": "经验复用"` / `"tag": "流程提效"` — each card automatically gets a tilted pastel sticker tag and clean `01 / 02 / 03` hairline rows (no boring bullets!).
> - Cover, section, and closing stay light and playful (`lightHero: true`) instead of dark corporate navy; only set `"invert": true` if you intentionally want one deep-plum accent page.

### Rule 2 — Choreograph Visual Pacing (Never Repeat Layouts Back-to-Back)
- **Never put two identical layouts next to each other** (especially never `bullets` → `bullets` → `bullets`).
- **Use dark/light contrast beats**: `cover`, `section`, and `closing` automatically use the theme's rich dark hero canvas. On any content slide you want to pop dramatically (e.g., key turning point, core KPI, or quote), set `"invert": true`!
- **Recommended 8–10 Slide Rhythm**:
  1. `cover` (dark hero + punchy headline + optional bespoke visual)
  2. `bento` (asymmetric executive overview: 1 hero card + 2–3 supporting cards)
  3. `hero_stat` (one giant killer number like `128%` or `3.4×` + 3 crisp takeaways on the right)
  4. `bars` or `table` (clean ranked evidence or structured schedule)
  5. `section` (dark chapter break with oversized watermark number — resets visual fatigue!)
  6. `two_col` (sharp Before/After, Plan vs Actual, or Problem vs Solution contrast)
  7. `cards` or `image` (visual proof, product screenshots, character sheets, or storyboard panels)
  8. `timeline` (3–5 crisp milestones / roadmap / episode beats)
  9. `bullets` + `callout` (3–4 numbered action items + dark highlight callout card)
  10. `closing` (centered takeaway quote or crisp Q&A + contact pill)

### Rule 3 — Ruthless Copy Compression (One Takeaway Per Slide, ≥35% Whitespace)
- **Conclusion headlines, not labels**: write `"自动化把交付周期缩短 55%"` instead of `"项目背景与效率分析"`. Keep titles **≤ 18 Chinese chars** (≤ 9 English words).
- **Kill paragraphs**: turn prose into `{ "title": "短标签（4-8字）", "text": "一句结论（≤24字）" }`.
- **Hard density caps**:
  - `bullets`: **3–4 items** ideal (max 5). Rendered as elevated numbered insight strips (`01`, `02`, ...), not sad floating dots.
  - `hero_stat`: 1 giant focal value (`+128%`, `¥1,280万`, `4.5天`) + 2–4 concise right-side points.
  - `bento`: 1 left hero card (`tag`, `value`, `title`, `text`, optional `image`) + 2 or 3 compact right cards.
  - `metrics`: 3–4 KPI cards + at most 1–2 bottom takeaway strips.
  - `table`: ≤ 5 columns × 6 rows. Split dense tables across two slides.
  - `cards`: 3, 4, or 6 balanced cards; 1–2 short lines each.
  - `timeline`: 3–5 milestones.

### Rule 4 — Art-Direct Bespoke Images When Visuals Matter
Text-only decks feel sterile. When the host has an image generator (e.g., Cindy Art / Nano Banana), generate **1–3 cohesive, text-free visuals** for:
- **Cover hero image** (`layout: "cover"` right-hand framed art): prompt for clean editorial/architectural/3D studio lighting matching the theme's exact color family, **strictly no text/letters/watermarks**, generous negative space.
- **Product / Concept / Moodboard slides** (`layout: "bento"` hero image, `layout: "image"`, or `layout: "bullets"` right-hand visual).
- **Film / Short-Drama decks**: reuse approved character portraits (`cast.json` `ref`), key art, and shot frames (`shots.json`).

---

## 2. Mandatory Visual Self-Review Loop (Never Deliver Blind!)

Before handing a `.pptx` to the user, ALWAYS run this 3-step loop:

1. **Draft `deck.json`** following the Anti-Slop rules above.
2. **Render Contact Sheet & Look With Your Own Eyes**:
   ```json
   { "mode": "ppt", "deckPath": "deck.json", "out": "preview.jpg" }
   ```
   Open `preview.jpg` and inspect **every single slide tile** against the 5-point Visual QA Rubric:
   - [ ] **No overflow or clipping**: every title, pill, card, and table cell fits cleanly with comfortable margins.
   - [ ] **Balanced whitespace**: no half-empty dead zones and no cramped walls of text.
   - [ ] **Instant focal point**: you can tell the key message of every slide within 2 seconds even at thumbnail scale.
   - [ ] **Layout & dark/light rhythm**: no back-to-back identical layouts; dark hero/section/invert slides punctuate the flow.
   - [ ] **Image harmony**: embedded images are sharp, uncropped awkwardly, and match the deck's color tone.
3. **Iterate & Export Final Deliverables**:
   Fix any weak slide in `deck.json` (trim copy, switch a dull `bullets` slide to `hero_stat` / `bento` / `two_col`, add an `invert: true` accent slide, or swap an image), re-check `preview.jpg` if major changes were made, then export:
   - Editable PPT: `ob_synth({ mode: "ppt", deckPath: "deck.json", out: "final.pptx" })`
   - Web preview: `ob_synth({ mode: "ppt", deckPath: "deck.json", out: "final.html" })`
   - Narrated video: `ob_synth({ mode: "ppt", deckPath: "deck.json", out: "final.mp4", voice: "zf_xiaobei" })`
   - Timeline for `ob_render`: `ob_synth({ mode: "ppt", deckPath: "deck.json", out: "final.timeline.json" })`

---

## 3. `deck.json` Reference (13 Layouts)

```json
{
  "title": "Q4 增长复盘与 Q1 战略",
  "author": "产品增长团队",
  "date": "2026-12",
  "theme": "business",
  "aspect": "16:9",
  "slides": [
    { "layout": "cover", "eyebrow": "Q4 REVIEW", "title": "核心指标达成 128%", "subtitle": "自动化驱动效率与留存双增长", "image": "cover.png" },
    { "layout": "bento", "eyebrow": "OVERVIEW", "title": "四大业务支柱同步突破", "bento": { "hero": { "tag": "TOP WIN", "value": "¥1,280万", "title": "季度收入创历史新高", "text": "企业直客与生态渠道双轮驱动" }, "items": [{ "tag": "RETENTION", "value": "68.5%", "title": "次月留存 +6.2pt" }, { "tag": "SPEED", "value": "-55%", "title": "交付周期腰斩" }, { "tag": "NPS", "value": "74", "title": "进入行业前 10%" }] } },
    { "layout": "hero_stat", "eyebrow": "EFFICIENCY", "title": "单项目制作耗时从 10 天降至 4.5 天", "stat": { "value": "-55%", "label": "端到端交付周期", "delta": "同比提速 2.2×", "context": "核心环节全部实现结构化复用" }, "bullets": [{ "title": "模板标准化", "text": "提案与分镜同源产出" }, { "title": "自动质检", "text": "返工率下降 60%" }] },
    { "layout": "section", "number": "02", "title": "下一阶段产品路线图", "subtitle": "聚焦规模化与多模态体验" },
    { "layout": "closing", "title": "感谢聆听 · Q&A", "meta": "product@team.example" }
  ]
}
```

- **Per-slide modifiers**: `invert: true|false` (flip dark/light palette), `bg: "#..."`, `eyebrow`, `notes` (speaker notes + TTS narration), `duration`, `transition`.
- **All 13 layouts**: `cover`, `section`, `bento`, `hero_stat`, `bullets` (+ `callout`/`image`), `two_col`, `metrics`, `bars`, `table`, `cards`, `image`, `timeline`, `closing`.
- **Film / Short-Drama fast path**: pass `shotsPath` + `castPath` directly (`ob_synth({ mode: "ppt", shotsPath: "shots.json", castPath: "cast.json", out: "pitch.pptx" })`), or inspect/re-export an existing `.pptx` via `deckPath`.
