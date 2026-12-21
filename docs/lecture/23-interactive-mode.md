# 23 交互模式

> 课程状态：验收通过
> 覆盖模块：`modes/interactive/*`、`core/keybindings.ts`、`core/footer-data-provider.ts`、`core/export-html/*`
> 课程文件：23-interactive-mode.md
> 本课产出：理解交互模式如何把 AgentSession、TUI 组件、输入、选择器、主题与扩展 UI 组织成一个可持续运行的终端应用。

## 1. 构建目标

前面的课程分别解决了：

- Agent 如何循环、调用模型与工具；
- 会话如何持久化、压缩与恢复；
- 模型运行时与运行模式如何接入；
- 扩展如何注册能力；
- 终端如何渲染字符帧，组件如何组合。

这些能力单独可用，但还没有一个“用户长期停留”的界面。交互模式要解决的是：

- 一条消息什么时候进入聊天记录，什么时候只是临时状态；
- 流式文本、工具调用、工具结果如何逐段更新而不重画整屏；
- 用户输入如何同时支持普通文本、slash 命令、`!` bash、`@file`、图片粘贴与排队；
- 模型、思考档位、会话、分支、设置如何用选择器切换；
- 扩展如何弹窗、加 widget、替换编辑器、注册快捷键；
- 会话切换、压缩、重试、退出时如何保持状态一致。

本课的主线是 `InteractiveMode`：

```text
AgentSessionRuntime
      ↓
InteractiveMode（编排）
      ├── TUI 组件树：header / chat / pending / status / editor / footer
      ├── 输入：Editor、Keybindings、命令、bash、附件
      ├── 选择器：model / thinking / session / tree / settings / trust
      ├── 渲染：AssistantMessage、ToolExecution、Markdown、Diff
      └── 扩展 UI：dialog / widget / custom editor / shortcut
```

## 2. A：概念与功能讲解

### 2.1 本课主线

交互模式不是“把 AgentSession 的输出打印出来”，而是一个长期运行的状态机：

```text
启动 → 挂载 TUI → 绑定会话与扩展 → 等待输入
     → 提交输入 → 订阅 Agent 事件 → 更新组件
     → 空闲 → 等待下一条输入
```

它同时维护三份状态：

1. **会话状态**：消息、模型、思考档位、压缩、重试、队列；
2. **界面状态**：哪些组件已挂载、哪些正在流式更新、当前焦点、选择器是否打开；
3. **进程状态**：信号处理、终端尺寸、退出请求、扩展是否失效。

理解交互模式的关键，是把“事件”与“组件”分开：AgentSession 只产生事件，组件只负责渲染；`InteractiveMode` 负责把事件映射成组件操作。

### 2.2 组件树与布局

交互模式把屏幕分成固定区域：

```text
header          启动信息、资源摘要、通知
document/chat   已完成的用户消息、助手消息、工具结果、摘要
pending         排队中的输入、待提交的 bash
status          正在工作、压缩、重试、加载
widgets above   扩展插入的上方组件
editor          输入框
widgets below   扩展插入的下方组件
footer          模型、思考档位、上下文用量、git 分支、状态
```

`chat-viewport.ts` 负责把这些容器组合成两种布局：

- 主屏：内容追加到终端 scrollback，适合普通聊天；
- 备用屏：整屏布局，聊天区变成 `ScrollView`，适合全屏模式。

两种布局共用同一棵组件树，切换时只替换渲染器，不重建业务组件。这是交互模式能在主屏与全屏之间切换而不丢状态的原因。

### 2.3 初始化与主循环

`InteractiveMode` 的启动顺序有严格要求：

1. 注册信号处理；
2. 创建组件容器与 chat viewport；
3. 挂载 TUI 并启动终端；
4. 应用主题；
5. 渲染启动 header 与快捷键提示；
6. 确保 `fd`、`rg` 等外部工具可用；
7. 绑定当前会话的扩展，加载资源；
8. 渲染初始消息；
9. 启动后台任务：模型目录刷新、版本检查、包更新检查、tmux 提示；
10. 进入主循环：等待输入 → 提交给 AgentSession。

扩展必须在初始消息之前绑定，因为 `session_start` 处理器可能弹窗、追加资源或替换 UI。初始消息又必须在资源展示之后渲染，否则用户会看到“消息先于扩展加载”的错误顺序。

主循环本身很简单：

```ts
while (true) {
	const input = await getUserInput();
	await session.prompt(input);
}
```

复杂度都在 `getUserInput` 与事件处理里。

### 2.4 从 Agent 事件到界面

