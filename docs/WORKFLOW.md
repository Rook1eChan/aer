# GitHub Actions 工作流

本文件说明 `.github/workflows/` 下每个 workflow 的触发条件、执行步骤和结果去向。

## 1. 总览

| 文件 | 触发 | 作用 |
| --- | --- | --- |
| `ci.yml` | push、pull request | 构建、全量检查、安装形态验证与测试 |
| `npm-audit.yml` | 每天定时、手动 | 审计生产依赖漏洞并校验 registry 签名 |
| `release.yml` | 推送 `v*` tag、手动 | 验证、构建 Linux 发布归档、发布 npm 包、创建 GitHub Release |

`ci.yml` 与 `npm-audit.yml` 使用 Node.js 22；`release.yml` 的 `verify` 使用 Node.js 22，`publish-npm` 使用 Node.js 24。

## 2. `ci.yml`

### 触发

- 任意分支的 `push`
- 任意分支的 `pull_request`

同一分支的旧运行会被取消：

```yaml
concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true
```

### job: `check`

1. `actions/checkout@v4` 检出代码。
2. `actions/setup-node@v4` 安装 Node.js 22 并启用 npm 缓存。
3. `npm ci --ignore-scripts`：按 lockfile 安装，不执行依赖的生命周期脚本。
4. `npm run build`：按 `tui → llm → agent → harness` 顺序构建。
5. `npm run check`：全量 Biome、依赖约束、入口检查、shrinkwrap 检查与 `tsc --noEmit`。
6. `npm run check:package-install`：在仓库外临时目录安装打包后的公开包，运行 SDK 与 CLI smoke。

### job: `test`

1. 检出代码并安装 Node.js 22。
2. `npm ci --ignore-scripts`。
3. `npm run build`。
4. `npm test`：运行各 workspace 的测试。

两个 job 并行执行，任何一个失败都视为 CI 失败。分支保护把 `check` 和 `test` 设为 required check。

## 3. `npm-audit.yml`

### 触发

- 定时：`cron: "0 16 * * *"`，即北京时间每天 00:00。
- 手动：Actions 页面 `workflow_dispatch`。

### 权限

只有 `contents: read`，不能写入仓库。

### 步骤

1. 检出代码，安装 Node.js 22 并启用 npm 缓存。
2. `npm ci --ignore-scripts --no-audit --no-fund`：精确安装，但不执行生命周期脚本，本次也不顺带审计。
3. `npm audit --omit=dev --audit-level=moderate`：只审计生产依赖；发现 moderate 及以上漏洞时以非零退出码失败。
4. `npm audit signatures --omit=dev`：校验生产包的 registry 签名，确认包来自官方 npm 且内容未被篡改。

### 结果

- 只产生 workflow 成功/失败状态，失败时按 GitHub 通知设置发邮件。
- 不自动创建 issue、不升级依赖、不生成报告 artifact。
- 不覆盖 devDependencies 的漏洞；需要联网访问 npm registry。
- 这个任务没有 push 触发，修改 `package-lock.json` 后要等下一次定时运行或手动触发。

## 4. `release.yml`

### 触发

- 推送形如 `v0.1.0` 的 tag。
- 手动触发，输入：
  - `tag`：要发布的 tag，必填。
  - `dry_run`：默认 `true`，只验证和构建发布归档，不发布 npm，也不创建 GitHub Release。

`RELEASE_TAG` 环境变量取手动输入的 `tag`，否则取触发本次运行的 tag 名。

### 并发

```yaml
group: release-${{ github.event.inputs.tag || github.ref_name }}
cancel-in-progress: false
```

同一 tag 的发布不会互相取消。

### job: `verify`

