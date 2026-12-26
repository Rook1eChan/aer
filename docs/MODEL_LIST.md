# 模型列表与刷新

本文说明 aer 的模型列表来源、构建时刷新、运行时刷新、缓存和用户覆盖规则。

## 1. 数据来源

模型目录的唯一上游是 [models.dev](https://models.dev) 的 v2 JSON：

```text
https://models.dev/experimental/v2.0/api.json
```

当前只接入两个内置 provider：

- `openai`
- `deepseek`

只保留满足以下条件的模型：

- `type` 为 `chat`
- `capabilities.tools.supported` 为 `true`
- `api` 中支持 `chat-completions` 协议

models.dev 的 `chat-completions` 映射到 aer 内部的 `openai-completions` API。只有 `responses` 协议、没有 `chat-completions` 的 OpenAI 模型不会出现在 aer 中。

## 2. 文件位置

| 路径 | 作用 |
| --- | --- |
| `packages/llm/src/models-dev.ts` | 请求 models.dev、过滤模型、映射字段；构建脚本和运行时共用 |
| `packages/llm/scripts/generate-models.ts` | 构建时拉取 models.dev，写入静态 JSON 并生成 `models.generated.ts` |
| `packages/llm/src/providers/data/openai.json` | OpenAI 模型静态快照 |
| `packages/llm/src/providers/data/deepseek.json` | DeepSeek 模型静态快照 |
| `packages/llm/src/models.generated.ts` | 由静态 JSON 生成的强类型模型常量，不手工修改 |
| `packages/llm/src/providers/openai.ts` | OpenAI provider，使用 `OPENAI_MODELS` |
| `packages/llm/src/providers/deepseek.ts` | DeepSeek provider，使用 `DEEPSEEK_MODELS` |
| `packages/harness/src/model-runtime/remote-catalog.ts` | 启动刷新包装、共享 models.dev 请求、4 小时本地缓存 |
| `packages/harness/src/model-runtime/runtime.ts` | 组合内置模型、启动刷新、models.json 与扩展 provider |
| `~/.aer/agent/models-store.json` | 运行时模型缓存 |

## 3. 构建时刷新

```bash
npm run generate:models
```

实际执行：

```text
packages/llm/scripts/generate-models.ts
```

流程：

```text
请求 models.dev v2 api.json
→ 转换 openai / deepseek 模型
→ 写入 src/providers/data/openai.json / deepseek.json
→ 校验静态数据
→ 生成 src/models.generated.ts
```

字段映射：

| models.dev | aer |
| --- | --- |
| `id` | `id` |
| `name` | `name` |
| `provider` | `provider` |
| `chat-completions` | `api: "openai-completions"` |
| provider 固定配置 | `baseUrl` |
| `modalities.input` 含 `image` | `input: ["text", "image"]` |
| `reasoning.supported`、`reasoning.effort` | `reasoning`、`thinkingLevelMap` |
| `limit.context`、`limit.output` | `contextWindow`、`maxTokens` |
| `cost.text` | `cost`（含 context tier override） |

固定 provider 配置：

- OpenAI：`https://api.openai.com/v1`
- DeepSeek：`https://api.deepseek.com`
  - 使用 DeepSeek compat：`supportsStore: false`、`supportsDeveloperRole: false`、`maxTokensField: "max_tokens"`、`requiresReasoningContentOnAssistantMessages: true`、`thinkingFormat: "deepseek"`

### 失败处理

`npm run generate:models` 从 models.dev 抓取失败时：

- 输出错误信息
- 不覆盖已有静态 JSON 和 `models.generated.ts`
- 继续使用仓库现有静态模型数据

如果 models.dev 返回空模型集合，也按刷新失败处理，不覆盖旧数据。

### 构建命令

```text
npm run build
  → llm: generate:models（联网刷新） → build:offline（校验并编译）
  → 其他包正常构建

npm run build:offline
  → 不联网
  → 使用仓库现有静态 JSON 校验并编译
```

## 4. 运行时刷新

交互模式启动时按 pi 的方式后台刷新，不阻塞界面启动。

触发时机：

- 交互模式启动后：后台刷新一次，15 秒超时
- 打开 `/model` 时：选择器先显示当前快照，后台刷新后更新列表
- `/login` 成功后：刷新对应 provider 的模型目录
- print / JSON / RPC 模式：不主动联网，使用静态模型或本地缓存
- 设置 `AER_OFFLINE`：禁用所有网络刷新

刷新流程：

```text
ModelRuntime.create
  → 读取 auth.json、models.json、models-store.json
  → 恢复每个 provider 的缓存模型（如果有）
  → 注册 OpenAI / DeepSeek 启动刷新包装

交互模式启动 / 打开 /model / /login
  → runtime.refresh({ allowNetwork: true })
  → 命中 4 小时缓存则直接使用缓存
  → 否则抓取 models.dev（OpenAI 和 DeepSeek 共享一次请求）
  → 成功：替换该 provider 的模型列表并写入 models-store.json
  → 失败或超时：输出错误，继续使用本地缓存或静态模型
```

### 本地缓存

缓存位置：

```text
~/.aer/agent/models-store.json
```

缓存规则：

- 每个 provider 保存 `models`、`checkedAt`、marker `etag: "models.dev:v2"`
- 上次成功刷新距今不足 4 小时：跳过网络请求
- 超过 4 小时：重新拉取 models.dev
- 拉取成功：更新缓存
- 拉取失败：保留旧缓存（没有缓存时使用仓库静态模型），并记录失败检查时间
- 旧的 pi.dev 远程目录缓存不会用于内置 provider

### 刷新失败

刷新失败不会清空模型列表，也不会阻止 agent 启动：

- 有本地缓存：使用缓存模型
- 无本地缓存：使用 `models.generated.ts` 里的静态模型
- 交互模式在 transcript 中显示错误提示

## 5. 模型优先级与用户覆盖

最终模型列表按以下优先级组合：

```text
内置 provider（静态快照 + 启动刷新结果）
  → models.json 中新增的 models / provider 配置
  → 扩展 provider（含 refreshModels 的动态 provider）
  → models.json 的 modelOverrides 顶层覆盖
```

要点：

- `models.json` 的模型和 override 始终覆盖内置模型或刷新结果
- `modelOverrides` 可以覆盖 contextWindow、maxTokens、cost、reasoning、input、compat、headers 等字段
- 只有配置了可用认证的 provider 的模型会出现在可用模型列表中
- 扩展 provider 仍可使用自己的 `refreshModels` 和 `ModelsStore`
- 不再使用 pi.dev 远程模型目录，也不发布 R2 模型目录

## 6. 已知限制

- 模型数据只来自 models.dev；models.dev 在国内可能较慢或不稳定
- 首次安装/首次启动需要下载完整的 models.dev v2 目录（约 14MB）
- 当前只实现 `openai` 和 `deepseek` 两个内置 provider
- 当前只支持 `chat-completions` 协议的 OpenAI 模型；仅支持 `responses` 的模型不会列出
- 当前没有 Anthropic 模型目录与 provider
- 没有独立的强制刷新 CLI 命令；交互启动、`/model` 和 `/login` 会触发刷新
