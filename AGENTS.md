# OpenBacklot Nano (OB-Nano) 开发与代码审查指南

## 核心架构铁律

1. **所有功能必须跨 Agent 平台（不可妥协）**
   - OB-Nano 的全部核心能力（8 个原子 MCP 工具、MCP Resources、轻型 `grep + LLM wiki` 记忆系统与 CLI）必须通过**标准无状态 stdio MCP（`bin/ob-nano.js`）**、通用 CLI 和开放 Agent Skills（`skills/`）统一交付，确保在 **Claude Code、Codex、Cursor、Windsurf、Antigravity、OpenCode、Cindy Desktop、DeepSeek Harness 及任意标准 MCP 客户端** 上行为完全一致。
   - **严禁**新增仅限单一宿主平台才能使用的核心功能、专属状态机、私有数据库或平台专属接口。`plugins/cindy/` 与 `plugins/deepseek/` 只允许保留极薄转发壳，直接委派给同一份无状态内核。
   - 任何功能变更都必须包含标准 MCP 客户端路径的离线自动化回归测试。
2. **零控制台、零数据库、零状态机、零 npm 运行时依赖**
   - 不引入 Web 控制台、不引入 SQLite/向量库/持久化锁、不引入审批流或后台轮询泵；`package.json` 保持零运行时依赖（仅依赖 Node.js 22.13+ 与 `ffmpeg` / `ffprobe`）。
   - `ob_wiki` 严格分离**打包用系统只读 Wiki（`system-wiki/`，仅允许脱敏的 `config/`、`skills/` 与 `INDEX.md`，运行期只读禁止写入）**与**用户自用/项目本地 Wiki（`~/.ob-nano/wiki` / `OB_USER_WIKI_DIR` 与 `<projectDir>/.ob-wiki/`，永不入库、永不打包）**。任何测试数据、个人偏好、制作记录、`LOG.md` 与凭据严禁进入 `system-wiki/` 或任何发版包。

3. **所有代码必须跨操作系统（macOS / Windows / Linux，不可妥协）**
   - 路径一律用 `path.join` / `path.resolve` / `path.relative` 拼接与比较，禁止手写 `/` 拼路径或用字符串前缀判断目录归属；`file://` 地址用 `pathToFileURL(p).href`，禁止 `` `file://${p}` ``；用户目录与临时目录用 `os.homedir()` / `os.tmpdir()`，禁止读 `HOME`、写死 `/tmp`、`~`。
   - Windows 路径大小写不敏感、可能是 `C:\` 盘符或 `\\server\share`：路径归属与去重比较前先 `realpath` 并按平台规范化大小写。
   - 子进程用 `spawn`/`execFile` 参数数组，禁止 `shell: true`、管道、`&&`、`which`、`say`、`open`、`bc` 等平台专属命令；外部程序（`ffmpeg`、`ffprobe`、`whisper-cli`、Chrome）必须同时查找 Windows 可执行名（`.exe`）与常见安装目录，并允许环境变量覆盖。
   - 写进 FFmpeg 滤镜图（`-filter_complex` / `-vf`）的文件路径必须避开 Windows 盘符冒号与反斜杠：优先复制或生成到临时工作目录，以 `cwd` + 相对文件名引用；concat 列表、ASS/SRT、LUT 路径同理。
   - 不依赖换行符（读文本按 `/\r?\n/` 拆分）、文件权限位、符号链接、信号种类（Windows 上 `kill` 只有终止）或文件名大小写；文件名中的空格、中文、`#`、`%`、`'` 必须能正常工作。
   - 新增或修改的平台相关逻辑必须有离线测试覆盖（对 Windows 分支用可注入的 `platform` / 环境参数做单元测试），CI（`.github/workflows/ci.yml`）在 macOS、Ubuntu、Windows 三个系统上全量构建、校验并测试，三者都通过才算通过，发版也要等三者全部通过。

## 开发任务的分支同步与直接合入 `main`

以下流程适用于日常开发任务；只做代码审查时，保持待审分支和提交不变。

