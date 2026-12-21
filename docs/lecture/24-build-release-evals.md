# 24 构建、发布与评测

> 课程状态：验收通过
> 覆盖模块：根构建脚本、`scripts/*`、`packages/tui/native/*`、`packages/llm/scripts/*`、`packages/eval/*`、`.github/workflows/*`、Bun 二进制发行（舍弃）
> 课程文件：24-build-release-evals.md
> 本课产出：理解一个 monorepo 如何从源码构建、打包、发布、生成二进制，并用 CI 与 evals 保证质量。

## 1. 构建目标

前面 23 课实现的是“程序本身”。但一个可交付的 coding agent 还需要另一套工程设施：

- 多个包按依赖顺序构建，产物能被 Node 正确解析；
- 源码里没有写进产物的资源（主题、模板、WASM、原生模块）要一起打包；
- 发布前要统一版本、更新 changelog、生成 shrinkwrap、验证安装；
- 需要单文件二进制或 npm 包两种分发方式；
- 模型目录、provider 元数据要能生成和校验；
- CI 要跑类型检查、测试、审计与发布；
- 评测要能用真实模型验证端到端行为。

这些设施不直接面向用户，但决定项目是否能被安装、升级、复现和信任。

本课主线：

```text
源码
  → 按包构建
  → 打包资源 / bundle / 二进制
  → 本地发布验证
  → 版本与 changelog
  → npm 发布 / 二进制发布 / 公告
  → CI 检查
  → evals 行为验证
```

## 2. A：概念与功能讲解

### 2.1 为什么 monorepo 需要构建编排

项目有多个包：`tui`、`ai`、`agent`、`coding-agent`、`evals`。它们有单向依赖：

```text
tui ─┐
ai  ─┼─→ agent ─→ coding-agent ─→ evals
     └──────────────┘
```

构建必须按依赖顺序进行。根 `build` 脚本显式执行：

```text
packages/tui → packages/ai → packages/agent → packages/coding-agent
```

每个包用 TypeScript 生成 `dist/`，再由上层包通过 workspace 链接或包导出解析。顺序错了，`coding-agent` 会引用到旧的 `agent/dist`。

`build:offline` 的区别只在 `ai`：离线构建跳过模型数据刷新，使用仓库里已提交的模型数据。这样 CI 或断网环境也能构建。

### 2.2 资源复制与 bundle

TypeScript 编译器只处理 `.ts`，不会自动复制：

- 交互主题 JSON；
- 启动图片；
- HTML 导出模板与 vendor JS；
- WASM（`photon_rs_bg.wasm`）；
- 文档与示例。

`coding-agent` 的 `copy-assets`、`copy-binary-assets` 显式复制这些文件。漏掉任何一个，运行时就会在某个功能上失败，而类型检查完全发现不了。

`coding-agent` 还有一层 bundle：

- `build:unbundled` 用 `tsgo` 编译并复制资源；
- `build` 再运行 `build-coding-agent-bundle.mjs`，把入口与依赖打成一个可发布的 bundle。

bundle 解决的是“发布包不能依赖 workspace 内部路径”的问题。npm 安装后的包必须能独立解析所有依赖。

### 2.3 npm 包的形状

`coding-agent/package.json` 定义了发布形态：

```json
{
  "bin": { "pi": "dist/bundle/cli.js" },
  "exports": {
    ".": { "types": "./dist/index.d.ts", "import": "./dist/index.js" },
    "./rpc-entry": { "import": "./dist/bundle/rpc-entry.js" }
  },
  "files": ["dist", "docs", "examples", "CHANGELOG.md", "npm-shrinkwrap.json"]
}
```

要点：

- `bin` 让 `npm install -g` 后可以直接运行 `pi`；
- `exports` 区分 SDK 入口与 RPC 入口，避免暴露内部文件；
- `files` 决定 tarball 里有什么，`dist` 之外还要带文档与示例；
- `npm-shrinkwrap.json` 锁定生产依赖，保证安装可复现。

`prepublishOnly` 会执行 clean、build 与 shrinkwrap，防止发布未构建或未锁定的包。

### 2.4 原生模块与二进制发行

`tui` 包含平台相关的原生代码：

```text
packages/tui/native/darwin/build.sh
packages/tui/native/linux/build.sh
packages/tui/native/win32/build.mjs
```

它们负责剪贴板、平台能力、原生路径等增强功能。纯 Node 环境可以退化运行，但完整发行版会带上原生模块。

