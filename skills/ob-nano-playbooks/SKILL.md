---
name: ob-nano-playbooks
description: End-to-end OB-Nano recipes for common editing jobs — talking-head clean-up, beat-synced montage, multi-camera interview, landscape-to-vertical cut-downs, product promo with titles, TTS voiceover and dubbing, translated subtitles (字幕翻译、本地化), raw-footage triage, 3D clay previs (白模预演) for fights, chases and camera moves, picture-synced sound effects (按画面配音效), and lights coming on block by block with the drums (按鼓点点亮、点亮城市). Use when a user asks for a finished video of one of these kinds. Not for designing new talking-head visual beats (use ob-nano-visual-director) or full multi-episode AI drama pipelines (use ob-nano-short-drama).
---

# OB-Nano Playbooks

Each recipe is a short sequence of OB-Nano calls. Field details live in `ob-nano-timeline`; this page is about order and judgement. In every recipe:

- Keep sources untouched; write to `out/`, `vo/`, `music/` next to `timeline.json`.
- Edit with `ob_render(timelinePath, ops=[...], expect=rev)` instead of rewriting the file. Use `detail:"summary"` on long timelines.
- When the timeline is complete, run `dryRun:true` and apply its `suggestedOps`. Then render one `preview:true` pass and ask the user for corrections before the final render.
- Store taste the user states ("always 9:16", "no transitions") with `ob_wiki` write, so the next job starts from it.

## 1. Talking head (口播精剪)

0. Before shooting tutorials or screen demos, record the screen operation and the talking-head voice separately (use a teleprompter script for speech and reuse existing screenshots/diagrams) so the edit stays clean.
1. `ob_inspect` the takes (with whisper.cpp this caches transcripts, sentence `segments` and word times). For Chinese speech use a `large-v3-turbo` model: `tiny` and `base` get too many words wrong to cut or caption by (`ob_env` says so in `whisperNote`). Where the host lets you set environment variables, `OB_NANO_WHISPER_PROMPT` takes names and terms.
2. Draft `timeline.json` with one clip per take, `audio.voiceEnhance: true`, and `subtitles: {mode:"burn_in"}` if the user wants captions.
3. **With a script or teleprompter text (有提词稿时先走这步):** `ob_compile({timelinePath, script:"script.txt"})` lays the script over the takes: each line gets its last complete read-through, `takes` says how often it was read.
   - Read `missing` (script not heard) and `extras` (said, but not in the script: greetings, asides) and tell the user. Extras are cut unless you keep them.
   - Apply `suggestedOps`; add `keep:[1,2]` for extras and `takes:{"12":1}` for another read-through of line 12. Correct the words of kept extras in `dialogue`, as they come from speech recognition.
   - Listen at the seconds in `listen`: there is no silence beside those cuts.
   - Render `preview:true`, then `ob_inspect({path:"<preview>", transcribe:"true", expectedLine:"<whole script>"})`. `scriptCheck.missing` and `scriptCheck.repeated` give the seconds. Whisper swallows some restarts in raw takes and hears them now: `cut` each repeated `at`–`end`, last one first, and correct the `dialogue` of a piece that lost words. Check once more. A line the speaker never read stays in `missing`: tell the user, do not search for it.
   - Then go on with step 7. Steps 4 to 6 are for material without a script, or for a time limit.
