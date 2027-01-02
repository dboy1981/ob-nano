# 参与 OpenBacklot Nano (OB-Nano) 贡献

[English](CONTRIBUTING.md)

感谢你参与 OB-Nano 的开发与改进。所有功能都必须遵守**跨 Agent 平台、无控制台、无数据库、零 npm 运行时依赖**的铁律。

## 协作流程

- **外部贡献者（Fork + PR）**：Fork `dboy1981/ob-nano`，基于最新 `main` 切出功能分支，跑通全部本地检查后提交 Pull Request。
- **团队成员**：基于最新 `main` 开任务分支，跑通全部本地检查后推送并提交 Pull Request。三个系统的 CI 通过且至少一位队友批准后才能合并，不直接推送 `main`。仓库管理员提的 PR 在三个系统的 CI 通过后自动合并，无需等待批准。仓库管理员在必要时可以跳过 PR，但仍须先通过全部本地检查。

## 不懂 GitHub 也能参与

你负责说清问题和确认结果，AI Agent（Cindy、Claude Code、Codex 等）负责建 Issue、写代码、测试和提 PR。

第一次使用前，你只需要准备两样，其余交给 Agent：

1. 在 [github.com](https://github.com/signup) 注册一个账号。
2. 把用户名发给项目管理员，请对方开通本仓库的写权限，然后在邮件或 GitHub 通知里接受邀请。没有写权限也能参与，Agent 会改用 Fork（你自己名下的一份副本）。

### 第一次：让 Agent 安装并登录 Git 和 GitHub CLI

Git 负责记录每次修改，GitHub CLI（命令名 `gh`）让 Agent 能替你建 Issue 和提 PR。每台电脑只需设置一次。

**1. 安装并登录。** 在 Agent 里新建对话，复制下面一段发送：

```text
我是新手，请帮我在这台电脑上装好 Git 和 GitHub CLI（gh），并登录 GitHub。
1. 先检查系统和已安装的版本，已经能用的不要重装。
2. 缺少的从官方渠道安装：Windows 用 winget；macOS 有 Homebrew 就用它，没有就用官方安装包；Linux 按官方说明安装。安装前告诉我要装什么，等我同意。
3. 用浏览器方式登录 github.com，Git 使用 HTTPS。把登录网址和一次性验证码发给我，等我在浏览器里完成。不要向我要密码或 Token。
4. 让 Git 使用 gh 的登录状态。如果还没设置提交姓名和邮箱，就用我的 GitHub 用户名和 GitHub 提供的 noreply 邮箱，不要公开我的真实邮箱；已有设置不要改。
5. 最后检查一遍，用大白话告诉我：Git 和 gh 的版本、登录的是哪个账号、还有没有要我做的事。
```

过程中你可能要做三件事：同意安装、在系统弹窗里输入电脑密码、在浏览器里登录 GitHub 并填写一次性验证码。电脑密码只填在系统弹窗里，验证码只填在 `https://github.com/login/device`，都不要发给别人。

**2. 下载项目。** 登录成功后，继续发送：

```text
请把 GitHub 项目 dboy1981/ob-nano 下载到我的电脑。
1. 先检查我有没有写权限。没有就先看看有没有待接受的邀请，有就提醒我接受；都没有再告诉我，并建议是否改用 Fork。
2. 放在容易找到的位置。如果已经有同名文件夹，停下来告诉我，不要覆盖。
3. 按 CONTRIBUTING.zh-CN.md 的“本地构建与测试”检查所需工具，缺少的列给我，我同意后再安装。
4. 完成后告诉我项目在哪个文件夹，以及怎么在你这里打开它。
```

看到类似下面的回复，就说明准备好了：

> Git 和 gh 已装好，当前登录账号是 `你的用户名`，项目在 `ob-nano` 文件夹里，可以开始了。

**遇到问题时**，把对应的话发给 Agent：

| 情况 | 直接发送 |
| --- | --- |
| 装完仍提示找不到 `git` 或 `gh` | 我已经重启了你，请重新检查 Git 和 gh 能不能用 |
| 验证码过期或浏览器没反应 | 请重新发起 GitHub 登录，给我新的验证码 |
| 登录了错误的账号 | 请告诉我现在登录的是哪个 GitHub 账号，并帮我换成 `我的用户名` |
| 提示没有权限（403 或 404） | 请检查我的账号、写权限和待接受的邀请，告诉我该找谁处理 |

<details>
<summary>想自己输入命令？</summary>

先安装：

- **Windows**（PowerShell）：运行下面两行，然后重新打开终端和 Agent。

  ```powershell
  winget install --id Git.Git -e --source winget
  winget install --id GitHub.cli -e --source winget
  ```

- **macOS**（已装 Homebrew）：`brew install git gh`。没有 Homebrew 时，运行 `xcode-select --install` 安装 Git，再从 [cli.github.com](https://cli.github.com) 下载 GitHub CLI 安装包。
- **Linux**：按 [Git](https://git-scm.com/downloads/linux) 和 [GitHub CLI](https://github.com/cli/cli/blob/trunk/docs/install_linux.md) 的官方说明安装。

再登录、检查并下载项目：

```sh
gh auth login --hostname github.com --git-protocol https --web
gh auth setup-git
gh auth status
gh repo clone dboy1981/ob-nano
```

没有写权限时，把最后一行换成 `gh repo fork dboy1981/ob-nano --clone`。

提交姓名和邮箱会公开显示。在 GitHub 的 [邮箱设置](https://github.com/settings/emails) 里可以找到 noreply 邮箱，替换下面的内容后运行：

```sh
git config --global user.name "你的用户名"
git config --global user.email "你的 noreply 邮箱"
```

</details>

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

### 平时怎么用：直接复制这些话

不用记 Git 或 `gh` 命令，在项目对话里发送对应的话即可：

| 你想做什么 | 直接发送 |
| --- | --- |
| 看看现在到哪一步 | 用大白话告诉我：我在哪个分支、改了什么、有没有提交和推送、下一步做什么 |
| 看看有哪些任务 | 列出还没解决的 Issue，用一句话说明每个，并推荐适合新手的 |
| 接手一个任务 | 处理 Issue #编号，先给我方案，确认后再改，完成后提交 PR，不要合并 |
| 同步最新版本 | 把最新的 main 同步到我的分支，保留我的改动，有冲突先解释再处理 |
| 查看 PR 进度 | 看看 PR #编号 的自动检查和审查意见，告诉我还差什么 |
| 处理红色的检查 | 找出 PR #编号 检查失败的原因，修好并重新测试后推送，不要合并 |
| 处理队友的意见 | 逐条处理 PR #编号 的审查意见，不成立的说明理由，改完推送，不要合并 |
| 想撤销改动 | 先列出会撤销哪些改动，等我确认，不要直接删除 |

### 常见词和求助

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
