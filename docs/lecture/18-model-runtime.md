# 18 模型运行时与解析

> 课程状态：验收通过
> 覆盖模块：`core/model-runtime.ts`、`core/model-config.ts`、`core/model-resolver.ts`、`core/model-registry.ts`、`core/models-store.ts`、`core/provider-composer.ts`、`core/remote-catalog-provider.ts`、`core/provider-attribution.ts`
> 课程文件：18-model-runtime.md
> 本课产出：在 `@rook1echan/aer-llm` 的 Models 注册表之上，建立产品层模型运行时：组合配置与 provider、维护认证快照、刷新动态目录、解析模型引用，并为 AgentSession 提供真实 `streamSimple`。

---

## 0. 阅读前

| 术语 | 含义 |
| --- | --- |
| provider | 模型提供方，例如 `anthropic`、`openai`、`deepseek`。它包含认证方式、模型目录与请求实现。 |
| model | 某个 provider 下的具体模型描述，包含 id、API 家族、上下文窗口、价格与能力。 |
| credential | 访问 provider 的凭证，当前主要是 API key。 |
| catalog | 模型目录，描述某个 provider 有哪些模型。 |
| `models.json` | 用户维护的模型配置，可以新增 provider、定义模型、覆盖模型字段与请求头。 |
| composition | 组合：把内置 provider、`models.json` 与扩展注册的 provider 合并成一个最终 provider。 |
| snapshot | 快照：某一时刻的模型列表、可用模型、已配置 provider 与认证状态的只读视图。 |
| ModelRegistry | 面向扩展的同步门面，包装异步的 `ModelRuntime`。 |
| scoped model | 通过 `--models` 等模式筛选出的模型范围，供 Ctrl+P 循环或列表使用。 |
| alias | 不带日期后缀的模型 id，例如 `claude-opus`；日期版本则是 `claude-opus-20250101`。 |
| attribution | 请求归因头，例如 OpenRouter 的 `HTTP-Referer`、OpenCode 的 session 头。 |

课程 04 已经实现 `Models` 注册表与 `createProvider`；课程 05 实现 OpenAI 兼容适配器；课程 07 实现 API key 认证与 credential 存储。本课讨论的是这些能力之上的产品层：用户配置、动态目录、模型选择与请求凭据。

## 1. 构建目标

课程 04–07 能回答“给定一个 provider 和一个模型，如何发请求”。实际产品还要回答四个问题：

1. 用户写了 `models.json`，新增 provider、覆盖模型价格或请求头，如何合并进内置目录？
2. 网络目录、持久化目录与内置目录冲突时，以谁为准？离线启动还能不能用？
3. CLI 的 `--provider`、`--model`、`--models`、会话恢复、settings 默认值，如何统一解析成一个模型？
4. UI 需要同步展示“哪些 provider 已配置、哪些模型可用”，而认证检查是异步的，如何避免每次渲染都等待？

本课的核心是把“配置、目录、认证、选择”收拢到一个运行时对象里，让 AgentSession 只依赖 `getModel`、`hasConfiguredAuth`、`getAuth`、`streamSimple` 这组稳定接口。

## 2. A：概念与功能讲解

### 2.1 本课主线

模型请求的完整路径：

```text
内置 provider 目录
  + models.json 覆盖
  + 扩展注册的 provider
        ↓
provider composition（组合）
        ↓
ModelRuntime（认证快照、可用模型、请求入口）
        ↓
model resolver（CLI / settings / 会话恢复 / scoped patterns）
        ↓
AgentSession 选择模型并调用 streamSimple
```

这条路径解决三个分离：

- 配置如何变成 provider
- provider 如何变成“当前可用的模型”
- 当前模型如何被选中并带上正确凭据

### 2.2 为什么仅有 Models 注册表不够

`@rook1echan/aer-llm` 的 `Models` 解决的是“注册与分发”：

```ts
models.setProvider(provider);
models.getModel(provider, modelId);
models.streamSimple(model, context, options);
```

它不知道：

- `models.json` 里的 `modelOverrides` 如何覆盖价格与兼容性字段
- 哪个 provider 当前有 credential
- 网络目录是否比内置目录新
- `--model sonnet:high` 应该解析成哪个模型
- OpenRouter 请求是否需要归因头

这些属于产品层策略，放在 `Models` 里会让底层注册表承担配置与 UI 语义。原项目把它们拆到 `model-runtime.ts`、`model-config.ts`、`provider-composer.ts`、`model-resolver.ts`。

### 2.3 三层 provider 配置

原项目把 provider 配置分成三层：

1. **内置目录**
   `@earendil-works/pi-ai/providers/all` 提供静态 provider 与模型。它代表随版本发布的已知模型。

2. **`models.json`**
   用户可以：
   - 新增一个完全自定义的 provider
   - 给已有 provider 设置 `baseUrl`、`headers`、`apiKey`、`compat`
   - 新增模型定义
   - 用 `modelOverrides` 覆盖已有模型的价格、上下文窗口、思考档位映射等

