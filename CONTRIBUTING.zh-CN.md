# 参与 OpenBacklot Nano (OB-Nano) 贡献

[English](CONTRIBUTING.md)

感谢你参与 OB-Nano 的开发与改进。所有功能都必须遵守**跨 Agent 平台、无控制台、无数据库、零 npm 运行时依赖**的铁律。

## 协作流程

- **外部贡献者（Fork + PR）**：Fork `dboy1981/ob-nano`，基于最新 `main` 切出功能分支，跑通全部本地检查后提交 Pull Request。
- **团队成员**：基于最新 `main` 开任务分支，跑通全部本地检查后推送并提交 Pull Request。三个系统的 CI 通过且至少一位队友批准后才能合并，不直接推送 `main`。仓库管理员在必要时可以跳过 PR，但仍须先通过全部本地检查。

## 不懂 GitHub 也能参与

你负责说清问题和确认结果，AI Agent（Cindy、Claude Code、Codex 等）负责建 Issue、写代码、测试和提 PR。

第一次使用前，请项目管理员帮你准备好：GitHub 账号、本仓库的写权限，以及在 Agent 里打开本项目并登录 GitHub。

### 第一次：让 Agent 在本地开分支

分支是一份单独的草稿，在上面怎么改都不影响正式版。每个任务用一个新分支，动手前先开好。

在 Agent 里打开本项目，复制下面一段，填上要做的事再发送：

```text
我第一次参与这个项目，不懂 Git。请帮我在本地开一个分支，先不要改代码，也不要推送。
我要做的事：……
1. 先检查有没有未提交的改动。有就停下来告诉我，不要删除或覆盖。
2. 获取最新的 main，从它开一个新分支，名字用 feat/（新功能）、fix/（修问题）或 docs/（改文档）开头，后面接简短英文。如果你已经为这个任务准备了独立分支，就直接用。
3. 完成后用大白话告诉我：分支叫什么、在哪个文件夹、是不是基于最新的 main。
```

Agent 回复类似下面这样，就说明开好了：

> 分支 `fix/subtitle-delay` 已建好，在 `ob-nano` 文件夹里，基于最新的 `main`，还没有改动任何文件。

如果它说当前还在 `main` 上，就回复“先开分支，不要直接改 main”。分支开好后，在同一个对话里继续下面的第 1 步。此时分支只在你的电脑上，提交 PR 时 Agent 才会把它上传到 GitHub。

<details>
<summary>想自己输入命令？</summary>

在项目文件夹里依次运行，把 `fix/subtitle-delay` 换成你的分支名：

```sh
git status --short --branch
git fetch origin main
git switch --no-track -c fix/subtitle-delay origin/main
git branch --show-current
```

第一条命令如果列出了改动的文件，先处理好再继续。最后一条显示你的分支名，就表示成功。使用 Fork 时，先在 GitHub 上点 **Sync fork**，再运行这些命令。

</details>

### 每次任务：四步完成

**第 1 步：说出问题或想法。** 复制下面一段，填上内容发给 Agent：

```text
我不懂 GitHub，请带我走完流程。
我在做：……
我希望：……
现在的情况：……
先整理成 Issue 给我确认，再解决并提交 PR，不要合并。
```

**第 2 步：确认 Agent 理解对了。** 它会先给你看整理好的问题，不对就直接说哪里不对。

**第 3 步：试一下结果。** 按 Agent 给的方法亲自试。不满意就继续说，例如“字幕还是慢了半秒”。

**第 4 步：把 PR 链接发给审查的队友。** 队友批准后由负责人合并，你的工作就完成了。

| 你会看到的词 | 可以理解为 |
| --- | --- |
| Issue | 一张任务单，写明要解决什么 |
| 分支 | 一份单独的草稿，改坏了也不影响正式版 |
| PR | “我改好了，请检查”的申请 |
| CI | 自动检查，绿色表示通过，红色表示有问题 |
| 合并 | 把草稿放进正式版 |

看到红色、报错或看不懂的内容时，把链接或截图发给 Agent，说“用大白话解释，并告诉我要不要做什么”。

## 本地构建与测试

零第三方 npm 依赖，无需 `npm install`。前置环境：Node.js 22.13+、`ffmpeg`、`ffprobe`（打包用内置的 zip 写入器，不需要 `zip` 命令；校验脚本需要 Python 3）。

```sh
python3 .github/scripts/check-distribution.py source
npm run build:cindy -- --no-bump
npm run build:deepseek
npm test -- --test-concurrency=2
```

## 隐私与安全

- 严禁提交凭据、`.env`、本机路径、私有素材、本地 Wiki（`.ob-wiki/`、`.ob-nano/`）或内部文档（`doc/`、`docs/`）。
- 所有测试必须在临时目录离线运行，不依赖付费模型或个人机器环境。

## 许可证

提交贡献即表示同意按项目的 [MIT 许可证](LICENSE) 发布。
