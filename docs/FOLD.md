# 折叠（Fold）行为

本文记录交互模式中 transcript 内容的折叠规则，包括工具卡片、activity 分组、`!` bash 执行块和启动 header。

## 工具卡片

工具卡片在**所有 verbosity**（`low` / `medium` / `high`）下**默认折叠**。

### 折叠规则

- 统一阈值为 **15 行**，按整张工具卡片的内容行数计算：**工具名/命令等头部行 + 结果行**一起计入（包括头部与结果之间的空行），不是只计算结果。
- 折叠时只保留卡片内容的**前 15 行**，其余行在末尾折叠为一行提示：

  ```text
  … (N more lines, click to expand)
  ```

  其中 `N` 是被折叠掉的内容行数。
- 内容不超过 15 行的卡片直接显示全部内容，不出现折叠提示。
- 所有工具统一走这一规则（`bash` / `powershell` / `edit` / `write` / `read` / `grep` / `find` / `ls` / 扩展工具），错误结果也相同。
- 图片结果附在卡片折叠内容之后显示，不参与 15 行折叠计数。

### 鼠标交互

- **鼠标左键单击卡片任意位置**（标题行、结果区、背景空白行）即可在折叠/展开之间切换：展开显示完整内容，再次点击回到前 15 行折叠态。
- 任何情况下都可用：任意 verbosity、low verbosity 的 activity 组展开后、工具运行中或结果返回后都可以点击切换。
- 卡片上方那行用于块间距的透明空白不属于卡片点击区域。

### 各工具的卡片内容

首行左对齐加粗显示工具名，后接参数/路径/命令：

| 工具 | 卡片内容 |
| --- | --- |
| `bash` / `powershell` | 首行 `bash $ 命令`（`powershell PS> 命令`），空行后为完整输出 |
| `edit` | 首行 `edit 路径`，空行后为带行号的 diff（`+`/`-`/上下文着色） |
| `write` | 首行 `write 路径`，空行后为带行号、语法高亮的文件内容 |
| `read` | 首行 `read 路径:范围`，空行后为文件内容（语法高亮）与尾部提示 |
| `grep` / `find` / `ls` | 首行 `grep "pattern" in 路径` / `find ...` / `ls 路径`，空行后为结果列表 |
| 其他/扩展工具 | 首行 `工具名 [key=value ...]`（截断 100 字符），空行后为参数详情与输出 |

## Activity 分组（low verbosity）

`low` verbosity 下，连续的 thinking 和工具调用会折叠为一个可点击的 activity 摘要行，例如：

```text
▸ 1 command, 1 thought, 1 read
```

- 分类映射：`bash`/`powershell`/`shell` → `commands`；`edit`/`write` → `edits`；`read`/`grep`/`find`/`ls` → `reads`；其他工具 → `tools`；thinking → `thoughts`。
- 摘要行默认折叠；**鼠标点击摘要行**展开/收起该组。
- 展开组时只显示组内内容（thinking 正文与工具卡片），**组内工具卡片仍保持默认折叠**，需要分别点击工具卡片展开。
- 展开的 activity 头部滚出视口后会吸顶在主滚动区顶部；点击吸顶头部可收起该组。吸顶头部背景透明，下方留 1 行透明空白避免与滚动内容粘连。
- 只有 low verbosity 会生成 activity 组；`medium` / `high` 逐步直接展示工具卡片。

## `!` bash 执行块

- 独立于工具卡片，默认折叠，预览末尾最多 15 行；超出时显示 `... N more lines (click to expand)`。
- 点击块内容切换展开/收起；运行中不能切换。

## 启动 header

- 只显示收起状态内容（logo、紧凑提示行、onboarding、资源摘要），没有展开态。

## 快捷键与 verbosity

- `Ctrl+O` 的全局展开/收起快捷键已移除；没有一键展开全部。
- 折叠/展开只由**鼠标点击**（单个块）或 **verbosity 默认状态**决定；切换 verbosity 会重建 transcript，恢复各组件的默认折叠状态。
- `/settings` 的 **Verbosity** 项按回车打开选择子菜单，用方向键选择、回车确认、`Esc` 返回，不再按回车循环切换。
- verbosity 只影响 transcript 组织方式（low 折叠为 activity 行 / medium、high 逐步展示、thinking 是否并入 activity），不再改变工具卡片的默认折叠状态。
