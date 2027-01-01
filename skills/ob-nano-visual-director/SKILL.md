---
name: ob-nano-visual-director
description: Direct talking heads, digital presenters and narrated explainers (口播画面、数字人、知识科普、商业分析). Plan visual beats, prompts, cutaways and graphics, then review the preview for clarity and rhythm. Not for pure pause removal, subtitle styling/translation, dubbing-only tasks (use ob-nano-playbooks), or scripted multi-character dramas.
---

# 口播视觉导演 · Spoken video direction

在生成素材前先设计观众要看到的变化。仅要求去停顿、加字幕、原样翻译或换配音时，保留原有视觉设计。已有分镜或品牌规范优先。通用 CLI 用 `ob-nano call <工具名> <参数文件>`，MCP 用同名工具。字段见 `ob-nano-timeline`。

## 从声音到视觉分镜

1. 标出受众、平台画幅、观看距离、看完应能解释的一件事。用已有素材和预算决定能拍什么。先用 `ob_inspect` 获取素材信息和可用转写，按 `ob-nano-playbooks` 第 1 或第 6 节整理声音。用 `ob_compile({timelinePath})` 的 script 或配音时间戳对齐，缺少语音时间时先听录音。未核实的时间只能算预排。
2. 按观点变化分段。标出冲突、证据、解释、结论，找一个能在开场和结尾分别出现、意义发生变化的物件或动作。情绪停顿可以留在脸上。不要按句号切镜或定时推近。
3. 每段写一行「成片起止秒｜触发词｜要理解什么｜主体及位置｜动作前后｜素材来源与表现手段｜为什么切或留｜静音能否看懂」。少量镜头直接写在工作记录，复杂项目可另存项目内分镜。此表供创作，勿塞进工具参数。
4. 真人保留观点、目光和反应，例证切实物或录屏，声音连续。数字人先试一句转折的口型、手势与眼神，保留人物外观和机位锚点。纯配音让物件、路径或图表贯穿段落。没有可用插镜就保留讲话者，优先做一次准确标注。切勿用生成界面冒充产品实录。录屏或截图如含网址、二维码、账号或密钥，先抽帧定位并用 `redactions`（优先 `mode:"solid"`）遮挡复核，避免隐私泄露或平台限流。
5. 批量制作全片前，先交付一段 **10–15 秒完整切片样板**（选最能代表全片难度的一段，不必是开头）：含真实口播与人声处理、最终字幕样式、代表性插镜/动效、音效与最终画幅。先用 3 张代表静帧缩到手机宽度核对构图，再在 `timeline.json` 上用 `ob_render({timelinePath, preview:true, windowRange:[startSeg, endSeg]})` 出动态样片，用户点头后再铺全片。缺少视觉输入时交付联系表并注明未看过的项目。

## 选一种主美术方向

按题材和用户参考挑选，固定底色、强调色、字体层级、光向与运动规则。长口播（>60 秒）可按章节在主/辅底色（如深色主讲段与浅色图解段）之间有节制切换，避免全程单一黑底造成疲劳；解释或演示段尽量每 2–4 秒给出一次有意义的视线变化（高亮、放大、状态切换或证据插镜），不要让静态图干晾。例子可以改，字幕区和平台按钮留空，逐镜按人物与真实界面位置调整。

| 方向 | 构图、材质和字体 | 动效案例 | 避开 |
|---|---|---|---|
| 商业纪录片 | 炭黑、米白、琥珀，侧窗光，环境中景接手部近景，窄黑体标注 | 指尖停在账单一行时，只亮这一行 | 无来源行情屏和满屏发光数字 |
| 科技产品发布会 | 冷白、石墨、一处钴蓝，轮廓光，产品偏右，左侧无衬线大字 | 零件沿装配轴展开，尺寸线到位后停住 | 边转边读长参数 |
| 杂志编辑风 | 纸白、墨黑、朱红，照片跨栏，衬线标题配无衬线注释 | 让旧照片边缘与下一镜门框对齐切换 | 每句变成一张卡片 |
| 知识可视化 | 暖白、蓝绿、橙，平面网格，数字等宽，形状也区分类别 | 先出现分母，再让满足条件的点留下 | 同时飞入图例、轴线和结论 |
| 高能短视频 | 黑白配一处亮黄，紧特写接全景，粗黑体短语 | 先见破口，再拉开看到漏斗，揭晓后留一拍 | 无意义闪烁、持续震屏 |
| 电影感叙事 | 暖肤色、冷阴影，前景遮挡构成景深，字幕简洁 | 先听到门响，再从人物反应切向空门 | 全程慢推和随机换光 |