4. **Without a script, always start here. Do not write your own cut list, silence detector or word timer.** `ob_compile({timelinePath})` lists long pauses, fillers, stutters, restarted sentences and cuts inside words. Summarise these for the user, then apply `suggestedOps`.
5. For a time limit set `output.maxSeconds`. After any cleanup edits, review again, select numbered `script` lines within the brief and pass `expect:rev` with `ops:[{op:"keep_sentences",ids:[1,3],scriptRev}]`. Check the duration again.
6. **Draft-script subtitle repair (原稿纠错与断句):** When the user provides a written draft, compare it against `ob_compile`'s `script` to fix ASR misrecognitions (especially English/technical terms and homophones) while keeping intentional ad-libs as spoken. Write the corrected text into each clip's `dialogue` (or `subtitles.cues` with `subtitles.sync:true`); OB-Nano aligns each phrase back to the recorded voice and wraps lines on word boundaries (insert explicit `\n` only where you want a custom semantic break).
7. **Screen-recording privacy redaction (录屏/截图打码):** For tutorials or demos, inspect sampled frames (`ob_frame` `mode:"times"` / `mode:"scenes"`) for URLs, QR codes, tokens, or account IDs that can leak secrets or trigger platform throttling. Mask them with `redactions` on the clip in `timeline.json` or bake a safe copy via `ob_fix` (supports `.mp4` and `.png/.jpg/.webp` screenshots; prefer `mode:"solid"` over light `blur` for passwords/URLs), then re-check the masked frame with `ob_frame`.
8. For visual storytelling (口播画面), read `ob-nano://skills/ob-nano-visual-director` after the speech cut. Place evidence on the words it explains and keep reactions on camera. For cleanup alone preserve the framing. Cover a distracting jump with a relevant cutaway or a motivated change of scale. Never pair `focus:"auto"` with `motion`.
9. When a name matters, put a short `lower_third` in free space on first appearance. Review a muted preview for clarity and again with sound for lip sync and timing. Check the final framing.
10. With music, read `balance` in the reply of the first preview (voice over music in dB; 15–20 suits speech) and set `audio.bgm.volume` before the final render, not after it.

## 2. Beat-synced montage (卡点混剪)

1. `ob_frame({mode:"beats", src:"music/track.mp3"})`. Read `bpm`, `downbeats` (bar starts) and `sections` (louder/quieter parts). If `confidence` < 0.5, the tempo may be the `altBpm` reading; listen before trusting it.
2. Pick the music window. To start at the chorus, take the first bar of a high-`energy` section and set `audio.bgm.from` to it. Then set `audio.bgm.ducking:false` (there is no dialogue), and keep `fadeOut` at about 1–2 s.
3. Choose shots: `ob_frame({mode:"scenes", src, out})` on each source. Lay clips in order, with trims slightly longer than one cut length (bar = `4 × 60 / bpm` s).
4. `ob_render({timelinePath, ops:[{op:"beats", every:4}]})` snaps every cut and the ending to the bar grid. Use `every:2` for faster sections, or `clips:[a,b]` with a different `every` per section in one batch.
5. Accent the drops: on the hit, use a short `ramp` slow-down or a fast transition (`zoomin`, `smoothleft`, `slideup`) of ≤ 0.2 s; overlapping transitions shorten the clip before them, so run `beats` again after adding them. Add `sfx` `impact`/`whoosh` from `ob_synth` at the cut times.
6. Run `preview`. If a cut still feels late, `slip` that clip instead of moving the cut.

Keep cuts on bars for emotional pieces and on beats for energetic ones. Cutting on every beat for more than 4 bars tires the eye. To place effects or titles on single drum hits rather than the beat grid, add `out:"music/hits.json"` to step 1 (see recipe 13).

## 3. Multi-camera interview (多机位访谈)

1. `ob_frame({mode:"sync", src:"camA.mp4", compareSrc:"camB.mp4"})` (or a folder with more cameras and a separate recorder). The reply is `offset` seconds per file.
2. To show camera B at A-time T, trim B from `T - offset`. Use the best audio for every clip. Set `audio:{mode:"dub", dubSrc:"recorder.wav"}` and trim the recorder on the same clock, or keep camera A's audio and `mute` B.
3. Cut on sentence boundaries from `ob_inspect` `segments`: wide shot for the question, close-up for the answer, and a cutaway on a long answer.
4. Match colour with a per-clip `look` (`adjust` `temperature`/`exposure`) before the global grade.
5. Add `lower_third` titles for each speaker on first appearance, then add subtitles.

## 4. Landscape to vertical cut-down (横转竖)

1. Copy the 16:9 timeline and set `output.aspect:"9:16"` and `output.fit:"blur"`. Use `cover` on a clip when its subject must fill the frame.
2. With clip `fit:"cover"`, use `focus:{x:0.3,y:0.5}` for a subject left of centre, timed focus points for movement or `focus:"auto"` for a single talking head. Motion happens after cropping. Check the edges in a preview.
3. Shorten to 15/30/60 s. Use `ob_compile({timelinePath})` and the `script` to keep the strongest sentences. Cut the rest with `cut` ops.
4. Burn in subtitles (`burn_in`). Keep titles in the top third; the bottom 20% is for captions and platform UI.

## 5. Product promo with titles (产品宣传片)

