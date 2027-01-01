---
name: ob-nano-product-cinematography
description: Photograph and film real objects with OB-Nano. Prepare transparent plates, stage a macro move or turntable, place sound cues and check focus and export quality. 实物微距、古钱币、文物和首饰拍摄。Not for character dramas, human talking heads, or slide decks.
---

# 实物摄影与微距运镜

适用于古钱币、徽章、首饰等有清晰正背面和轮廓的实物。先核对 `ob_env` 返回的 `userPreferences`（如有匹配题材的交付偏好，例如自动导剪映、安全区和配文，立即读取对应 `ob_wiki` 规则）。再找出需要看清的特征，例如币面的文字、穿孔内缘、锈色与缺口。把每个镜头的焦点放在其中一项。用实拍纹理保留磨损和色差，避免凭空补字或据此鉴定真伪。

**底片与文字分离（低 Token 流水线）**：`takes/` 镜头底片保持干净无字，先用 `540p` 试镜确认抠图、构图与翻面无误，再一次性出 `1080p` 底片；题字与字幕统一写在 `timeline.json` 的 `texts`（支持 `vertical:true` 与自动预览缩放）和 `subtitles`（支持 `y` 安全区与 `srtPath`）中，全片旁白用 `audio.voiceover`，多配乐层用 `audio.bgmTracks`，避免为纯文字生成重型 ProRes 叠加视频。一次 `ob_render` 即可同时输出成片 MP4 和带原生可编辑文字/字幕轨的剪映草稿（`exportNle:"jianying"` + `nleInstall:true`），无需为了导剪映重算底片。

## 拍摄清单

- 擦净手机镜头，固定手机，使用原生焦段和定时快门。移动相机到能锁住焦点的位置，点按铭文锁定曝光和焦点。关闭人像虚化、美颜、数码变焦。发送原始文件，在桌面按 100% 查验细节。
- 正反面各拍一张，镜头平行于币面，主体占短边约 75%–85%，四周保留余量。围绕竖轴翻面，保持顶部方向、比例和中心一致。另拍左右约 30°、60° 和正侧面供核对厚度。侧面贴图需要沿周向展开的长条。单张斜拍可独立做特写。
- 字口、穿孔和锈层各补拍近照。目标成片宽 1080 像素，若字口要铺满宽度，就尽量让字口本身在原图中宽达 1080 像素。整张照片的像素数无法代表局部细节。
- 选与实物反差大的纯色无纹背景，穿孔内也露出背景。避开支架、手指和硬阴影。左前上方约 45° 用柔光，另一侧用白卡补光。另拍一组与币面成 15°–25° 的掠射光，换方向观察浮雕。固定白平衡，亮部保留纹理。
- 合焦或曝光合成用同机位同尺寸的 2–5 张，依次对焦前缘、铭文、后缘，或锁焦做曝光包围。机位移动、翻面、角度改变、对焦呼吸引起明显缩放时分开用。先把 EXIF 方向烘进像素。

## 抠图和检查像素

以下 JSON 直接传给工具，也可以存为 args.json 后执行 `ob-nano call 工具名 args.json`。媒体工具可传已有绝对目录 projectDir 作为相对路径基准。时间线文件内的相对路径仍以该文件所在目录为准。原片、遮罩、参考图、输出用不同文件名。

`ob_frame` 不传 out 只读结果。先看 box（原图像素 x,y,w,h）、coverage 和 scale（目标宽度除以主体像素宽度）。高倍率优先补拍。单张图省略 merge。

```json
{"mode":"photo","src":"front.png","photo":{"key":"auto","merge":["front-near.png"],"blend":"focus","trim":true,"targetWidth":1080},"out":"front-cut.png"}
```

key 取四角背景中值，或指定 #RRGGBB，tolerance 默认 30、feather 默认 12；带角落水印或单侧软阴影的常见实拍图加 `isolateSubject:true`，自动避开角落水印采样、抑制平滑投影并仅保留中心最大连通主体（保留内部穿孔与拱裆）。省略 key 保留原透明度。复杂背景可传同尺寸灰度 `mask`，或直接传矢量轮廓 `polygon:[[x,y],...]`、镂空 `holes`（椭圆 `[x0,y0,x1,y1]` / `{cx,cy,rx,ry}` 或多边形）与 `maskFeather`（0–12 像素），可与 key 叠加。斜拍长条形实物（如刀币、器物）可传 `upright:true` 自动沿主轴摆正竖直，传 `depthOut:"depth.png"` 一并生成浮雕深度图，背面图传 `alignBack:"front.png"`（或 `{ref:"front.png",mirror:true}`）自动按镜像轮廓配准到与正面严格等大的画布，输出保持背面实拍的左右方向，可直接用作 `product.back`。需要把斜拍侧面展平做环绕贴图时，传 `quad:[[tl],[tr],[br],[bl]]`、`quadSize:[w,h]`、`tileMirror`（1–8 无缝镜像拼接）与 `rotate90:true`。检查镂空、边缘和近背景色的包浆。gains 为 RGB 三通道乘数（各 0.25–4）。merge 最多另加四张，只校正约 ±24 像素的整像素平移，检查 offsets。blend 可选 focus、exposure 或 mean。正反面各自裁切后尺寸不一致时，改用 `alignBack` 或对齐好的等大透明画布并关闭 trim。

