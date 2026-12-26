# 更新 aer

本文面向 aer 用户，说明 aer 的安装方式、如何检查新版本、如何更新，以及更新失败时会怎样。

## 1. aer 的两种安装方式

aer 有两种自动更新的安装形态，**它们互相独立**：

| 安装方式 | 命令 | 存放位置 | 谁来更新 |
| --- | --- | --- | --- |
| 包管理器安装 | `npm install -g @rook1echan/aer-harness`（或 pnpm / yarn / bun） | 包管理器的全局目录 | 对应包管理器，或 `aer update` 代为调用 |
| 安装脚本安装 | `curl .../install.sh \| sh` | `${XDG_DATA_HOME:-~/.local/share}/aer/` | `install.sh` 或 `aer update` |

两种方式各自保存一份代码和依赖，互不影响。如果同一台机器两种都装了，`PATH` 中靠前的那个 `aer` 会生效。

确认当前运行的是哪一份：

```bash
command -v aer
readlink -f "$(command -v aer)"
aer --version
```

## 2. 方式一：包管理器安装与更新

安装：

```bash
npm install -g @rook1echan/aer-harness
```

更新由包管理器负责：

```bash
npm install -g @rook1echan/aer-harness@latest
```

更推荐让 `aer update` 自动识别并调用对应的包管理器：

```bash
aer update
```

aer 能识别 npm、pnpm、yarn、bun 的全局安装，并执行对应的全局安装命令（带 `--ignore-scripts`）。如果包管理器没有全局安装权限，`aer update` 会报错并给出手动执行的命令。

## 3. 方式二：`install.sh` 安装与升级

安装命令：

```bash
curl -fsSL https://github.com/Rook1eChan/aer/releases/latest/download/install.sh | sh
```

这个命令同时负责首次安装和后续升级。重复执行是安全的。

### 行为逻辑

```text
检查机器上有没有 aer
├─ 没有
│  └─ 下载最新 Release 归档并安装
├─ 已有，且由 install.sh 安装
│  ├─ 当前版本 == 最新版本：提示已安装，不做修改
│  ├─ 当前版本 < 最新版本：下载新版本并更新
│  └─ 当前版本 > 最新版本：不降级，直接退出
└─ 已有，但不是 install.sh 安装的（如 npm 全局安装）
   └─ 不覆盖，提示用包管理器或 aer update 更新；加 --force 才会覆盖
```

说明：

- 默认总是解析 GitHub 最新 Release 版本
- 下载归档前会探测 GitHub 原站和镜像站的速度，选择更快且可用的源；默认镜像前缀是 `https://gh-proxy.com`
- 选中的下载源失败时会自动尝试下一个候选源；`SHA256SUMS` 与归档使用同一个下载源
- 交互终端中下载过程动态显示已下载大小 / 总大小和实时速率；非交互环境输出下载源和完成摘要
- 新版下载到安装目录的临时 staging，校验 `SHA256SUMS` 并运行 `--version` 验证后，才切换到新版本
- 更新成功后只保留新版本和更新前版本，更早的版本目录会被清理
- 更新失败时当前版本保持不变
- 安装目录结构：

```text
${XDG_DATA_HOME:-~/.local/share}/aer/
├── releases/
│   ├── 0.1.0/
│   └── 0.2.0/
├── current -> releases/0.2.0
├── current-version
└── bin/aer

~/.local/bin/aer -> ~/.local/share/aer/bin/aer
```

如果系统没有 Node.js `>= 22.19.0`，`install.sh` 还会准备独立 Node.js，位置默认是 `${XDG_DATA_HOME:-~/.local/share}/aer-node`。

### 指定版本、降级、重装

```bash
# 安装或切换到指定版本（允许降级）
curl -fsSL https://github.com/Rook1eChan/aer/releases/latest/download/install.sh | sh -s -- 0.2.0

# 强制重装当前目标版本
curl -fsSL https://github.com/Rook1eChan/aer/releases/latest/download/install.sh | sh -s -- --force
```

显式指定版本时，即使比当前版本旧也会安装，用于回滚或固定版本。

### 自定义镜像

默认使用 `https://gh-proxy.com` 作为镜像前缀。可以用空格分隔多个前缀覆盖：

```bash
AER_RELEASE_MIRRORS="https://gh-proxy.com https://another.mirror" \
  curl -fsSL https://github.com/Rook1eChan/aer/releases/latest/download/install.sh | sh
```

脚本会自动测试 GitHub 原站和这些镜像的速度并选择更快的源；不可用的镜像不会阻塞安装。

`install.sh` 当前只支持 Linux（x64 / arm64）。

## 4. `aer update` 命令

`aer update` 更新当前正在运行的这一份 aer，并自动识别安装来源：

```bash
aer update
```

### 更新逻辑