## 让画面解释内容

| 内容 | 镜头选择 | 验收问题 |
|---|---|---|
| 抽象概念 | 找一个可见的物理过程表达机制，如筛选留下符合条件的物件 | 隐喻是否引入了错误因果？ |
| 数据 | 同尺度、同口径的图形，先建参照再揭示差异 | 数值、单位、分母、日期和来源能核对吗？ |
| 对比 | 同一机位和尺寸，先后替换或分屏对齐 | 只改变了要比较的变量吗？ |
| 因果 | 跟随同一对象经过条件、动作和结果 | 有证据支持因果吗？相关性只并列展示 |
| 教程 | 保留真实操作上下文，放大点击目标，再展示状态变化 | 看完能复做吗？ |
| 情绪 | 留在人物上等反应完成，给一句话留呼吸 | 插镜会打断表演吗？ |
| 历史 | 有出处的档案配时间轴，地图沿事件推进 | 重现和史料区分清楚了吗？ |
| 商业分析 | 产品实录接机制拆解，再用数据或案例核对 | 哪些是观察，哪些是假设？ |
| 结论 | 复用开场构图，只改变关键结果，去掉多余元素 | 静音能说出改变了吗？ |

### 分镜例 · 下载量高，收入为什么没有同步增长？

以下 15 秒是概念示意，配音实长决定切点。全片沿用蓝绿圆片和橙色缺口，无数据时标明“机制示意”，不用虚构数字或伪造曲线。

| 秒 | 触发词与目标 | 画面、来源和剪辑动机 |
|---|---|---|
| 0–3 | “下载量” 建立反差 | 纸白背景，左侧入口涌入圆片，右侧收款盘空着。用 HTML 示意两端，先给观众找原因的时间 |
| 3–7 | “却” 揭示流失 | 匹配圆片下落方向，切透明槽近景，圆片从橙色缺口滑出。保留旁白，露出离开路径 |
| 7–12 | “留下来” 解释机制 | 跟住一枚留下的圆片，显示回访和体验，再分出付费与未付费两条路，避免暗示留存必然付费 |
| 12–15 | “之后” 回答开场 | 回到入口和收款盘同框，只让选择付费的圆片落盘，停住给观众核对 |

### 从分镜写提示词

每镜先写静帧 `visual`，再写可拍动作 `action`。带入上镜的物件朝向、屏幕位置、景别、光源和最后状态。需要生成时再用 `ob_compile` 编译，模型细节见 `ob-nano-prompt-craft`。对照拍摄时先换一个因素。不要把整段口播、文字排版或抽象形容词直接交给生图模型。

```json
{"shots":[{"id":"leak","duration":4,"scene":"纸白实验台","camera":"竖屏固定近景，正侧视角","visual":"画面左侧三分之二是透明斜槽，三枚蓝绿圆片位于左上入口，橙色缺口在槽底中央，右上留白，左侧柔光，哑光纸白背景，无文字","action":"前两枚沿斜槽滚下，从橙色缺口掉出画外。第三枚停在缺口左缘，镜头保持静止。"}]}
```

### 两个可执行的合成例子

**实录插镜**。假定 presenter.mp4 为 9:16 口播，右上留白，proof.mp4 为横屏操作实录。将下例保存为 timeline.json。叠层只取画面，保留人声。真实操作太小就改用全屏证据，给字幕和按钮留空间。