二进制发行使用 Bun：

```bash
bun build --compile ... --outfile dist/pi
```

`build-binaries.sh` 为六个平台构建：

```text
darwin-arm64, darwin-x64, linux-x64, linux-arm64, windows-x64, windows-arm64
```

每个平台要处理：

- Bun 目标三元组；
- 原生模块与 WASM 的对应架构；
- 资源文件路径；
- 压缩包命名与校验和；
- 与 npm 包相同的版本号。

二进制发行解决的是“用户机器没有 Node/npm”的场景；npm 发行解决的是“希望用包管理器升级”的场景。两者共享同一套源码与版本。

### 2.5 模型数据生成

`ai` 包不把所有模型信息手写在源码里，而是从模型目录数据生成：

```text
generate-models.ts
  → src/models.generated.ts
  → src/providers/data/*
```

根脚本提供：

- `generate:models`：生成模型与图片模型数据；
- `hydrate:model-data`：只刷新数据；
- `check:model-data`：校验数据完整性；
- `generate:model-catalog`：生成发布用模型目录；
- `check:model-catalog`：发布前校验目录。

生成的 `models.generated.ts` 不允许手改，必须改生成脚本再重跑。这样 provider 元数据、上下文窗口、价格等字段能批量更新，也不会出现源码与数据不一致。

### 2.6 发布流程

原项目采用 lockstep 版本：所有公开包共享同一个版本号，patch 表示修复与新增，minor 表示破坏性变更，不使用 major。

`release.mjs` 的步骤：

1. 检查工作区是否干净；
2. 确认所有公开包已在 npm 注册；
3. 统一 bump 版本；
4. 把 changelog 的 `[Unreleased]` 改成 `[version] - date`；
5. 重新生成发布产物（模型数据、shrinkwrap、lock）；
6. 跑 check 与 test；
7. 提交并打 tag；
8. 为下一轮添加新的 `[Unreleased]`；
9. 提交下一轮 changelog；
10. push `main` 与 tag，触发发布与公告。

`publish.mjs` 负责实际发布：

- 校验所有包的版本一致；
- `npm pack --dry-run` 检查 tarball 内容；
- 已发布的版本跳过，保证幂等；
- 发布后验证 npm 上能解析到该版本。

`local-release.mjs` 在仓库外创建隔离目录，把 tarball 安装进去，验证“用户安装后能跑”，而不是只在 workspace 里能跑。

公告不直接依赖 npm 发布成功，而是等发布验证任务写出标记后再更新 `pi.dev`，避免用户看到不存在的版本。

### 2.7 CI 与质量门禁

CI 的核心 job 是：

```text
npm ci --ignore-scripts
npm run build
npm run check
npm test
```

`check` 不只有类型检查，还包括：

- `biome` 格式与 lint；
- pinned deps：外部依赖必须精确版本；
- runtime deps：运行时依赖不能误放到 devDependencies；
- TS 相对导入检查；
- 入口图检查：发布入口不能引用未打包文件；
- shrinkwrap 与 install-lock 校验；
- 浏览器 smoke；
- 类型检查。

这些检查针对的是“类型检查发现不了、但发布后会坏”的问题。

其他 workflow：

- `npm-audit`：定时检查生产依赖漏洞与签名；
- `issue-gate` / `pr-gate`：限制未批准贡献者的 issue/PR；
- `approve-contributor`：维护批准名单；
- `remove-inprogress-on-close`：关闭 issue 时清理标签。

### 2.8 Evals

Evals 是“用真实模型验证行为”的测试，不替代单元测试，而是覆盖：

- agent 是否能完成一个端到端任务；
- 扩展、技能、模板修改后是否仍然工作；
- 不同模型/提示/工具配置的行为差异；
- 文档中的示例是否可执行。

`packages/evals` 基于 `vitest-evals`：

- `createPiCodingAgentHarness` 把真实 `AgentSession` 适配成 harness；
- 每次运行使用临时 project/agent 目录，避免污染；
- 结果与原生 session JSONL 写入 `.eval/`；
- 支持比较多个 harness（模型、工具、提示）；
- 支持 judge、trace 断言与 SWE-bench 数据集。

Evals 需要 provider 与凭据，因此不在普通 CI 中默认运行，通常手动或定时执行。

### 2.9 与整体系统的关系