```text
aer update
  → 查询最新版本
  → 判断当前运行的是哪份 aer
  ├─ install.sh 安装的 Release 副本
  │    → 加更新锁
  │    → 测速 GitHub 原站和镜像站（默认 https://gh-proxy.com）
  │    → 按速度顺序尝试下载对应版本的归档与 SHA256SUMS
  │    → 校验 SHA256
  │    → staging 解压
  │    → 运行 --version 验证
  │    → 原子切换 current / current-version
  │    → 清理旧版本（保留新版本和更新前版本）
  │
  ├─ 包管理器全局安装
  │    → 调用 npm / pnpm / yarn / bun 更新到指定版本
  │
  └─ 无法识别（源码运行、未知 wrapper 等）
       → 不修改任何文件，提示手动更新方式
```

`install.sh` 管理的 aer 更新过程中如果任意一步失败（下载失败、校验失败、解压失败、启动验证失败），当前版本都不会被替换。多个 `aer update` 同时运行时，后一个会因为拿不到更新锁而退出。

下载阶段会测速 GitHub 原站和镜像站，选择较快的源；如果该源下载或校验失败，会继续尝试下一个候选源。错误信息会包含实际下载 URL 和底层网络原因（例如 `UND_ERR_SOCKET`）。镜像前缀可以通过 `AER_RELEASE_MIRRORS` 覆盖。

运行 `aer update` 时会显示 AER 标志，并输出分阶段进度和下载状态：下载归档时在交互终端动态显示已下载大小、总大小和速率；非交互终端输出下载源、完成摘要和阶段结果。包管理器安装的更新会显示检测到的包管理器和即将运行的命令。

### 选项

```bash
aer update                # 更新到最新版本
aer update --check        # 只检查并打印当前版本与最新版本，不更新
aer update --force        # 重装当前/最新版本
aer update --version 0.2.0  # 更新或切换到指定版本
aer update --help         # 查看帮助
```

### 环境变量

| 变量 | 说明 |
| --- | --- |
| `AER_OFFLINE` | 设置后禁用启动阶段的自动网络请求；`aer update` 需要联网，设置时直接报错退出 |
| `AER_SKIP_VERSION_CHECK` | 只关闭交互模式启动时的新版本提醒，不影响 `aer update` |
| `AER_RELEASE_MIRRORS` | 空格分隔的镜像前缀列表，`install.sh` 和 `aer update` 下载 Release 时使用；默认 `https://gh-proxy.com` |
| `GITHUB_TOKEN` | 可选；GitHub API 回退请求时附带，用于避免限流 |

### 输出示例

已是最新：

```text
aer is already up to date (v0.2.0)
```

更新成功（`install.sh` 安装的 Release 副本）：

```text
   █████╗  ███████╗ ██████╗
  ██╔══██╗ ██╔════╝ ██╔══██╗
  ███████║ █████╗   ██████╔╝
  ██╔══██║ ██╔══╝   ██╔══██╗
  ██║  ██║ ███████╗ ██║  ██║
  ╚═╝  ╚═╝ ╚══════╝ ╚═╝  ╚═╝
  aer update

Updating aer 0.2.0 -> 0.3.0...
  Download source: GitHub origin
  aer-0.3.0.tar.gz  2.4 MB / 2.4 MB  4.5 MB/s
  ✓ Verified SHA256 checksum
  ✓ Extracted release archive
  ✓ Verified release executable
  ✓ Activated v0.3.0
  ✓ Cleaned old releases
Updated aer from 0.2.0 to 0.3.0.
```

## 5. 交互模式的新版本提醒

只有交互模式启动时会检查新版本；`-p`、JSON、RPC 模式不会主动检查。

启动时在后台异步查询最新版本，不阻塞界面。发现新版本后，在对话区域显示：

```text
──────────────────────────────────────────────────────────
 Update Available
 New version 0.3.0 is available. Run aer update
 Release notes: https://github.com/Rook1eChan/aer/releases/tag/v0.3.0
──────────────────────────────────────────────────────────
```

行为说明：

- 只提示，不自动更新
- 查询超时默认 10 秒；查询失败静默忽略，不影响启动
- `AER_OFFLINE` 设置时完全不检查
- `AER_SKIP_VERSION_CHECK` 设置时跳过版本检查
- 版本来源优先 GitHub `releases/latest`，失败时回退 GitHub API，再回退 npm registry

## 6. 常见问题

**npm 更新了，为什么 `~/.local/share/aer` 里的版本没变？**

因为这是两套独立安装。npm 更新只影响包管理器的全局目录；要更新 `install.sh` 安装的副本，请运行 `aer update` 或重新执行 `install.sh`。

**重新执行 `install.sh` 会覆盖 npm 安装的 aer 吗？**

不会。检测到不是本安装器创建的 `aer` 时，脚本默认报错退出，避免误覆盖；确实要替换时加 `--force`。

**从源码构建/运行也会被自动更新吗？**

不会。`aer update` 无法识别源码运行或未知 wrapper 时只打印说明，不会修改文件。

**更新失败会坏掉当前版本吗？**

Release 副本更新在切换前完成下载、校验和解压验证，失败会保留当前版本；包管理器更新由包管理器自己保证失败时不替换旧版本。