3. **扩展注册**
   扩展可以注册原生 `Provider`，也可以注册 `ProviderConfigInput`。后者适合“声明式 provider”：给一个 `baseUrl`、一个 API 家族和一组模型，就能接入新的 OpenAI 兼容服务。

组合顺序大致是：

```text
builtin
  → models.json 的 provider 字段与模型定义
  → 扩展注册的 provider
  → models.json 的 modelOverrides
```

具体优先级以实现为准，但原则稳定：越靠近用户的配置越晚应用；`modelOverrides` 在模型最终生成后再覆盖一次，保证用户能改到内置模型与扩展模型最终产出的字段。

`models.json` 的解析有几个细节：

- 允许 JSON 注释与 BOM
- 用 schema 校验完整结构
- 每个 provider 加载后深拷贝并冻结，避免运行时被意外修改
- 解析错误不会让进程崩溃，而是记录到 `ModelJson.getError()`，由运行时统一展示

这种“错误变成诊断”的做法很关键：一个坏的 `models.json` 不应让整个 CLI 无法启动。

### 2.4 provider composition

组合（composition）把三层配置合并成一个可用的 `Provider`。原项目的 `composeModelProvider` 负责：

- 合并模型列表：内置模型 + `models.json` 新模型 + 扩展模型
- 应用 `modelOverrides`
- 合并 `baseUrl`、`headers`、`compat`
- 组合认证：内置认证、`models.json` 的 `apiKey`、扩展的 `apiKey` 或 OAuth
- 保留 `stream` / `streamSimple` / `refreshModels` / `filterModels`

组合失败时，运行时不会直接丢弃 provider：

```text
compose 失败
  → 记录 compositionErrors
  → 如果有内置 provider，回退到内置 provider
  → 没有内置 provider 时删除该 provider
```

这样用户写错一个自定义 provider，不影响其他模型的使用。

组合还需要处理认证的细节：

- `apiKey` 可以来自 models.json、扩展配置、环境变量、命令输出或 credential 存储
- `authHeader: true` 表示把 API key 写进 `Authorization: Bearer ...`
- 请求头可以来自 provider、模型、`modelOverrides`，并按覆盖顺序合并
- OAuth 与 API key 可以共存；没有 API key 的 OAuth-only provider 不应伪造一个 API key 登录方式

原项目支持 OAuth，本项目在课程 07 已决定只实现 API key，所以组合层会保留接口位置，但不实现 OAuth 流程。

### 2.5 ModelRuntime 的职责

`ModelRuntime` 是产品层的模型入口。它持有：

- `Models` 实例
- credential 存储
- `models.json` 快照
- 动态目录存储 `ModelsStore`
- provider 组合结果与组合错误
- 认证与可用性快照

#### 快照

运行时维护一份 `ModelRuntimeSnapshot`：

```text
all                 全部模型
available           当前有 credential 的模型
configuredProviders 已配置认证的 provider
storedProviders     有持久化 credential 的 provider
auth                provider → AuthCheck
```

快照的意义是让 UI 同步读取：

```ts
runtime.getAvailableSnapshot();
runtime.hasConfiguredAuth(provider);
runtime.getProviderAuthStatus(provider);
```

这些调用不需要等待网络或 credential 读取。真正的异步检查发生在刷新时。

#### 可用性刷新

认证检查与 `getAvailable` 是异步的，而且可能并发触发。原项目用序号（sequence）避免旧结果覆盖新结果：

```text
refresh #1 开始
refresh #2 开始
#2 先完成 → 写入快照
#1 后完成 → 序号过期，丢弃
```

否则用户刚登录一个 provider，旧的“未配置”结果可能把状态改回去。

#### 请求入口

`stream` 与 `streamSimple` 都是惰性流：

```ts
streamSimple(model, context, options) {
  return lazyStream(model, async () => {
    const prepared = await prepareRequest(model, options);
    return prepared.provider.streamSimple(prepared.model, context, prepared.options);
  });
}
```

`prepareRequest` 负责：

1. 找到 provider
2. 解析该模型的认证
3. 合并 headers 与 env
4. 处理 `auth.baseUrl` 覆盖
5. 把解析后的 API key、headers、env 交给 provider

这解释了为什么 AgentSession 不需要自己处理 API key：它只调用 `modelRuntime.streamSimple`，运行时在请求前解析 credential。

#### credential 变更

登录、登出、设置运行时 API key 都会改变模型可用性。原项目把这些操作按 provider 串行化：

```text
login(provider)
  → 等待同一 provider 的上一次 credential 操作
  → 更新 credential
  → 重新 compose provider
  → 刷新该 provider 的可用性
```

串行化避免两个并发登录互相覆盖，也避免“credential 已写入、内存快照还没更新”的中间状态。

### 2.6 动态目录与持久化

模型目录有两个来源：

