---
name: ob-nano-setup
description: Install OpenBacklot Nano (OB-Nano) on this computer and connect it as a stdio MCP server to the current agent (Claude Code, Codex, Cursor, Antigravity, OpenCode, Claude Desktop, or any MCP client). Use when the user asks to install, connect, update, verify, or uninstall OB-Nano. Not for editing media, writing scripts, or rendering timelines once OB-Nano is already connected.
---

# Install and Connect OB-Nano

Run every step on the computer where the user keeps their footage. OB-Nano is a zero-npm-dependency Node.js program, so installing it is: check prerequisites → get the code → verify → register the MCP server → restart and confirm.

**Cindy Desktop or DeepSeek Harness?** Don't use this flow. Point the user to the plugin packages on https://github.com/dboy1981/ob-nano/releases/latest:
- Cindy Desktop: import `ob-nano-<version>.cindy` under **Plugins** and enable OpenBacklot Nano.
- DeepSeek Harness: extract `dsh-plugin-ob-nano-<version>.zip` to a permanent folder, then **Plugins → Add plugin → Install third-party plugin**, pick the `dsh-plugin-ob-nano` folder containing `package.json`, and enable it.

Both plugins run on the host's own Node.js runtime but still need FFmpeg (step 1).

## 1. Check prerequisites

Run `node --version`, `ffmpeg -version` and `ffprobe -version`. Required: Node.js **22.13.0 or newer**, plus `ffmpeg` and `ffprobe` on `PATH`.

If something is missing, tell the user what is missing and which command you would run, and install only after they agree:

| System | Node.js | FFmpeg (includes ffprobe) |
|---|---|---|
| macOS (Homebrew) | `brew install node` | `brew install ffmpeg` |
| Windows (winget) | `winget install OpenJS.NodeJS.LTS` | `winget install Gyan.FFmpeg` |
| Debian / Ubuntu | `nvm install 22` (or NodeSource) | `sudo apt install ffmpeg` |

Open a new shell after installing so `PATH` is refreshed, then re-check.

## 2. Get the code

Default install folder: `~/.ob-nano/app` (Windows: `%USERPROFILE%\.ob-nano\app`). Use another folder if the user names one, but never a temp or Downloads folder: the MCP config points at it by absolute path. Below, `<OB_DIR>` means the absolute path of this folder.

- `<OB_DIR>` already contains an OB-Nano checkout → `git -C <OB_DIR> pull --ff-only`
- Otherwise → `git clone --depth 1 https://github.com/dboy1981/ob-nano.git <OB_DIR>`
- No `git` → download https://github.com/dboy1981/ob-nano/archive/refs/heads/main.zip and extract it so that `<OB_DIR>/bin/ob-nano.js` exists.

Do not run `npm install`; there are no runtime dependencies.

## 3. Verify

```sh
node <OB_DIR>/bin/ob-nano.js host doctor
```

It prints JSON and exits non-zero when not ready. `connected` lists the clients already set up and the folders each may use. `"ok": true` means ready. Otherwise read `media.ffmpeg` / `media.ffprobe` and go back to step 1. A `media.hwEncoder` of `libx264` is a normal software fallback, not an error.

## 4. Connect to the agent

Connect the client that is running you unless the user names another one.

| Client | Command |
|---|---|
| Claude Code | `claude mcp add --scope user ob-nano -- node --no-warnings <OB_DIR>/bin/ob-nano.js mcp` (without the `claude` CLI: `node <OB_DIR>/bin/ob-nano.js host setup claude-code`) |
| Codex | `node <OB_DIR>/bin/ob-nano.js host setup codex` → `$CODEX_HOME/config.toml` or `~/.codex/config.toml` |
| Cursor | `node <OB_DIR>/bin/ob-nano.js host setup cursor` → `~/.cursor/mcp.json` |
| Antigravity | `node <OB_DIR>/bin/ob-nano.js host setup antigravity` → `~/.gemini/antigravity/mcp_config.json` |
| OpenCode | `node <OB_DIR>/bin/ob-nano.js host setup opencode` → `~/.config/opencode/opencode.json` |
| Claude Desktop | `node <OB_DIR>/bin/ob-nano.js host setup claude-desktop` |
| Any other MCP client | `node <OB_DIR>/bin/ob-nano.js host config generic` prints an `mcpServers` JSON entry; add it to that client's MCP config, or merge it with `host setup generic --file <config.json>` |

