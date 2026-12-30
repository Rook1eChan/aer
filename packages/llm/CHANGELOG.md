# Changelog

## [Unreleased]

## [0.2.0] - 2026-12-30

### Changed

- 构建不再从 models.dev 抓取模型目录；模型目录改由 `aer-models` 仓库维护并在运行时拉取。

### Fixed

- 余额不足文案（`insufficient balance`）纳入不可重试分类，避免被自动重试延误。

## [0.1.2] - 2026-12-26

## [0.1.1] - 2026-12-26

### Added

- 新增 models.dev 模型目录映射与抓取：`generate-models` 从 models.dev v2 拉取 OpenAI、DeepSeek 的 `chat-completions` 模型，更新 `src/providers/data/openai.json`、`deepseek.json` 并生成 `models.generated.ts`。
- 导出 `models-dev` 映射工具，供构建脚本与 harness 启动刷新共用。

### Changed

- 移除 Anthropic 静态模型目录占位与生成常量；当前内置模型目录仅面向 OpenAI 和 DeepSeek。

### Fixed

- `generate-models` 从 models.dev 抓取失败时输出错误并继续使用仓库现有静态模型数据。

## [0.1.0] - 2026-12-21

### Breaking Changes

- 移除 deferred 响应相关类型与 `stopReason: "deferred"`；当前没有真实 provider 使用该能力。

### Added

- 补齐 npm 发布元数据：`license: MIT`、`engines.node` 与 `keywords`。
- 初始化 `@rook1echan/aer-llm` 包骨架：构建、测试与公共导出占位。
- 新增统一类型：消息、内容块、工具、模型、用量、请求选项。
- 引入 `typebox` 依赖，用于工具参数 schema。
- 增加类型构造、JSON 序列化与用量不变量测试。
- 实现 `EventStream` 与 `AssistantMessageEventStream`：事件顺序、结束与最终结果提取。
- 实现流式 JSON 解析：`repairJson`、`parseJsonWithRepair`、`parseStreamingJson`。
- 实现 `lazyStream`：同步返回外层流，初始化失败转为 `error` 事件。
- 公共入口导出事件流、JSON 解析与延迟初始化 API。
- 新增 `Provider` / `Models` 注册表与 `createProvider`：静态模型、动态覆盖、按 API 分派。
- 新增 API key 认证解析与 `applyAuth`。
- 新增模型目录压平与 OpenAI、Anthropic、DeepSeek 最小目录。
- 新增 `ModelsStore` 与动态刷新合并。
- 新增 faux provider，以及注册表、认证、刷新测试。
- 新增 context 用量估算：`estimateContextTokens`、`estimateMessageTokens`、`getUsageTokens`。
- 新增 `simple-options`：`buildBaseOptions`、`clampMaxTokensToContext` 与思考预算计算。
- 新增 OpenAI Chat Completions 消息与工具转换：`convertMessages`、`convertTools`、`resolveCompat`。
- 新增 Chat Completions 请求构造与 SSE 解析：`buildRequest`、`stream`、`streamSimple`，产出文本与思考事件。
- 新增 tool call 分片累积、usage 解析与 `finish_reason` 映射。
- 新增 `providerRequestWithRetry`：429、5xx 与网络错误按 `Retry-After` 重试。
- 新增 `ProviderHttpError` 与 `formatProviderErrorBody`，统一非 2xx 错误信息。
- 新增 `lazyApi`，按需加载 API 实现。
- `stream` 支持 `timeoutMs`，与调用方 `signal` 合并。
- 新增 OpenAI 与 DeepSeek provider 工厂，并通过 `lazyApi` 绑定 `openai-completions` adapter。
- 公共入口导出 provider 工厂与 lazy adapter。
- 新增 `FileCredentialStore`：`auth.json` 持久化、`0600` 权限、原子替换与串行写入。
- 新增 `ApiKeyAuth.login` 与 `Models.login` / `logout`，支持交互式保存与删除 credential。
- 新增 `Models.checkAuth` 与 `checkProviderAuth`；认证解析与检查失败统一包装为 `ModelsError("auth")`。
- 新增 `validateToolArguments`：按 TypeBox schema 校验工具参数，克隆后删除可选 `null`、执行类型转换，失败时报告路径与原始参数。
- 新增 `validateToolCall`：按名字找到工具后复用同一套校验，未知工具名单独报错。

- 新增 `RetryPolicy`、`RetryCallbacks` 与 `retryAssistantCall`，按指数退避重试可恢复的 assistant 错误。
- 新增上下文溢出识别：`isContextOverflow` 与 `isRecoverableLength`，覆盖错误文本、静默溢出与输出截断三种情况。
- `Models.getAvailable` 增加可选 `AuthOperationOptions`，允许调用方传入中止信号。
- 模型目录改由 `src/providers/data/*.json` 生成 `models.generated.ts`；新增 `generate:models`、`check:model-data` 与离线构建入口。

### Changed

- 将 `InMemoryCredentialStore` 移到独立文件 `auth/in-memory-credential-store.ts`；公共导出不变。

- 请求构造函数 `buildParams` 重命名为 `buildRequest`，请求体局部变量改用 `payload`。

### Fixed

### Removed