- **静态目录**：随包发布，放在代码里
- **动态目录**：从网络或用户配置获得，可能随时间变化

原项目用 `ModelsStore` 持久化动态目录：

```text
models-store.json
  providerId → {
    models,
    checkedAt,
    lastModified,
    etag
  }
```

网络目录来自 `pi.dev/api/models/providers/<provider>`。刷新时：

- 离线或未开启网络：只恢复已持久化的目录
- 缓存未过期：跳过网络请求
- 有 ETag：用 `If-None-Match` 条件请求，304 只更新检查时间
- 404/501：记录“该 provider 没有远程目录”，避免反复请求
- 网络失败：保留旧缓存，不让模型列表消失
- 本地内置目录更新后，比本地更旧的远程目录不再覆盖

这套机制的动机是“离线可用”和“目录新鲜度”同时满足。模型目录是低频变化的数据，适合缓存；认证状态是高频变化的数据，不适合持久化。

### 2.7 ModelRegistry：同步门面

`ModelRegistry` 是 `ModelRuntime` 的同步兼容层，主要给扩展使用。

扩展的 API 是同步的：

```ts
registry.getAll();
registry.find(provider, modelId);
registry.hasConfiguredAuth(model);
registry.getProvider(provider);
```

运行时本身是异步的，因为它要读 credential、刷新目录。`ModelRegistry` 把异步操作留在 `refresh()`，其余读取走当前快照。

这是一种门面（facade）：扩展只需要一个稳定的同步对象，不需要理解运行时的刷新与序号机制。

本项目在课程 20 接入扩展时也会需要类似的门面；课程 18 可以先只实现运行时，门面按需补。

### 2.8 模型解析

模型解析解决“用户写的一段字符串对应哪个模型”。原项目的 `model-resolver.ts` 支持：

- 精确引用：`provider/modelId`
- 裸模型 id：`sonnet`
- 模糊匹配：按 id 或 name 包含匹配
- alias 优先：有 `claude-sonnet` 与 `claude-sonnet-20250101` 时优先 alias
- 日期版本：没有 alias 时选最新的日期版本
- 思考档位后缀：`sonnet:high`
- provider 推断：`zai/glm-5` 优先解释为 provider `zai` + 模型 `glm-5`
- 歧义处理：同一个裸 id 出现在多个 provider 时，优先唯一已认证的 provider；仍有歧义则报错，要求用户写清楚

#### scoped models

`--models` 支持模式列表，例如：

```text
anthropic/*
openai/gpt-*
*sonnet*:high
```

解析后得到 `ScopedModel[]`，每项包含模型与可选思考档位。它用于：

- Ctrl+P 在指定模型范围内循环
- 启动时选择第一个 scoped model
- TUI 展示可选模型列表

#### 初始模型优先级

原项目 `findInitialModel` 的顺序是：

1. CLI 显式 `--provider` + `--model`
2. scoped models 的第一个（仅在非恢复会话时）
3. 会话恢复的模型
4. settings 保存的默认模型
5. 已知 provider 的默认模型
6. 第一个可用模型
7. 没有模型

这个顺序解释了为什么“恢复会话”优先于 settings 默认值，但 CLI 显式参数又高于会话恢复。

#### 恢复失败

恢复模型失败时，运行时按以下顺序回退：

```text
原模型不存在或无认证
  → 使用当前已有模型
  → 否则找可用模型中的默认模型
  → 否则找第一个可用模型
  → 否则没有模型
```

同时返回 `fallbackMessage`，让 UI 告诉用户“原来的模型不可用，已切换到哪个模型”。

### 2.9 请求归因头

`provider-attribution.ts` 处理与业务无关、但 provider 需要的请求头：

- OpenRouter：`HTTP-Referer`、`X-OpenRouter-Title`、`X-OpenRouter-Categories`
- OpenCode：`x-opencode-session`、`x-opencode-client`

这些头受安装遥测开关控制。OpenCode 的 session 头只在模型属于 OpenCode 时添加。

归因头放在请求层，而不是模型定义里，原因是它依赖运行时上下文：settings、sessionId、最终选中的模型。把这类逻辑写进模型目录会让目录变成“请求策略”的混合体。

### 2.10 本地模型扩展

原项目的 `extensions/llama/*` 是一个完整的本地模型接入：

- 下载并管理 llama.cpp 二进制
- 从 Hugging Face 搜索、下载模型
- 启动本地 OpenAI 兼容服务
- 把本地模型注册成 provider
- 提供模型选择 UI

它验证了一个设计点：运行时必须允许“没有内置目录的 provider”。扩展注册 provider 后，`ModelRuntime` 需要重新组合、刷新目录，并让新模型出现在 `getModels` 与 `getAvailable` 中。

本项目决定不实现本地模型接入，课程 18 只讨论运行时如何承接扩展 provider 的注册与刷新，不实现 llama.cpp 管理。

### 2.11 与整体系统的关系