1. Stills to motion: `ob_synth({mode:"25d", image, motion:"zoom_in", duration:3})` per product shot. Use `html` for spec cards or a logo sting.
2. Music: a track the user has the rights to; ask for one if there is none. Then `beats` with `every:4` so shots change on bars.
3. Titles in `texts`: hook `title` 0.3–2.5 s, feature lines as `subtitle` with `slide_up`, price or CTA as `huazi` near the end, and a brand `tag` the whole time.
4. Transitions: one family only (e.g. `slideleft` or `smoothleft`, 0.2–0.3 s). Use `look.grade:"vivid"` or a LUT for brand colour.
5. Make 16:9, 9:16 and 1:1 versions by changing `output.aspect` and the output path. Texts are placed relative to the frame.

## 6. Voiceover and dubbing (配音)

1. Write the script one sentence per line. Run `ob_synth({mode:"tts", text, voice, out:"vo/vo.wav"})`. Kokoro voices (`zf_xiaobei`, `zm_yunxi`, …) work offline once set up, edge-tts voices (`zh-CN-YunxiNeural`…) need the network, and macOS `say` is the fallback. `ob_env` lists what is installed.
2. For multi-line text the reply includes `segments`, one `[start, end]` per line. Use these for subtitle timing. For illustrated narration use `ob-nano://skills/ob-nano-visual-director` to group lines by idea. Cut on the reveal or action even inside a sentence.
3. Lay picture clips over the full narration, accounting for transition overlaps. Put the VO on the first clip: `audio:{mode:"dub", dubSrc:"vo/vo.wav", lCutSec:<length of the clips after it>}`, its whole text as `dialogue`, and `dialogue:""` or `audio:{mode:"mute"}` on the clips it runs over. A dub is cut off where its clip ends unless `lCutSec` carries it on; `dryRun:true` names what would be lost and suggests the value. Set `bgm` with ducking on.
4. To replace the voice in a clip (dubbing), synthesise one line per sentence. Then set each clip's `audio` to `dub` with its line file and `jCutSec` 0.1–0.2 if the line should lead the picture.
5. With a storyboard, `ob_synth({mode:"tts", shotsPath, castPath, out:"dubs"})` writes one file per shot and `{op:"from_shots", shotsPath, dubs:"dubs"}` puts every voice on its shot.

### Translated subtitles (字幕翻译、本地化)

1. Run `ob_inspect({path, transcribe:"true"})` on every source first, also when it was transcribed long ago: this measures when each word is said, which the translated line needs.
2. Translate sentence by sentence: the same number of sentences in the same order, each closed with its own `.`, `?` or `!`. Split or join sentences only when the language demands it. Write the translation into the clip's `dialogue`; OB-Nano sets the times and line breaks. Never work out timestamps yourself.
3. One clip with a long take is fine. A line stays on the first piece of a take that was cut, and runs on over the next pieces.
4. With a finished `.srt`, translate the text only, load it with `subtitles.srtPath` and set `subtitles.sync:true`. Do the same when the voice was replaced or the cut has changed since.
5. New voice in the other language: put the translated text in `dialogue` and the voice in the clip's `dub`, or mute the clips and use `audio.voiceover`. Subtitles then follow the new voice.
6. `dryRun:true` reports subtitles that miss the speech. Check the first, a middle and the last line in the preview.

## 7. Raw-footage triage (素材整理)

1. `ob_frame({mode:"scenes", src, out:"qc/<name>.png"})` for each source: one contact sheet per file instead of watching it.
2. `ob_frame({mode:"similar", src:"ref.png" | clip, times:[t], compareSrc:"footage/"})` finds alternate takes of a shot.
3. `ob_inspect` the candidates in one batch (up to 24). Trust `hard_fail`; for `auto_trim` use `suggestedFix.keep` as the clip's `trim`.
4. Write a selects `timeline.json` (one clip per keeper, `note` with why). It becomes the starting point for any recipe above.

## 8. AI short drama

Follow `ob-nano-short-drama` (shot list → waves → QC → render). For the music pass, use recipe 2 with `every:4` and `clips` limited to the montage stretch. Use recipe 6 for narrator lines.

## 9. Remake a reference video (复刻视频)

Follow `ob-nano-remake`: break the reference down, keep its structure or adapt its idea, then check the cut against it.

## 10. Transparent motion overlays & Jianying handoff (透明动效图层 + 剪映精修)

