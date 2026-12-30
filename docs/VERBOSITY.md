# 交互界面详细程度（Verbosity）

aer 的交互模式支持三档 transcript verbosity，用来控制工具调用和思考过程的组织方式。默认档位是 `low`。

## 三档说明

| 档位 | 显示方式 |
| --- | --- |
| `low` | 将连续的 thinking 和工具调用折叠为一个可展开的 activity 摘要行，例如 `1 command, 1 thought, 1 read`；最终回答正文始终可见 |
| `medium` | 逐个显示 thinking 和工具调用；工具卡片默认折叠（通用折叠规则见 [FOLD.md](./FOLD.md)） |
| `high` | 与 `medium` 相同的逐步展示（工具卡片同样默认折叠） |

`low` 模式下：

- 点击 activity 摘要行可以展开/收起组；组内工具卡片仍保持默认折叠，需要单独点击卡片展开
- 进行中的 activity 会显示 `Running bash…`、`Thinking…` 等状态

`medium` / `high` 模式下：

- 工具卡片默认折叠为卡片内容的前 15 行，点击卡片任意位置可展开/收起完整内容
- `Ctrl+T` 切换 thinking 显示/隐藏（`low` 模式下 thinking 已折叠进 activity）

## 配置方式

### `/settings`

打开 `/settings`，找到 **Verbosity** 项，按回车打开选择子菜单，用方向键选择 `Low` / `Medium` / `High`，回车确认、`Esc` 返回；修改后会立即重建当前 transcript，并保存到用户设置。

### 设置文件

也可以在 `~/.aer/agent/settings.json` 中直接设置：

```json
{
  "verbosity": "low"
}
```

项目设置 `.aer/settings.json` 中的 `verbosity` 会覆盖用户设置。

## 范围

Verbosity 只影响交互模式的 transcript 显示，不影响：

- 模型请求内容
- 工具执行
- 会话存储格式
- `-p` / JSON / RPC 输出模式