```text
课程 04  Models 注册表
课程 05  API 适配器
课程 07  API key 与 credential
        ↓
课程 16  settings / models.json 路径 / 信任
        ↓
本课     ModelRuntime / provider composition / model resolver
        ↓
课程 17  AgentSession 通过 AgentModelRuntime 使用模型
课程 19  CLI 启动时解析 --provider / --model / --models
课程 20  扩展注册 provider，ModelRegistry 暴露给扩展
课程 23  TUI 展示模型、认证状态、Ctrl+P 循环
```

课程 17 定义的 `AgentModelRuntime` 是这里的消费接口：

```ts
interface AgentModelRuntime {
  getModel(provider: string, modelId: string): Model | undefined;
  hasConfiguredAuth(provider: string): boolean;
  getAuth(model: Model): Promise<AuthResult | undefined>;
  streamSimple(model, context, options?): AssistantMessageEventStream;
}
```

课程 18 要提供真实实现，替换课程 17 的占位运行时。

### 2.12 设计取舍

| 取舍 | 原因 |
| --- | --- |
| 配置、组合、运行时、解析分层 | 每层只处理一个问题，便于测试与替换 |
| `models.json` 解析失败只记诊断 | 一个坏配置不应阻塞整个 CLI |
| 组合失败回退内置 provider | 自定义 provider 出错时保留基础能力 |
| 运行时维护快照 | UI 同步读取，避免每次渲染等待认证 |
| 刷新使用序号 | 避免旧异步结果覆盖新状态 |
| 动态目录持久化 | 离线启动仍能看到上次的模型列表 |
| 远程目录带 ETag 与新鲜度窗口 | 降低网络请求量，同时保持目录更新 |
| `ModelRegistry` 与运行时分离 | 扩展需要同步接口，运行时需要异步刷新 |
| 解析逻辑独立于运行时 | CLI、TUI、SDK 共用同一套选择规则 |
| 归因头放在请求层 | 它依赖 settings、session 与最终模型，不适合写进目录 |

### 2.13 小结

| 结论 | 说明 |
| --- | --- |
| 本课主题 | 把配置、目录、认证与选择收拢成产品层模型运行时 |
| 三层配置 | 内置目录、`models.json`、扩展 provider |
| 组合 | 合并模型、认证、headers、compat，并隔离错误 |
| 运行时 | 快照、可用性刷新、请求认证、动态目录、credential 操作 |
| 解析 | 精确/模糊匹配、思考后缀、scoped patterns、初始模型优先级、恢复回退 |
| 与 AgentSession 的关系 | 提供真实 `AgentModelRuntime`，替换占位实现 |
| 与扩展的关系 | 扩展注册 provider，`ModelRegistry` 提供同步读取 |
| 与 CLI/TUI 的关系 | 共用解析规则；CLI 负责参数，TUI 负责展示与循环 |

---

## 3. 讨论与确认记录

| 日期 | 类型 | 内容 | 对 B 的影响 |
| --- | --- | --- | --- |
| 2026-11-30 | 进度 | 课程 17 验收通过 | 开始课程 18 A |
| 2026-11-30 | 范围 | 本课聚焦产品层模型运行时与解析；本地模型 llama 扩展保持后置 | 待讨论 B 时确认具体范围 |
| 2026-11-30 | 进度 | 用户读完 A，要求生成 B | 进入 B 待确认 |
| 2026-11-30 | 确认 | 一律采用原仓库实现；llama 不实现；缺失支撑文件补上；占位改真实运行时；resolver 按原项目；`--api-key` 按原项目 | B 通过，写入 T-18 |

---

## 4. B：具体实现规划

> B 已确认。任务 T-18-0 至 T-18-6 已写入 `BUILD_PLAN.md`。

### 4.1 原项目实现

| 文件 | 职责 |
| --- | --- |
| `core/model-config.ts` | 读取并校验 `models.json`，生成不可变的 provider 配置快照；解析错误转成诊断文本 |
| `core/provider-composer.ts` | 把内置 provider、`models.json`、扩展 provider 组合成最终 `Provider`；组合认证、headers、compat 与模型目录 |
| `core/model-runtime.ts` | 产品层模型运行时：快照、认证状态、可用性刷新、请求前认证、动态目录、provider 注册、stream 入口 |
| `core/model-registry.ts` | 面向扩展的同步门面，包装 `ModelRuntime` |
| `core/models-store.ts` | 动态模型目录的持久化存储，文件版带锁与 revision 检查 |
| `core/remote-catalog-provider.ts` | 给内置 provider 增加远程目录 overlay：缓存、ETag、304、404、离线与新鲜度窗口 |
| `core/model-resolver.ts` | 模型引用解析、scoped patterns、CLI 模型解析、初始模型选择、会话恢复回退 |
| `core/provider-attribution.ts` | OpenRouter / OpenCode 请求归因头，受安装遥测设置控制 |
| `extensions/llama/*` | 本地 llama.cpp provider、模型下载与选择 UI（本项目不实现） |