1. Generate a zero-dependency animated transparent overlay with `ob_synth`: pass `mode:"html"`, `transparent:true`, write the page by the rules below, and save to `.mov` (ProRes 4444) or `.webm` (VP9 alpha).
2. External Remotion transparent renders (ProRes 4444 `.mov` / VP9 `yuva420p` `.webm`) work the exact same way.
3. Attach the transparent video to any clip's `overlays` array in `timeline.json`, and set `output.exportNle:"jianying"` (`nleCopyMedia:true` for portable macOS sandbox drafts). `ob_render` composites it in the MP4 and places it on an editable PiP overlay track in the Jianying draft package.

### Rules for every animated page (网页动画通用规则)

The renderer jumps to each frame's time and takes a screenshot, so the picture must depend on that time alone. These rules cover title cards, overlays, charts and 3D previs.

**Drive the motion in one of three ways:**

| Way | How | Starts by itself |
|---|---|---|
| Seek hook | `window.__obSeek = (t, frame, total, fps) => {...}`, `t` in seconds | yes |
| GSAP (HyperFrames style) | `const tl = gsap.timeline({ paused: true })`, add the tweens, then `window.__timelines = { main: tl }` | yes |
| CSS | `@keyframes`; `infinite` is fine | no, pass `animate:true` |

If a page has both, `__obSeek` wins and must move the timelines itself. In a `__timelines` page, elements with `class="clip"`, `data-start` and `data-duration` (seconds) show only during that time. Fade a child of the clip, not the clip's own `visibility`.

**Before rendering, check that the page has:**

- [ ] No `Date.now()`, `performance.now()`, `setTimeout` / `setInterval` or `requestAnimationFrame` loops, and nothing carried over from the previous frame.
- [ ] No bare `Math.random()`: use a seeded generator, or fixed values, so a re-render looks the same.
- [ ] No network: libraries, fonts, images and data sit next to the page, passed as `htmlPath`. Load GSAP from a local copy (`gsap.min.js` from the `dist/` folder of the `gsap` npm package; OB-Nano does not bundle it).
- [ ] Brand fonts loaded by `@font-face` from a local file. A font known only by name can change from one computer to another.
- [ ] Motion that ends inside `duration`; the call's `duration` sets the length, not the page's `data-duration`.
- [ ] No footage or sound in the page: `<video>` and `<audio>` do not play. Put them in `timeline.json` and lay the page over them.

**After rendering,** read `warnings`. "整段画面没有变化" means every frame is identical: the motion never ran, so fix the page before using the clip. Then look at the start, middle and end with `ob_frame({mode:"times"})`.

## 11. 3D clay previs & Animatic-First (白模预演与带声粗剪先行)

Block a shot in code, agree on it, then let a video model add the realism ("code skeleton → video renderer"). Worth it when position, timing or camera path decide the shot: fights, chases, orbits, long moves, several people crossing. Skip it for close-ups, dialogue and still shots; a first frame and a prompt are enough.

A video model copies the puppet's motion as faithfully as its position: stiff legs in the clay become stiff legs in the film. Let the previs decide *where and when*, and the prompt decide *how the body moves*. Keep one or two main actions per shot; chase + vault + grab + turn in 5 s is two or three shots.

1. **Fast path — zero-dependency built-in `recipe:previs` (preferred)**: no `three.js` copy or GPU WebGL needed. Pass `actors` (limbless 1.7 m capsules in metres), `props` (reference boxes), and `camera` (`static` / `follow` / `orbit` / `track`). Check stills first with `labels:true` and `times`, then turn `labels:false` for the clean video reference:

```json
{
  "mode": "html",
  "htmlPath": "recipe:previs",
  "duration": 5,
  "aspect": "9:16",
  "resolution": "720p",
  "params": {
    "actors": [
      { "name": "林晚", "color": "#d9534f", "path": [[0, 0], [0, -14]] },
      { "name": "顾沉", "color": "#3b82f6", "path": [[-1.5, 2], [-0.4, -12]] }
    ],
    "props": [{ "x": 3, "z": -4, "w": 1, "h": 3, "d": 1 }, { "x": -3, "z": -8, "w": 1, "h": 3, "d": 1 }],
    "camera": { "mode": "follow", "lookAt": "林晚", "offset": [1.6, 1.6, 5.2], "fov": 45 },
    "labels": true
  },
  "times": [0, 1.5, 3, 4.5],
  "out": "previs/s03-sheet.png"
}
```

   Once blocking is approved, re-run with `"labels": false`, remove `times`, and set `"out": "previs/s03.mp4"`.

