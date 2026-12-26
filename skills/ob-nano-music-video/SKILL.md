---
name: ob-nano-music-video
description: Plan and edit a singing and dancing MV (唱跳、编舞、歌唱口型) from a song, with beat cues, vocal windows and motion review.
---

# 从歌曲到唱跳 MV

保留一条连续的歌曲母带。每镜有两个时间坐标，`dubRange` 是歌曲绝对秒数，`danceBeats` 是从镜头首帧开始的秒数。CLI 用 `ob-nano call 工具名 参数.json`，参数和 MCP 相同。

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

- `ob_inspect({"inputs":[{"shotsPath":"shots.json","castPath":"cast.json"}],"transcribe":"false","contactSheetOut":"review.jpg"})`，默认优先 fixed 再找 takes。超过 24 镜用 ids 分批。检查 missing、picked 和每镜的 identity、lipSync、dance。纯舞段单独传 `lipSync:false`。没有人声或脸太小时，人工看关键近景。不要为了消除提示移动整首歌。
- `dance.rhythm` 以 120 毫秒为窗口比较画面动作峰和拍点。运动不足时为 uncertain。对 DANCE_OFF_BEAT 回听是否有刻意切分。对 DANCE_JUMP，用 `ob_frame` 的 times 抽取 reviewAt 及前后各 0.08 秒，限定在镜内。检查手指数、关节方向、脚底滑动和遮挡后的连续性。快速运镜也会触发，未触发仍需看联系表。这里只定位可疑画面，无法证明解剖正确。
- 将分镜中的 `timeline` 对象单独保存为同目录 `timeline.json`，将其中的 takes 路径换成实际选用的修复版或多版本镜头。核对每段画面足够长，短片会使后续镜头提前。保持画面静音、母带单轨、不压低音量，不要叠加每镜人声。按已提供的歌词时间减去选段起点制作 texts 或字幕。用 `ob_render({"timelinePath":"timeline.json","dryRun":true})` 检查，随后用 preview 试听首尾、切点和长音，再正式渲染。交付时列出尚未完成的外部生成和人工复核项。