交互模式订阅 `AgentSessionEvent`，按事件类型更新组件：

| 事件 | 界面动作 |
| --- | --- |
| `agent_start` | 清空待处理工具，恢复 Escape 处理器 |
| `turn_start` | 显示 working 状态，开启终端进度 |
| `message_start` | 用户消息入聊天区；助手消息创建流式组件 |
| `message_update` | 更新流式文本；发现新的 toolCall 时创建工具组件 |
| `message_end` | 完成助手消息；错误或中止时标记所有待处理工具 |
| `tool_execution_start` | 创建或复用工具组件，标记开始执行 |
| `tool_execution_update` | 把部分结果写入工具组件 |
| `tool_execution_end` | 写入最终结果，移除待处理记录 |
| `agent_end` | 清理流式组件、工具状态与进度 |
| `agent_settled` | 检查退出请求 |
| `compaction_start/end` | 显示压缩状态，期间排队输入 |
| `auto_retry_start/end` | 显示重试状态，Escape 可中止 |
| `session_tree` | 更新分支展示 |
| `session_info_changed` | 更新标题与会话名 |
| `queue_update` | 更新排队消息区域 |

流式消息是重点：`message_update` 携带累积的 assistant message，组件只更新自己，不重建整棵聊天树。工具调用在参数流式阶段就可能出现，因此要在 `message_update` 中提前创建组件，而不是等 `tool_execution_start`。

### 2.5 输入管线

输入不是直接调用 `prompt`。编辑器提交后，交互模式按顺序处理：

1. **扩展 `input` 事件**：扩展可以改写、拦截或标记已处理；
2. **slash 命令**：`/model`、`/compact`、`/tree`、`/reload`、`/quit` 等；
3. **扩展命令**：`registerCommand` 注册的命令；
4. **技能命令**：`/skill:name`；
5. **bash 模式**：`!` 执行并进入上下文，`!!` 执行但不进入上下文；
6. **`@file` 附件**：展开文本或图片；
7. **普通消息**：空闲时提交；流式时按 `steer` 或 `followUp` 排队。

键盘语义也在这里定义：

- Enter 提交；
- Shift+Enter 换行；
- Escape 中止当前运行或关闭选择器；
- Ctrl+C 第一次清空输入，第二次退出；
- Ctrl+D 在空输入时退出；
- Ctrl+P/Ctrl+N 循环模型；
- Ctrl+O 展开工具输出；
- Ctrl+G 打开外部编辑器。

这些快捷键来自 `KeybindingsManager`，不是硬编码。用户可以覆盖，冲突时会生成诊断。

### 2.6 选择器与扩展 UI

选择器是“临时覆盖层”，打开时接管焦点与输入，关闭后恢复编辑器。常见选择器：

- 模型选择、思考档位、scoped models；
- 会话选择、分支树、用户消息跳转；
- 设置、配置、信任、登录；
- 扩展选择器、扩展输入、扩展编辑器。

交互模式用一个 `activeSelectorToken` 管理生命周期：每次打开选择器生成新 token，异步回调只有在 token 仍然有效时才允许更新界面。这避免用户快速切换选择器时，旧回调把新界面覆盖。

扩展 UI 通过 `ExtensionUIContext` 接入：

- `select` / `confirm` / `input` / `editor` 打开对话框；
- `notify` 显示通知；
- `setStatus` 更新 footer 状态；
- `setWidget` 插入上方或下方组件；
- `setFooter` / `setHeader` 替换内置组件；
- `setEditorComponent` 替换输入框；
- `registerShortcut` 注册全局快捷键。

扩展 UI 的 async 方法要处理取消、超时与焦点恢复；否则一个挂起的对话框会让整个界面无法输入。

### 2.7 主题与 markdown

主题由 `theme-controller.ts` 管理：

- 内置 dark/light 两套颜色；
- 读取 settings 中的主题名；
- 监听终端背景色查询结果；
- 切换主题时让所有组件失效并重绘。

颜色不直接写进组件，而是通过 `theme.fg`、`theme.bg`、`theme.bold` 等函数注入。这样同一个组件可以在亮色与暗色终端下复用。

markdown 渲染在 `Markdown` 组件之上增加：

- 代码块语法高亮；
- mermaid 图表转换；
- diff 着色；
- 工具结果的专用渲染；
- 流式未闭合代码块的稳定显示。

### 2.8 会话切换、压缩与退出

交互模式不直接操作 SessionManager，而是通过 `AgentSessionRuntime`：

- `newSession`、`switchSession`、`fork`、`import` 会替换当前会话；
- 替换后必须重新绑定扩展、重新订阅事件、重建组件树；
- 旧扩展上下文通过 `invalidate` 失效，防止悬挂回调继续操作旧会话。

