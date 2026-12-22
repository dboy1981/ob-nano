# OpenBacklot Nano (OB-Nano)

[简体中文](README.zh-CN.md)

**Stateless, zero-database, zero-console, zero-npm-dependency MCP video production engine + lightweight local `grep + LLM wiki` memory for any AI Agent platform.**

OB-Nano hands dialogue, planning, concurrency, and external AI image/video APIs back to your Agent platform (Claude Code, Codex, Cursor, Antigravity, OpenCode, Cindy Desktop, DeepSeek Harness, or any standard MCP client) and focuses strictly on two things:
1. **Deterministic, cinema-grade, token-efficient media tooling** powered by Node.js 22+ and FFmpeg.
2. **A lightweight local `grep + LLM wiki` memory (`ob_wiki`)** with strict separation between the **packaged read-only System Wiki (`system-wiki/`)** and your **personal writable User/Project Wiki (`~/.ob-nano/wiki` + `.ob-wiki/`)** — shared across every Agent platform, visible, editable, forgettable, secret-guarded, and CI-verified so user/test data never leaks into releases.

## 8 Atomic MCP Tools (~3.1 KB total schema)

| Tool | Purpose |
|---|---|
| `ob_env` | Probe FFmpeg/ffprobe, verified hardware encoder (`h264_videotoolbox` / `h264_nvenc` / `libx264`), `wikiDir`, optional Whisper / Chrome / TTS |
| `ob_wiki` | Lightweight local `grep + LLM wiki` (`index \| search \| read \| write \| forget \| lint`) for preferences, non-sensitive config, production logs, skills, and entities |
| `ob_compile` | Pure-function storyboard lint, multi-model prompt compiler (`seedance`, `kling`, `veo`, `vidu`, `hailuo`), zero-API tiering, and DAG concurrent `waves` |
| `ob_inspect` | Batch L1 deterministic QC (`-xerror`, black/flicker/freeze/LUFS/optional Whisper) → `ok \| auto_trim \| hard_fail` + 1 multi-clip JPEG contact sheet |
| `ob_frame` | Extract tail PNG, timed/cropped frames, 24kHz voice samples, 2×2/3×3 grid slicing, A/B comparison pairs, and cut seam micro-clips |
| `ob_fix` | Zero-cost FFmpeg micro-surgery (speech-safe `autoTrim`, `trim`, `cuts`, cross-take `splice` with `audioMaster`, `speed`, `zoomEnd`, `colorRef`) |
| `ob_synth` | Zero-video-API synthesis: 2.5D motion, headless Chrome HTML cards, animatic, offline TTS, procedural score, and SFX |
| `ob_render` | Declarative `timeline.json` single-pass hardware-accelerated render (J/L-cut, transitions, film look, -16 LUFS + BGM ducking, VAD SRT/ASS, FCPXML/OTIO/Jianying) + post-flight verification |

## Quick Start (Zero `npm install`)

Prerequisites: **Node.js 22.13+** and **FFmpeg / ffprobe**.

```sh
git clone https://github.com/dboy1981/ob-nano.git
cd ob-nano

# Check local runtime, FFmpeg, hardware encoder, and MCP schema budget
node bin/ob-nano.js host doctor

# Print ready-to-use MCP config for your Agent platform
node bin/ob-nano.js host config claude-code
node bin/ob-nano.js host config codex
node bin/ob-nano.js host config cursor
node bin/ob-nano.js host config antigravity

# Or safely merge into your client config (creates a backup first)
node bin/ob-nano.js host setup claude-code
```

### Direct CLI Access to Local Wiki Memory

```sh
node bin/ob-nano.js wiki write --category preferences --slug video-style --title "Default Video Style" --tags video,aspect --body "Default to 9:16 portrait, Seedance 2.5, original audio without extra BGM."
node bin/ob-nano.js wiki index
node bin/ob-nano.js wiki search "Seedance"
node bin/ob-nano.js wiki lint
```

### Thin Platform Plugins (Cindy & DeepSeek Harness)

Every feature works identically via standard MCP stdio. Thin packaging wrappers for Cindy Desktop (`ob-nano-<ver>.cindy`) and DeepSeek Harness (`dsh-plugin-ob-nano-<ver>.zip`) are built from the exact same core:

```sh
npm run build:cindy -- --no-bump
npm run build:deepseek
npm test -- --test-concurrency=2
```

## License

[MIT](LICENSE)
