# 构建与发布

本文件说明 aer 的本地构建、发布前检查、npm 与 GitHub Release 发布以及评测方式。

## 0. 发布方式

最终目标都是推送 `v*` tag，由 `.github/workflows/release.yml` 验证、发布 npm 包并创建 GitHub Release。Release 的说明文字由 `scripts/release-notes.mjs` 从各公开包的 `CHANGELOG.md` 对应版本段汇总生成：以包名（如 `# @rook1echan/aer-harness`）为一级标题、`Added` / `Changed` / `Fixed` / `Removed` 等英文分节为二级标题，末尾附 Full Changelog compare 链接；因此发布前只需保证各包 `[Unreleased]` changelog 完整。可以先本地手动准备，也可以直接指挥 agent 完成。

### 0.1 指挥 agent 发布

直接告诉 agent 目标版本，例如“发布一个 patch”或“发布 minor 版本”。agent 会按 `AGENTS.md` 的 Releasing 流程执行：

1. 自动审计上次 tag 以来的提交，补齐各包 `CHANGELOG.md` 的 `[Unreleased]`，具体命令见 `AGENTS.md` 的 Releasing 流程。
2. 运行 `npm run release:local -- --out /tmp/aer-local-release --force --skip-test`，并从仓库外验证安装产物。资源受限或完整测试交给 CI 时保持 `--skip-test`（或设置 `AER_RELEASE_SKIP_TESTS=1`）。
3. 执行 `AER_RELEASE_SKIP_TESTS=1 node scripts/release.mjs <patch|minor|x.y.z> --push`（资源充足时可以去掉环境变量，在本地运行完整测试）。
4. 检查 tag 触发的 release workflow，报告 npm 包、运行结果和 GitHub Release 地址。

如果只需要准备发布、不立即推送，agent 应省略 `--push` 并汇报本地 commit 与 tag。

### 0.2 手动触发

先补齐 changelog 并做本地验证：

```bash
# 查看上次 tag 和之后的提交，手工补齐 packages/*/CHANGELOG.md 的 [Unreleased]
git tag --sort=-version:refname | head -1
git log <tag>..HEAD --oneline

# 在仓库外验证发布形态
npm run release:local -- --out /tmp/aer-local-release --force
```

然后手动升版本并推送：

```bash
# 自动完成版本、changelog、检查、构建、测试、commit、tag、下一轮 [Unreleased]
node scripts/release.mjs patch --push

# 或先只做本地准备，再手动推送
node scripts/release.mjs minor
git push origin main
git push origin vX.Y.Z
```

也可以在 GitHub Actions 页面手动触发 `Release` workflow，输入已存在的 tag：

- `dry_run=true`：只验证并构建发布归档，上传 workflow artifact。
- `dry_run=false`：发布 npm 包，下载归档并创建 GitHub Release。

手动触发要求 tag 已存在并指向要发布的提交。

### 0.3 首次 npm 发布

npm trusted publishing 只能给已经存在的包配置，且 npm 现在要求发布包时使用 2FA 或带 Bypass 2FA 的 granular access token。四个公开包已经按以下流程完成 `0.1.0` 的首次发布；以后新增公开包或重新 bootstrap 仍需要重复这些步骤。

1. 确认本地已登录且 npm 账号已开启 2FA（Security Key / Passkey 或验证器 App）。本地用 npm 11+，因为 npm 10 不支持新的 Security Key 浏览器认证流程（npm 12 需要 Node `^22.22.2 || ^24.15.0 || >=26.0.0`；Node 22.19–22.20 可使用 npm 11）。
2. 在干净工作区构建：

   ```bash
   npm ci --ignore-scripts
   npm run build
   ```

3. 按依赖顺序手动发布四个包：`@rook1echan/aer-llm` → `@rook1echan/aer-tui` → `@rook1echan/aer-agent` → `@rook1echan/aer-harness`。首次发布不要使用 `node scripts/publish.mjs`，它固定传入 `--provenance`，在没有 CI OIDC 的本地环境会失败；也不要在本地加 `--provenance`。

   ```bash
   npm publish --access public --ignore-scripts --auth-type=web --workspace @rook1echan/aer-llm
   npm publish --access public --ignore-scripts --auth-type=web --workspace @rook1echan/aer-tui
   npm publish --access public --ignore-scripts --auth-type=web --workspace @rook1echan/aer-agent
   npm publish --access public --ignore-scripts --auth-type=web --workspace @rook1echan/aer-harness
   ```

   命令会打开浏览器或打印认证链接，用 Security Key / Passkey 完成认证；如果使用验证器 App，也可以传 `--otp=<code>`。