2. **Custom Three.js page (when you need custom geometry or articulated limbs)**: one page per shot, e.g. `previs/s03.html`, with `three.module.js` and `three.core.js` copied from `three/build/` into `previs/lib/` (OB-Nano does not bundle it). Pass the page as `htmlPath`: scripts load only from the page's own folder and its subfolders.

```html
<!doctype html><meta charset="utf-8"><style>body{margin:0;overflow:hidden}canvas{display:block}</style>
<script type="importmap">{"imports":{"three":"./lib/three.module.js"}}</script>
<body><script type="module">
import * as THREE from 'three';
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight, false);
document.body.append(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xcfd4da);
scene.add(new THREE.HemisphereLight(0xffffff, 0x889099, 3));
const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.1, 200);
const clay = color => new THREE.MeshStandardMaterial({ color, roughness: 1 });
const ground = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), clay(0xb8bec6));
ground.rotation.x = -Math.PI / 2;
const lead = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 1.1), clay(0xd9534f)); // 1.7 m tall
scene.add(ground, lead);
for (let i = 0; i < 12; i++) {     // boxes along the path make speed readable
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 3, 1), clay(0xe2e5e9));
  box.position.set(i % 2 ? 3 : -3, 1.5, -2 * i);
  scene.add(box);
}
window.__obSeek = t => {            // everything is a function of t (seconds)
  lead.position.set(0, 0.85, -4 * t);
  camera.position.set(1.5, 1.6, 5 - 4 * t);
  camera.lookAt(lead.position);
  renderer.render(scene, camera);
};
</script></body>
```

3. **Keep custom pages seekable & limbless by default.** Compute every position from `t`, work in metres, give each character one flat colour, use boxes for sets, and add no text or texture. Only add arms and legs for a kick, a grab or a vault — drive the stride by ground covered (`Math.sin(Math.PI * dist(t) / STEP)`), never by raw `sin(t * freq)`, and give landings a 0.1–0.2 s weight-compression hold.
4. **Animatic-First gate (cheap human approval before video spend).** For a multi-shot sequence, put each shot's previs (or `ob_synth(mode="25d")` / `animatic` placeholder) in `previs/<id>.mp4`, generate lines with `ob_synth({mode:"tts", shotsPath, castPath, out:"dubs"})`, then assemble a voiced rough cut at zero video-API cost:
   `ob_render({timelinePath:"timeline.json", ops:[{op:"from_shots", shotsPath:"shots.json", takes:["fixed","takes","previs"], dubs:"dubs", partial:true}], preview:true})`.
   Let the user approve pacing, dialogue timing and screen direction on this cheap rough cut; as real takes land in `takes/`, re-running `from_shots` with `replace:true` automatically promotes each shot from `previs/` to `takes/` while keeping lines and dubs intact.
5. **Declare `previs` in `shots.json` and let `ob_compile` wire the handoff.** Set `previs: "previs/s03.mp4"` (or `{ src:"recipe:previs", params:{...}, out:"previs/s03.mp4", roles:{"林晚":"红色胶囊"} }`) and optional `previsRoles` on the shot. `ob_compile` checks the file, emits `previsRef` (and `previsSynth` for HTML/recipe sources), writes the colour-to-character map and anti-clay-leak instruction directly into `videoPrompt`, and warns on `PREVIS_LAST_FRAME` or `PREVIS_MODEL`.
6. **If the clay look or puppet gait leaks through**, strengthen the first frame, lower the model's motion-reference strength if available, or drop back to limbless capsules (`recipe:previs`). If the target model takes no video reference (`PREVIS_MODEL`), export key stills from the previs (`ob_synth(..., times:[0, d])` or `ob_frame(mode:"times")`) to compose first/last frames instead.
7. `ob_inspect` the takes, then `ob_frame({mode:"pair", src:previs, compareSrc:take, times:[t, t]})` at the riskiest beats to verify blocking held. Watch the take at full speed for sliding feet and weightless landings.

## 12. Picture-synced sound effects (按画面配音效)

Spot sound effects to exact picture moments — cuts, title entries, and on-screen impacts or moves — without blind auto-detection.

