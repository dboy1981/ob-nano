---
name: ob-nano-screenwriting
description: Write or fix a short-drama script and its characters (写剧本, 短剧剧本, 人设, 分集大纲, 改台词, 钩子). Story card, character cards with outfits, episode beats, dialogue rules and series state, written straight into cast.json and shots.json. Use when there is no approved script yet, or characters, hooks or dialogue feel weak.
---

# OB-Nano Screenwriting

Idea → story card and characters → **one user check** → episode beats → `shots.json`. You write, in the user's language; OB-Nano only lints.

**Keep it cheap.** Do each step once, in files. No long-form script, repeated full drafts or review agents unless asked. Keep the story, names and lines the user already has and fill only the gaps.

## 1. Story card (`story.md`, one page)

Settle genre, episode count and length (choose sensibly and say so; ask only if you cannot), then write:

- **Pitch**: who + what they want + what stands in the way + the twist that makes it different, in one sentence.
- **Goal and cost**: something visible the lead must get, and what is lost on failure.
- **Opponent**: a person with their own good reason, able to act in every episode.
- **Big secret**: who knows it, who does not, and the episode where it breaks.
- **Episode line**: one line each: opening hook → turn → closing hook.

If swapping names and jobs would turn it into any other drama, make the goal, secret or relationship more specific.

## 2. Character cards (`cast.json`)

```json
{
  "characters": {
    "林晚": {
      "look": "26岁女性，黑长直发，左眉尾有痣",
      "outfits": {
        "职场": { "look": "白衬衫、灰西裤", "ref": "assets/lin-office.png" },
        "晚宴": { "look": "墨绿缎面长裙", "ref": "assets/lin-gala.png" }
      },
      "voice": "assets/lin.wav",
      "story": { "want": "查清父亲死因", "fear": "发现父亲并不无辜", "secret": "早知道合同是假的", "speech": "句子短，爱反问" }
    },
    "顾沉": {
      "look": "32岁男性，短发，戴银框眼镜，黑西装",
      "ref": "assets/gu.png",
      "voice": "assets/gu.wav",
      "story": { "want": "保住公司", "fear": "林晚知道真相", "secret": "替人顶了罪", "speech": "从不解释，只下结论" }
    }
  },
  "scenes": { "办公室": { "desc": "夜晚落地窗办公室，冷白顶灯", "ref": "assets/office.png" } }
}
```

- `look`: only what never changes and a camera can see: age, hair, build, one or two marks. No personality words. Leads should differ in silhouette and hair, not only face.
- `outfits`: clothes, one per story situation. Each `ref` should show the same face in those clothes; it replaces the base `ref`. With one costume, put it in `look` and skip `outfits`.
- `story`: for you only, never sent to a prompt. `want` and `fear` must pull against each other. `speech` must be different enough that a line is recognisable with the name covered.
- Start with 2–3 leads and at most 5 speaking roles.

**Stop here once.** Summarise the pitch, characters and episode line, and get a yes before generating any image or video.

## 3. Episode beats

| Beat | Share of runtime | Must do |
|---|---|---|
| Hook | first 3–5 s | start inside the conflict: an accusation, a loss, an impossible sight. No introductions |
| Pressure | to ~50% | the lead tries something and it makes things worse |
| Turn | ~50–80% | new information or a choice changes who has the upper hand |
| Closing hook | last 3–5 s | cut on an open question, before the answer |

One episode moves one question forward. Cut any scene that changes neither power, knowledge nor a relationship. Pay off a hook within two episodes and plant every twist earlier.

## 4. Straight into `epXX/shots.json`

```json
{
  "targetModel": "seedance",
  "aspect": "9:16",
  "style": "都市冷调，低饱和",
  "shots": [
    { "id": "s01", "beat": "hook", "duration": 4, "framing": "中景", "camera": "慢推", "scene": "办公室",
      "characters": ["林晚", "顾沉"], "wear": { "林晚": "职场" }, "speaker": "顾沉",
      "visual": "长桌两端对坐，合同在中间", "action": "顾沉把合同推到林晚面前，松开手", "line": "签了它，你自由了。" },
    { "id": "s02", "beat": "turn", "duration": 4, "framing": "特写", "camera": "固定", "scene": "办公室",
      "characters": ["林晚"], "wear": { "林晚": "职场" },
      "visual": "林晚低头看签名栏，手指停在纸边", "action": "林晚抬眼，把合同慢慢撕成两半", "line": "我爸也签过？" }
  ]
}
```

- `beat` is a note for you; `ob_compile` ignores it. Set `wear` for every character who has `outfits`, and `speaker` when several people are in frame.
- One shot, one action and at most one speaker. Turn feelings into something visible: not "她很绝望" but "她把戒指放回盒子，盖了两次才盖上".
- **Dialogue**: one line does one job (attack, dodge, ask, reveal). About 15 Chinese characters or fewer. Cut lines that explain what the picture shows or what both people already know. Let people dodge questions.
- Keep silent reaction shots of the listener.

Read it once first: does it start in conflict, does the turn change something, does the end leave a question, is each voice recognisable? Fix only what fails.

Then call `ob_compile({shotsPath, castPath, detail:"summary"})`. Fix `errors`, `DIALOGUE_PACE` (shorten the line before lengthening the shot), `SPEAKER_*`, `OUTFIT_UNKNOWN`, `MISSING_LOOK` and `MISSING_ACTION`. `MISSING_REF` and `MISSING_FILE` are expected until the portraits and voices exist; clear them before paying for video. It cannot judge the story. Continue with `ob-nano-short-drama`.

## 5. Series state

After an episode is approved, **replace** the state section of `story.md`, do not append: relationships now, who knows which secret, open hooks and the episode that must pay each off, injuries, props and outfits carried over. Keep it under about 300 words. For the next episode read only `story.md` and `cast.json`; open an older `shots.json` only to match a specific line or picture.