- 课程 01 建立了 workspace 与基础工具链；本课把它扩展成完整发布链。
- 课程 19 的 `runCli` 需要 `bin` 与 bundle 才能真正成为命令。
- 课程 21/22 的主题、资源、原生能力需要资源复制与原生构建。
- 课程 23 的交互模式需要完整 TTY 测试与真实安装验证。
- 单元测试保证模块正确；evals 保证端到端行为；发布脚本保证用户拿到的东西和仓库一致。

### 2.10 小结

构建、发布与评测是三个不同层次的保证：

```text
构建：源码能变成正确产物
发布：产物能被正确安装、升级、公告
评测：产物在真实模型下能完成目标任务
```

三者缺一不可。类型检查通过不代表发布包能安装；发布包能安装不代表 agent 行为正确；evals 通过也不代表二进制在目标平台能启动。工程设施的价值，就是把这些保证分别落到可重复的流程里。

## 3. 讨论与确认记录

| 日期 | 类型 | 内容 | 对 B 的影响 |
| --- | --- | --- | --- |
| 2026-12-01 | 生成教程 | 生成课程 24 A；B 待学习与讨论后确认 | 暂无 |

## 4. B：具体实现规划

### 4.1 原项目工程设施总览

| 层次 | 原项目文件 | 作用 |
| --- | --- | --- |
| CLI 入口 | `src/cli.ts`、`src/rpc-entry.ts` | 设置进程环境、配置 HTTP、调用 `main` |
| 包发布 | `packages/coding-agent/package.json` | `bin`、`exports`、`files`、shrinkwrap |
| 构建 | 根 `package.json`、`packages/*/package.json`、`scripts/build-coding-agent-bundle.mjs` | 按依赖顺序构建、复制资源、生成 bundle |
| 发布 | `scripts/release.mjs`、`publish.mjs`、`local-release.mjs`、`release-packages.mjs` | 版本、changelog、tag、打包、npm 发布、仓库外安装验证 |
| 二进制 | `scripts/build-binaries.sh`、`src/bun/*` | Bun 编译六平台单文件 |
| 原生模块 | `packages/tui/native/{darwin,linux,win32}` | 平台能力、剪贴板、原生路径 |
| 模型数据 | `packages/ai/scripts/generate-models.ts` | 生成模型与 provider 数据 |
| 质量门禁 | `scripts/check-*.mjs`、`.github/workflows/ci.yml` | pinned deps、runtime deps、入口图、shrinkwrap、浏览器 smoke |
| 评测 | `packages/evals/*` | 真实模型下的端到端行为验证 |

### 4.2 逐项实现

每一项记录实现方式与验收；与原项目思路一致的部分不重复描述差异。

#### 一、可运行入口

**1. CLI 入口文件**

作用：让 `aer` 成为真正的命令，而不是只能从 SDK 调用的函数。

原项目实现：`src/cli.ts` 设置 `process.title`、`PI_CODING_AGENT`、`AI_AGENT`，静默 Node 警告，配置 HTTP dispatcher，然后调用 `main(process.argv.slice(2))`；`src/rpc-entry.ts` 以 `--mode rpc` 调用同一个 `main`。

差异：入口放在 `packages/harness/src/cli.ts`，进程标记使用 `AER_CODING_AGENT` 与 `AI_AGENT=aer`；RPC 入口独立，固定 `--mode rpc`。验收：直接执行入口能进入 print/interactive/RPC，异常有退出码。

**2. 包 `bin` 与可执行权限**

作用：`npm install -g` 后能直接运行 `aer`。

原项目实现：`coding-agent/package.json` 的 `bin` 指向 `dist/bundle/cli.js`；构建脚本 `chmod +x dist/cli.js dist/rpc-entry.js`。

验收：`npm pack` 后在仓库外安装，`aer --version` 可运行。

**3. CLI 元命令**

作用：安装后能查询帮助、版本与可用模型。

原项目实现：`main.ts` 在创建完整运行时前处理 `--help`、`--version`、`--list-models`；`printHelp` 还会列出扩展注册的 flag。

验收：无网络、无凭据时也能输出并退出 0。

**4. 非交互 `@file`**

作用：`aer -p @README.md "总结"` 与 RPC 之外的模式保持一致。

原项目实现：`cli/file-processor.ts` 把文本包进 `<file>` 标签，把图片转成附件；`main.ts` 在 print 与 interactive 两种模式都调用它，RPC 明确拒绝 `@file`。

验收：文本、图片、缺失文件三条分支都有测试。

#### 二、构建与打包

**5. 根构建脚本**

作用：按依赖顺序生成所有 `dist`。