压缩期间，用户提交的消息进入队列，压缩结束后按顺序提交。重试期间，Escape 可以中止重试。退出时先停止 TUI、恢复终端、释放会话资源，再结束进程。

### 2.9 与整体系统的关系

- 课程 17 的 `AgentSession` 提供输入、事件、模型、工具、压缩与统计。
- 课程 18 的 `ModelRuntime` 提供模型选择与目录刷新。
- 课程 19 的运行模式负责判断何时进入 interactive。
- 课程 20 的扩展系统提供事件、命令、工具与 UI 上下文。
- 课程 21 的 TUI 内核提供渲染、按键、焦点与主屏。
- 课程 22 的组件提供消息、编辑器、markdown、列表与滚动。

交互模式是这些能力的编排层，不重复实现底层逻辑。

### 2.10 小结

交互模式的核心是“事件驱动的组件更新”：AgentSession 产生事件，InteractiveMode 把事件映射成组件操作，组件只负责渲染。输入、选择器、扩展 UI 与主题都围绕同一棵组件树工作。把这层边界守住，聊天界面才能在流式输出、压缩、重试、会话切换与扩展弹窗之间保持稳定。

## 3. 讨论与确认记录

| 日期 | 类型 | 内容 | 对 B 的影响 |
| --- | --- | --- | --- |
| 2026-11-30 | 生成教程 | 生成课程 23 A；B 待学习与讨论后确认 | 暂无 |

## 4. B：具体实现规划

### 4.1 原项目实现

| 文件或文件组 | 职责 |
| --- | --- |
| `modes/interactive/interactive-mode.ts` | 交互模式总编排：初始化、事件处理、输入、命令、选择器、扩展 UI、会话切换 |
| `modes/interactive/chat-viewport.ts` | 把 document、pending、status、editor、footer 与 widget 组合成聊天布局 |
| `modes/interactive/tui-renderer.ts` | 根据 `tuiMode` 创建 `TuiMainScreen` 或 `TuiAltScreen`，并提供可替换渲染器的引用 |
| `modes/interactive/theme/theme.ts`、`theme-controller.ts` | 主题数据、颜色查询、亮暗切换 |
| `modes/interactive/components/assistant-message.ts` | 流式助手消息、思考块、markdown 与工具调用占位 |
| `modes/interactive/components/tool-execution.ts` | 工具调用参数、执行状态、结果与 diff 渲染 |
| `modes/interactive/components/bash-execution.ts` | `!` / `!!` 用户 bash 的流式输出 |
| `modes/interactive/components/user-message.ts` | 用户消息与附件展示 |
| `modes/interactive/components/footer.ts` | 模型、思考档位、上下文用量、git 分支与扩展状态 |
| `modes/interactive/components/custom-editor.ts` | 应用级快捷键拦截与编辑器扩展 |
| `modes/interactive/components/*selector.ts` | 模型、思考、会话、分支树、设置、信任、scoped models 选择器 |
| `core/keybindings.ts` | 应用级键位定义、用户覆盖、冲突诊断 |
| `core/footer-data-provider.ts` | git 分支、扩展状态等 footer 数据源 |

关键流程：

```text
InteractiveMode.init()
  -> 创建渲染器与容器
  -> 挂载 editor / footer / chat viewport
  -> 启动 TUI
  -> 应用主题
  -> 绑定扩展
  -> 渲染初始消息

InteractiveMode.run()
  -> 等待 editor 提交
  -> submitUserInput()
  -> 处理命令 / bash / 附件 / prompt
  -> 订阅 AgentSessionEvent 更新组件
```

### 4.2 新项目实现建议

1. **对齐上游：fullscreen 为默认，regular 可选。** 上游当前 `SETTINGS_DEFAULTS.tuiMode` 是 `fullscreen`，`getTuiMode()` 只有显式设置为 `regular` 时才回退主屏。课程 23 先补 `layout.ts`、`tui-alt-screen.ts`、`alt-screen-search.ts`、`alt-screen-flash.ts`，再实现聊天界面。主屏保留为 `--tui-mode regular` 的兼容路径。原因：当前上游直接运行 `pi` 进入备用屏，不能把备用屏当成可选后置项。