1. 按 `RELEASE_TAG` 检出代码。
2. 安装 Node.js 22 与依赖。
3. 执行 `npm run build`、`npm run check`、`npm test`。
4. `sh -n install.sh`：检查安装脚本语法。
5. `node scripts/pack-release.mjs .artifacts/release`：构建 Linux 发布归档 `aer-<version>.tar.gz` 与 `SHA256SUMS`，复制 `install.sh`，并在仓库外做安装和启动 smoke。
6. 上传 artifact `release-assets-<tag>`，没有文件时直接失败。

### job: `publish-npm`

只有 `verify` 成功后才运行，且受 push / `dry_run=false` 条件约束。

1. 按 `RELEASE_TAG` 检出代码。
2. 使用 Node.js 24，并固定安装 `npm@11.16.0`（`--ignore-scripts`）用于 trusted publishing，然后执行 `npm ci --ignore-scripts`、`npm run build`。lockfile 的 `resolved` URL 必须指向 `https://registry.npmjs.org/`；npm 会拒绝镜像的 remote tarball URL（`EALLOWREMOTE`）。
3. `node scripts/publish.mjs`：按 `@rook1echan/aer-llm → @rook1echan/aer-tui → @rook1echan/aer-agent → @rook1echan/aer-harness` 顺序发布四个公开包，跳过已发布版本；使用 OIDC trusted publishing 与 provenance。脚本兼容 npm 10/12 的 `npm pack --dry-run --json` 输出格式。
4. 权限为 `contents: read` + `id-token: write`，environment 为 `npm-publish`。

首次发布前需要人工发布一次并配置 trusted publisher，详见 `docs/RELEASE.md` 0.3。

### job: `release`

只有 `publish-npm` 成功后才运行，且受 push / `dry_run=false` 条件约束。

1. 下载 artifact `release-assets-<tag>` 到 `release-assets/`。
2. `gh release create "$RELEASE_TAG" --verify-tag --generate-notes release-assets/*`：创建 GitHub Release 并上传归档、校验和与 `install.sh`。

权限为 `contents: write`，不使用 npm 发布凭据。

### 当前限制

- 只支持 Linux，只上传 Node 归档；不构建 Bun 单文件二进制，也不生成 macOS/Windows/iOS 产物。
- 手动触发且 `dry_run=true` 时只验证并上传 workflow artifact，不发布 npm，也不创建 GitHub Release。

## 5. 未实现的工作流

原项目还有一套社区治理 workflow，aer 目前没有移植：

- `pr-gate.yml`：自动关闭未批准贡献者的 PR。
- `issue-gate.yml`：自动关闭未批准贡献者的 issue，并打 `untriaged` 标签。
- `approve-contributor.yml`：维护者回复 `lgtm` / `lgtmi` 后更新批准名单并提交。
- `issue-triage-labels.yml`：维护 `untriaged`、`no-action`、`last-read`、`inprogress` 标签流转。
- `remove-inprogress-on-close.yml`：issue 关闭时移除 `inprogress` 标签。

这套流程依赖 `CONTRIBUTING.md`、`.github/APPROVED_CONTRIBUTORS` 和固定标签名。在补齐这些前置条件之前，直接启用会把所有新 issue 和 PR 自动关闭。

## 6. 本地对应命令

| workflow 步骤 | 本地命令 |
| --- | --- |
| `check` job | `npm run build && npm run check && npm run check:package-install` |
| `test` job | `npm run build && npm test` |
| 生产依赖审计 | `npm audit --omit=dev --audit-level=moderate` |
| 签名校验 | `npm audit signatures --omit=dev` |
| 发布准备 | `node scripts/release.mjs <patch\|minor\|major>` |
| npm 发布预检 | `node scripts/publish.mjs --dry-run` |
| npm 发布 | `npm run build && node scripts/publish.mjs` |
| 构建 Release 归档 | `npm run build && npm run pack:release` |
| 安装脚本语法检查 | `sh -n install.sh` |
| 本地安装验证 | `npm run release:local` |

改动只涉及单个包时，日常迭代只需运行该包的 Biome、`tsc -p packages/<pkg>/tsconfig.check.json` 和 Vitest；全量检查交给 CI。