4. npm 首次处理新包是异步的：注册表会先出现 `0.0.0-stage` 占位版本，几秒到几分钟后才出现真实版本。必须等四个包都能查到当前版本，才能推送 tag：

   ```bash
   VERSION=0.1.0   # 替换为本次发布版本
   for pkg in llm tui agent harness; do
     npm view "@rook1echan/aer-$pkg@$VERSION" version
   done
   ```

   每个输出都应为对应的发布版本。不要只看到 `latest: 0.0.0-stage` 就继续，否则 CI 的 `publish-npm` 会误判该版本尚未发布并再次发布失败。

5. 给四个包配置 trusted publisher。可以在 npm 网页配置，也可以使用 npm 11+ CLI：

   ```bash
   for pkg in llm tui agent harness; do
     npx -y npm@11 trust github "@rook1echan/aer-$pkg" \
       --file release.yml --repo Rook1eChan/aer --env npm-publish --allow-publish -y
   done
   ```

   设置应为 Repository `Rook1eChan/aer`、Workflow `release.yml`、Environment `npm-publish`。可以用 `npx -y npm@11 trust list @rook1echan/aer-llm` 检查；CLI 输出的权限可能同时包含 `publish, stage publish`。
6. 确认 GitHub 仓库存在 `npm-publish` environment；没有时可以在仓库 Settings → Environments 创建，或运行：

   ```bash
   gh api --method PUT repos/Rook1eChan/aer/environments/npm-publish
   ```

7. 完成以上步骤后，tag 触发的 `publish-npm` job 使用 OIDC trusted publishing 发布后续版本，不再需要本地 npm 登录或长期 token。

在四个包都发布成功并可从 registry 查询之前，不要推进 tag 或创建 GitHub Release。

## 1. 环境要求

- Node.js `>= 22.19.0`（仓库根 `engines`）。
- npm workspaces，根目录执行 `npm ci --ignore-scripts` 安装依赖。
- `package-lock.json` 的 `resolved` URL 必须指向 `https://registry.npmjs.org/`，不要提交镜像地址；`publish-npm` 使用 Node 24 并固定安装 `npm@11.16.0`，避免 npm 版本升级影响 trusted publishing，npm 也会拒绝 `registry.npmmirror.com` 等 remote tarball URL 并报 `EALLOWREMOTE`。
- 无需全局安装 TypeScript、esbuild 或 Biome，均来自 devDependencies。

## 2. 构建

```bash
npm ci --ignore-scripts
npm run build
```

`npm run build` 按依赖顺序构建 `tui → llm → agent → harness`：

- `tui`、`agent`：`tsc -p tsconfig.build.json`。
- `llm`：先从 models.dev 拉取 OpenAI/DeepSeek 模型数据并生成静态目录（`generate:models`），再执行离线构建。
- `harness`：`tsc` 生成 `dist`，复制主题 JSON 等资源，再用 esbuild 生成 `dist/bundle/cli.js` 与 `dist/bundle/rpc-entry.js`。

模型数据由 models.dev v2 生成到 `packages/llm/src/providers/data/openai.json` 和 `deepseek.json`，随后生成 `packages/llm/src/models.generated.ts`；不要手工修改生成文件。构建时抓取 models.dev 失败会输出错误并继续使用仓库里的现有静态快照。运行时启动刷新、缓存和用户覆盖规则见 `docs/MODEL_LIST.md`。

常用变体：

| 命令 | 作用 |
| --- | --- |
| `npm run generate:models` | 从 models.dev 拉取模型数据、更新静态 JSON 并重新生成 `models.generated.ts`；失败时保留旧数据 |
| `npm run check:model-data` | 校验静态 JSON 字段，并确认生成文件与数据一致 |
| `npm run build:offline` | 不联网，使用仓库现有静态模型数据直接构建全部包 |
| `npm run clean` | 清除各包 `dist` |
| `npm run shrinkwrap:harness` | 重新生成 `packages/harness/npm-shrinkwrap.json` |

## 3. 检查与测试

日常只检查本次改动涉及的包：

```bash
npx biome check packages/<pkg>/src packages/<pkg>/test
npx tsc -p packages/<pkg>/tsconfig.check.json --noEmit
npx vitest --run --config packages/<pkg>/vitest.config.ts packages/<pkg>/test/<目标目录>
```

