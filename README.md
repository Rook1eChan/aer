# aer

A terminal coding agent for reading, editing, and running code.

aer runs in your terminal, streams model responses, executes tools, and keeps session history you can resume, branch, or compact. It provides an interactive TUI as well as print, JSON, and RPC modes.

aer is inspired by pi. It started as an independent, from-scratch implementation using pi 0.85 as a reference, and is now maintained as its own coding agent.

## Features

- Interactive TUI with fullscreen and regular layouts, slash commands, model and thinking-level switching.
- Tools for reading, writing, editing, searching, and running commands.
- Sessions with resume, fork, clone, import/export, and display names.
- Context management with compaction, branch summaries, project instructions, skills, and prompt templates.
- Extensions for commands, tools, widgets, and custom rendering.
- Provider support for DeepSeek, OpenAI, Anthropic, and OpenAI-compatible endpoints.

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

`install.sh` 会自动准备 Node.js 运行时（缺少 `>= 22.19.0` 时安装独立 Node.js）、下载并校验 GitHub Release 归档、检测已有 aer 安装、创建启动器并配置 PATH。

安装到 `${XDG_DATA_HOME:-$HOME/.local/share}/aer`，启动器默认位于 `~/.local/bin/aer`。安装指定版本或重装：

```bash
curl -fsSL https://github.com/Rook1eChan/aer/releases/latest/download/install.sh | sh -s -- 0.1.0
curl -fsSL https://github.com/Rook1eChan/aer/releases/latest/download/install.sh | sh -s -- --force
```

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
```

Configure provider credentials with `/login` in interactive mode, or through the provider's environment variables.

## Documentation

- Build, release, checks, and evals: [docs/RELEASE.md](docs/RELEASE.md)
- Archived course material: [docs/lecture/](docs/lecture/)

## Development

Development rules are in [AGENTS.md](AGENTS.md). Run targeted checks for changed packages; full checks run in GitHub Actions.