原项目实现：根 `build` 显式执行 `tui → ai → agent → coding-agent`；`build:offline` 只改变 `ai` 的模型数据刷新。

验收：干净目录下 `npm run build` 通过，产物可被 Node 导入；`npm run clean` 清除各包 `dist`，`build:offline` 可构建。

**6. 资源复制**

作用：主题、文档、模板、WASM 等非 TS 文件必须进入发布包。

原项目实现：`copy-assets` 复制主题 JSON、启动图片、HTML 模板与 vendor；`copy-binary-assets` 复制文档、示例、WASM 与包元数据。

差异：aer 没有原项目的 HTML 模板与 vendor，需要复制的是主题 JSON、文档、示例与 photon WASM。主题已改为 `dark.json` / `light.json`，由构建脚本复制到 `dist`。验收：安装后的包能加载主题、文档与图片处理 WASM。

**7. Bundle 入口**

作用：发布包不能依赖 workspace 内部路径。

原项目实现：`build-coding-agent-bundle.mjs` 把 `cli.ts`、`rpc-entry.ts` 及其依赖打成 `dist/bundle/*`。

验收：把 tarball 安装到隔离目录，入口可运行。

**8. 包发布字段与锁文件**

作用：决定 npm 包的内容与安装可复现性。

原项目实现：`bin`、`exports`、`files`、`npm-shrinkwrap.json`；`prepublishOnly` 执行 clean、build、shrinkwrap。

差异：入口包是 `@rook1echan/aer-harness`，`bin` 名为 `aer`；没有独立的 coding-agent 包，`exports` 需要同时暴露 SDK 与 RPC 入口。验收：`npm pack --dry-run` 内容符合预期，安装后无缺失依赖。

#### 三、发布流程

**9. 版本同步**

作用：所有包共享同一版本，避免依赖版本错位。

原项目实现：`version:patch` / `version:minor` 调 `npm version --workspaces`，再用 `sync-versions.js` 同步内部依赖版本与 lockfile。

实现：根脚本 `version:patch`、`version:minor`、`version:major`、`version:set`；`scripts/sync-versions.js` 先校验非私有包版本一致，再把内部依赖写成 `^当前版本`，同时更新私有包与 lockfile。

验收：任意包版本变化后，所有 workspace 依赖与 lockfile 同步。

**10. Release 脚本**

作用：把一次发布变成可重复的流程。

原项目实现：`release.mjs` 检查工作区、确认 npm 注册、bump 版本、更新 changelog、生成产物、跑 check/test、commit/tag、生成下一轮 `[Unreleased]`、push。

实现：`scripts/release.mjs` 与上游同顺序；差异是默认只做本地 commit + tag，加 `--push` 才推送；未在 npm 注册时默认报错，可用 `--allow-unregistered` 跳过。

验收：在临时分支上 dry-run 不产生错误修改。

**11. 本地发布验证**

作用：验证用户安装后的真实体验。

原项目实现：`local-release.mjs` 打包所有公开包，安装到仓库外临时目录，再跑 CLI smoke。

实现：`scripts/local-release.mjs` 只做 npm 安装，不含 Bun 二进制；安装逻辑与 `check:package-install` 共用 `scripts/coding-agent-consumer.mjs`。

验收：仓库外安装可运行，不依赖源码路径。

**12. npm 发布**

作用：把包发布到 registry。

原项目实现：`publish.mjs` 校验 lockstep 版本、`npm pack --dry-run`、跳过已发布版本、发布后验证 `npm view`。

实现：`scripts/publish.mjs`；发布使用 `--provenance` 与 OIDC，不需要长期 token；根脚本 `publish`、`publish:dry`、`pack:release`。

验收：dry-run 输出所有包与 tarball 信息。

**13. GitHub 发布 workflow**

作用：让 CI 承担发布与公告，减少本地凭据操作。

原项目实现：tag 触发二进制构建与 npm trusted publishing；公告任务验证所有包可用后再更新版本标记。

实现：`.github/workflows/release.yml` 分 `verify`、`publish`、`release` 三个 job。

- `verify`：build、check、test、publish dry-run，并上传 tarball artifact。
- `publish`：OIDC 发布 npm；`workflow_dispatch` 默认 `dry_run=true` 时跳过。
- `release`：包发布成功后创建 GitHub Release。

差异：没有二进制、公告与 draft 清理；Actions 仍用版本标签而非 SHA 固定。验收：手动触发能产出 tarball artifact。

#### 四、原生模块与二进制