关键流程：

1. `ModelRuntime.create` 读取 `models.json` 与 `models-store.json`，加载内置 provider，给每个 provider 套远程目录 overlay，然后组合 provider 并刷新快照。
2. `composeModelProvider` 依次应用 `models.json` 的 provider 字段、模型定义、扩展 provider、`modelOverrides`，同时组合 API key / headers / `authHeader`。
3. `ModelRuntime` 维护 `all`、`available`、`configuredProviders`、`storedProviders`、`auth` 五个快照字段；UI 同步读取快照，异步刷新负责更新。
4. `getAvailable` / `refresh` 用序号防止旧结果覆盖新结果；`login` / `logout` / `setRuntimeApiKey` 按 provider 串行化。
5. `streamSimple` 通过 `prepareRequest` 解析认证、合并 headers 与 env、应用 `auth.baseUrl`，再用 `lazyStream` 延迟发起请求。
6. `model-resolver` 先做精确匹配，再做模糊匹配与 alias 选择；支持 `pattern:thinking` 后缀、provider 推断、歧义检测与 scoped glob。
7. `findInitialModel` 的优先级是 CLI → scoped 第一个 → 会话恢复 → settings 默认 → provider 默认 → 第一个可用模型。
8. `restoreModelFromSession` 在模型不存在或无认证时回退到当前模型或可用模型，并返回 `fallbackMessage`。
9. `provider-attribution` 只在请求层合并归因头，依赖 settings、`sessionId` 与最终模型。

### 4.2 新项目实现建议

#### 目录与文件映射

建议新建目录：

```text
packages/harness/src/model-runtime/
├── models-json.ts          models.json 解析与校验
├── provider-composer.ts    组合内置 / models.json / 扩展 provider
├── credentials.ts          RuntimeCredentialStore：runtime API key overlay
├── models-store.ts         FileModelsStore / InMemory 复用
├── remote-catalog.ts       withRemoteCatalog
├── runtime.ts              ModelRuntime
├── registry.ts             ModelRegistry
├── resolver.ts             model-resolver
└── attribution.ts          provider-attribution
```

公开导出仍由 `packages/harness/src/index.ts` 统一负责，不在子目录增加 `index.ts`，与现有 `agent-session/` 的组织方式一致。

#### 复用 `@rook1echan/aer-llm` 的现有能力

课程 04–07 已经提供：

- `Models`、`MutableModels`、`createModels`
- `Provider`、`createProvider`、`ProviderStreams`
- `ModelsStore`、`InMemoryModelsStore`
- `CredentialStore`、`FileCredentialStore`
- `AuthResult`、`ApiKeyAuth`、认证解析
- `StreamOptions`、`SimpleStreamOptions`

本课不重复实现这些底层能力。`ModelRuntime` 组合它们，补齐产品层策略：

```ts
class ModelRuntime implements Models {
  private readonly models: MutableModels;
  private readonly credentials: RuntimeCredentialStore;
  private readonly modelsJson: ModelJson;
  private readonly modelsStore: ModelsStore;
  private snapshot: ModelRuntimeSnapshot;
  // ...
}
```

`ModelRuntime` 同时满足课程 17 的 `AgentModelRuntime`，由 `getModel`、`hasConfiguredAuth`、`getAuth`、`streamSimple` 四个方法保证。

#### 对 `@rook1echan/aer-llm` 的增量修改

本课尽量复用现有接口，但有两处需要小幅扩展：

- `Models.getAvailable(providerId?, options?)` 增加可选的 `signal` 等认证操作选项。当前实现只能内部创建不会中止的 signal，运行时无法把取消传进去。
- 如果后续需要精确诊断，`Models.getAvailable` 的静默吞错可以保留，由 `ModelRuntime` 自己记录 availability error；不需要改动接口。

这两处属于 `@rook1echan/aer-llm` 的增量，不改变已有调用方。

#### 补齐课程 18 依赖的支撑文件

这些文件属于前面课程但尚未实现，本课按原项目补上：

- `resolve-config-value.ts`：`$VAR`、`${VAR}`、`!command` 与 headers 解析
- `utils/abort.ts`：`operationSignal`、`raceWithAbortSignal`
- `utils/json.ts`：字符串感知的 `stripJsonComments` 与尾逗号处理
- `utils/management-http.ts`：`fetchWithRetry`
- `utils/pi-user-agent.ts`：`getAerUserAgent`
- `telemetry.ts`：`isInstallTelemetryEnabled`

实现时按 D-081 把 `PI_*` 改为 `AER_*`。已存在的 `getShellConfig`、`paths`、`FileCredentialStore` 等直接复用，不重写。

#### `models-json.ts`

职责：

- 用 typebox 定义 `models.json` schema，字段与原项目保持一致：
  - `providers`
  - provider 的 `name`、`baseUrl`、`apiKey`、`api`、`headers`、`compat`、`authHeader`
  - `models`
  - `modelOverrides`
