# aer

A terminal coding agent for reading, editing, and running code.

aer runs in your terminal, streams model responses, executes tools, and keeps session history you can resume, branch, or compact. It provides an interactive TUI as well as print, JSON, and RPC modes.

aer is inspired by pi. It started as an independent, from-scratch implementation using pi 0.85 as a reference, and is now maintained as its own coding agent.

## Features

- Interactive TUI with fullscreen and regular layouts, slash commands, model and thinking-level switching, and three-level transcript verbosity (`low` / `medium` / `high`).
- Tools for reading, writing, editing, searching, and running commands.
- Sessions with resume, fork, clone, import/export, and display names.
- Context management with compaction, branch summaries, project instructions, skills, and prompt templates.
- Extensions for commands, tools, widgets, and custom rendering.
- Provider support for DeepSeek, OpenAI, and OpenAI-compatible endpoints.

## Requirements

Node.js >= 22.19.0.

## Install with npm

```bash
npm install -g @rook1echan/aer-harness
aer
```

## Install on Linux

```bash
curl -fsSL https://github.com/Rook1eChan/aer/releases/latest/download/install.sh | sh
```

`install.sh` 会自动准备 Node.js 运行时（缺少 `>= 22.19.0` 时安装独立 Node.js）、下载并校验 GitHub Release 归档、创建启动器并配置 PATH。下载归档前会测试 GitHub 原站与镜像站（默认 `https://gh-proxy.com`）的速度并选择更快的源，下载过程中动态显示已下载大小、总大小和速率；可用 `AER_RELEASE_MIRRORS` 覆盖镜像前缀。已经有 `install.sh` 安装的 aer 时，再次执行会检查版本，有新版本时自动更新，已是最新则跳过。

安装到 `${XDG_DATA_HOME:-$HOME/.local/share}/aer`，启动器默认位于 `~/.local/bin/aer`。安装指定版本或重装：

```bash
curl -fsSL https://github.com/Rook1eChan/aer/releases/latest/download/install.sh | sh -s -- 0.1.0
curl -fsSL https://github.com/Rook1eChan/aer/releases/latest/download/install.sh | sh -s -- --force
```

## Update

使用 `install.sh` 安装的 aer 会自己更新 Release 副本；使用 npm（或 pnpm / yarn / bun）全局安装的 aer 由对应包管理器更新。`aer update` 会自动识别当前安装来源并处理：

```bash
aer update
aer update --check
```

交互模式启动时如果发现新版本，会在对话区域提示运行 `aer update`。

详细用法和更新逻辑见 [docs/UPDATE.md](docs/UPDATE.md)。

## Build and run

```bash
npm ci --ignore-scripts
npm run build
node packages/harness/dist/bundle/cli.js
```

To run it as a global command:

```bash
npm link -w @rook1echan/aer-harness
aer
```

## Usage

```bash
aer                                      # interactive mode
aer -p "explain this repository"         # one-shot prompt
aer --model deepseek/deepseek-v4-flash   # choose a model
aer --session <path>                     # open an existing session
aer --list-models                        # show available models
aer --verbosity medium                   # transcript detail: low, medium, high
```

Configure provider credentials with `/login` in interactive mode, or through the provider's environment variables.

## Documentation

- Install, update, and upgrade behavior: [docs/UPDATE.md](docs/UPDATE.md)
- Supported models, refresh, cache, and custom models: [docs/MODEL_LIST.md](docs/MODEL_LIST.md)
- Interactive transcript verbosity: [docs/VERBOSITY.md](docs/VERBOSITY.md)
- Build, release, checks, and evals: [docs/RELEASE.md](docs/RELEASE.md)
- Archived course material: [docs/lecture/](docs/lecture/)

## Development

Development rules are in [AGENTS.md](AGENTS.md). Run targeted checks for changed packages; full checks run in GitHub Actions.
