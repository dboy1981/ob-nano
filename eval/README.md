# 评测

开发时手动运行，不进安装包。

## 质检准确率

`ob_inspect` 误判 `hard_fail` 会让 Agent 白白重拍，漏检会让坏镜头进成片。这里用已知答案的样片量这两件事。

```sh
node eval/qc/run.js                       # 用合成画面做底，约 100 条
node eval/qc/run.js --footage <文件夹>    # 用你自己的好素材做底（最多 12 条），自动加上各种毛病
node eval/qc/run.js --labels labels.json  # 用你自己判断过的真实素材
node eval/qc/run.js compare base.json cand.json [--json] [--fail-on-regression] # 对比改动前后的漏检与误报变化
```

加 `--json` 输出完整结果，加 `--keep <文件夹>` 保留样片。

- 样片和答案在 `qc/samples.js`：每条好素材会做出 5 种必须重拍的、9 种要指出问题的，和 12 种看着像毛病其实没问题的（夜景、双闪电、快切、只有嘴在动等）。
- `labels.json` 每项写 `path`，坏素材加 `want`（应报的问题代码），必须重拍的加 `hard: true`，`allow` 列出也算合理的代码。变脸、口型和念错台词无法合成，要靠这种方式测。
- 真实素材和标注只留在本地，不要提交。

误报率取决于样片里各种情况的比例，只适合比较改动前后，不代表日常使用中的概率。

## Agent 任务集

量的是 Agent 用 OB-Nano 能不能把活干成，以及多花了多少调用。14 个任务的素材都是现做的，判分只看交付的文件。

```sh
node eval/agent/run.js prepare <文件夹> [--only id,id] [--voice Tingting]
node eval/agent/run.js score <文件夹> [--json]
node eval/agent/run.js compare <基准.json|目录> <候选.json|目录> [--json] [--fail-on-regression]
```

1. `prepare` 在 `<文件夹>/work/<任务>` 建好项目，并列出每个任务要对 Agent 说的话（`prompt`）、环境变量（`env`）和启动命令（`command`）。
2. 每个任务开一个全新会话，在它自己的项目文件夹里做。MCP 客户端把 `command` 加上 `mcp` 当作服务器；不装 MCP 的在后面加 `call <工具> -`。两种方式都会记下每次调用。
3. 答案和调用记录在 `<文件夹>/private`，不要让 Agent 看到，也不要让它读 `eval/agent/tasks.js`。
4. `score` 给出是否合格、调用次数、失败和重复的调用、回执大小。Token 和总耗时以宿主显示的为准。

- 偏心主体任务对成片做 8 次中心颜色抽样，同时检查竖屏、时长、音轨和实际字节数。
- 三个口播任务用本机的配音引擎录音，其中两个字幕任务需要 Whisper；`--voice` 指定音色。片尾标题要有 Chrome。
- 同一个任务每次结果会有出入，比较改动前后时每种模型至少跑 5 次。
- 跑任务会真实调用模型、消耗额度，所以不进 CI。CI 只确认任务能用工具做完、判分正确。

## 口播视觉专项与盲评

`node eval/agent/run.js prepare <新目录> --only visual-direction` 生成四句口播和两段示意插镜。用上面的 score 命令检查成片。每句中点抽帧核对证据颜色、顺序、右上位置、相对面积、左下主体和首尾画面。另查时长、原声能量包络和时间线文字负担。抽样会漏掉短暂遮挡，原声能量相似也不保证逐字一致。

真实观感需要单独盲评。把同一份文案、素材和音轨复制到两份独立工程，保持模型、画幅、时长上限和生成预算一致。两个全新会话各用一个版本的 Skill，保存最终 MP4。每次比较用一个新目录。

```sh
node eval/agent/blind.js old.mp4 new.mp4 pair01           # 口播视觉盲评（默认）
node eval/agent/blind.js old.mp4 new.mp4 pair02 --drama   # 短剧视听盲评（调度/反应镜/声画/克制）
node eval/agent/blind.js summarize pair01 pair02 [--json] # 汇总多组盲评结果
```

命令随机分配 A、B，去掉容器元数据与章节，保留首条视频和可选首条音频。字幕若是评审内容，应先烧进画面。确保画面和声音没有透露版本。仅向评审提供 `pair01/review`，其中有两条视频和八项问卷。先静音复述，再开声音评时机，写下时间点和理由后才打开 `pair01/key.json`。1 和 2 对应命令里的第一个和第二个输入。多轮汇总各项胜、平、负和主要误读，保留样本数与制作成本。技术检查通过不能替代观众评价。

## Skill 路由正负样本集

防止随着 Skill 数量增加出现误触发或串台。用例与脚本在 `eval/skills/`，覆盖全部公开 Skill 的正例（`should_trigger`）、反例（`should_not_trigger`）与边界样本（`edge_case`）。

```sh
node eval/skills/run.js validate                   # 校验全部 Skill 反触发声明与正负样本覆盖
node eval/skills/run.js prompts                    # 导出不含答案的盲测提示词，交给任意 Agent 平台跑路由
node eval/skills/run.js score answers.json --json  # 对 Agent 实际加载的 Skill 记录离线判分
```
