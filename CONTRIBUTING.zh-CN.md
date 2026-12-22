# 参与 OpenBacklot Nano (OB-Nano) 贡献

[English](CONTRIBUTING.md)

感谢你参与 OB-Nano 的开发与改进。所有功能都必须遵守**跨 Agent 平台、无控制台、无数据库、零 npm 运行时依赖**的铁律。

## 协作流程

- **外部贡献者（Fork + PR）**：Fork `dboy1981/ob-nano`，基于最新 `main` 切出功能分支，跑通全部本地检查后提交 Pull Request。
- **团队成员**：基于最新 `main` 开任务分支，跑通全部本地检查后推送并提交 Pull Request。三个系统的 CI 通过且至少一位队友批准后才能合并，不直接推送 `main`。仓库管理员在必要时可以跳过 PR，但仍须先通过全部本地检查。

## 不懂 GitHub 也能参与

你负责说清问题和确认结果，AI Agent（Cindy、Claude Code、Codex 等）负责建 Issue、写代码、测试和提 PR。

第一次使用前，请项目管理员帮你准备好：GitHub 账号、本仓库的写权限，以及在 Agent 里打开本项目并登录 GitHub。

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