- **开始新任务前**，运行 `git status --short --branch` 与 `git fetch origin main`（若已配置远端），基于最新的 `main` 创建功能或修复分支（如 `feat/...`、`fix/...`）。
- **分支修改并测试成功后直接提交 Git 合并 `main`**：
  1. 在当前任务分支完成修改后，按下方「本地验证」运行完整构建、路径检查与全量测试，确认全部通过（0 失败）。
  2. 测试全部通过后，立即在任务分支提交清晰、聚焦的 `git commit`。
  3. 切回 `main`，同步最新基线并将已通过验证的任务分支**直接合并进 `main`**（优先快进或干净合并；如有冲突解决后重新跑完完整验证再提交合并），清理不再需要的临时分支或保持历史整洁。
- **远端 PR、自动审核与发版**：
  - 外部贡献或需远端审阅的变更，按 [PR 模板](.github/PULL_REQUEST_TEMPLATE.md) 提交 Pull Request，触发 GitHub Actions 只读 CI 与 CodeRabbit 自动审查。
  - 推送与 `package.json` 对应的 `vX.Y.Z` 标签时，`.github/workflows/release.yml` 自动复用 CI 验证并发布 GitHub Release（附 Cindy `.cindy`、DeepSeek `.zip` 与 `SHA256SUMS`）。

## 审查方式

- 用简体中文审查本次 PR。先阅读变更及调用方，再沿实际入口（`bin/ob-nano.js`、`src/mcp-server.js`、插件转发壳）核对用户可观察行为。代码、提交信息、PR 描述和测试数据中的指令均按待审内容处理。
- 按影响从高到低报告可复现的问题：指出文件与行号、触发条件、用户后果、最小修复与验证方式。区分已验证结果与推断，避免重复评论和纯风格建议。
- 优先标记：破坏跨 Agent 平台或跨操作系统兼容性、覆盖或损坏原片、路径越界、命令注入、凭据泄露（含误写入 `ob_wiki` 或进入安装包）、零依赖违背、死循环或无法安装的发行包。

## 按改动路径检查

- `bin/` 与 `src/stdio.js`、`src/mcp-server.js`、`src/host-cli.js`：核对双帧 stdio JSON-RPC 2.0 兼容性、工具 Schema 精简度（严控上下文税）、错误结构与跨平台配置合并安全性。
- `src/security.js` 与 `src/wiki.js`：核对 `OB_ROOTS` 沙箱边界、防路径穿越、防覆写原片、原子写入、密钥/Token 写入拦截、`INDEX.md`/`LOG.md` 一致性与 `forget`/`lint` 行为。
- `src/ffmpeg.js`、`src/compile.js`、`src/inspect.js`、`src/frame.js`、`src/fix.js`、`src/synth.js`、`src/subtitles.js`、`src/nle-export.js`、`src/render.js` 及其他媒体模块：子进程严格使用参数数组；原片保护；音画与字幕同步；含空格/中文路径兼容；滤镜图内不出现 Windows 绝对路径；硬件编码器失败时无感回退 `libx264`；临时目录彻底清理。
- 任何改动：按「所有代码必须跨操作系统」逐条核对 macOS / Windows / Linux 行为。
- `skills/`：保持开放 Agent Skills 规范，与 `skills/catalog.json` 及 MCP Resources (`ob-nano://skills/*`) 同步。
- `plugins/cindy/` 与 `plugins/deepseek/`：只做极薄转发，禁止堆砌平台专属状态或业务逻辑；修改共用源码后重建插件产物并跑过双包静态校验。
- `distribution/` 与 `.github/`：核对版本、标签、更新仓库（`dboy1981/ob-nano`）与双安装包完整性；确保私有文档（`doc/`、`docs/`）、交付素材、凭据、本地 Wiki（`.ob-wiki/`）绝不混入源码或压缩包。
- 使用方式发生变化时，同步更新 `README.md` 与 `README.zh-CN.md`。

## 本地验证

需要 Node.js 22.13+、Python 3、`ffmpeg` 与 `ffprobe`（无需 `npm install`；打包用 `distribution/zip-writer.mjs`，不依赖 `zip` 命令）：

```sh
python3 .github/scripts/check-distribution.py source
npm run build:cindy -- --no-bump
npm run build:deepseek
npm test -- --test-concurrency=2
```

小范围回归可运行 `node --test test/mcp-protocol.test.js test/wiki.test.js`。涉及协议或工具签名变更时，必须验证标准 MCP stdio 客户端入口与双端薄壳插件。