**When to use / skip:**
- Worth it on fights, chases, promos, motion titles, beat-synced montages, and silent takes.
- Keep sparse or skip on talking heads and dialogue scenes (effects easily bury speech). If a video model already generated synced foley, only fill missing hits — doubling an existing hit creates a double-tap echo.
- Lock the rough cut first. Clip edits (`cut`, `remove`, `insert`, `move`, `copy`, `set`, `set_all`, `retime`, `beats`) move `sfx` and `texts` along with their clip and warn when a deleted or trimmed clip drops them, but spotting near picture lock still saves rework.

**1. Build a spotting list before making any audio**
- **Cuts and title entries**: already exact in `timeline.json`. Read `clips[].start` from `ob_render({timelinePath, ops:[]})` and `texts[].start` directly; no visual scan needed.
- **In-shot actions (hits, landings, slams, swipes)**: do a coarse-then-fine frame pull with `ob_frame` and read the contact frame visually:
  1. Coarse pass: `ob_frame({mode:"contact", src, out:"qc/sfx-coarse.png"})` (or `mode:"times"` every 0.5 s over the action window) to find the rough second `t` in source time.
  2. Fine pass: `ob_frame({mode:"times", src, times:[t-0.24, t-0.16, t-0.08, t, t+0.08, t+0.16, t+0.24], out:"qc/sfx-fine.png"})` (about 2–3 frames apart at 24–30 fps) and pick the exact contact frame `s` (source seconds).
  3. Convert `s` to output seconds: for constant speed, `at = clip.start + (s - trimStart) / speed`. For a speed-ramped clip, run `ob_frame({mode:"times"})` on a preview render directly in output seconds.
- **Less is more**: write down a short cue table (`at`, event, file, `volume`) and accent only key beats. Do not put a whoosh on every cut.

**2. Choose the sound source**
- Built-in `ob_synth({mode:"sfx", sfxKind, duration, out:"sfx/<name>.wav"})` provides 5 procedural sounds: `impact`, `whoosh`, `chime`, `heartbeat`, `rain`. Good for cuts, title pops, tension pulses and placeholders.
- For realistic foley (footsteps, glass, blades, doors, cloth, engines), use the user's own sound files in `sfx/` rather than synthetic tones.

**3. Align to the loudest transient, not the start of the file**
- `impact` and `chime` peak at `t = 0`: place `at` right on the contact frame or title entry.
- `whoosh` swells in and peaks around 40%–50% of its `duration`: lead the cut or swipe by `~0.45 × duration` (e.g. for a 0.5 s `whoosh` on a cut at `3.00 s`, set `at: 2.78`).
- External SFX files with a lead-in swell: offset `at` earlier by the file's rise time so the peak lands on the visual hit.
- Keep accent `volume` around `0.5–0.8` (lower under speech) and `heartbeat`/`rain` beds around `0.25–0.45`.

**4. Write, verify and preview**
- Apply the list with `ob_render({timelinePath, ops:[{op:"settings", sfx:[...]}], expect:rev})`. Top-level `sfx` also exports to Jianying / FCPXML NLE tracks (`output.exportNle`) if the user wants frame-level tweaking there.
- Run `dryRun:true`, then render a `preview:true` pass and check at full speed for late hits, masked dialogue, or doubled original sound.

## 13. Light up on the drums (按鼓点逐块点亮)

One locked picture goes from dark to lit, block by block, each block on a drum hit: a skyline, a shop front, product parts, an old photo gaining colour. The camera never moves; the music does the cutting.

1. **Hits first.** `ob_frame({mode:"beats", src:"music/track.mp3", out:"music/hits.json"})`. The file holds all `beats`, `downbeats`, `sections` and `hits: [{t, strength, low}]`: `strength` 0–1 (loudest = 1), `low:true` for kicks and bass drops. `hits` are attacks really heard, on the beat or not, so they stay usable when `confidence` is low. Plucked notes count as hits too: listen before trusting quiet ones.
2. **Three plates, one camera.** Approve the fully lit plate first, at the film's aspect and size. Then *edit that same picture* (never generate afresh) into half lit (street lamps and a few windows) and dark (all lights off, blue dusk, every edge still readable):

   > 保持同一张照片的机位、构图、建筑轮廓和每扇窗的位置完全不变，只关闭所有灯光，变成入夜前的蓝调暗景。不移动、不增删任何物体。

   Compare dark and half against full with `ob_frame({mode:"pair", src:"plates/full.png", compareSrc:"plates/dark.png", crop:[x,y,w,h], out})` on two far-apart corners. If rooflines or windows shifted, redo the edit: a shift shows as a double edge when the light comes on.