**14. 原生模块范围（不做，D-103）**

作用：决定剪贴板、平台能力、原生路径是否完整。

原项目实现：`tui/native/{darwin,linux,win32}` 各自构建；`native-platform`、`native-modifiers`、`native-module-path` 负责加载与探测。

决策：舍弃。保留纯 JS 降级，不实现 Darwin/Linux/Windows 原生模块。

**15. Bun 二进制（不做，D-103）**

作用：给没有 Node/npm 的用户提供单文件发行版。

原项目实现：`build-binaries.sh` 用 Bun `--compile` 生成六平台产物，复制资源与 WASM，打包为 tar.gz/zip。

决策：舍弃。只发布 npm 包，不构建 Bun 二进制。

**16. 二进制 CI（不做，D-103）**

作用：在统一环境构建，避免本机差异。

原项目实现：平台矩阵 job，构建后上传 artifact，发布时附到 GitHub Release。

决策：舍弃。不增加 `build-binaries` workflow。

#### 五、模型数据

**17. 模型生成**

作用：模型目录、上下文窗口、价格等数据可批量更新。

原项目实现：`packages/ai/scripts/generate-models.ts` 生成 `models.generated.ts` 与 `providers/data/*`；`check:model-data` 校验；`build` 默认先生成，`build:offline` 使用已提交数据。

实现：`packages/llm/scripts/generate-models.ts` 与 `check-model-data.ts` 读取 `packages/llm/src/providers/data/*.json`，生成 `packages/llm/src/models.generated.ts`；`build` 先生成再离线构建，`build:offline` 先校验再构建；`release.mjs` 在发布前重新生成并校验。没有在线拉取 models.dev。验收：`npm run check:model-data` 与 `npm run build:offline` 通过。

**18. 模型目录产物（不做，D-104）**

作用：给发布、UI 或外部客户端提供稳定目录。

原项目实现：`generate-model-catalog` 输出 JSON 到 `.artifacts`，`publish-model-catalog.mjs` 校验并可发布。

决策：本课不实现模型目录 JSON 产物与 R2 发布。

#### 六、Evals

**19. Eval harness**

作用：用真实模型验证端到端行为。

原项目实现：`createPiCodingAgentHarness` 适配真实 `AgentSession`；每次运行使用临时 project/agent 目录；结果与 session JSONL 写入 `.eval/`。

实现：`packages/eval/src/pi-harness.ts` 使用 `@rook1echan/aer-harness` 的 `createAgentSession`，每次运行创建临时 `projectDir` 与 `agentDir`，通过 `SettingsManager.inMemory()` 隔离配置；成功运行的会话写入 `.eval/<run>/sessions/<runId>.jsonl`，Vitest JSON 报告写入 `results.json`。模型选择来自参数或 `AER_PROVIDER` / `AER_MODEL`。

验收：未配置模型时 harness 能加载并给出明确错误；配置真实凭据后可完成一次调用。当前环境没有 provider 凭据，真实模型调用尚未验证。

**20. 基础评测集**

作用：覆盖最关键的回归面。

原项目实现：`smoke.eval.ts`、`docs.eval.ts`、`extensions.eval.ts`，支持多 harness 对比与 judge。

实现：`smoke.eval.ts` 验证无工具基础对话；`docs.eval.ts` 读取发布文档并回答一个事实问题；`scripts/run-evals.mjs` 创建 artifact 目录并调用 Vitest，`vitest.evals.config.ts` 输出 JSON。扩展评测与多 harness 对比后置。

验收：`npm run eval` 能启动评测并生成 `results.json`；真实模型结果同样受凭据限制。

**21. SWE-bench（不做，D-104）**

作用：评估真实仓库修复能力。

原项目实现：`packages/evals/SWE-bench_Verified` 数据集与 `eval.yaml`，通过 eval runner 执行。

决策：本课不引入 SWE-bench 数据集。

#### 七、工程门禁

**22. CI 扩展**

作用：在 CI 中覆盖构建与发布形态。

原项目实现：`ci.yml` 执行 `npm ci --ignore-scripts`、`npm run build`、`npm run check`、`npm test`；另有 audit 与 contributor gate。

实现：`.github/workflows/ci.yml` 分 `check` 与 `test` 两个 job，均先安装与构建；`check` 额外执行 `check:package-install`。`npm run check` 增加 pinned deps、runtime deps、TS 相对导入、入口图与 shrinkwrap 校验。验收：PR 上能看到 build/check/测试门禁。