```json
{"output":{"path":"out/explain.mp4","aspect":"9:16","resolution":"1080p","visualReview":true,"verifySheet":true},"clips":[{"src":"presenter.mp4","trim":[0,8],"overlays":[{"src":"proof.mp4","start":2,"end":5,"widthRatio":0.46,"x":"W*0.94-w","y":"H*0.12"}]}]}
```

**先看静帧，再渲染**。动效页面写好后先用 `times` 出一张拼图，几秒就能看完全部场景，版式定了再出视频。`subtitles` 填成片的字幕位置，图上会画出字幕框，`overlaps` 列出会被压住的字（网页文字和画布文字都查）。

```json
{"mode":"html","out":"qc/stills.jpg","resolution":"540p","times":[0.3,2,3.8],"subtitles":{"y":0.76,"fontSize":52},"scenes":[{"id":"c1","htmlPath":"scenes/c1.html"},{"id":"c2","htmlPath":"scenes/c2.html"}]}
```

去掉 `times` 和 `subtitles`，把 `out` 换成文件夹，就一次渲染全部场景。回执为 `pending:true` 时原样再调用一次。没改过的场景直接沿用，改一页只重做一页，不要逐个场景分开调用。

**自带的三个配方**。口播最常用的图片镜头不必手写页面，`htmlPath` 直接填配方名，图片路径相对项目。`title`、`note`（图片来源）、`bg`、`ink`、`accent` 通用，内容自动避开字幕区。

| 配方 | 用途 | 参数 |
|---|---|---|
| `recipe:compare` | 两图对比，先后出现 | `left` `right` 必填，`leftLabel` `rightLabel` `leftAt` `rightAt` `layout`（auto / stack / side） |
| `recipe:zoom` | 从全图推近到一处并圈出 | `image` 必填，`x` `y`（图内 0–1）`scale` `zoomAt` `zoomFor` `ring` `label` |
| `recipe:callout` | 依次圈出几处并写说明 | `image` `marks` 必填，marks 每项 `{x,y,text,at,until,r,shape}` |

```json
{"mode":"html","out":"clips","scenes":[{"id":"m1","htmlPath":"recipe:compare","duration":4,"params":{"left":"img/真.jpg","right":"img/仿.jpg","leftLabel":"真品","rightLabel":"仿品"}},{"id":"m2","htmlPath":"recipe:zoom","params":{"image":"img/真.jpg","x":0.62,"y":0.3,"scale":4,"label":"边齿"}}]}
```

**机制动效与可复用配方**。将下面保存为 retention.html，用 `ob_synth({"mode":"html","htmlPath":"retention.html","out":"retention.mp4","duration":4,"aspect":"9:16","resolution":"720p"})`。可复用的机制动效、数据卡或标题动效建议写成参数化模板：页面脚本直接读取 `window.__obParams`（由 `ob_synth` 的 `params` 对象注入）和 `window.__obMeta`（`width/height/fps/duration/transparent`），并可配同目录 `recipe.json`（含 `name`/`kind:"html"`/`entry`/`paramsSchema`/`defaults`/`limits`，图片参数的类型写 `file`，页面拿到可直接载入的地址），下次传 `htmlPath:"recipe.json"` + `params:{...}` 即可换词换色复用，并在 `ob_wiki(category="skills")` 登记检索条目。先展示一组圆片，随后一部分从槽底滑出，留下的圆片与口播中的“留下来”对齐。只作示意，替换为真实比例前先核对数据。需要 Chrome。没有 Chrome 时用已有实拍插镜或分阶段静帧替代。