全量检查由 GitHub Actions 承担。本地只在没有 CI、准备发布或排查跨包问题时执行：

```bash
npm run check
npm test
```

`npm run check` 依次执行：

1. `biome check --error-on-warnings .`
2. `check:pinned-deps`：外部直接依赖必须是精确版本
3. `check:runtime-deps`：公开包源码的外部导入必须在 `dependencies` 中声明
4. `check:ts-imports`：TypeScript 源码使用 `.ts` 相对导入
5. `check:entry-graphs`：`exports` 指向的入口存在，且不超出入口预算
6. `check:shrinkwrap`：`npm-shrinkwrap.json` 与依赖一致
7. `tsc --noEmit`：全仓类型检查

安装形态验证：

```bash
npm run check:package-install
```

该命令打包公开包，在仓库外的临时目录安装，并以用户视角运行 SDK 与 CLI smoke。

## 4. 本地发布流程

### 4.1 版本同步

所有公开包共享同一版本：

```bash
npm run version:patch
npm run version:minor
npm run version:major
```

`scripts/sync-versions.js` 会校验版本一致，同步内部依赖版本与 lockfile。

### 4.2 release 脚本

```bash
node scripts/release.mjs patch
node scripts/release.mjs minor --push
```

步骤：

1. 检查工作区干净。
2. 升级版本并同步内部依赖。
3. 把各包 `CHANGELOG.md` 的 `[Unreleased]` 改为本次版本。
4. 重新生成模型数据和 shrinkwrap。
5. 执行 check、离线构建、测试与仓库外安装验证。资源受限或测试已在其他环境通过时，可用 `AER_RELEASE_SKIP_TESTS=1` 跳过本地 `npm test`，check 与仓库外安装验证仍会执行；最终完整测试由 GitHub Actions 的 `verify` job 负责。
6. 本地 commit 并打 tag。
7. 为下一轮补 `[Unreleased]`。

显式版本 `x.y.z` 必须大于当前版本，不能再次运行脚本发布相同版本。默认只做本地 commit 和 tag，加 `--push` 才推送 `main` 与 tag。推送 tag 后由 `.github/workflows/release.yml` 构建归档、发布 npm 包并创建 GitHub Release。

推送 tag 前应确认本地 `npm run check` 通过；跳过本地检查会让 CI 的 `verify` 因格式或类型问题失败。tag 一旦推送不要自动移动或复用；如果发布失败需要重建已推送的 tag，先说明原因并得到用户明确同意，不要强推。

### 4.3 本地安装验证

```bash
npm run release:local
```

该命令打包所有公开包，安装到仓库外的隔离目录，再运行 CLI smoke。常用参数：

- `--out <dir>`：指定输出目录。
- `--force`：先删除已有输出目录。
- `--skip-check`：跳过 `npm run check`。
- `--skip-test`：跳过 `npm test`；也可以用环境变量 `AER_RELEASE_SKIP_TESTS=1` 达到同样效果。完整测试由 release workflow 的 `verify` job 执行。
- `--skip-install`：只生成 tarball。

### 4.4 构建 GitHub Release 归档

```bash
npm run build
npm run pack:release
```

`scripts/pack-release.mjs` 会打包公开 workspace 包，在仓库外的临时目录安装生产依赖并做仓库外安装与启动 smoke，然后在 `.artifacts/release/` 生成：

- `aer-<version>.tar.gz`：仅面向 Linux 的 Node 归档，内含 `bin/aer` 启动脚本和生产 `node_modules`。
- `SHA256SUMS`。
- `install.sh`：仓库根目录的一键安装脚本副本。

也可以指定输出目录：

```bash
node scripts/pack-release.mjs .artifacts/release
```

该流程不向 npm 发布。

### 4.5 一键安装脚本

`install.sh` 仅支持 Linux，用户执行：

```bash
curl -fsSL https://github.com/Rook1eChan/aer/releases/latest/download/install.sh | sh
```

脚本会：