## 运镜与光线

先用 `ob_synth` 的 product 模式传 `times:[0.5, 1.5, 3.0]` 输出 `.png`/`.jpg` 静帧试拍图（无需 Chrome，秒出单帧或带时间标的多帧拼图）确认光向、反光和构图，再出 `540p` 试镜或 `1080p` 定稿 `.mp4`。例子以特写开场，掠过右侧字口，退到全貌后停稳。

```json
{"mode":"product","image":"front-cut.png","out":"reveal.mp4","aspect":"9:16","resolution":"1080p","duration":4,"fps":24,"product":{"light":"raking","keys":[{"at":0,"x":0.72,"y":0.41,"zoom":1.85,"yaw":-20},{"at":1.6,"y":0.57,"yaw":-9,"ease":"linear"},{"at":3.6,"x":0.5,"y":0.5,"zoom":1,"yaw":0,"ease":"out"}]}}
```

```json
{"mode":"product","image":"front-cut.png","out":"flip.mp4","duration":3,"product":{"preset":"turntable","back":"back-cut.png","thickness":0.04,"light":"sweep","beam":0.12,"reflection":0.14,"particles":12}}
```

- preset 选 reveal、orbit、dolly、macro、crane、rack_focus、parallax、turntable。自定义 keys 与 preset 二选一。2–64 帧，at 为秒，从 0 严格递增，末帧后保持姿态。到达该帧的 ease 可选 smooth、linear、in、out，其他省略属性继承前帧。
- x/y 是画面中心对准的正面归一化位置，默认 0.5。zoom 为 0.1–8，distance 为 1.5–16，yaw/roll 为 ±720°，pitch 为 ±75°。focus 选横向焦点 0–1，aperture 设离焦强度 0–1，默认 0。斜拍时才有明显纵深。sweep 为扫光位置偏移 ±2，light 在关键帧内为增亮量 0–2。
- product.light 选 soft、raking、sweep、rim。color 为 #RRGGBB。background 可传独立背景图（随相机产生视差），或直接用内置暗调预设 `museum_dark` / `obsidian` / `warm_slate`。beam、reflection、vignette（四角暗角）、topScrim（顶部标题区柔羽化暗底，特写镜头推荐 0.4–0.7）、bottomScrim（底部字幕区暗底渐变，竖屏推荐 0.4–0.7）均取 0–1，particles 取 0–500。写实镜头慎用光效，避免掩盖实物颜色。
- 翻面必须给等大背面 back，轮廓与孔位应与正面镜像对齐，画面保持从背后实拍的左右方向（不要预先翻转）。thickness 为照片长边比例（0–0.5）。可提供 edge 展开贴图，否则侧壁沿正面边缘估算。可给正面同尺寸 depth 灰度高度图（白凸起），relief 为高度比例 0–0.2。这些是照片投影与近似几何，无法还原遮挡区域或测定实际厚度。缺素材就缩小旋转角度。普通照片需先抠出主体，否则整个矩形会转动。
- 返回值包含 `subjectBox`（`{x,y,w,h,top,bottom,left,right}` 归一化包络），排字时直接据此避开主体（例如 `top:0.17` 时把标题落在 `y:0.08–0.14` 留白区；满屏特写 `top:0` 时给字卡加 `bg:"rgba(8,12,11,0.72)"`），避免反复重渲试错。
- 分镜中可设 image 和 product，无人物的自动分档会给本地合成参数。按需传 audio。时长 0.5–30 秒，12–60 fps。控制峰值放大，给观众留出读字的静止时间。

## 声音与交付

`ob_synth` 用 sfx 按时间点做音效，配乐用用户自己的音乐文件（`audio.bgm`）。按镜头时间放置声音，轻响对准字口入焦，低音对准翻面。用 ob_render 的音频层混入成片，避免在片内和总轨重复添加。

```json
{"mode":"sfx","duration":7,"out":"sfx.wav","sound":{"room":0.25,"delay":0.13,"events":[{"kind":"metal","at":1.6,"pan":0.2,"gain":0.5},{"kind":"whoosh","at":5.2},{"kind":"wood","at":6.6}]}}
```