2. **拆分总编排，不复制 6533 行 god class。** 建议拆成：
   - `mode.ts`：生命周期、容器挂载、会话绑定与事件转发；
   - `event-renderer.ts`：`AgentSessionEvent` 到组件的映射；
   - `input.ts`：提交管线、命令、bash、附件与队列；
   - `selectors/`：选择器打开/关闭与异步结果；
   - `components/`：消息、工具、footer、编辑器。
   行为保持原项目顺序，但模块边界更窄，便于单测。原因：原文件过大，直接整文件移植会让测试和后续维护都困难。

3. **复用现有 AgentSession，不新造会话层。** 输入使用 `prompt`、`steer`、`followUp`；命令直接调用 `setModel`、`setThinkingLevel`、`compact`、`navigateTree` 等已有方法。需要补的公共能力只限：
   - 命令列表与扩展命令查询；
   - 当前是否重试、待处理消息数；
   - 工具定义查询。
   这些通过小 getter 或模式层封装完成，不改变 AgentSession 的核心语义。

4. **应用级键位独立于 TUI 键位。** `core/keybindings.ts` 定义 `app.*` 动作，复用课程 21 的 `KeybindingsManager` 与 `matchesKey`。默认键位与原项目一致，支持 `~/.aer/agent/keybindings.json` 覆盖与冲突诊断。

5. **主题先做 dark/light 两套。** 移植原项目的 `theme.ts` 与 `theme-controller.ts`，保留 `fg`、`bg`、`bold` 等接口；课程 22 的 `Theme` 占位类型在此扩展为完整色位。终端背景色查询可后置，先按 settings 选择主题。

6. **扩展 UI 接到真实组件。** 实现 `ExtensionUIContext`：
   - `select` / `confirm` / `input` / `editor` 使用选择器或输入组件；
   - `notify` 写入 status/通知区；
   - `setStatus`、`setWidget`、`setFooter`、`setHeader` 更新对应容器；
   - `setEditorComponent` 替换编辑器；
   - `registerShortcut` 在编辑器输入前拦截。
   异步对话框必须有取消、超时与焦点恢复；会话替换后旧上下文失效。

7. **命令与输入范围。** 第一版实现：
   - `/model`、`/thinking`、`/session`、`/tree`、`/compact`、`/new`、`/resume`、`/reload`、`/name`、`/export`、`/quit`；
   - `!` / `!!` bash；
   - 扩展命令与技能命令；
   - 文本消息与流式排队。

   后置：`/share`、`/login`、`/logout`、HTML 导出、图片粘贴、剪贴板、`@file` 附件。

8. **选择器分两批。** 第一批：模型、思考、会话、分支树、设置、信任、scoped models；第二批：登录、OAuth、分享、图片显示等可选功能。原因：第一批覆盖日常使用，第二批依赖外部服务或平台能力。

9. **测试用 fake terminal 与脚本化输入。** 不依赖真实 TTY：
   - 用记录写入的 fake terminal 验证渲染帧；
   - 直接调用输入管线验证命令、bash、队列；
   - 用 fixture 事件序列验证流式消息与工具组件；
   - 用 fake ExtensionHost 验证扩展 UI。

10. **CLI 接线。** `runCli` 的 interactive 分支调用 `runInteractiveMode(runtimeHost, options)`；非 TTY 仍走 print。会话切换使用 `AgentSessionRuntime.setRebindSession` 重建订阅与组件。

### 4.3 建议文件布局

```text
packages/harness/src/
├── core/
│   ├── keybindings.ts
│   └── footer-data-provider.ts
└── modes/interactive/
    ├── index.ts
    ├── mode.ts
    ├── event-renderer.ts
    ├── input.ts
    ├── chat-viewport.ts
    ├── theme/
    │   ├── theme.ts
    │   ├── theme-controller.ts
    │   └── theme-data.ts
    ├── selectors/
    │   ├── model-selector.ts
    │   ├── thinking-selector.ts
    │   ├── session-selector.ts
    │   ├── tree-selector.ts
    │   ├── settings-selector.ts
    │   ├── trust-selector.ts
    │   └── scoped-models-selector.ts
    └── components/
        ├── assistant-message.ts
        ├── user-message.ts
        ├── tool-execution.ts
        ├── bash-execution.ts
        ├── status-indicator.ts
        ├── footer.ts
        └── custom-editor.ts
```

### 4.4 任务拆分