3. **Moving base.** Generate the video from the dark plate as first frame with a fixed camera (`固定镜头`): only water, steam, traffic and clouds move, and no light turns on. Check the last frame against the dark plate with `pair`. Drift of more than a few pixels means another take, or a still base.
4. **Cue table.** Take 6–20 hits, not all of them. Small blocks go on light hits, landmarks on the strongest `low` hits of the track, and the whole picture on the biggest drop or a `downbeats` entry where a louder section starts. Leave at least 0.15 s between cues and a dark second before the finale. Film seconds are `at = t - bgm.from`.
5. **Light layer.** Save this page as `fx/lights.html` next to copies of `half.png` and `full.png`. Region points are fractions of the picture, clockwise. Draw them on buildings; give a reflection its own region on the same cue, and keep moving water and traffic outside, because a lit region shows the still plate.

```html
<!doctype html><meta charset="utf-8">
<style>html,body{margin:0;overflow:hidden;background:transparent}svg{display:block}</style>
<svg id="stage"></svg>
<script>
const { regions, cues, feather = 6, rise = 0.08 } = window.__obParams;
const W = innerWidth, H = innerHeight, stage = document.getElementById('stage');
stage.setAttribute('width', W); stage.setAttribute('height', H);
stage.innerHTML = `<filter id="soft"><feGaussianBlur stdDeviation="${feather}"/></filter>` +
  Object.entries(regions).map(([, points], i) => `<mask id="m${i}" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}">
    <polygon fill="#fff" filter="url(#soft)" points="${points.map(([x, y]) => x * W + ',' + y * H).join(' ')}"/></mask>`).join('') +
  cues.map(c => `<g mask="url(#m${Object.keys(regions).indexOf(c.region)})"><image href="${c.plate || 'full'}.png"
    width="${W}" height="${H}" preserveAspectRatio="none" opacity="0"/></g>`).join('');
const lights = [...stage.querySelectorAll('image')];
window.__obSeek = t => cues.forEach((c, i) => {
  const age = t - c.at;
  lights[i].setAttribute('opacity', Math.max(0, Math.min(1, (age + 1e-6) / rise)));
  lights[i].style.filter = age > 0 && age < 1 ? `brightness(${1 + 0.6 * (c.strength ?? 0.5) * Math.exp(-8 * age)})` : 'none';
});
</script>
```

   Cues are drawn in order, so list a region's `half` cue before its `full` one. Check stills first with `times` and a `.png` `out`, then render the layer at the film's `fps`, `aspect` and `resolution`:

```json
{
  "mode": "html", "htmlPath": "fx/lights.html", "transparent": true, "animate": true,
  "duration": 12, "fps": 30, "aspect": "9:16", "resolution": "1080p",
  "params": {
    "regions": { "tower": [[0.40,0.20],[0.55,0.20],[0.55,0.70],[0.40,0.70]], "all": [[0,0],[1,0],[1,1],[0,1]] },
    "cues": [
      { "at": 1.20, "region": "tower", "plate": "half", "strength": 0.4 },
      { "at": 2.07, "region": "tower", "strength": 0.9 },
      { "at": 8.00, "region": "all", "strength": 1 }
    ]
  },
  "out": "fx/lights.mov"
}
```

   One page covers up to 30 s. For a longer film render one layer per part and subtract the part's start from `at`; repeat the blocks already lit with `at: -1`.
6. **Assemble.** Put the base clip in `clips`, the layer in the top-level `overlays` (`{"src":"fx/lights.mov","start":0,"widthRatio":1,"x":"0","y":"0"}`), and the music in `audio.bgm` with `ducking:false` and the same `from` as in step 4.
7. **Check.** In a `preview`, pull frames with `ob_frame({mode:"times"})` 0.05 s before and 0.1 s after three cues: dark, then lit, with no double edges. Then listen at full speed. If lights feel late, move every `at` one frame earlier rather than single cues.

For a few blocks the polygons are enough. For many irregular buildings, cut a mask per block in any segmentation tool the user has (SAM 2.1, Photoshop) and replace the `<polygon>` with `<image href="mask-tower.png">` at full width and height, white on black.
