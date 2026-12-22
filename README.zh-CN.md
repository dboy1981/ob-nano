# OpenBacklot Nano（OB-Nano）

[English](README.md)

**无控制台、无数据库、无状态机、零 npm 运行时依赖的跨 Agent 平台纯 MCP 短剧视频引擎 + 轻型本地 `grep + LLM wiki` 辅助记忆。**

OB-Nano 把对话记忆、任务规划、多子 Agent 并发与云端生图/生视频 API 彻底还给 Agent 平台（Claude Code、Codex、Cursor、Antigravity、OpenCode、Cindy Desktop、DeepSeek Harness 及任意标准 MCP 客户端），只专注做好两件事：
1. **确定性、电影级、极致省 Token 的本地音视频内核**（Node.js 22.13+ & FFmpeg）。
2. **跨平台共享的轻型本地 `grep + LLM wiki` 辅助记忆（`ob_wiki`）**：严格隔离**随包发布的只读系统 Wiki（`system-wiki/`）**与**用户自用/项目本地可写 Wiki（`~/.ob-nano/wiki` + `.ob-wiki/`）**；支持偏好、非敏感配置、制作记录与自沉淀 Skill，可见可改可忘、内置密钥拦截，并通过构建与 CI 闸门彻底杜绝用户数据或测试数据混入发版包。

## 8 个原子 MCP 工具（Schema 总计仅 ~3.1 KB）

| 工具 | 职责 |
|---|---|
| `ob_env` | 探测 FFmpeg/ffprobe、实测硬件编码器（自动回退 `libx264`）、`wikiDir`、可选 Whisper / Chrome / TTS |
| `ob_wiki` | 轻型本地 `grep + LLM wiki` 记忆（`index \| search \| read \| write \| forget \| lint`），支持正则/标签/工作区同步检索与密钥拦截 |
| `ob_compile` | 纯函数分镜静检、多模型提示词编译（Seedance/Kling/Veo/Vidu/Hailuo）、降本分层与 DAG 并发波次排期 |
| `ob_inspect` | 批量 L1 机器质检（`-xerror` 解码/黑场/闪烁/冻帧/响度/可选转写）→ `ok \| auto_trim \| hard_fail` + 单张多镜联系表 JPEG |
| `ob_frame` | 精准抽尾帧 PNG、定时/微距裁切帧、24kHz 角色音色样本、2×2/3×3 宫格无损切分、A/B 对照图与切点微切片 |
| `ob_fix` | 零费用本地 FFmpeg 微创救镜（护语音 `autoTrim`、裁切、删坏段、跨版带音频主轨 `splice`、变速、推进、色彩拉齐），绝不覆写原片 |
| `ob_synth` | 零视频 API 合成：2.5D 运镜、无头 Chrome 1080p HTML 动效卡、Animatic、离线 TTS、程序化配乐与音效 |
| `ob_render` | 声明式 `timeline.json` 单遍硬件加速渲染（J/L-Cut、转场、电影调色、-16 LUFS + BGM 压低、VAD 对齐字幕 SRT/ASS、剪映/FCPXML/OTIO 导出）+ 渲染后自动验收 |

## 快速上手（无需 `npm install`）

前置环境：**Node.js 22.13+** 与 **FFmpeg / ffprobe**。

```sh
git clone https://github.com/dboy1981/ob-nano.git
cd ob-nano

# 体检运行环境、FFmpeg、硬件编码器与 Schema 体积
node bin/ob-nano.js host doctor

# 生成任意 Agent 平台的标准 MCP 配置
node bin/ob-nano.js host config claude-code
node bin/ob-nano.js host config codex
node bin/ob-nano.js host config cursor
node bin/ob-nano.js host config antigravity

# 或一键安全合并配置（自动备份原文件）
node bin/ob-nano.js host setup claude-code
```

### 直接用 CLI 维护本地 Wiki 记忆

```sh
node bin/ob-nano.js wiki write --category preferences --slug video-style --title "默认短剧口径" --tags video,aspect --body "默认 9:16 竖屏，Seedance 2.5，沿用原声不加额外配乐。"
node bin/ob-nano.js wiki index
node bin/ob-nano.js wiki search "Seedance"
node bin/ob-nano.js wiki lint
```

### 双端极薄插件构建与本地验证

所有功能均基于标准 MCP stdio 跨平台一致；Cindy（`.cindy`）与 DeepSeek Harness（`.zip`）仅保留最薄转发壳：

```sh
python3 .github/scripts/check-distribution.py source
npm run build:cindy -- --no-bump
npm run build:deepseek
npm test -- --test-concurrency=2
```

## 许可证

[MIT](LICENSE)
