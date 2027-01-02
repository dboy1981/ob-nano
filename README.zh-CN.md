<h1 align="center">
  <img src="assets/logo.svg" width="64" height="64" alt=""><br>
  OpenBacklot Nano
</h1>

<p align="center"><strong>无控制台、无数据库、无状态机、零 npm 运行时依赖的跨 Agent 平台纯 MCP 短剧视频引擎 + 轻型本地 <code>grep + LLM wiki</code> 辅助记忆。</strong></p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="https://github.com/dboy1981/ob-nano/releases/latest">下载</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#8-个原子-mcp-工具">MCP 工具</a> ·
  <a href="#长视频制作与精简回执">长视频制作</a> ·
  <a href="#复刻参考视频">复刻视频</a> ·
  <a href="#手动通过-stdio-连接">接入 Agent</a>
</p>

![从一句话到成片。示意图：AI Agent 用 ob_inspect 检查六段素材，再用 ob_render 渲染预告片。](.github/readme/hero-zh.webp)

<p align="center">
  <a href="LICENSE"><img src=".github/readme/license.svg" alt="MIT License"></a>
  <a href="#快速开始"><img src=".github/readme/node.svg" alt="Node.js 22.13+"></a>
  <a href="#手动通过-stdio-连接"><img src=".github/readme/mcp.svg" alt="MCP · stdio"></a>
  <a href="https://glama.ai/mcp/servers/dboy1981/ob-nano"><img src="https://glama.ai/mcp/servers/dboy1981/ob-nano/badges/score.svg" alt="OpenBacklot Nano MCP server on Glama"></a>
</p>

OB-Nano 把对话记忆、任务规划、多子 Agent 并发与云端生图/生视频 API 彻底还给 Agent 平台（Claude Code、Codex、Cursor、Antigravity、OpenCode、Cindy Desktop、DeepSeek Harness 及任意标准 MCP 客户端），只专注做好两件事：
1. **确定性、电影级、极致省 Token 的本地音视频内核**（Node.js 22.13+ & FFmpeg）。
2. **跨平台共享的轻型本地 `grep + LLM wiki` 辅助记忆（`ob_wiki`）**：严格隔离**随包发布的只读系统 Wiki（`system-wiki/`）**与**用户自用/项目本地可写 Wiki（`~/.ob-nano/wiki` + `.ob-wiki/`）**；支持偏好、非敏感配置、制作记录与自沉淀 Skill，可见可改可忘、内置密钥拦截，并通过构建与 CI 闸门彻底杜绝用户数据或测试数据混入发版包。

## 8 个原子 MCP 工具

每个参数和返回字段都有说明，每个工具都带 MCP 行为标注和返回结构。名称、描述与参数约占 19 KB 上下文；用 `ob-nano host doctor` 可查看含返回结构的总体积。

