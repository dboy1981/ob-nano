---
name: ob-nano-dance
description: Make a virtual character perform the dance in a reference video (舞蹈复刻, 动作迁移, 让角色跳这段舞, 照着跳, motion transfer). Covers checking the dance video, the character picture, motion clips, a short paid test, the full dance, the seam between takes and a side-by-side check. Use when the user has a dance or movement video and wants another character to do the same moves. Not for planning a new MV from a song (use ob-nano-music-video), or remaking a video's shots and story with new content (use ob-nano-remake).
---

# OB-Nano Dance Remake (舞蹈复刻)

Dance video + character picture → motion clips → one short test → all takes → one film on the original music → check against the original.

OB-Nano prepares the clips, measures, joins and renders. It does not generate the performance and does not extract a skeleton: the host needs a video model that takes **one character picture and one motion video**. A model that only takes text or first and last frames cannot copy a choreography. If no such model is available, say so and still deliver the move table, the motion clips and the character picture. You also need to be able to view images.

## 1. Check the dance video

Ask for a local file and leave it untouched. Work in one folder with `motion/`, `takes/`, `qc/` and `out/`.

1. `ob_frame({mode:"scenes", src:"ref.mp4", out:"qc/scenes.png"})`: find cuts, intros and platform end cards. Keep only the dance. A cut inside the dance always starts a new motion clip.
2. `ob_frame({mode:"strip", src:"ref.mp4", out:"qc/strip.png"})`, then `times` every 0.25 s where the movement is dense.
3. `ob_frame({mode:"beats", src:"ref.mp4"})` for `beats` and `downbeats`. Below `confidence` 0.5, cut by the movement instead.
4. Write the move table: start–end, arms, legs, facing. Mark turns, high kicks, crossed hands, floor work and anything that leaves the frame. Those fail most often. Times read from frames are estimates.

Best input: one dancer, whole body in frame, one continuous shot, few occlusions. Tell the user early when the video is a group dance, cropped at the knees or cut every second.

**Rights and people.** Copying the moves does not give rights to the choreography, the music or the dancer's likeness. Remind the user before publishing. The character is an adult or clearly not human, and dressed for the stage. Do not make a real person appear to dance from their photo without that person's consent.

## 2. Character picture

Show the picture to the user and get it approved before paying for video. It decides the look of every take.

- Whole body from hair to shoe soles, front view, arms slightly away from the body, fingers apart, nothing in the hands. Leave room above and beside the figure for raised arms and kicks.
- Proportions close to the dancer's. Very large heads or very short limbs distort.
- Same aspect as the final film. A plain backdrop makes seams and repairs much easier.
- Avoid what flies or flickers: bags, long chains, long loose braids, dense small patterns on cuffs and lower legs. Skirts need shorts underneath when there are kicks.

Use the same file for every take.

## 3. Motion clips

Read the model's allowed durations and input limits first. Cut the dance into clips of exactly an allowed length, with **about 1 s of overlap** between neighbours. A 19.1 s dance on a 10 s model becomes 0–10 and 9.1–19.1. Put the overlap on a clear, upright pose, not in a turn or a kick.

Dark footage or black clothes on a dark background hide the limbs: lift `gamma` to about 1.3–1.8 until arms and legs separate from the background. Render each clip with `ob_render`:

```json
{
  "output": { "path": "motion/b.mp4", "aspect": "9:16", "resolution": "720p", "fps": 30 },
  "clips": [{ "src": "ref.mp4", "trim": [9.1, 19.1], "dialogue": "" }],
  "look": { "adjust": { "gamma": 1.5, "contrast": 1.1 } },
  "audio": { "loudnorm": false },
  "subtitles": { "mode": "none" }
}
```

Keep the speed at 1. Write down where each clip starts in the dance (`a` = 0, `b` = 9.1): every later step uses it.

## 4. Short test, then the rest

1. Pick about 5 s with raised arms, a knee lift and a kick. Tell the user the model, the length, how many submissions, which files are uploaded, and the price or that it is unknown. **Submit only after they agree, and only as often as they agreed.**
2. Keep the job id. On a timeout query the same job. On failure report the message and stop. Do not resubmit and do not switch models without asking. A listed model can still be offline.
3. Check the test (section 6), show it beside the original, name the flaws, and ask before the full version.
4. Full dance: submit the first clip, check its length and picture, then the next. Save them as `takes/a.mp4`, `takes/b.mp4`.

