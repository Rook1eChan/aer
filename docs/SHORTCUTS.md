# 快捷键（Shortcuts）

本文列出 aer 交互模式的默认快捷键。按键可在 `~/.aer/agent/keybindings.json` 中覆盖（见文末）。

> 鼠标：点击 activity 摘要行可展开/收起该组；点击工具卡片或 `!` bash 块可展开/收起内容（无对应键盘折叠快捷键，原 `Ctrl+O` 已移除）。

## 输入与提交

| 按键 | 作用 |
| --- | --- |
| `Enter` | 提交输入；流式响应期间提交的内容作为 `steer` 立即插队 |
| `Alt+Enter`（Windows/WSL：`Ctrl+Q`） | 流式响应期间把输入作为 `followUp` 排队，等当前回合结束后执行（空闲时等同普通提交） |
| `Shift+Enter` / `Ctrl+J` | 输入框内换行 |
| `Tab` | 触发补全（斜杠命令、模型、`@` 文件等） |
| `@` 前缀 | 引用文件作为附件（图片会作为图片附件处理） |
| `!` 前缀 | 直接在会话里执行 bash 命令并将输出加入上下文（`!` 块） |
| `!!` 前缀 | 执行 bash 命令但不把输出加入模型上下文 |
| `Esc` | 关闭覆盖层；流式响应中中断当前回合；压缩中中止压缩；在空输入框连按两次触发 Double-escape action（默认打开会话树，可设为 fork / none） |
| `Ctrl+C` | 清空输入框；500ms 内连按两次退出 aer |
| `Ctrl+D` | 输入框为空时退出 aer；非空时删除光标处字符 |
| `Ctrl+Z` | 挂起到后台并恢复（Windows 不支持，显示提示） |
| `Alt+Up`（Windows/WSL：`Alt+Q`） | 把已排队的 follow-up 消息恢复到输入框 |
| `Ctrl+G` | 用外部编辑器编辑当前输入（读取 `$VISUAL` / `$EDITOR`，默认 `nano`，Windows 为 `notepad`） |
| `Ctrl+V`（Windows/WSL：`Alt+V`） | 粘贴剪贴板内容（图片会尝试作为图片附件，回退为文字） |
| `Ctrl+X` | 复制最后一条 agent 消息到剪贴板 |

## 模型与思考

| 按键 | 作用 |
| --- | --- |
| `Ctrl+P` | 切换到下一个可用模型（有 scoped models 时只在 scoped 列表中循环） |
| `Ctrl+Shift+P`（Windows/WSL：`Alt+P`） | 切换到上一个模型 |
| `Ctrl+L` | 打开模型选择器 |
| `Shift+Tab` | 循环切换当前模型的 thinking level |
| `Ctrl+T` | 切换 thinking 块显示/隐藏（low verbosity 下会提示在 activity 行查看） |
| 思考选择器中 `Ctrl+S` | 把当前选择保存为默认 thinking level |

## 会话与导航

会话相关操作主要通过 `/session`、`/new`、`/tree`、`/fork`、`/clone` 等斜杠命令（见 [COMMANDS.md](./COMMANDS.md)）；会话选择器内还有以下快捷键：

| 按键 | 作用 |
| --- | --- |
| `Ctrl+R` | 在会话选择器中重命名当前会话 |
| `Ctrl+D` | 在会话选择器中连按两次删除当前会话 |
| `Ctrl+P` | 在会话选择器中切换是否显示会话完整路径 |
| `Ctrl+S` | 在会话选择器中切换排序方式 |
| `Ctrl+N` | 在会话选择器中切换“仅命名会话”过滤 |

## 全屏 transcript 滚动与搜索

以下按键在 **fullscreen**（默认）模式下控制 transcript 视口（regular 模式使用终端自身滚动）：

| 按键 | 作用 |
| --- | --- |
| `PageUp` / `PageDown` | 上/下一页滚动 |
| `Ctrl+Shift+Up` / `Ctrl+Up` | 跳到上一条用户消息 |
| `Ctrl+Shift+Down` / `Ctrl+Down` | 跳到下一条用户消息 |
| `Home` / `End` | 跳到 transcript 顶部 / 底部 |
| `Ctrl+Shift+F`（Windows/WSL：`Ctrl+F`） | 打开 transcript 搜索 |
| 搜索中 `Enter` / `Ctrl+G` | 下一个匹配 |
| 搜索中 `Shift+Enter` / `Ctrl+Shift+G` | 上一个匹配 |
| 搜索中 `Esc` | 关闭搜索 |
| 鼠标滚轮 | 滚动 transcript |
| 鼠标拖拽 | 选择文本（`fullscreenCopyOnSelect` 开启时松开自动复制到剪贴板） |

> 全屏模式下 `PageUp`/`PageDown`/`Home`/`End` 优先用于 transcript 视口；编辑器内跳到行首/行尾可用 `Ctrl+A` / `Ctrl+E`。

## 选择器与菜单通用按键

| 按键 | 作用 |
| --- | --- |
| `Up` / `Down` | 移动选中项 |
| `PageUp` / `PageDown` | 翻页 |
| `Enter` | 确认 / 打开子菜单 |
| `Esc` 或 `Ctrl+C` | 取消 / 返回上一级 |
| `Space` | 在设置列表中切换布尔值或循环选项 |
| 直接输入字符 | 在可搜索的选择器/设置列表中按输入过滤 |

各选择器的额外按键：

- **模型选择器**：`Tab` 切换 all / scoped 范围；`Ctrl+S` 选择并设为默认模型（若提供）；输入文字过滤。
- **会话选择器**：`Ctrl+R` 重命名、`Ctrl+P` 显示路径、`Ctrl+S` 排序、`Ctrl+N` 命名过滤、`Ctrl+D` 连按两次删除。
- **会话树选择器**：`Ctrl+Left` / `Alt+Left` 折叠分支或上移，`Ctrl+Right` / `Alt+Right` 展开分支或下移，`Ctrl+D` 默认视图、`Ctrl+T` 隐藏工具结果、`Ctrl+U` 仅用户消息、`Ctrl+A` 全部、`Ctrl+O` / `Ctrl+Shift+O` 切换过滤模式。
- **设置菜单**：`Verbosity` 等带选项的项按 `Enter` 打开子菜单后用方向键选择、`Enter` 确认、`Esc` 返回。

## 自定义快捷键

默认键位定义在 `packages/harness/src/modes/interactive/keybindings.ts`（应用级 `app.*`）和 `packages/tui/src/keybindings.ts`（编辑器/选择器/全屏滚动 `tui.*`）。

在 `~/.aer/agent/keybindings.json` 中用**动作名**作为 key 覆盖默认值（值为单个按键名或数组）：

```json
{
  "app.model.select": "ctrl+l",
  "app.message.followUp": ["alt+enter", "ctrl+enter"],
  "tui.input.newLine": ["shift+enter", "ctrl+j"]
}
```

- 按键名示例：`ctrl+p`、`alt+enter`、`shift+tab`、`escape`、`up`、`pageUp` 等。
- `~/.aer/agent/keybindings.json` 在启动时读取；修改后重启 `aer` 生效。
- 如果同一按键被绑定到多个动作，启动时会给出冲突诊断。
- 旧的扁平动作名（如 `cursorUp`、`selectModel`）会在启动时自动迁移到新的命名空间动作名。