| 工具 | 职责 |
|---|---|
| `ob_env` | 探测 FFmpeg/ffprobe、实测硬件编码器（自动回退 `libx264`）、`wikiDir`、用户已配置的 `userPreferences` 摘要，以及可选 Whisper / Chrome / TTS / 本机剪映草稿目录 |
| `ob_wiki` | 轻型本地 `grep + LLM wiki` 记忆（`index \| search \| read \| write \| forget \| lint \| productions`），支持拍摄记录自动落档与跨会话作品查询、正则/标签/工作区检索与密钥拦截 |
| `ob_compile` | 纯函数分镜静检、多模型提示词编译（Seedance/Kling/Veo/Vidu/Hailuo，按 `speaker` 写明说话人，Seedance 逐张标明参考图是谁，按 `wear` 逐镜切换角色服装，写了 `lastVisual` 的镜头同时给出首帧和尾帧提示词，写了 `previs`/`previsRoles` 的镜头自动校验并输出 `previsRef`/`previsSynth`、防灰模泄漏约束与模型兼容提醒，缺外貌、参考图或文件不存在时提醒）、降本分层与 DAG 并发波次排期；传 `timelinePath` 则改为剪辑复查（评分、切进发音、长停顿、语气词、口吃、重说的句子、闪帧、重复 take），返回按成片时间排列的台词 `script`，以及可直接交给 `ob_render` 的 `suggestedOps` |
| `ob_inspect` | 批量 L1 机器质检（`-xerror` 解码/黑场/频闪/细微抖动 `SUBTLE_FLICKER`/运动掉帧 `FRAME_STUTTER`/整条没动/头尾坏段/中途定格/断声/爆音/响度/镜内变脸与定妆照或尾帧漂移、口型音画同步 `LIP_STATIC`、`AV_OFFSET`、`GHOST_LIP`，支持可选本机比脸桥接）→ `ok \| review \| auto_trim \| hard_fail` + 定妆照并排多镜联系表 JPEG；传 `inputs:[{shotsPath, castPath}]` 自动找素材、绑定 `wear` 定妆照并核对台词与口型，新版本又犯同样问题时提醒换做法；一个文件损坏不影响其余，没改过的文件不重复解码；可选本地 whisper.cpp 转写（缓存于 `.ob-cache/`） |
| `ob_frame` | 精准抽尾帧 PNG、定时/微距裁切帧、24kHz 角色音色样本、2×2/3×3 宫格无损切分、A/B 与靶标对照图（自动返回结构相似度、亮度/反差、RGB 色偏、变化区域占比与 `changedBounds` 包围盒；支持传 `regions:{edit?,protect?}` 分别校验目标改区与保护区防跑偏；可用 `crop` 放大同一区域，改动没生效或误改他处时会提醒）、切点微切片与整集角色比脸总检图 `cast_sheet`；素材分析：镜头切换检测、按画面在文件夹里找相似镜头、多机位/外录音频按声音自动对齐；音乐分析：BPM、节拍、小节起点与段落，`out` 给 `.json` 时另存每个鼓点的时间与强弱 |
| `ob_fix` | 零费用本地 FFmpeg 微创救镜（护语音 `autoTrim`、裁切、删坏段、跨版带音频主轨 `splice`、变速、短镜头变速补长与原声还原 `speedPad`、推进、色彩拉齐、视频与截图局部遮挡打码 `redactions`、音画偏移校正 `audioShift`、本地配音自动贴合 `dub`/`dubFit`、纯色背景换景并保留影子 `backdrop` 及可选 `OB_NANO_LIPSYNC_CMD` 对口型桥接），绝不覆写原片 |
| `ob_synth` | 零视频 API 合成：2.5D 运镜、无头 Chrome 1080p HTML 动效卡与 CDP 逐帧透明动效图层（ProRes 4444 `.mov` / VP9 Alpha `.webm`；可用 `__obSeek`、CSS 或注册到 `__timelines` 的 GSAP 时间线驱动，支持通过 `params` 注入 `window.__obParams`/`window.__obMeta` 及可复用 `recipe.json` 动效配方，画面没动时会提醒；`times` 先出静帧拼图并指出会被字幕压住的字，`scenes` 一次渲染多个页面，自带 `recipe:compare` 双图对比、`recipe:zoom` 局部放大、`recipe:callout` 标注、`recipe:previs` 零依赖 3D 白模预演）、自定义 Three.js/WebGL 白模场景（无需独立显卡）、Animatic、TTS（离线 Kokoro、edge-tts 或 macOS `say`，支持逐句时间与 `shotsPath` + `castPath` 按角色音色批量配音，并指出比镜头长的台词）、定点音效 |
| `ob_render` | 声明式 `timeline.json` 分段缓存、可续接的硬件加速渲染（540p 快速 `preview`；改片只重渲改动的分段；支持命名 `anchors` 与镜头相对锚点 `{clip, edge, offset}` / `{anchor, offset}`，让音效、文字、叠层与标记随剪辑自动对齐；`ops` 直接编辑时间线（剪切/分割/移动/滑动/变速…，`from_shots` 从分镜直接生成粗剪、接上配音并剪掉坏头尾，`beats` 按音乐节拍卡点，锁定片段，撤销/重做）；字幕支持显式 `cues`/`srtPath`（`sync` 可按人声重新对时间）、转写或 `audio.voiceover` 全片旁白，原文和译文都按说话时间出现和消失，支持与自定义 `y`/`marginBottom`/`color`；`audio.voiceEnhance` 人声降噪，`audio.levelMatch` 拉齐各镜头人声响度；J/L-Cut、30+ 种转场、留黑/裁切/模糊背景适配画幅、推拉摇移运镜、曲线变速、横竖排片名/人名条/角标/花字文字层、调色预设 + LUT + 单片段校色、-16 LUFS + 多轨 `audio.bgmTracks` 压低（可设起播点与淡入淡出）、VAD 对齐字幕 SRT/ASS、剪映命名多轨草稿包（支持 `nleInstall` 自动写入本机草稿库与 `nleCover` 封面）/FCPXML/OTIO 导出）+ 渲染后自动验收；`dryRun` 渲染前体检，一次列出缺失文件、黑边、没剪的坏头尾、分辨率过低、台词念不完、配音会被切掉、有台词没声音、剪映缺独立字幕轨和没处理的质检问题，能直接修的附上 `suggestedOps`；渲染后自动复查成片，在 `qcWarnings` 里按秒数和段号列出黑场、定格、断声、频闪和爆音 |

## 实物微距与清晰度检查

用 `ob_frame` 的 `photo` 模式抠出透明图。给 `ob_synth` 的 `product` 模式传 `times:[0.5, 1.5, 3]` 并输出 `.png`/`.jpg`，无需 Chrome 即可先看静帧试拍调光与构图，确认后再出整段 `.mp4`。把同尺寸的正背面传给 `ob_synth` 即可翻面。缺少侧面展开贴图时，侧壁按轮廓估算。

```json
{"mode":"product","image":"front.png","product":{"preset":"turntable","back":"back.png","light":"raking"},"duration":3,"out":"flip.mp4"}
```