**23. npm audit**

作用：发现生产依赖漏洞与签名问题。

原项目实现：`npm-audit.yml` 定时执行 `npm audit --omit=dev` 与 `npm audit signatures`。

实现：`.github/workflows/npm-audit.yml`，每天定时与手动触发，执行 `npm ci --ignore-scripts`、生产依赖审计与 registry 签名校验。验收：workflow 可手动触发并输出报告。

**24. 贡献者门禁（不做，D-104）**

作用：限制未批准用户的 issue/PR。

原项目实现：`issue-gate.yml`、`pr-gate.yml`、`approve-contributor.yml`、`remove-inprogress-on-close.yml`。

决策：本课不移植贡献者门禁 workflow。

#### 八、收尾

**25. 文档与覆盖清单**

作用：让工程设施的状态可追踪。

原项目实现：README、容器化文档、发布文档、changelog。

实现：新增 `docs/RELEASE.md`，记录构建、检查、发布、workflow 与评测的实际命令和已知限制；README 更新课程列表、当前进度与构建入口；本课程、`BUILD_PLAN.md`、`SOURCE_COVERAGE.md` 同步状态。

**26. 最终验收**

作用：确认不是“只是能构建”。

验收项：

- 本机 `aer` 可启动；
- 仓库外安装后可启动；
- `--help`、`--version`、`--list-models` 可用；
- 一次真实模型对话成功；
- CI build/check/test 全绿；
- 至少一个 eval 可运行。

当前结果：

- 本地 `npm run build` 通过；CLI 元命令与仓库外安装使用轻量命令验证。
- 修复 bundle 主题资源路径：构建时把 `dark.json` / `light.json` 同时复制到 `dist/bundle`。
- 使用真实 DeepSeek 凭据验证：非交互对话、`read`/`bash` 工具调用、按 `--session` 恢复会话、交互模式启动与回复、smoke/docs 两个 eval、仓库外安装均通过。
- `--continue`、`--resume`、`--fork`、`--session-id` 仍按课程 19 的后置范围保留，尚未接线。
- 全量 `npm run check` 与 `npm test` 由 GitHub Actions 执行，不在本地重复运行。

### 4.3 任务拆分

| 任务 | 范围 | 依赖 | 验收 |
| --- | --- | --- | --- |
| T-24-1 | CLI 入口、`bin`、`--help`/`--version`/`--list-models` | T-23-8 | 仓库内外均可启动元命令 |
| T-24-2 | print/JSON 的 `@file` | T-24-1 | 文本、图片、空文件、缺失文件、RPC 拒绝测试通过 |
| T-24-3 | 根构建、clean、build:offline | T-24-2 | 干净目录 build、clean、offline build 通过 |
| T-24-4 | 资源复制（主题 JSON 等） | T-24-3 | 构建产物包含主题与运行时资源 |
| T-24-5 | bundle、`rpc-entry`、`bin`/`exports` | T-24-4 | bundle 入口可运行 |
| T-24-6 | 发布字段、`files`、shrinkwrap | T-24-5 | `npm pack --dry-run` 内容正确 |
| T-24-7 | 版本同步、release、local release、publish 与 release workflow | T-24-6 | dry-run 全流程通过 |
| T-24-8 | 原生模块 | T-24-3 | 已舍弃（D-103） |
| T-24-9 | Bun 二进制与 build-binaries workflow | T-24-8 | 已舍弃（D-103） |
| T-24-10 | 模型生成与 `check:model-data` | T-24-3 | 生成、校验、offline build 通过 |
| T-24-11 | eval harness 与 smoke eval | T-24-6 | eval 可运行并写产物 |
| T-24-12 | CI build/入口图/依赖检查与 audit | T-24-7 | CI 门禁全绿 |
| T-24-13 | 文档、覆盖清单、最终验收 | T-24-1..12 | 安装、对话、CI、eval 全部通过 |

### 4.4 待确认范围

1. **原生模块**：已确认不做，见 D-103。
2. **二进制**：已确认只做 npm 包，见 D-103。
3. **Evals**：只做 smoke 与文档评测，不引入 SWE-bench，见 D-104。
4. **模型目录产物**：不实现本地 JSON 产物与 R2 发布，见 D-104。
5. **贡献者门禁**：不移植 issue/PR 门禁 workflow，见 D-104。
6. **发布目标**：保留 npm publish 与 GitHub Release workflow；真实 npm 发布待仓库公开、包注册与 OIDC 权限就绪后执行。