- 支持 JSON 注释与 BOM
- schema 校验失败时返回 `ModelJson` + `error`，不抛异常
- 每个 provider 深拷贝并冻结
- 提供 `getProvider`、`getProviderIds`、`getError`

可直接复用课程 14 已引入的 `stripBom`。`stripJsonComments` 当前未实现，建议在本文件内实现一个字符串感知的轻量版本（避免把 `https://` 误当注释），而不是提前引入课程 24 的通用 JSON 工具。

#### `provider-composer.ts`

同时定义 `ProviderConfigInput`、`AuthStatus`、`CompatibilityRequestConfig` 等公共类型，供运行时、注册表与扩展使用。

需要移植的函数：

- `applyModelsJson`
- `applyExtension`
- `applyModelOverride`
- `composeModelProvider`
- `composeApiKeyAuth`
- `configuredRequestAuthStatus`
- `resolveConfiguredModelHeaders`
- `resolveCompatibilityRequestConfig`
- `validateExtensionProvider`

组合顺序按原项目：

```text
base（内置或扩展原生 provider）
  → models.json 的 baseUrl / headers / compat
  → models.json 的 models 定义
  → 扩展 provider 的 baseUrl / models
  → models.json 的 modelOverrides
```

实现要点：

- 模型定义允许只写 id，其余字段从同 id 模型或同 API 模型继承默认值。
- 自定义模型必须能确定 `api` 与 `baseUrl`，否则抛结构错误。
- `contextWindow` / `maxTokens` 如果提供必须为正数；未提供时按默认值补齐。
- `modelOverrides` 覆盖 name、reasoning、thinkingLevelMap、input、cost、contextWindow、maxTokens、samplingParams、compat。
- 认证只实现 API key：内置认证、`models.json.apiKey`、扩展 `apiKey`、credential 存储、环境变量。
- `authHeader: true` 时把 key 加进 `Authorization: Bearer ...`。
- 请求头按 provider → model → override → 扩展的顺序合并。
- 组合失败记录错误；有内置 provider 时回退到内置 provider。

当前 `@rook1echan/aer-llm` 只有 `openai-completions` 适配器。内置 provider 先使用现有的 `openaiProvider()` 与 `deepseekProvider()`。组合层按 `model.api` 分派：

```text
extension.streamSimple（api 匹配时）
  → base.streamSimple（base 支持该 api 时）
  → openAICompletionsApi()（model.api === "openai-completions"）
  → 抛“没有该 api 的实现”
```

`anthropic-messages` 等适配器属于课程 06，本课不补实现；`models.json` 中其他 API 的 `compat` 字段可以保留，但只有 `openai-completions` 的字段会被适配器使用。

`models.json` 的 `apiKey` 允许环境变量占位与命令值。原项目依赖 `resolve-config-value.ts`，该文件在课程 16 被登记但尚未实现。建议本课补一个最小版本：

- `$ENV_NAME` / `${ENV_NAME}` 取环境变量
- `!command` 执行命令并读取 stdout
- headers 里的值同样支持

这会新增课程 16/18 的交叉依赖，需要确认是补在课程 18，还是先补课程 16。

#### `credentials.ts`

实现 `RuntimeCredentialStore implements CredentialStore`：

- 包装 `FileCredentialStore`
- 内存 overlay 保存 `setRuntimeApiKey` 的临时 key
- `read` 优先 overlay，其次文件
- `list` 合并 overlay 与文件
- `write` / `delete` 委托文件存储
- 提供 `hasRuntimeApiKey` / `removeRuntimeApiKey`

这对应原项目的 `RuntimeCredentials`。课程 07 的简化版没有实现它，本课补上，`--api-key` 才有落点。

#### `models-store.ts`

`@rook1echan/aer-llm` 只有 `InMemoryModelsStore`。本课增加 `FileModelsStore`：

- 路径默认 `agentDir/models-store.json`
- 读取时带 revision 检查，文件未变则复用内存
- 写入使用临时文件 + rename
- 读改写串行化
- 跨进程并发使用 `proper-lockfile`（课程 16 已引入）
- 读失败或 JSON 损坏时回退为空目录，不阻塞启动

#### `remote-catalog.ts`

实现 `withRemoteCatalog(provider, options)`：

- 包装 `getModels`：静态模型 + 持久化 overlay
- 包装 `refreshModels`：恢复缓存、检查新鲜度、条件请求、写入 store
- 处理 304、404/501、非 2xx、离线、`force`
- 新鲜度默认 4 小时，可配置
- 请求使用 `fetch`，带 ETag 与 `User-Agent`

原项目默认目录地址是 `https://pi.dev`。本项目没有对应的目录服务，建议 `allowModelNetwork` 默认关闭，启动时只恢复持久化目录：

- `catalogBaseUrl` 作为显式选项
- 未配置时不联网，只使用持久化缓存
- 测试注入 `fetch`

#### `runtime.ts`