通过 `projectDir` 指定媒体相对路径的基准目录。`sound.events` 可定时叠加立体声音效。`ob_inspect` 支持 `hasPerson:false` 和 `sharpness.roi` 局部清晰度检查，`ob_fix` 的 `detailFilter` 可轻度降噪锐化。`ob_render` 的片段使用 `trim:[起点,终点]`，输出选择 `output.quality:"detail"` 或指定 CPU `output.crf`，在 `encoding` 核对生效参数。详见[实物拍摄指南](skills/ob-nano-product-cinematography/SKILL.md)，也可以运行 `ob-nano skills read ob-nano-product-cinematography`。

## 剪辑 MP3 和其他音频

把下面的 JSON 交给 `ob_fix`，或保存为 `args.json` 后运行 `node bin/ob-nano.js call ob_fix args.json`。保留原录音第 10 至 50 秒，删掉原录音第 20 至 25 秒，得到约 35 秒的成品。淡入淡出作用于拼接后的整段。

```json
{"src":"talk.mp3","trim":[10,50],"cuts":[[20,25]],"audio":{"denoise":true,"volume":0.9,"fadeIn":0.5,"fadeOut":1},"out":"edit.mp3"}
```

只转格式时传 `src` 和 `out` 即可。要拼接多段，用 `"splice":[{"src":"a.mp3","start":2,"end":8},{"src":"b.wav"}]` 替换 `src`、`trim` 和 `cuts`。可用 `speed` 保持音高变速（0.25–4 倍）。

需要背景音乐或定时叠加声音时，把下面的参数交给 `ob_render`。加上顶层 `"dryRun":true` 可先检查素材和预计时长。

```json
{"timeline":{"output":{"path":"mix.mp3"},"clips":[{"src":"intro.wav"},{"src":"edit.mp3","speed":1.1}],"audio":{"bgm":{"src":"bed.mp3","volume":0.12},"fadeOut":1},"sfx":[{"src":"bell.wav","at":2}]}}
```

两个工具都按输出扩展名选择格式，支持 MP3、WAV、FLAC、M4A 和 AAC，统一输出 48 kHz 双声道。音频会重新编码，源文件受保护，验证成功后替换同名成品。详见[音频时间线](skills/ob-nano-timeline/SKILL.md)。

## 从歌曲制作演唱或唱跳 MV

把下面参数存为 `plan.json`，运行 `ob-nano call ob_frame plan.json`，或把相同参数传给 MCP 的 `ob_frame`。

```json
{"mode":"music_video","src":"song.wav","out":"shots.json","range":[2,18],"mv":{"beatsPerShot":8,"performer":"主唱","style":"银蓝舞台"}}
```

歌曲至少 4 秒。可省略 `range` 处理全曲，最长分析前 600 秒。输出按节拍与能量段落切镜，包含镜内动作提示、歌曲绝对秒数 `dubRange`、镜内秒数 `danceBeats` 和母带连续的 `timeline` 模板。用 `ob_compile` 编译分镜，按镜号准备实拍或外部生成的视频。人物表演与演唱模型由宿主提供。

拍摄演唱 MV 时，可将上例的 `mv` 改为 `{"performance":"singing","aspect":"16:9","vocalRange":[3,15]}`。演唱范围使用选段内的歌曲绝对秒数，省略时视为全段演唱。演唱及非空前后奏各至少 0.5 秒。默认仍为 `dance` 和 `9:16`，还支持 `16:9`、`21:9`、`1:1`、`4:5`。

外部模型支持参考音频时，经授权直接传入歌曲选段，保留原生口型。演唱模式每镜都有 `songRange`，仅演唱镜头有 `dubRange` 和自动口型质检。向 `ob_inspect` 传入 `inputs:[{"shotsPath":"shots.json"}]` 逐镜检查，默认优先选 `takes` 原片，可显式指定其他版本。需要重绘时，先用 `ob_fix` 试修有问题的短镜头并对比。详见 [MV 制作流程](skills/ob-nano-music-video/SKILL.md) 或 `ob-nano://skills/ob-nano-music-video`。

## 口播选句、竖屏取景与交付验收

标准 stdio MCP 和 `ob-nano call <工具名> -` 共用同一份 JSON。长素材可先调用 `ob_frame`，传入 `{"mode":"strip","src":"talk.mp4","out":"strip.png"}`，用带秒数的全片色带定位变化，再按时间抽帧核对。

将以下内容保存为 `timeline.json`，再给 `ob_render` 传入 `{"timelinePath":"timeline.json"}`。

```json
{
  "output": { "path": "short.mp4", "aspect": "9:16", "maxSeconds": 30, "maxMB": 20, "maxTruePeakDb": -1 },
  "audio": { "loudnorm": -14 },
  "clips": [{ "src": "talk.mp4", "fit": "cover", "focus": { "x": 0.25, "y": 0.5 } }]
}
```

