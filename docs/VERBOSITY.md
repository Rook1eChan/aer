# 交互界面详细程度（Verbosity）

aer 的交互模式支持三档 transcript verbosity，用来控制工具调用、思考过程和工具输出的显示方式。默认档位是 `low`。

## 三档说明

| 档位 | 显示方式 |
| --- | --- |
| `low` | 将连续的 thinking 和工具调用折叠为一个可展开的 activity 摘要行，例如 `1 command, 1 thought, 1 read`；最终回答正文始终可见 |
| `medium` | 逐个显示 thinking 和工具调用；工具输出超过 10 行时折叠预览 |
| `high` | 逐个显示所有步骤，并默认展开工具的完整输出和详细信息 |

`low` 模式下：

- 点击 activity 摘要行，或按 `Ctrl+O`，可以展开查看完整的思考内容和工具调用
- 进行中的 activity 会显示 `Running bash…`、`Thinking…` 等状态
- 再按一次 `Ctrl+O` 或点击摘要行可以收起

`medium` / `high` 模式下：

- `Ctrl+O` 切换工具输出展开/收起
- `Ctrl+T` 切换 thinking 显示/隐藏（`low` 模式下 thinking 已折叠进 activity）

## 配置方式

### 设置文件

在 `~/.aer/agent/settings.json` 中设置：

```json
{
  "verbosity": "low"
}
```

也可以在项目设置 `.aer/settings.json` 中覆盖。

### `/verbosity` 命令

在交互模式中：

```text
/verbosity
/verbosity low
/verbosity medium
/verbosity high
```

不带参数时显示当前档位；带参数时切换并保存到用户设置。

### `/settings`

打开 `/settings`，找到 **Verbosity** 项，可以在 `low`、`medium`、`high` 之间切换；修改后会立即重建当前 transcript。

### 命令行参数

```bash
aer --verbosity low
aer --verbosity medium
aer --verbosity high
```

命令行参数只覆盖本次运行，不写入 settings 文件。

## 范围

Verbosity 只影响交互模式的 transcript 显示，不影响：

- 模型请求内容
- 工具执行
- 会话存储格式
- `-p` / JSON / RPC 输出模式