实现 `ModelRuntime`：

- `static async create(options)`：加载 config、store、credentials，创建 `Models`，注册 provider，刷新快照
- `getProviders` / `getProvider` / `getModels` / `getModel`
- `getAvailable` / `getAvailableSnapshot` / `getError`
- `checkAuth` / `hasConfiguredAuth` / `getAuth` / `getProviderAuthStatus`
- `isUsingOAuth` / `isUsingSubscription`：API-key-only 阶段返回 false
- `login` / `logout` / `setRuntimeApiKey` / `removeRuntimeApiKey` / `listCredentials`
- `stream` / `streamSimple` / `complete` / `completeSimple`
- `refresh` / `registerProvider` / `registerNativeProvider` / `unregisterProvider`
- `getRegisteredProviderConfig` / `getRegisteredProviderIds` / `getRegisteredNativeProvider`
- `getCompatibilityRequestConfig`：给兼容层使用

内部结构：

- `recomposeProvider`：单个 provider 组合失败时记录错误并回退
- `rebuildProviders`：清空后重新组合全部 provider
- `updateModelSnapshot`
- `runAvailabilityRefresh` / `queueAvailabilityRefresh` / `refreshProviderAvailability`
- `prepareRequest`：认证、headers、env、baseUrl
- `enqueueCredentialOperation`：同一 provider 的 credential 操作串行

认证状态快照用序号：

```text
availabilityRefreshSeq
availabilityErrorSeq
providerAvailabilitySeq
```

旧结果在写入快照前比较序号，避免覆盖新状态。

`ModelRuntime` 的公开方法比 `AgentModelRuntime` 多。建议把 `AgentModelRuntime` 扩成“核心方法必选、运行时能力可选”：

```ts
interface AgentModelRuntime {
  getModel(...): Model | undefined;
  hasConfiguredAuth(provider: string): boolean;
  getAuth(model: Model): Promise<AuthResult | undefined>;
  streamSimple(...): AssistantMessageEventStream;

  // 真实 ModelRuntime 实现；测试 fake 可以省略
  getAvailable?(): Promise<readonly Model[]>;
  getAvailableSnapshot?(): readonly Model[];
  getModels?(): readonly Model[];
  getProvider?(provider: string): Provider | undefined;
}
```

这样课程 17 的 fake runtime 不用改，工厂可以在能力存在时启用完整模型选择，否则保留现有回退逻辑。

#### `attribution.ts`

实现 `mergeProviderAttributionHeaders`：

- 读取 `enableInstallTelemetry` 与 `AER_TELEMETRY`，默认关闭
- OpenRouter 模型添加 `HTTP-Referer`、`X-OpenRouter-Title`、`X-OpenRouter-Categories`
- OpenCode 模型添加 `x-opencode-session`、`x-opencode-client`
- 调用方传入的 headers 最后合并，优先于归因头

原项目的遥测判断在 `telemetry.ts`（课程 24）。本课可以先在 `attribution.ts` 内实现最小判断，课程 24 再统一。

#### `registry.ts`

`ModelRegistry` 是同步门面：

- `getAll`
- `getAvailable`
- `find`
- `hasConfiguredAuth`
- `getApiKeyAndHeaders`
- `getProviderAuthStatus`
- `getProvider`
- `stream` / `streamSimple` / `complete`
- `registerProvider` / `unregisterProvider`
- `refresh`

课程 18 可以先实现运行时与门面，课程 20 再把门面交给扩展。

#### `resolver.ts`

按原项目实现，保留 `chalk` 输出与 `process.exit(1)` 行为；新增 `chalk@5.6.2` 依赖。

移植原项目函数：

- `findExactModelReferenceMatch`
- `parseModelPattern`
- `resolveModelScopeFromModels`
- `resolveModelScopeWithDiagnostics`
- `resolveModelScope`
- `resolveCliModel`
- `findInitialModel`
- `restoreModelFromSession`

类型调整：

- `ScopedModel.thinkingLevel` 使用 `ModelThinkingLevel`，与 `AgentSessionConfig.scopedModels` 一致
- `isValidThinkingLevel` 复用 `cli/args.ts`
- `defaultModelPerProvider` 保留原项目的完整表；当前目录只有部分 provider，表项在没有对应模型时不会生效

解析规则保持原项目：

- 精确匹配优先
- `provider/model` 与裸 id 的歧义处理
- alias 优先于日期版本
- 模糊匹配按 id / name
- `:thinking` 后缀
- scoped glob 使用 `minimatch`
- CLI 显式参数高于会话恢复

#### 集成到课程 17 的装配层

`createAgentSessionServices`：

- 未注入 `modelRuntime` 时，用 `ModelRuntime.create({ agentDir })`，默认路径：
  - `agentDir/auth.json`
  - `agentDir/models.json`
  - `agentDir/models-store.json`
- 把 `runtime.getError()` 加入 services 诊断
- 扩展 provider 注册留到课程 20