- 焦点相对原图定位。可传关键帧，单人口播也可选 `"auto"`。本地人脸检测不可用或取景不确定时会回退到 `blur`，保留完整画面。
- 预计超时会停止正式渲染并返回 `needsChoice`。用配置好 Whisper 的 `ob_inspect` 转写，再用 `ob_compile` 复查时间线。将返回的 `rev` 传给 `ob_render` 的 `expect`，单独提交 `ops:[{"op":"keep_sentences","ids":[1,3],"scriptRev":"复查返回的值"}]`。选句只修改时间线，再调用一次渲染即可。
- 成片限容按十进制 MB 计算，无法满足时保留原输出。用 `delivery.result` 和 `deliveryChecks` 查看规格是否达标。`verified` 仅反映轨道和解码状态。详见[时间线参考](skills/ob-nano-timeline/SKILL.md)。

## 照提词稿剪口播

把录音录像和提词稿交给 Agent，说“照稿子剪”。它会用 `ob_compile({timelinePath, script:"提词稿.txt"})` 对稿，再执行回执里的 `follow_script`：

- 每句默认用最后一遍完整的。念错、重来和长停顿会剪掉，字幕用稿子原文，原始素材不改动。
- 回执列出没人念的句子（`missing`）、稿子以外的话（`extras`）和建议听一遍的剪口（`listen`）。想换一遍用 `takes`，想保留稿外的话用 `keep`。
- 出预览后，把整篇稿子作为 `expectedLine` 交给 `ob_inspect`，会指出漏了哪些字、哪些话说了两遍、在第几秒。Whisper 有时会漏听原始素材里的重复，所以剪完要再查一次。
- `ob_render` 会报告人声比配乐高多少（`balance`）、声音和画面是否对齐（`voiceSync`）。只改声音或只换输出文件名时，画面不用重新渲染。