- `host setup` copies an existing config to `<file>.bak-<timestamp>` first, then replaces only the `ob-nano` entry. Tell the user the backup path it reports. If it says the file is not valid JSON, stop and show the error instead of hand-editing.
- `host config <client>` prints the same snippet without writing anything, for users who want to review first.
- To keep the memory wiki somewhere other than `~/.ob-nano/wiki`, append `--wiki-dir <path>` to `host config` / `host setup`.
- By default OB-Nano can read and write files anywhere the user can. To limit it to certain folders, append `--roots "<folder>"` (several folders: separate with `:` on macOS/Linux, `;` on Windows). Offer this when the agent runs unattended or handles footage from others. Include every folder that holds footage, music or output; anything else fails with `FORBIDDEN`. Running `host setup` again keeps this limit and other settings of the entry; to lift it, delete `OB_ROOTS` from the config file. With `claude mcp add`, pass `--env OB_ROOTS=<folders>` instead. `ob_env` shows the active limit as `roots` (`null` = no limit).
- If the client drops tool calls after a fixed time, set `OB_CALL_LIMIT_SEC` to that many seconds in the entry's `env`: long checks and renders then return `pending: true` in time instead of being lost.
- The config calls `node` by name. GUI apps (Claude Desktop, Cursor, Antigravity) started from the Dock or Start menu may not see a Node.js installed through nvm or Homebrew. If the server fails to start there, replace `"command": "node"` with the absolute path from `command -v node` (Windows: `(Get-Command node).Source`).
- Never put API keys or tokens into the MCP config. OB-Nano needs none.

## 5. Restart and confirm

Clients load MCP servers at startup, so ask the user to restart the client or open a new session. Afterwards, confirm that the 8 tools `ob_env`, `ob_wiki`, `ob_compile`, `ob_inspect`, `ob_frame`, `ob_fix`, `ob_synth` and `ob_render` are listed, then call `ob_env` and check `ready: true`. If you can't restart the client yourself, tell the user exactly what to do and to come back with "check OB-Nano".

## 6. Optional: workflow skills

`npx skills add dboy1981/ob-nano` installs all OB-Nano skills (`ob-nano`, `ob-nano-playbooks`, `ob-nano-remake`, `ob-nano-dance`, `ob-nano-short-drama`, `ob-nano-prompt-craft`, `ob-nano-timeline`, `ob-nano-templates`, `ob-nano-wiki`). Once connected, the same skills are also readable as MCP resources at `ob-nano://skills/<name>`.

## 7. Optional: speech transcription

Only if the user wants dialogue transcribed (for subtitles or cutting between sentences). Ask before downloading, since models are 75 MB–1.6 GB:

1. Install whisper.cpp:
   - macOS: `brew install whisper-cpp`.
   - Windows: from https://github.com/ggml-org/whisper.cpp/releases take `whisper-bin-x64.zip` (about 8 MB), or a `whisper-bin-win-cuda-…-x64.zip` (about 700 MB) for an NVIDIA card. Not every release has files; go back to the newest one that does (`b5907` is tested). Unpack it and copy everything in `Release\`, `whisper-cli.exe` and all `.dll` files, into `%USERPROFILE%\.ob-nano\bin\`. If it does not start (missing `VCRUNTIME140.dll` or `VCOMP140.dll`), install the Microsoft Visual C++ Redistributable (x64).
   - Linux: take `whisper-bin-ubuntu-x64.tar.gz` from the same page or build it, and set `OB_NANO_WHISPER` to `whisper-cli` if it is not on `PATH`.
