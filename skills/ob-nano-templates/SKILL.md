---
name: ob-nano-templates
description: Turn the kinds of video a user makes again and again into reusable templates, and manage them — announce the template in use, skip it for one job, change, pause or delete it (视频模板、做成模板、沿用上次做法、这次不用模板、修改模板、删除模板). Not for remaking someone else's reference video (use ob-nano-remake), one-off style preferences (use ob-nano-wiki), or PPT themes (use ob-nano-ppt).
---

# Video Templates (视频模板)

A template records how the user makes one kind of video: what stays the same, what changes each time, the steps and the checks. It saves re-reading old projects and repeating settled decisions.

A template is one Markdown page in the user's own wiki: category `skills`, slug `template-<name>`, tag `template`. There is no extra tool or database, so every Agent platform sees the same templates. Templates are private: never write them to the system wiki or a repository.

## 1. Start of every video job: look, then tell the user

Look once, before planning or opening old projects:

```json
{"action":"search","tags":["template"],"query":"","scope":"all","maxResults":25}
```

- **One fits** (read its 适用 and 不适用): read the page, then tell the user before the first render or paid call. Never use a template silently.
- **Several fit**: take the most specific. Ask only when the choice changes the result.
- **None fits**: work as usual and do not mention templates.

Say it in the user's language, in two or three short sentences: the template's name, what it decides this time, and what they can do about it.

> 这次用的是你的模板「产品开箱」：竖屏 30 秒、真人口播、先看样片再出成片。
> 可以直接说：这次不用 / 这次改某一项 / 修改模板 / 删除模板。

On hosts with buttons or option cards, offer the same choices there. Then carry on with free, reversible work; the user can object at any time. A template never approves spending, publishing or overwriting: those need the same consent as without it.

The user's current request beats the template, and the template beats general preferences. Name the template again in the delivery message, with anything done differently from it.

## 2. What the user can ask for

| User says | Do |
|---|---|
| 这次不用 | Drop it for this job only and do not suggest it again in this job. The template stays as it is. |
| 这次改成… | Change this job only. If the same change comes up in a second job, ask whether to make it permanent. |
| 修改模板 | Read the page, change only what was asked, add a line to 版本, write the whole page back, show before → after. |
| 有哪些模板 | List name, what it is for, last update and whether it is paused. |
| 先停用 / 恢复 | Replace the tag `template` with `template-off`, or back. Paused templates do not match in step 1. |
| 删除模板 | Say which page goes and what stays, get a clear yes, then `forget` it. |

If it is unclear whether a change is for this job or for good, treat it as this job only and ask once at delivery.

```json
{"action":"forget","scope":"user","category":"skills","slug":"template-product-unboxing"}
```

Deleting a template never deletes finished videos or projects. If it has an asset folder, name the folder and ask separately before removing it.

## 3. Making a template

Make one when the user asks, or when they have finished **two or more different works** of the same kind and no template covers it. Re-renders and revisions of one work count once; tests do not count.

Offer it in one sentence after delivery, never in the middle of a job. Save it without asking only if the user's preferences say that repeated videos should become templates automatically; then tell them it was saved and how to change or delete it. If they decline, do not offer that kind again unless they bring it up.

1. Find the works with `{"action":"productions"}`, and check with the user if two works are really the same kind.
2. Read the facts from each `timeline.json` (format, length, fps, subtitles, music level, loudness, export), not from memory. Open only the two or three newest works.
3. Sort what you find. Same in every work → 固定做法. Different each time → 每次要换. A single odd value is not a rule: leave it out, or give the range.
4. Add what went wrong before and how to catch it early. This is often the most useful part.
5. Leave out topics, scripts, names, client material and credentials. Link to existing preference pages with `[[preferences/<slug>]]` instead of copying them.
6. Save it and show the user a short summary.

```json
{
  "action": "write",
  "scope": "user",
  "category": "skills",
  "slug": "template-product-unboxing",
  "title": "模板：产品开箱",
  "tags": ["template", "产品开箱", "竖屏"],
  "summary": "竖屏 30 秒产品开箱：真人口播、三个卖点、先看样片再出成片。",
  "body": "## 适用\n单件产品的开箱或上手短片。\n不适用：多产品横评、直播切片。\n\n## 每次要换\n- 产品名、三个卖点、开箱素材、封面标题\n\n## 固定做法\n- 9:16，1080p，30 fps，25–35 秒\n- 字幕 `y: 0.78`，响度 -16 LUFS，说话时压低配乐\n\n## 步骤\n1. 整理口播并核对卖点\n2. 出带字幕和标题的 540p 样片，用户确认\n3. 出 1080p 成片和剪映草稿\n\n## 检查\n- 字幕没有压住产品\n- 产品名读音和写法正确\n\n## 附件\n无\n\n## 版本\n- v1：根据两条已完成的开箱片总结"
}
```

Keep the headings as they are, so that any Agent can find them. Aim for under 3 KB: a template is read at the start of every matching job. `write` replaces the whole page, tags included, so always send the full body and every tag.

### Asset folder (optional)

Scripts, a cover layout or a starter `timeline.json` go in a folder next to the user's projects, for example `<projects folder>/_templates/<name>/`, with the path under 附件. Never keep it in a task workspace, a Git worktree or a temp folder, because those get cleaned up. Before saving, run the scripts once on a copy of an existing project. Add a script only when it removes real repeated work.

## 4. Using one well

- Ask only for what 每次要换 lists and the user has not already given.
- Keep new projects out of temporary workspaces too.
- Show a cheap preview with titles and subtitles in place before the full render.
- If a step or file named in the template no longer works, say so, finish the job the normal way and propose the fix. Do not quietly change the template.
- After delivery, suggest at most one improvement, and only if this job showed a need for it.