1. 解析最新 GitHub Release 或指定版本（`sh -s -- 0.1.0` / `AER_VERSION=0.1.0`）；优先跟随 `releases/latest` 重定向，失败时回退 GitHub API。
2. 检测已有 aer：同版本跳过，自有旧版本升级，当前版本高于最新版本且未显式指定版本时不降级；未识别的已有 `aer` 命令默认报错（`--force` 可覆盖重装）。
3. 检查 Node.js `>= 22.19.0`；不满足时从 nodejs.org 下载并校验独立 Node.js 到 `${XDG_DATA_HOME:-$HOME/.local/share}/aer-node`。
4. 探测 GitHub 原站与镜像站（默认 `https://gh-proxy.com`，可用 `AER_RELEASE_MIRRORS` 覆盖）的下载速度，选择较快的源，动态显示下载速率与已下载/总计，下载 `aer-<version>.tar.gz` 与 `SHA256SUMS` 并校验 SHA256。
5. 解压到 staging、验证 `bin/aer --version` 后再移动到 `${XDG_DATA_HOME:-$HOME/.local/share}/aer/releases/<version>`，更新 `current` 与 `current-version`。
6. 创建启动器（默认 `~/.local/bin/aer`），必要时把该目录写入 shell profile 的 PATH 配置；成功后清理旧版本目录，保留新版本和更新前版本。
7. 显示 logo 与编号进度。

用户侧的安装、更新说明见 `docs/UPDATE.md`；`aer update` 命令用于更新当前安装（由 `install.sh` 管理的 Release 副本或包管理器全局安装）。

## 5. GitHub 发布 workflow

`.github/workflows/release.yml` 由 `v*` tag 或手动触发，包含三个 job：

- `verify`：Node.js 22；构建、检查、测试，生成 Linux 发布归档、`SHA256SUMS` 和 `install.sh`，并上传 artifact。
- `publish-npm`：Node.js 24 + 固定安装的 `npm@11.16.0`；push 触发或手动触发且 `dry_run=false` 时，使用 OIDC trusted publishing 发布四个公开包，跳过已发布版本（只校验包内容）。需要 npm 上已配置 trusted publisher 和 GitHub `npm-publish` environment；`npm ci` 要求 lockfile 的 `resolved` URL 指向官方 npm registry。`scripts/publish.mjs` 兼容 npm 10 的数组格式和 npm 12 的对象格式 `npm pack --dry-run --json` 输出。
- `release`：npm 发布成功后下载归档并创建 GitHub Release。

当前限制：

- 只支持 Linux，只发布 Node 归档，不构建 Bun 单文件二进制，也不生成 macOS/Windows/iOS 产物。
- 手动触发且 `dry_run=true` 时只验证和构建归档，不发布 npm，也不创建 Release。
- 首次发布前需要按 0.3 手动发布 npm 包并配置 trusted publisher；`publish-npm` 会跳过已经发布的版本。

其他 workflow：

- `.github/workflows/ci.yml`：push 与 pull request 上执行 build、check、安装验证与测试。
- `.github/workflows/npm-audit.yml`：每天定时执行生产依赖漏洞审计与 registry 签名校验，也可手动触发。

## 6. 评测

评测使用 `vitest-evals`，通过 `createPiCodingAgentHarness` 驱动真实 `AgentSession`。

```bash
AER_PROVIDER=deepseek AER_MODEL=deepseek-v4-flash npm run eval
```

也可以显式传参：

```bash
npm run eval -- --provider deepseek --model deepseek-v4-flash
```

默认模型选择依赖 `AER_PROVIDER` 与 `AER_MODEL` 同时设置；对应的 API key 通过 provider 的常规认证方式提供。

每次运行创建新的 artifact 目录：

```text
packages/eval/.eval/<时间戳>_<uuid>/
├── results.json
└── sessions/<runId>.jsonl
```

`results.json` 是 Vitest JSON 报告，`sessions/` 保存成功运行的会话 JSONL。可通过 `AER_EVAL_ARTIFACT_DIR` 指定固定目录。

当前评测集：

- `smoke.eval.ts`：无工具的基础对话。
- `docs.eval.ts`：读取发布文档并回答一个事实问题。

已知限制：

- 没有配置 provider、模型或 API key 时，评测会直接失败，不产生模型调用。
- 评测不在 CI 中运行，需要手动执行。
- 不包含 SWE-bench、扩展评测或多 harness 对比。
- `--continue`、`--resume`、`--fork`、`--session-id` 已解析但尚未接线；恢复会话使用 `--session <path>`。

## 7. 当前不包含的能力

- 原生模块（剪贴板、平台辅助）与纯 JS 之外的降级实现。
- 非 Linux 平台支持与产物（macOS、Windows、iOS 及平台二进制）。
- Bun 单文件二进制与 `build-binaries` workflow。
- 模型目录 JSON 产物发布到 R2。
- 贡献者门禁 workflow。
