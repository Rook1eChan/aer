# 斜杠命令（Commands）

在输入框中以 `/` 开头输入命令，按 `Enter` 执行；输入 `/` 会弹出补全列表（可用 `Tab` 补全、方向键选择、`Enter` 确认、`Esc` 取消）。参数跟在命令名后，用空格分隔。

## 内置命令

| 命令 | 参数 | 说明 |
| --- | --- | --- |
| `/model` | `[provider/model]` | 不带参数打开模型选择器；带参数时按 `provider/id`、模型 id 或名称精确匹配并切换，匹配不到则打开带搜索词的模型选择器 |
| `/thinking` | `[level]` | 不带参数打开 thinking level 选择器；带参数直接设置（如 `high`、`off`，取决于当前模型支持的档位） |
| `/session` | 无 | 打开会话选择器，恢复/切换到其他会话（选择器中支持重命名、删除、过滤等） |
| `/status` | 无 | 在 transcript 中显示当前会话信息：名称、文件、ID、消息数、token 用量、费用和上下文占用 |
| `/tree` | 无 | 打开会话树选择器，在分支之间导航切换 |
| `/fork` | 无 | 从历史用户消息中选择一条创建新分支/会话 |
| `/clone` | 无 | 在当前节点复制当前会话 |
| `/new` | 无 | 开始新会话并清空当前 transcript |
| `/compact` | `[instructions]` | 手动压缩当前上下文；可附带压缩指令 |
| `/export` | `[path]` | 把当前会话当前分支导出为 JSONL 文件（默认在当前目录生成 `session-<时间戳>.jsonl`） |
| `/import` | `[path]` | 导入指定 JSONL 会话并恢复 |
| `/name` | `[name]` | 设置当前会话显示名称；不带参数时弹窗输入 |
| `/copy` | 无 | 复制最后一条 agent 消息到剪贴板 |
| `/scoped-models` | 无 | 选择 `Ctrl+P` 循环模型时使用的 scoped models |
| `/settings` | 无 | 打开设置菜单（含 Verbosity、Theme、Thinking、TUI 模式等；`Esc` 返回） |
| `/trust` | 无 | 保存当前项目的信任决策（启动时加载项目本地配置用） |
| `/login` | `[provider]` | 配置模型 provider 的认证信息 |
| `/logout` | 无 | 删除已保存的 provider 认证 |
| `/reload` | 无 | 重新加载扩展、skills、prompt 模板和上下文文件 |
| `/quit` | 无 | 退出 aer；`/exit` 是等价别名 |

## 动态命令

除内置命令外，输入 `/` 时还会列出并执行以下来源的命令：

- **扩展命令**：扩展通过 `registerCommand` 注册的命令，按 `/命令名 参数` 执行；若与内置命令同名，扩展优先处理。
- **Prompt 模板**：加载的 prompt 模板按 `/模板名 参数` 展开后作为用户消息发送给模型。
- **Skills**：启用 skill commands 时可用 `/skill:<name> [args]` 把对应 skill 内容展开后发送给模型。

未知的斜杠命令会显示 `Unknown command: /<name>`。

## 特殊前缀（不是斜杠命令）

| 输入 | 作用 |
| --- | --- |
| `!command` | 在会话中直接执行 bash 命令，输出以 bash 块显示并加入模型上下文 |
| `!!command` | 执行 bash 命令但不把输出加入模型上下文 |
| `@path` | 把文件内容/图片作为附件随消息发送（支持多个 `@path`） |

## 命令行相关

- `aer --help` 会显示 CLI 选项和常用命令摘要。
- 交互模式启动时加载的扩展、skills、prompt 模板和上下文文件可以通过 `/reload` 重新加载；快捷键配置（`~/.aer/agent/keybindings.json`）在启动时读取。
- `/` 命令与 `!` bash 前缀由交互模式处理，不会原样发送给模型。