`createAgentSession`：

- 如果 runtime 提供 `getAvailableSnapshot` / `getModels`，使用 `restoreModelFromSession` 与 `findInitialModel`
- 否则保留课程 17 的 settings 默认回退，保证 fake runtime 测试可用
- `scopedModels` 直接透传给 `findInitialModel`
- CLI 已经解析出的显式模型直接作为 `options.model`，保持最高优先级
- `streamFn` 继续注入 provider retry 设置，并合并 `mergeProviderAttributionHeaders`；归因头使用当前 `sessionId`
- `--api-key` 由 CLI 调用 `runtime.setRuntimeApiKey`，不写入文件

`resolveStartup` 本课不改。课程 19 在启动流程里创建 `ModelRuntime`，处理 `--api-key`、`--models`，再把 runtime 传给 services。这样课程 16 的启动接口保持稳定。

#### 本地模型

按用户决定，`extensions/llama/*` 不实现。课程 18 只保留扩展注册 provider 的入口：

- `registerNativeProvider`
- `registerProvider`
- 重新组合与刷新

### 4.3 建议任务拆分

以下任务未批准，仅作为 B 的拆分建议。

| 任务 | 范围 |
| --- | --- |
| T-18-0 | 支撑文件：`resolve-config-value`、`abort`、`json`、`management-http`、`pi-user-agent`、`telemetry` 与测试 |
| T-18-1 | `models-json.ts`、`models-store.ts`、`credentials.ts` 与测试 |
| T-18-2 | `provider-composer.ts`、配置值解析与测试 |
| T-18-3 | `runtime.ts`、`registry.ts`、`Models.getAvailable` 的 signal 选项与测试 |
| T-18-4 | `remote-catalog.ts`、`attribution.ts` 与测试 |
| T-18-5 | `resolver.ts` 与测试 |
| T-18-6 | 接入 services / factory、导出、测试、changelog |

依赖顺序：

```text
T-18-0
  → T-18-1
  → T-18-2
  → T-18-3
  → T-18-4
  → T-18-5
  → T-18-6
```

### 4.4 测试与验收

- `models.json`：合法配置、注释、BOM、未知字段、缺 `api` / `baseUrl`、坏 JSON、深冻结
- provider composition：内置 + 自定义模型、`modelOverrides`、headers、`authHeader`、组合失败回退、扩展 provider
- credentials：runtime key overlay、文件 credential、`list` 合并、删除
- models store：读写、revision、损坏文件回退、并发写
- runtime：快照、可用性刷新、序号、`getAuth`、`prepareRequest`、`streamSimple`、provider 注册/注销、错误聚合
- remote catalog：缓存恢复、304、404、离线、force、非 2xx
- resolver：精确/模糊/alias、provider 推断、歧义、`:thinking`、glob、CLI、初始模型、恢复回退
- attribution：OpenRouter、OpenCode、遥测关闭、sessionId
- 集成：默认 runtime、`modelFallbackMessage`、scoped models、`--api-key`、factory fake runtime 回退
- 测试使用临时目录、stub fetch 与 faux provider，不访问真实网络或付费 provider

### 4.5 复现选项与决策

| 事项 | 原项目做法 | 建议 | 状态 |
| --- | --- | --- | --- |
| 远程目录地址 | 默认 `https://pi.dev` | 保留原项目默认，`catalogBaseUrl` 可覆盖；`allowModelNetwork` 默认关闭 | 已确认 |
| `models.json` 的 `apiKey` | 支持 `$ENV` 与 `!command` | 补原项目 `resolve-config-value` | 已确认 |
| 会话切换后的模型运行时 | 每次重建 services 时重新创建 `ModelRuntime` | 按原项目重新创建，`--api-key` 不跨会话保留 | 已确认 |
| `resolveStartup` 是否创建模型运行时 | 原项目由 `main.ts` 单独创建 | 保持课程 16 接口不变，课程 19 创建并传入 | 已确认 |
| 本地模型 | 完整 llama.cpp 扩展 | 不实现，只保留 provider 注册接口 | 已确认（舍弃） |
| OAuth | 支持 | 课程 07 已决定只做 API key；组合层保留 API key | 已排除 |
| 其他 API 适配器 | Anthropic / Responses / Google 等 | 课程 06 暂缓；本课只接通已有 `openai-completions` | 已确认范围 |
| 默认模型表 | 覆盖所有已知 provider | 保留完整表（类型改为 `Record<string, string>`）；没有内置模型的 provider 不生效 | 已确认 |
| 归因头值 | `pi.dev` / `pi` | 保留原项目值 | 已确认 |
| deferred response | 运行时支持 `streamDeferred` 等 | 课程 02 已移除 deferred 类型，本课不实现 | 已排除 |
| `AgentModelRuntime` 扩展 | 原项目直接使用 `ModelRuntime` | 保留 D-092 接口作为契约，真实 `ModelRuntime` 实现；删除占位实现 | 已确认 |