```html
<!doctype html><meta charset="utf-8">
<style>
body{margin:0;background:#faf5e9;color:#173831;font:600 30px sans-serif}
svg{display:block;width:100vw;height:100vh}text{fill:currentColor}
.small{font:500 22px sans-serif;letter-spacing:3px}
</style>
<svg viewBox="0 0 720 1280" xmlns="http://www.w3.org/2000/svg">
<text x="64" y="112" class="small">01　/　用户留存　　　　　　　　机制示意</text>
<path d="M64 143H656" stroke="#173831" stroke-width="2"/>
<text x="62" y="245" style="font:800 64px sans-serif">谁还会回来？</text>
<text x="66" y="303" style="font:400 28px sans-serif">同一批新玩家，下一次登录见分晓。</text>
<rect x="68" y="400" width="580" height="345" rx="32" fill="#e7eee2"/>
<path d="M70 435V710Q70 742 102 742H335 M610 742Q650 742 650 710V435" stroke="#173831" stroke-width="9" stroke-linecap="round" fill="none"/>
<path d="M335 742H610" stroke="#c25423" stroke-width="6" stroke-dasharray="8 12"/>
<g id="dots" fill="#14776d"></g>
<g id="result">
<text x="105" y="835" style="fill:#10655b">再次登录</text>
<path d="M272 915H363L345 897M363 915L345 933" stroke="#c25423" stroke-width="4" fill="none"/>
<text x="105" y="925" style="fill:#ad421b">尚未回访</text>
</g>
</svg>
<script>
const dots = document.getElementById('dots')
const items = Array.from({length:8}, () => dots.appendChild(document.createElementNS(dots.namespaceURI,'circle')))
const clamp = x => Math.min(1, Math.max(0,x))
window.__obSeek = t => {
  document.getElementById('result').setAttribute('opacity',clamp((t-1.8)*2))
  items.forEach((el,i) => {
    const exits = i%4 >= 2
    const f = clamp((t-1.2-(i<4 ? 0.22 : 0))/1.3)
    const enter = clamp((t-0.045*i)/0.45)
    el.setAttribute('r',40)
    el.setAttribute('cx',145+(i%4)*135)
    el.setAttribute('cy',505+Math.floor(i/4)*134+(exits ? 345*f*f*(3-2*f) : 0)-55*(1-enter)**2)
    el.setAttribute('fill',exits && f>0 ? '#c25423' : '#14776d')
    el.setAttribute('opacity',enter)
  })
}
</script>
```

## 审片与返修

- 用 `ob_render({timelinePath,dryRun:true})` 检查时长、配音、取景与 `visualIssues`。保持人声连续，跨镜配音按实际重叠后的输出时长算 `lCutSec`。叠层时间相对所属片段，文字相对成片。自动取景与推拉不能同时用。
- 用 `preview:true` 预览。用 `ob_frame({mode:"times",src:previewPath,times:[0.5,3,6],width:320,out:"qc/check.jpg"})` 看开头、证据和结尾，按实长换时间。另用 `mode:"scenes"` 出联系表，长镜检查变化前后。不要仅凭抽帧判断运动和口型。
- 静音看一遍，检查前三秒的问题、每镜唯一焦点、画面新增的信息、静音能否理解、相邻镜头是否机械重复、动作是否帮助解释、风格是否统一、收尾能否记住。再开声音核对触发词、表情、口型、停顿与字幕。按手机宽度查遮挡和小字。
- `TEXT_LOAD` 缩短文字或留足阅读时间，`TEXT_ANCHOR` / `TEXT_STACK` 错开重叠图层，`SUBTITLE_OVERLAP` 把文字层移出字幕区，`REUSED_RANGE` 核对同一段素材重用的理由，`LOW_CHANGE` 查看是否需要证据插镜，`SUBTLE_FLICKER` / `FRAME_STUTTER` 复核细微闪烁与运动掉帧。保留有价值的停顿或首尾呼应。自动提示只供复核，空列表不能证明画面好看。`UNMEASURED` 表示成片画面检查未完成。
- 按「时间点、观察、改法、复看结果」记录，优先修误导、遮挡、节奏和重复。每轮返修只改 1–2 个具体问题，并与当前最佳版本或视觉靶标图用 `ob_frame({mode:"pair", regions:{edit:[x,y,w,h]}, ...})` 比对图像与 `diff`（相似度、亮度/色偏、变化范围 `changedBounds` 及 `edit`/`protect` 区域指标），未改到位或误伤保护区即回退。修改已有时间线用 `ops` 和 `expect:rev`，复看改动及前后衔接，再检查成片。无法查看时明确标明，切勿声称已完成视觉验收。
