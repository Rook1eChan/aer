# 模型列表与刷新

本文说明 aer 如何获取模型列表、什么时候刷新、缓存和离线行为，以及如何自定义模型。

## 1. 支持范围

aer 的内置模型来自 [models.dev](https://models.dev)，当前只包含两个 provider：

- OpenAI
- DeepSeek

内置目录只列出满足以下条件的模型：

- 属于 chat 模型
- 支持工具调用
- 使用 chat-completions 协议

因此，只提供 Responses 协议的 OpenAI 模型不会出现在 aer 的内置列表中。aer 当前没有 Anthropic 的内置模型目录。

## 2. 查看可用模型

命令行：

```bash
aer --list-models
aer --list-models deepseek
```

交互模式中：

```text
/model
```

`/model` 会列出当前可用模型。只有配置了可用认证的 provider，其模型才会出现在可用列表中。

## 3. 模型数据从哪里来

aer 安装包自带一份内置模型快照，所以刚安装、离线或使用非交互模式时，也可以直接查看和选择模型。

联网后，交互模式会从 models.dev 获取较新的 OpenAI / DeepSeek 模型目录，并在本地缓存。模型名称、上下文窗口、最大输出、价格和能力信息都来自 models.dev。

## 4. 什么时候刷新

| 场景 | 行为 |
| --- | --- |
| 交互模式启动 | 后台刷新一次，不阻塞界面；15 秒超时 |
| 打开 `/model` | 先显示当前模型列表，同时在后台刷新，完成后更新列表 |
| `/login` 登录成功 | 刷新对应 provider 的模型目录 |
| print / JSON / RPC 模式 | 不主动联网，使用缓存或内置快照 |
| 设置 `AER_OFFLINE` | 禁用所有模型目录网络刷新 |

OpenAI 和 DeepSeek 共用同一次 models.dev 请求，不会重复下载完整目录。

## 5. 本地缓存

缓存文件：

```text
~/.aer/agent/models-store.json
```

缓存规则：

- 按 provider 保存模型列表和上次检查时间
- 上次成功刷新距今不足 4 小时：直接使用缓存，不再请求网络
- 超过 4 小时：重新从 models.dev 拉取
- 拉取成功：替换该 provider 的模型列表并更新缓存
- 拉取失败或超时：保留旧缓存，并记录检查时间；没有缓存时使用内置快照

缓存文件可以安全删除。删除后下次刷新会重新从 models.dev 获取；离线时则使用安装包内置的模型快照。

## 6. 刷新失败时

刷新失败不会清空模型列表，也不会阻止 aer 启动：

- 有本地缓存：继续使用缓存模型
- 没有本地缓存：继续使用内置模型快照
- 交互模式会在对话区域显示刷新失败提示，但不会中断会话

## 7. 自定义模型和覆盖

除了内置模型，你还可以通过 `~/.aer/agent/models.json` 添加自定义 provider、模型或覆盖内置字段。

最终模型列表按以下优先级组合：

```text
内置模型（内置快照 + 刷新结果）
  → models.json 中新增的模型或 provider
  → 扩展提供的 provider
  → models.json 中的 modelOverrides 覆盖
```

要点：

- `models.json` 中的自定义模型和覆盖优先于内置模型及刷新结果
- `modelOverrides` 可以覆盖上下文窗口、最大输出、价格、推理能力、输入类型、兼容选项、请求头等字段
- 扩展 provider 仍然可以使用自己的动态模型刷新逻辑
- 自定义 endpoint、兼容 OpenAI 协议的服务可以通过 `models.json` 或扩展接入

## 8. 已知限制

- 内置模型只来自 models.dev，models.dev 在当前网络环境下可能较慢或不稳定
- 首次联网刷新需要下载完整目录，约 14 MB
- 内置 provider 目前只有 OpenAI 和 DeepSeek，没有 Anthropic
- 仅支持 chat-completions 协议的 OpenAI 模型；仅支持 Responses 的模型不会列出
- 目前没有单独的强制刷新命令；可以通过重新进入交互模式、打开 `/model` 或登录触发刷新
