# 参与 OpenBacklot Nano (OB-Nano) 贡献

[English](CONTRIBUTING.md)

感谢你参与 OB-Nano 的开发与改进。所有功能都必须遵守**跨 Agent 平台、无控制台、无数据库、零 npm 运行时依赖**的铁律。

## 协作流程

- **外部贡献者（Fork + PR）**：Fork `dboy1981/ob-nano`，基于最新 `main` 切出功能分支，跑通全部本地检查后提交 Pull Request。
- **内部开发**：在独立任务分支开发；完成并通过全量构建、路径校验与测试后，直接提交 Git 合并回 `main`（远端协作同样支持 PR + CI + CodeRabbit 自动审核）。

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
