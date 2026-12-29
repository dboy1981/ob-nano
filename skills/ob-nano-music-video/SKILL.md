---
name: ob-nano-music-video
description: Plan and edit vocal or dance MVs (演唱、唱跳、编舞、歌唱口型) with reference audio, native lip motion, beat cues and shot review. Not for adding BGM or beat-cutting a non-MV promo/montage (use ob-nano-playbooks), or spoken talking-head videos.
---

# 从歌曲到演唱或唱跳 MV

保留一条连续的歌曲母带。`dubRange` 是歌曲绝对秒数，`danceBeats` 是唱跳镜头首帧起算的秒数。CLI 用 `ob-nano call 工具名 参数.json`，参数和 MCP 相同。

## 演唱优先保留原生口型

1. 先听原曲，标出第一句起唱和最后一次收音。使用下方 `ob_frame` 示例时，将 `mv` 换成 `{"performance":"singing","aspect":"16:9","vocalRange":[3,15]}`。此例选择歌曲 2–18 秒，前奏 1 秒，演唱 12 秒，尾奏 3 秒。演唱及非空前后奏各至少 0.5 秒。省略演唱范围时按全段演唱处理。中间有纯器乐段时可分段规划。画幅默认 9:16，也可选 16:9、21:9、1:1、4:5。
2. 每镜的 `songRange` 对应原曲时间。`singing:true` 的镜头跟随咬字、换气和长音，前后奏闭口。按歌词意境调整场景和动作。低置信度节拍先试听，对齐乐句比切满每拍更重要。
3. 核实外部模型是否接受音频、是否要求图片、素材格式及总时长。经授权后，优先把原曲选段作为真实参考附件。分别检查参考音频输入和生成声音开关，后期合入原曲时优先选支持参考音频的无声画面输出。只支持文本输入时说明限制。提交前核对附件、时长、画幅与分辨率。离线预检只能验证请求结构。异步任务记录编号，超时查原任务，失败后说明原因，不自动重复付费提交。
4. 提示词写明原唱节奏、收音、表演和留白。模型支持整段时可一次生成，分镜作为表演提示。用 `ob_frame` 的 `scenes` 核对实际切点。把模板的 `clips` 换成一个静音片段，如本例使用 `[{"src":"performance.mp4","trim":[0,16],"audio":{"mode":"mute"}}]`，母带仍从歌曲第 2 秒起播。超长时按乐句分段并使用相应参考音频，按镜号存入 `takes`。
5. 无声画面先按同一时间范围合入母带做预览，再核对音画。分镜生成时用下方逐镜质检。重点抽查起唱、唇部大特写、收音和尾奏。没有准确同步证据时明确说明。优先调整切点或局部速度。只有原片确实失配才试修短镜头，对照原片检查唇缘、牙齿、面部身份及音节，变差就保留原片。

## 分镜与编舞

1. 准备母带，若有人声分轨，检查它与母带同起点、同速度，保留前奏静音。用 `ob_env` 查 `optional.lipSync`。只有照片时可以先交付分镜、动作提示和剪辑模板。生成表演画面需要宿主可用且已授权的视频模型，也可用实拍镜头。
2. 调用 `ob_frame`。下面选歌曲的第 2 到 18 秒。删掉 range 就分析整首，音源至少 4 秒，最长分析前 600 秒。

```json
{"mode":"music_video","src":"song.wav","out":"shots.json","range":[2,18],"mv":{"performer":"主唱","style":"银蓝舞台，单人唱跳","beatsPerShot":8}}
```

3. 读取 `shots.json`。4、8、16 拍控制目标镜长，能量段落变化处可提前切镜。低置信度、静音和自由速度段先试听，确认切点和动作。能量高不一定是副歌。按演唱内容改写 `action`，近景用眼神、肩和手，重拍全景让重心随脚落地。把同一个标志动作留给重复的乐句，衔接相邻镜头的朝向和支撑脚。间奏改成闭口舞蹈。若改切点，同步调整两侧的 duration、dubRange、danceBeats 和 timeline 的 trim。
4. 把定妆照写入同目录 `cast.json`，如 `{"主唱":{"ref":"singer.png","look":"银色短外套，黑色长裤"}}`。调用 `ob_compile({"shotsPath":"shots.json","castPath":"cast.json"})`。把每镜提示词、同一参考图和对应音频片段交给已获授权的模型。按 id 存为 `takes/mv001.mp4` 等，首帧对应选段起点，镜头可略长。预留头尾时先剪掉头部余量，避免整镜晚拍。

## 歌唱口型

已同步的镜头可直接质检。需重绘时使用支持歌唱的外部模型。由用户在启动服务的环境中配置 `OB_NANO_LIPSYNC_CMD`，值为可执行文件或 Node 脚本路径，接收 `--video 文件 --audio 文件 --out 文件`，输出同长度 MP4。工具参数里不传命令。没有桥接时说明缺项，继续做好可用镜头和剪辑模板。不要用语音合成冒充演唱。

对每个需重绘的镜头调用 `ob_fix`，用实际的 `shot.dubRange` 替换示例值。输入整条人声，工具从镜头开头截取等长画面与对应歌声，保留原速，将该段人声放回结果供质检。混音中的鼓点可能干扰识别。

```json
{"src":"takes/mv001.mp4","dub":"vocals.wav","dubRange":[2,6],"lipSync":true,"out":"fixed/mv001.mp4"}
```

## 质检与交付

- `ob_inspect({"inputs":[{"shotsPath":"shots.json","castPath":"cast.json"}],"transcribe":"false","contactSheetOut":"review.jpg"})`。演唱模式优先 takes 原片，其他模式优先 fixed。可用 `takes:["fixed","takes"]` 指定顺序，或用每镜的 `take` 指定已采纳文件。超过 24 镜用 ids 分批。检查 missing、picked 和每镜的 identity、lipSync、dance。演唱模式跳过前后奏口型和全片舞步评分。纯舞段单独传 `lipSync:false`。没有人声或脸太小时，人工看关键近景。不要为了消除提示移动整首歌。
- `dance.rhythm` 以 120 毫秒为窗口比较画面动作峰和拍点。运动不足时为 uncertain。对 DANCE_OFF_BEAT 回听是否有刻意切分。对 DANCE_JUMP，用 `ob_frame` 的 times 抽取 reviewAt 及前后各 0.08 秒，限定在镜内。检查手指数、关节方向、脚底滑动和遮挡后的连续性。快速运镜也会触发，未触发仍需看联系表。这里只定位可疑画面，无法证明解剖正确。
- 将分镜中的 `timeline` 对象单独保存为同目录 `timeline.json`，将其中的 takes 路径换成实际选用的修复版或多版本镜头。核对每段画面足够长，短片会使后续镜头提前。保持画面静音、母带单轨、不压低音量，不要叠加每镜人声。按已提供的歌词时间减去选段起点制作 texts 或字幕。用 `ob_render({"timelinePath":"timeline.json","dryRun":true})` 检查，随后用 preview 试听首尾、切点和长音，再正式渲染。交付时列出尚未完成的外部生成和人工复核项。