## 5. Join the takes

**Find the seam.** The same moment of the dance exists in both takes. For dance time `T` it is `T` in `a` and `T - 9.1` in `b`. Give the start of `b` inside `a`:

```json
{ "mode": "join", "src": "takes/a.mp4", "compareSrc": "takes/b.mp4", "times": [9.1], "out": "qc/seam.jpg" }
```

`joins` lists up to three cuts, best first: `cut` is where `a` ends and `b` starts, `align` lines `b` up with `a`. They are ranked by the outline of the figure, not by the backdrop. The sheet has one row per cut: `a`, `b` lined up, both on top of each other. Look at it before choosing: an outline cannot tell a front from a back or a left hand from a right one. Prefer a fast movement such as crossing hands when scores are close. Use a hard cut: a dissolve shows four arms.

`reliable: false` comes without `align`, and `warnings` says why: busy backdrop, more than one person, figure cut off by the frame, or poses that do not match (check the start of `b` first). Then compare moments yourself with `ob_frame` `pair` and set `motion` zoom by eye. Only one dancer on a plain backdrop is supported.

**Line up size, position and colour.** Copy `align` into the clip of `b`. It starts lined up with `a` and eases back to its own framing in `ease` seconds.

```json
{
  "output": { "path": "out/dance.mp4", "aspect": "9:16", "resolution": "1080p", "fps": 24, "fit": "cover" },
  "clips": [
    { "id": "a", "src": "takes/a.mp4", "trim": [0, 9.5], "dialogue": "", "audio": { "mode": "mute" } },
    { "id": "b", "src": "takes/b.mp4", "trim": [0.4, 10], "dialogue": "", "audio": { "mode": "mute" },
      "align": { "zoom": 1.05, "x": -0.03, "y": -0.02, "brightness": 1.01, "cb": 0.5, "cr": -0.5, "ease": 2.5 } }
  ],
  "audio": { "bgm": { "src": "ref.mp4", "volume": 1, "ducking": false, "from": 0, "fadeOut": 0.3 }, "loudnorm": false },
  "subtitles": { "mode": "none" }
}
```

Every take is muted and the original music runs once underneath, so the seam cannot be heard. `from` is where the dance starts in the reference. Use the fps of the takes. `cover` avoids hairline bars when a take is not exactly 9:16. The trims must add up to the dance: 9.5 + 9.6 = 19.1. Run `dryRun:true`, then `preview:true`, then the final.

## 6. Check every take and the film

- `ob_frame` `pair` of original and take at each entry of the move table: same arm, same leg, same facing, same moment. Left and right are easily swapped.
- `ob_inspect({inputs:[{path:"takes/a.mp4", danceBeats:[...]}], lipSync:false, transcribe:"false"})` with beats in seconds of that take (first 30 s). `DANCE_OFF_BEAT` and `DANCE_JUMP` only point to places to look at, and a turn with the back to the camera can raise `IDENTITY_DRIFT`. Check the frames before calling a take bad, and do not take silence as proof that it is good.
- Look at full-size frames of hands crossing the face, kicks, the first and last half second, and **all four picture edges**.
- Around the seam, view 5 frames on each side.

| Seen | Do |
| --- | --- |
| Coloured strip along an edge | `cropBars` does not catch it. Cover it with a `solid` clip `redactions` rect in the backdrop colour, only if it never touches the figure |
| Second shoe, stray stripe or blob beside the figure | Cover it the same way while it is clear of the body. Otherwise move the seam or end the film before it |
| Limb smeared for 2–3 frames in a kick | Usually reads as motion blur. Tell the user the time |
| Face or outfit changes, wrong leg, missing move | Not repairable locally. Show it and ask before paying again |
| Figure jumps at the seam | Try the next cut in `joins` with its own `align`. A longer `ease` hides the way back |

Frames cannot prove smoothness. Ask the user to watch the seam and the ending at normal speed.

Deliver the film and a comparison (the original as a small corner `overlays` video, or `pair` sheets), what was repaired, the flaws that remain with their times, the real resolution of the takes if the export is larger, and the number of paid submissions.