2. Download one multilingual model into `~/.ob-nano/models/` (Windows: `%USERPROFILE%\.ob-nano\models\`). OB-Nano prefers `large-v3-turbo` when several are there.
   - **Chinese speech: `ggml-large-v3-turbo-q5_0.bin` (547 MB).** `ggml-base.bin` (142 MB) is quicker but gets many Chinese words wrong; keep it for English or a rough look.
   - Source: https://huggingface.co/ggerganov/whisper.cpp. Where Hugging Face is blocked (中国大陆), the same file is on ModelScope: `curl -L -o ggml-large-v3-turbo-q5_0.bin https://modelscope.cn/models/OllmOne/whisper.cpp/resolve/master/ggml-large-v3-turbo-q5_0.bin` (uploaded by a user, so check it).
   - Check the SHA-1 against the whisper.cpp model list before use: `e050f7970618a659205450ad97eb95a18d69c9ee` (macOS/Linux `shasum <file>`, Windows `certutil -hashfile <file> SHA1`). Delete the file if it differs.
3. Call `ob_env` and confirm `optional.whisper: true` and `optional.whisperModel` names the file. Then run `ob_inspect({path, transcribe:"true"})` on a short clip: finding the program does not prove that it starts.

Without Whisper, subtitles follow the pauses in the speech, which is less exact under music. A `.srt` from another tool also works through `subtitles.srtPath`.

## 8. Optional: Kokoro voices (offline TTS)

Only if the user wants natural offline narration. OB-Nano never installs Kokoro itself; it calls a Python the user sets up. Ask first: PyTorch plus the model is roughly 1–2 GB, and Kokoro needs Python 3.10–3.12.

1. Create the venv OB-Nano looks for (or any Python, then set `OB_NANO_KOKORO_PYTHON` to its full path in the MCP server's `env`):
   - macOS / Linux: `python3 -m venv ~/.ob-nano/kokoro` then `~/.ob-nano/kokoro/bin/pip install "kokoro>=0.9" "misaki[zh]"`
   - Windows: `py -3.12 -m venv %USERPROFILE%\.ob-nano\kokoro` then `%USERPROFILE%\.ob-nano\kokoro\Scripts\pip install "kokoro>=0.9" "misaki[zh]"`
2. The first `tts` call downloads the model (about 330 MB) from Hugging Face. Where that is blocked, add `HF_ENDPOINT` (a Hugging Face mirror the user trusts) to the MCP server's `env`.
3. Call `ob_env`: `optional.tts` lists `kokoro`. Then `ob_synth({mode:"tts", text:"你好，世界", voice:"zf_xiaobei", out:"vo/test.wav"})`.

Chinese voices: `zf_xiaobei`, `zf_xiaoni`, `zf_xiaoxiao`, `zf_xiaoyi`, `zm_yunjian`, `zm_yunxi`, `zm_yunxia`, `zm_yunyang`. English: `af_heart`, `af_bella`, `am_michael`, `bf_emma`, `bm_george`.

## 9. Optional: face comparison (catches a face that turns into someone else)

Only if the user makes films with recurring characters. Without it `ob_inspect` cannot see a new face with the same hair and clothes. Everything runs on this computer and no picture is uploaded. Ask first: about 75 MB to download, 150–200 MB on disk.

1. Create the venv: `python3 -m venv ~/.ob-nano/face` then `~/.ob-nano/face/bin/pip install opencv-python-headless` (Windows: `py -3 -m venv %USERPROFILE%\.ob-nano\face` then `%USERPROFILE%\.ob-nano\face\Scripts\pip install opencv-python-headless`). Another Python can be named with `OB_NANO_FACE_PYTHON`.
2. Download both OpenCV models into that folder and compare the SHA-256:
   - `https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet/face_detection_yunet_2026may.onnx` (MIT) `ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0`
   - `https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_recognition_sface/face_recognition_sface_2021dec.onnx` (Apache 2.0) `0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79`
3. Call `ob_env`: `optional.faceCheck` is `true`. Storyboard shots with `characters` are then compared automatically; a single file needs `ref` (more accurate) or `hasPerson:true`. To remove it, delete the folder.

## Update and uninstall

- **Update**: `git -C <OB_DIR> pull --ff-only` (or download again), rerun `host doctor`, restart the client. The MCP config doesn't change.
- **Uninstall**: remove the `ob-nano` entry (Claude Code: `claude mcp remove --scope user ob-nano`; others: edit the config file or restore its backup), then delete `<OB_DIR>`. Keep `~/.ob-nano/wiki`, which holds the user's memory, unless they explicitly ask to delete it.

## Report back

Tell the user: the install folder, which config file changed and its backup path, the `host doctor` result (FFmpeg found, encoder in use), and whether a restart is still needed.