事件 kind 可用 metal、jade、stone、wood、pluck、guqin（古琴泛音拨弦）、bow（持续低音弓弦铺底，decay 最长 12 秒）、drum、whoosh。at 在音轨内（最长 180 秒），pan 为 -1 到 1，gain 为 0–2，frequency 为 35–3200 Hz，decay 为 0.04–4 秒（bow/guqin 最长 12 秒）。room 为 0–1，delay 为 0.01–1 秒。中文旁白配音可在 `ob_synth(mode="tts")` 传 `speed`（`0.5–2`，如 `1.12` 适配紧凑短视频节奏）、`srtOut` 输出精准字幕并开启 `verifyTranscript:true` 检查多音字。

`ob_inspect` 检查局部。忽略刻意移焦的时间段。reference 只用同构图的清晰照片或视频首帧。

```json
{"path":"reveal.mp4","hasPerson":false,"sharpness":{"roi":[0.36,0.3,0.42,0.4],"threshold":12,"ignore":[[0,0.6]]}}
```

roi 是归一化 x,y,w,h。优先对照同机位清晰样本，分数 0–100 只表示分析尺度下的边缘集中度。每秒约采两次，最多 64 次。按报警区间检查失焦、运动拖影、压缩块和锐化光晕。平坦区 unmeasured 需另选区域。纹理方向、规则图案或换景也能触发提示。sharpness:false 关闭自动筛查。轻度修复可用 `ob_fix` 的 `"detailFilter":{"denoise":0.1,"sharpen":0.25}`，再用 ob_frame pair 对比。失焦丢失的笔画需要重拍。

`ob_render` 先 dryRun，检查放大倍率和未生效字段。片段裁切用 trim 数组。去掉 dryRun 后输出，复核 encoding、sharpness 和 qcWarnings。

```json
{"dryRun":true,"timeline":{"output":{"path":"final.mp4","aspect":"9:16","quality":"detail","sharpness":true,"verifySheet":"review/final_qc.jpg","exportNle":"jianying","nleCopyMedia":true,"nleInstall":true,"nleDraftName":"片名","nleCover":"cover.jpg"},"clips":[{"id":"S01","src":"reveal.mp4","trim":[0,4],"dialogue":"","audio":{"mode":"mute"}},{"id":"S02","src":"flip.mp4","dialogue":"","audio":{"mode":"mute"},"transitionIn":{"type":"dissolve","duration":0.35}}],"texts":[{"text":"主标题","start":0.3,"end":3.5,"style":"plain","x":0.5,"y":0.09,"size":64,"font":"STSong","color":"#F4E8CF","letterSpacing":8,"animation":"fade"}],"audio":{"loudnorm":-16,"bgm":{"src":"music.mp3","volume":0.3,"fadeIn":0.5,"fadeOut":1.5}},"sfx":[{"src":"sfx.wav","at":0,"volume":0.8}],"subtitles":{"mode":"none"}}}
```

用户想先在剪映里调时，把 `dryRun` 换成 `draftOnly:true`，不渲染成片、直接出草稿。

`verifySheet` 传具体图片路径时，即使零告警也会按镜头中点自动输出审片联系表，无需另行抽帧拼图。

## 靶标定稿、返工守门与动效沉淀

- **先定靶标再动工**：做高要求商业/文物片时，先用 `ob_synth({mode:"product", ..., times:[0.5, 1.5, 3.0], out:"lookdev.png"})` 或 HTML `times` 秒出 1–3 张关键静帧请用户拍板构图、光向与色调，再做动态运镜。
- **单变量迭代 + Best-So-Far 守门**：返修只改 1–2 个具体问题，先过 `ob_inspect` 拦截 `SUBTLE_FLICKER`（细微高频闪动）与 `FRAME_STUTTER`（运动掉帧），再用 `ob_frame({mode:"pair", src:"target.png", compareSrc:"v2.mp4", regions:{edit:[x,y,w,h], protect:[...]}, ...})` 同时对照成图与 `diff`（`similarity` / `lumaDelta` / `contrastRatio` / `rgbShift` / `changedRatio` / `changedBounds`，以及 `edit` 修改区与 `protect` 保护区指标）。只传 `regions.edit` 时自动把框外作为保护区，可一眼拦截「该改的没改到位」或「误伤不该动的主体/背景」。若新版本清晰度或靶标贴合度退化，回退保留最佳版本。
- **沉淀可复用配方**：反复调通的 HTML/WebGL 扫光、标注或揭幕动效，写成独立目录（`recipe.json` + `.html`，读取 `window.__obParams` 与 `window.__obMeta`）供 `ob_synth({mode:"html", htmlPath:"recipe.json", params:{...}, out})` 一键复用，并用 `ob_wiki(action="write", category="skills", ...)` 记录参数与适用限制（私有素材与配方留在用户本地目录，勿写入系统 Wiki）。
- **按需外接 Blender**：仅在需要真实三维几何、玻璃折射或物理动画时，由宿主通过外部 Blender（如 `blender-mcp` 或命令行）渲染干净底片，再回流 OB-Nano 做 `ob_inspect`、`ob_frame(mode="pair")` 靶标核对、音效与 `ob_render` 交付。