| 任务 | 范围 | 依赖 | 验收 |
| --- | --- | --- | --- |
| T-23-1 | 备用屏与布局前置 | `tui/src/layout.ts`、`tui-alt-screen.ts`、`alt-screen-search.ts`、`components/alt-screen-flash.ts` | 布局分配、滚动、搜索、闪烁、主屏/备用屏切换测试通过 |
| T-23-2 | 应用键位、主题、footer 数据源 | `core/keybindings.ts`、`core/footer-data-provider.ts`、`modes/interactive/theme/*` | 默认键位、覆盖、冲突、主题切换、分支与状态数据测试通过 |
| T-23-3 | 聊天布局与消息组件 | `chat-viewport.ts`、`components/{user-message,assistant-message,tool-execution,bash-execution,status-indicator,footer}.ts` | 流式文本、工具开始/更新/结束、bash 输出、footer 统计测试通过 |
| T-23-4 | 编辑器与输入管线 | `components/custom-editor.ts`、`input.ts`、`cli/file-processor.ts` | 提交、命令、bash、`@file`、排队、中断、清空测试通过 |
| T-23-5 | 选择器完整实现 | `selectors/*`（OAuth 除外） | 打开、过滤、选择、取消、会话切换测试通过 |
| T-23-6 | 扩展 UI 桥接 | `mode.ts` 的 `ExtensionUIContext`、widget/footer/header/editor 替换、快捷键 | select/confirm/input/editor、widget、shortcut、会话失效测试通过 |
| T-23-7 | 生命周期与 CLI 接线 | `mode.ts`、`event-renderer.ts`、`main.ts`、`modes/interactive/index.ts` | 启动、初始消息、会话切换、退出、非 TTY 回退测试通过 |
| T-23-8 | 导出、测试、changelog、验收 | `index.ts`、测试、`CHANGELOG.md`、文档 | `npm run check`、tui/harness 测试通过 |

### 4.5 复现选项

| 项 | 原项目做法 | 新项目建议 | 状态 |
| --- | --- | --- | --- |
| fullscreen / alternate screen | `TuiAltScreen` + `layout.ts`，默认 fullscreen | 完整实现，默认 fullscreen；regular 可选 | 已确认 |
| 图片粘贴与剪贴板 | 完整图片管线与平台命令 | 后置，先支持文本输入 | 建议后置 |
| HTML 导出 | `core/export-html/*` | 后置，保留 JSONL 导出 | 建议后置 |
| `@file` 附件 | `cli/file-processor.ts` 展开文本与图片 | 完整实现 | 已确认 |
| 登录 / OAuth | 登录选择器与 OAuth | OAuth 舍弃，遵循 D-019；API key 登录保留 | 已由决策约束 |
| mermaid / 语法高亮 | markdown 转换与高亮器 | 完整实现 | 已确认 |
| 选择器范围 | 十余个选择器 | 完整实现，OAuth 选择器除外 | 已确认 |

### 4.6 待确认决策

1. ~~第一版是否只做主屏~~：已确认对齐上游，fullscreen 默认、regular 可选。
2. ~~`@file` 是否进入课程 23~~：已确认完整实现。
3. ~~选择器是否只做第一批~~：已确认完整实现，OAuth 选择器按 D-019 舍弃。
4. ~~mermaid / 语法高亮是否退化~~：已确认完整实现。

以上决策写入 `BUILD_PLAN.md` 后开始编码。

### 4.7 当前实现边界

- 斜杠命令已接线：`/settings`、`/model`、`/tree`、`/thinking`、`/scoped-models`、`/export`、`/import`、`/copy`、`/name`、`/session`、`/fork`、`/clone`、`/trust`、`/login`、`/logout`、`/new`、`/compact`、`/resume`、`/reload`、`/quit`；`/help` 已移除。
- `/settings` 的外观类选项实时生效；`TUI mode` 在 fullscreen 与 regular 间立即切换；主题切换后强制重绘。
- 启动 header 显示版本、快捷键提示与已加载资源；终端标题为 `aer`；fullscreen 向上滚动时显示跳转到最新消息的指示。
- `mermaid`、cache miss notices、changelog、install telemetry、warnings 等选项可以保存，但对应功能尚未实现。
- 按范围决定不实现 `/share`、`/hotkeys`、`/changelog`；`/export` 仍只支持 JSONL，HTML 导出未实现，按 D-102 后置。
- `/model`、`/thinking` 支持参数直接设置；补全包含命令参数与已启用的 skill 命令。
- 扩展 UI 的 select/confirm/input/editor 已接入基础覆盖层；自定义 footer/header/editor、widget 组件工厂仍为简化实现。
- 语法高亮由主题模块提供纯色降级，完整高亮器未接入；mermaid 组件未接入。
- 编辑器快捷键已接线：Escape 中止、Ctrl+C 清空/双击退出、Ctrl+D 退出、模型与思考循环、工具展开、思考块切换、外部编辑器、消息复制与文本粘贴。
- 图片粘贴仅做文本回退；登录只支持 API key，OAuth 后置。
