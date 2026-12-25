# 评测

开发时手动运行，不进安装包。

## 质检准确率

`ob_inspect` 误判 `hard_fail` 会让 Agent 白白重拍，漏检会让坏镜头进成片。这里用已知答案的样片量这两件事。

```sh
node eval/qc/run.js                       # 用合成画面做底，约 100 条
node eval/qc/run.js --footage <文件夹>    # 用你自己的好素材做底（最多 12 条），自动加上各种毛病
node eval/qc/run.js --labels labels.json  # 用你自己判断过的真实素材
```

加 `--json` 输出完整结果，加 `--keep <文件夹>` 保留样片。

- 样片和答案在 `qc/samples.js`：每条好素材会做出 5 种必须重拍的、9 种要指出问题的，和 12 种看着像毛病其实没问题的（夜景、双闪电、快切、只有嘴在动等）。
- `labels.json` 每项写 `path`，坏素材加 `want`（应报的问题代码），必须重拍的加 `hard: true`，`allow` 列出也算合理的代码。变脸、口型和念错台词无法合成，要靠这种方式测。
- 真实素材和标注只留在本地，不要提交。

误报率取决于样片里各种情况的比例，只适合比较改动前后，不代表日常使用中的概率。

## Agent 任务集

量的是 Agent 用 OB-Nano 能不能把活干成，以及多花了多少调用。8 个任务的素材都是现做的，判分只看交付的文件。

```sh
node eval/agent/run.js prepare <文件夹> [--only id,id] [--voice Tingting]
node eval/agent/run.js score <文件夹> [--json]
```

1. `prepare` 在 `<文件夹>/work/<任务>` 建好项目，并列出每个任务要对 Agent 说的话（`prompt`）、环境变量（`env`）和启动命令（`command`）。
2. 每个任务开一个全新会话，在它自己的项目文件夹里做。MCP 客户端把 `command` 加上 `mcp` 当作服务器；不装 MCP 的在后面加 `call <工具> -`。两种方式都会记下每次调用。
3. 答案和调用记录在 `<文件夹>/private`，不要让 Agent 看到，也不要让它读 `eval/agent/tasks.js`。
4. `score` 给出是否合格、调用次数、失败和重复的调用、回执大小。Token 和总耗时以宿主显示的为准。

- 两个口播任务用本机的配音引擎录音，字幕要靠 Whisper；`--voice` 指定音色。片尾标题要有 Chrome。
- 同一个任务每次结果会有出入，比较改动前后时每种模型至少跑 5 次。
- 跑任务会真实调用模型、消耗额度，所以不进 CI。CI 只确认任务能用工具做完、判分正确。