需要先配置[语音转写](#可选语音转写)。对稿主要面向中文，按读音比对，同音字和繁简差异不影响结果。

## 口播视觉导演

需要为真人、数字人、科普或商业解说设计画面时，读取 [口播视觉导演](skills/ob-nano-visual-director/SKILL.md)（`ob-nano://skills/ob-nano-visual-director`）。先根据观点和证据设计分镜，再试关键画面、静音预览、核对口播时机。只剪口误时保留原设计。

CLI 可用 `ob-nano skills read ob-nano-visual-director`。只支持工具调用的客户端可用 `ob_wiki` 读取同一份只读手册，参数为 `{"action":"read","key":"ob-nano://skills/ob-nano-visual-director","maxChars":16000}`。

在视频时间线的 `output` 加上 `"visualReview":true`。用 `ob_render` 的 `dryRun:true` 看文字拥挤和重复使用的素材段，用 `preview:true` 或正式渲染检查成片中连续 6 秒以上变化较小的画面。可加 `"verifySheet":true` 查看提示位置截图。详情在 `visualIssues`，精简回执给出数量，可用 `ob_compile` 按同名 section 分页。提示供复看，不会自动删镜或给审美打分。

插镜可写成 `{"src":"proof.mp4","start":2,"end":5,"widthRatio":0.46,"x":"W*0.94-w","y":"H*0.12"}`，放进片段的 `overlays`。画面要跨过剪口时，改放时间线顶层的 `overlays`，按成片秒数填写。图片或视频按画幅宽度等比缩放，预览与成片保持相对构图。省略比例沿用素材原始像素尺寸。详见[时间线手册](skills/ob-nano-timeline/SKILL.md)。

## 长视频制作与精简回执

`ob_compile`、`ob_inspect` 和 `ob_render` 支持 `detail:"summary"`。省略或传 `"full"` 得到完整回执；例外是从文件编译的长分镜：省略 `detail` 且结果超过 16 KB 时，`ob_compile` 自动改回摘要，`next` 写明明细怎么读（需要全部时传 `"full"`，设 `OB_AUTO_SUMMARY_BYTES=0` 可关闭）。优先传文件路径。摘要包含计数、异常位置或交付路径，明细保存在项目的 `.ob-cache/reports/`。按以下顺序传入工具参数。

1. 给 `ob_compile` 传 `{"shotsPath":"shots.json","detail":"summary"}`。
2. 继续用 `ob_compile` 读取任一工具的报告。将 `reportPath` 换成上一步返回值，例如 `{"reportPath":"…","section":"compiled","id":"s17"}`。批量质检的 `flagged` 是从 0 开始的异常位置，用 `section:"items"` 和 `offset` 定位。每页默认 1 条，`limit` 最多 24 条。可选列表见 [工作流](skills/ob-nano/SKILL.md)。
3. 编辑时传 `timelinePath` 和 `expect` 保护版本。内联编辑需用完整回执。若有 `reportError`，请核对操作结果，已保存的修改不能盲目重放。

把以下参数保存为 `render-args.json`，交给 `ob_render` 或运行前台 CLI。工具参数中的相对路径以进程工作目录为准，时间线内的相对路径以时间线所在目录为准。

```json
{"timelinePath":"timeline.json","detail":"summary","pipeline":["inspect","safe_fix","reinspect","render","verify"]}
```

```sh
node bin/ob-nano.js call ob_render render-args.json --finish
```

不想存文件时，用 `-` 从管道传入 JSON。Windows PowerShell 5.1 的管道会弄乱中文，请改用文件。

```sh
echo '{"timelinePath":"timeline.json","dryRun":true}' | node bin/ob-nano.js call ob_render -
```

用 `help <工具>` 查看参数说明，用 `schema [工具]` 获取完整 JSON Schema，用 `skills list|read <名称>` 浏览或读取内置 Skill，加 `--json`（或设 `OB_CLI_JSON_ERRORS=1`）可让报错输出结构化 JSON：

```sh
node bin/ob-nano.js help ob_render
node bin/ob-nano.js schema ob_render
node bin/ob-nano.js skills list
node bin/ob-nano.js skills read ob-nano
```

固定流程检查整段源素材，自动剪掉黑场或定格的头尾，不会剪到人声。临时副本复检通过后只在本次渲染中套用裁切，保留原片和时间线。文字、音效、手写字幕（含 `srtPath`）和配乐的进出点会跟着画面前移，回执用 `realigned` 说明挪动了几处。锁定、变速、带转场或叠加层、手动设过 `trim`、`focus` 或 `audio` 的镜头，要剪掉一半以上的镜头，以及剪掉后会伤到旁白、音效或字幕的镜头，都留给你决定，`checks` 的 `affects` 会写明伤到哪一层。配音比画面长、结尾会被切掉时也会停下。有镜头要处理时停止渲染并返回 `phase:"review"`，`checks` 用 `blocked` 一次标出全部卡住的镜头，能直接修的附上 `suggestedOps`，用 `ops` 套用后再调用一次。已质检的时间线可省略 `pipeline` 直接渲染。

想在剪映里自己精修、不等成片时，传 `draftOnly:true`：不渲染视频，只按时间线写出剪辑工程（`output.exportNle`，默认 `jianying`），设了 `output.nleInstall` 就直接装进本机剪映。再次导出会更新原来那份草稿；在剪映里改过的会保留并另存新的，设 `output.nleReplace` 才替换，旧版留作备份。推拉运镜、取景焦点和配乐避让人声会成为剪映里可调的关键帧。这种方式没有成片检查，画面和声音要自己看一遍。`preview:true` 也会同时写出工程，但不装进剪映。

```json
{"timelinePath":"timeline.json","draftOnly":true}
```

只在 `pending:true` 时续调，`ob_inspect` 与 `ob_render` 工作约 80 秒后会这样返回。宿主有固定调用时限时可用 `OB_CALL_LIMIT_SEC` 告知秒数，这时 `finish:true` 也会按时返回（两个插件已自动设置）。宿主取消调用（`notifications/cancelled`）或结束服务时，正在跑的 FFmpeg 会一起停下，已完成的渲染分段保留，可重新调用继续。续调会复用质检结果和已完成的渲染分段。长任务可用 `--finish` 或允许长调用的 MCP 宿主中的 `finish:true`，跳过分段主动让出，仍受宿主及 FFmpeg 超时限制。报告可能含台词和路径，请勿分享缓存目录。省下的模型费用需根据宿主实际用量核算。

### 需要明细时使用 compact

`ob_compile`、`ob_inspect`、`ob_frame`、`ob_render` 可选 `detail:"compact"`。例如给 ob_compile 传 `{"shotsPath":"shots.json","detail":"compact","maxBytes":4096}`。只需要计数时继续用 summary。

- 列表较短时仍是对象数组。若列式编码更小，则以 `cols` 对齐 `rows`，每行合并共享的 `defaults` 和 `extras[行号]`。若某列有 `dict[列名]`，行中的数字是字典下标。字典和行号从 0 开始。省略的空错误、告警和建议列表按空数组处理。
- 质检保留计数和异常素材。省略正常项时，剩余 items 的 offset 对应原始位置，完整报告可按需读取。时间线修改使用 timelinePath，返回 rev 和实际 delta。clip、from 从 1 开始，set 和 unset 表示更新与删除字段，from/remove/insert 表示替换区间。时间线全局变化见 settings。不要执行返回的 delta。
- 单份结果默认最多 4096 个 UTF-8 字节，可用 maxBytes 调整到 1024–65536。超限时检查 truncated、reportPath 或 reportError。用 ob_compile 的 reportPath 和 section 分页读取，支持 delta、clips、compiled、items、scenes、cuts、matches、frames、panels 等。compact 分页可能缩小页长，按实际返回行数推进 offset。遇到 omitted 时按 neededBytes 提高上限或用 full 读取该项，不要重放原操作。
- [可选分词基准](test/bench-compact.py) 在单独的 Python 环境中使用 tiktoken。运行时与离线回归测试都不需要它。

### 在新会话接手制作

在阶段末次调用 `ob_compile`、`ob_inspect` 或 `ob_render` 时，把 `detail` 改为 `"handoff"`。分镜、角色、场景或时间线要用文件路径。可用 `brief` 记录目标、约束和未决问题，最多 480 字符，避免凭据或整段会话。示例参数如下。

```json
{"timelinePath":"ep01/timeline.json","detail":"handoff","brief":"预告片 30 秒，保留结尾对白。下一步审剪辑点。"}
```

这次调用仍执行原本的制作操作，并额外返回 `handoffPath`。只读复查可用 `ob_compile` 和上例参数。将路径交给能访问同一项目的全新会话，只调用 `ob_compile({"handoffPath":"<返回路径>"})`，或在终端运行 `node bin/ob-nano.js resume "<返回路径>"`。恢复只读，不会重放编辑或启动渲染。

- `stale:false` 时，按 `next` 和 `summary` 判断下一步。用 `summary.reportPath` 分页取细节，修改时间线时传 `expect:rev`。只有 `pending:true` 的未完成渲染才考虑续接，保持原预览和 pipeline 设置。
- `stale:true` 时，按 `changes` 重新核对输入、报告或输出。旧版本和执行建议会隐藏，CLI 返回码为 2。若生成时出现 `handoffError`，先核对原操作是否已经完成。
- 交接文件存放在 `.ob-cache/reports/`，使用本机路径。JSON 输入按内容校验，媒体文件按大小和修改时间检查。恢复回执上限 8 KiB。宿主负责切换会话或压缩历史，OB-Nano 不读取或清空聊天。
- 在支持独立上下文 Sub Agent（不继承父对话历史）的宿主中，主对话可直接把 `handoffPath` 交给按集或按波次运行的出片 Sub Agent，集中完成视频生成、`ob_inspect` 机审与 `ob_fix` 修复，只回传简短摘要、拼图路径和待重拍镜头；故事、分镜与看拼图拍板留在主对话。不支持独立 Sub Agent 的宿主用同一个 `handoffPath` 在新会话接力即可。

### 自动判断交接时机

在项目根目录保存 `.ob-budget.json`（或通过 `budgetPath` 传任意预算文件），例如 `{"run":"ep01-a","maxCalls":12,"maxToolBytes":32768}`。每个新上下文使用不同的 run。文件型调用会在 `OB_ROOTS` 范围内向上最多 3 层自动发现 `.ob-budget.json`（设 `OB_AUTO_BUDGET=0` 可关闭），无需每步手传 `budgetPath`。未放预算文件时不计量（可设 `OB_AUTO_SUMMARY_BYTES` 字节数，让分镜、质检和渲染的回执都在超过时自动改回摘要）。

- 显式传 `budgetPath` 或自动发现 `.ob-budget.json` 时，文件型分镜、质检和渲染默认返回摘要。达到任一上限，当次符合条件的 summary 或 compact 调用会一并生成交接。收到 `budget.action:"use_handoff"` 时，在新上下文读取 handoffPath。若为 `handoff_at_boundary`，在下一次合适的制作操作交接，不要重放刚才的操作。显式 full 保留完整结果。当全部参考文件齐备且存在 2 个及以上 `i2v` 镜头时，`ob_compile` 摘要还会返回 `nextHint:"ready_for_wave_handoff"` 提醒切入独立 Sub Agent/新会话执行波次。也可用 `OB_BUDGET_PATH` 指向预算文件，此时要显式选 summary 或 compact 才会自动交接。
- 用 `ob_compile({"budgetPath":"budget.json"})` 或 `node bin/ob-nano.js budget budget.json` 只读查询。默认阈值为 12 次调用或 32 KiB 参数与回执合计，按紧凑 JSON 的 UTF-8 字节数计，回执只计一份。门槛是交接提醒，不中断制作。并发调用可能在下一次检查才触发提醒。
- 可选 `maxContextTokens` 对照宿主提供的当前 `contextTokens`，`maxInputTokens` 对照本轮 `usage` 数组的累计输入。数组每项是一条最终请求用量，如 `{"id":"req-1","inputTokens":100,"outputTokens":10,"cacheReadTokens":60,"cacheWriteTokens":5}`（示例数据，总输入包含读写）。只填本轮的真实记录，每个请求一次。无数据返回 null，不能用字节数或账号日总量推算项目账单。
- 统计保存在预算文件旁的 `.ob-cache/usage/`。按目录和 run 分组，单轮最多记录 4096 次，达到容量就换 run。统计文件只含工具名、失败标记和字节数。出现 budgetError 时核对已完成的工作，避免重复提交。

## 复刻参考视频

把本地视频文件交给 Agent，说“照这条做一条我的产品版”。`ob-nano-remake` Skill（`ob-nano://skills/ob-nano-remake`）会引导它拆镜头、抽帧、转写台词、分析音乐节拍，写出新的分镜和提示词，再剪成片并与参考片对比。

- **保结构**：镜头、时长和节奏不变，换人物、产品和文案。
- **换内容**：保留开场钩子和叙事节拍，按新主题重写。

OB-Nano 不生成画面，也不从链接下载视频：镜头由 Agent 平台的视频工具生成或自己拍摄，且 Agent 需要能看图。如果已有 [rea-video](https://github.com/JuneYaooo/rea-video) 的拆解结果，Skill 可以读取其中的 `VIDEO.md`，没有也能用。画面、音乐、肖像和品牌只使用你有权使用的。

## 让角色跳同一段舞

把舞蹈视频和角色交给 Agent，说“让这个角色跳这段舞”。`ob-nano-dance` Skill（`ob-nano://skills/ob-nano-dance`）会引导它检查舞蹈、确认角色图、切出带重叠的动作片段、先试跳约 5 秒，再把各段拼起来并配回原音乐。

- **先确认再花钱**：生成前会先给你看角色图和大头照，并说明要提交几次、上传哪些文件。失败不会自动重试。
- **需要动作迁移模型**：OB-Nano 不生成表演画面，Agent 平台要有能同时接收人物图和动作视频的视频模型；能再多收一张图的，才用得上大头照。
- **自动补大头照**：全身画面里脸很小，容易变形。你没有提供大头照时，Agent 会用平台的图片工具按角色图生成一张，不用你另外准备。
- **接缝对齐**：`ob_frame` 的 `join` 按人物轮廓在重叠处找最佳接缝，返回的 `align` 交给 `ob_render`，就能对齐人物大小、位置和颜色，再平滑恢复原样。适用于单人、干净背景；其他情况会说明原因，由你看图决定。
- **合适的素材**：单人、全身入镜、一镜到底。编舞、音乐和肖像只使用你有权使用的。

### 换背景

单人、纯色背景的视频可以直接换到另一个场景，不用重新生成。对 Agent 说“把背景换成这个庭院”，或调用 `ob_fix`：

```json
{ "src": "takes/dance.mp4", "out": "qc/look.png", "trim": [5, 6], "backdrop": { "src": "courtyard.png" } }
```

`out` 写 `.png` 时先出一张效果图供确认。改成 `.mp4` 并去掉 `trim` 就处理整段，每次最多 60 秒，原声保留。`backdrop.src` 可以是图片或视频，视频会循环播放。`shadow`（0–1，默认 0.6）控制原有影子落在新地面上的深浅，`match`（0–1，默认 0.4）控制人物受新场景光线影响的程度。

全程在本机完成，macOS、Windows、Linux 都能用，不需要安装模型。原背景要均匀、不能太暗，镜头要固定，背景颜色最好不出现在衣服、头发和皮肤上。实景或杂乱背景会说明原因并停止。

## 把常做的视频存成模板

同一类视频做过两条以上，Agent 可以把固定做法、每次要换的内容、步骤和检查项总结成模板，下次直接沿用。也可以主动说“把这类视频做成模板”。

- **每次都会告知**：用到模板时，Agent 会先说明用了哪个模板、它决定了什么。
- **由你决定**：可以说“这次不用模板”“这次字幕调高一点”“修改模板”“先停用”“删除模板”或“有哪些模板”。删除模板不会删除已完成的视频。
- **只存在本地**：模板是用户 Wiki（`~/.ob-nano/wiki/skills/template-*.md`）里的普通 Markdown，各 Agent 平台共用，不会随安装包发布。

具体规则见 `ob-nano-templates` Skill（`ob-nano://skills/ob-nano-templates`）。

## 快速开始

在存放素材的那台电脑上选择客户端。无论哪种方式，这台电脑都需要装好 **FFmpeg / ffprobe**。

| 客户端 | 上手方式 |
|---|---|
| Cindy Desktop | 下载 [`.cindy` 文件](https://github.com/dboy1981/ob-nano/releases/latest)，在**插件**中导入并启用 OpenBacklot Nano。Cindy 会直接启动插件内置的 worker，无需克隆代码或配置 MCP。 |
| DeepSeek Harness | 把[插件 ZIP](https://github.com/dboy1981/ob-nano/releases/latest) 解压到一个长期保留的文件夹，在**插件 → 添加插件 → 安装第三方插件**中选择包含 `package.json` 的 `dsh-plugin-ob-nano` 文件夹并启用。 |
| 其他 MCP 客户端（Claude Code、Codex、Cursor、Antigravity、OpenCode 等） | 运行 `npx skills add dboy1981/ob-nano --skill ob-nano-setup` 装上安装向导 Skill，然后让 Agent 帮你安装并连接 OB-Nano；也可以[手动通过 stdio 连接](#手动通过-stdio-连接)。 |

`ob-nano-setup` 会检查 Node.js 与 FFmpeg、把 OB-Nano 克隆到 `~/.ob-nano/app`、运行 `host doctor`、为你的客户端注册 MCP 服务（写入前先备份原配置），并提示何时需要重启；更新与卸载也由它处理。想同时装上制作流程类 Skill（含完整 `timeline.json` 参数手册 `ob-nano-timeline`，口播精剪、卡点混剪、多机位访谈、横转竖、产品宣传片、配音的成套流程 `ob-nano-playbooks`，通用商业/工作汇报与影视提案 PPT 流程 `ob-nano-ppt`，写短剧故事、人设与台词的 `ob-nano-screenwriting`，和复刻参考视频的 `ob-nano-remake`），运行 `npx skills add dboy1981/ob-nano`。

### 手动通过 stdio 连接

前置环境：**Node.js 22.13+** 与 **FFmpeg / ffprobe**，无需 `npm install`。

```sh
git clone https://github.com/dboy1981/ob-nano.git
cd ob-nano

# 体检运行环境、FFmpeg、硬件编码器与 Schema 体积
node bin/ob-nano.js host doctor

# 生成 Agent 平台的标准 MCP 配置
# （claude-code | codex | cursor | antigravity | opencode | claude-desktop | generic）
node bin/ob-nano.js host config claude-code

# 或一键安全合并配置（自动备份原文件）
node bin/ob-nano.js host setup claude-code   # 加 --roots "<文件夹>" 可限制只能读写这些目录
```

其他标准 stdio MCP 客户端直接运行 `node --no-warnings /absolute/path/to/ob-nano/bin/ob-nano.js mcp` 即可，`host config generic` 会输出对应的 `mcpServers` 配置。配置完成后重启客户端，让它加载 8 个工具。

### 可选：语音转写

`ob_inspect` 可以用本地 [whisper.cpp](https://github.com/ggml-org/whisper.cpp) 转写台词，返回句级时间戳，词级时间戳写入缓存 JSON。`(Bell)`、`♪` 这类声音标注不算人声；时间线片段写 `dialogue: ""` 表示这一镜没有台词。安装 `whisper-cli`（macOS：`brew install whisper-cpp`；Windows：从 [whisper.cpp 发布页](https://github.com/ggml-org/whisper.cpp/releases) 下载 `whisper-bin-x64.zip`，解压后把 `whisper-cli.exe` 和全部 `.dll` 一起放进 `%USERPROFILE%\.ob-nano\bin\`），再把多语言 ggml 模型放进 `~/.ob-nano/models/`（或设置 `OB_NANO_WHISPER_MODEL`）。中文口播建议用 `ggml-large-v3-turbo-q5_0.bin`（547 MB），`ggml-base.bin` 错字较多；国内可用的下载地址和校验值见 `ob-nano-setup` Skill。`OB_NANO_WHISPER_LANG` 指定语言（默认 `auto`）。不配置也不影响其他功能，只是跳过转写。

转写结果缓存在素材旁的 `.ob-cache/`（渲染分段缓存在 `timeline.json` 旁）。该目录可随时删除，不会提交，也不会打进安装包。

### 可选：Kokoro 配音

`ob_synth` 的 TTS 会在找到装有 `kokoro` 与 `misaki[zh]` 的 Python 时使用 [Kokoro](https://github.com/hexgrad/kokoro)：默认找 `~/.ob-nano/kokoro` 虚拟环境，也可用 `OB_NANO_KOKORO_PYTHON` 指定任一 Python。OB-Nano 不会自动安装它。Kokoro 依赖 PyTorch（约 1–2 GB）和 Python 3.10–3.12，首次使用会从 Hugging Face 下载模型（可用 `HF_ENDPOINT` 设置镜像）。音色按名称选择（`zf_xiaobei`、`zm_yunxi`、`af_heart` 等）。不装 Kokoro 时 edge-tts 与 macOS `say` 照常可用。具体命令见 `ob-nano-setup` Skill。

### 可选：人脸比对

装上后，`ob_inspect` 能查出发型和衣服都没变、只有脸中途换了人的镜头（`IDENTITY_DRIFT`），以及和定妆照不是同一个人的镜头（`FACE_MISMATCH`）。使用 OpenCV 的 [YuNet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) 与 [SFace](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface)，放在 `~/.ob-nano/face`，全程在本机运行，不上传画面；下载约 75 MB，OB-Nano 不会自动安装。侧脸、挡脸、脸太小或两人同框时跳过。按分镜检查时，写了人物的镜头会自动比对；单独检查一个文件时，请给 `ref`（定妆照，查得更准），没有定妆照就加 `hasPerson:true`。回执里的 `faceCheck` 会写明比对了几条，以及其余的为什么没比。具体命令见 `ob-nano-setup` Skill。

### 直接用 CLI 维护本地 Wiki 与拍摄记录

`ob_compile` 与 `ob_render` 会在非临时目录编译/出片/生成交接时，自动将作品路径、集数进度与成片信息增量落档到 `~/.ob-nano/wiki/productions/`（保留手动备注；可用 `OB_AUTO_LOG=0` 关闭，或通过 `OB_PROJECTS_DIR` 扫描存量作品目录）：

```sh
node bin/ob-nano.js wiki write --category preferences --slug video-style --title "默认短剧口径" --tags video,aspect --body "默认 9:16 竖屏，Seedance 2.5，沿用原声不加额外配乐。"
node bin/ob-nano.js wiki productions --query "剧名" --scan ~/Movies
node bin/ob-nano.js wiki index
node bin/ob-nano.js wiki search "Seedance"
node bin/ob-nano.js wiki lint
```

### 双端极薄插件构建与本地验证

所有功能均基于标准 MCP stdio 跨平台一致；Cindy（`.cindy`）与 DeepSeek Harness（`.zip`）仅保留最薄转发壳：

```sh
python3 .github/scripts/check-distribution.py source
npm run build:cindy -- --no-bump
npm run build:deepseek
npm test -- --test-concurrency=2
```

## 许可证

[MIT](LICENSE)
