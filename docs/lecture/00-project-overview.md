# 00 项目全景与构建地图

> 课程状态：验收通过（无代码课程，B 确认即完成）
> 覆盖模块：五个包的全景导航（入口、依赖、运行链路）
> 课程文件：00-project-overview.md
> 本课产出：理解 Pi Coding Agent 的问题域、五个包的职责、一次请求的完整链路，以及为什么后续课程按这个顺序展开。

---

## 0. 阅读前：零基础术语表

本课程不假设你懂工程术语。下面这些词后面会反复出现，先混个脸熟，不用背。遇到不懂的词，回到这里查。

### 0.1 工程类

| 名词 | 一句话解释 | 类比 |
| --- | --- | --- |
| 源码 | 你亲手写的 `.ts` 文件 | 菜谱手稿 |
| 运行时 | 真正执行代码的程序，本课程是 Node.js | 厨房 |
| Node.js | 让 JavaScript 能在浏览器之外运行的环境 | 一间通用厨房 |
| package | 一个带 `package.json` 的代码目录，可以被安装、被引用 | 一盒配好的食材 |
| dependency | A 的代码用到 B，就说 A 依赖 B | 做菜要用到盐 |
| module | 一个文件，通过 `import` / `export` 提供或使用能力 | 一个独立的功能抽屉 |
| repository | 一个受 Git 管理的项目目录 | 一个带版本记录的储物间 |
| monorepo | 一个仓库里放多个包 | 一栋楼里有多间工作室 |
| workspace | npm 管理 monorepo 多包的机制 | 楼里的门牌号系统 |
| TypeScript | 带类型标注的 JavaScript | 带尺寸标注的图纸 |
| 编译 / build | 把 TypeScript 变成 Node 能直接运行的 JavaScript | 把图纸变成实物 |
| `dist` | build 的输出目录 | 成品仓库 |
| ESM | JavaScript 的模块标准，用 `import` / `export` | 统一的插头标准 |
| NodeNext | TypeScript 的一种配置，让 `import` 按 Node 的 ESM 规则解析 | 按当地电压标准接线 |
| 别名（alias） | 给 import 路径起一个短名字 | 给长地址起个外号 |
| 测试 | 自动运行代码并检查结果 | 试吃 |
| CI | 每次提交后自动跑 build 和测试的服务器 | 自动质检流水线 |
| lockfile | 锁定依赖精确版本的文件 | 采购清单上写死品牌和批次 |
| API | 程序对外提供的调用接口 | 餐厅菜单 |
| CLI | 命令行程序，靠输入文字使用 | 对讲机点单 |
| TUI | 终端里的图形界面 | 对讲机上加了一块小屏幕 |
| harness | 把模型、循环、工具、session 组装成可运行产品的产品层 | 把厨房、食材、菜谱组装成一家餐厅 |

### 0.2 模型与 Agent 类

| 名词 | 一句话解释 | 类比 |
| --- | --- | --- |
| LLM | 大语言模型，负责生成文字 | 一个很会写字的厨师 |
| Agent | 会反复"问模型 → 用工具 → 再问模型"的程序 | 会自己尝味、加料、再尝的厨师 |
| provider | 提供模型服务的厂商或服务 | 食材供应商 |
| token | 模型计算长度和费用的单位，约等于一小段文字 | 按克计价的食材 |
| context window | 模型一次最多能看多少 token | 砧板的大小 |
| streaming | 边生成边返回，而不是等全部生成完 | 边炒边上菜 |
| 工具（tool） | Agent 能调用的函数，比如读文件、执行命令 | 厨房里的锅和刀 |
| session | 一次持续对话的完整记录 | 一本点菜单 |
| compaction | context 快满时，把旧历史总结成短文本 | 把剩菜做成高汤 |
| extension | 给程序额外加功能的插件 | 给厨房加一台新机器 |
| system prompt | 每次对话前固定告诉模型的规则 | 厨房墙上贴的操作规范 |

---

## 1. 构建目标

本课建立三个基本认知：

1. 编码 Agent 的能力组成。
2. 能力之间的依赖关系，以及最小可运行系统的形态。
3. 课程顺序的设计依据：类型 → streaming 协议 → 模型接入 → Agent 循环 → 工具 → session → 编排 → TUI，而不是照原仓库目录逐个文件讲解。

本篇不涉及具体实现，只建立地图。后续每门课程都是这张地图上的一个坐标。

---

## 2. A：概念与功能讲解

### 2.1 编码 Agent 的能力边界

一个"能改代码的 Agent"不是"套一个聊天接口"就完成的。它至少要解决五类问题：

| 问题 | 具体表现 | 缺失后果 |
| --- | --- | --- |
| 模型接入 | 不同厂商的 API 形状不同（OpenAI、Anthropic、DeepSeek…） | 每换一个模型就要改一遍业务代码 |
| 循环控制 | 模型要求调用工具，工具结果要回填，然后再问模型 | 只能一问一答，不能完成多步任务 |
| 工具执行 | 读写文件、运行命令、搜索代码，并保证安全与可回滚 | Agent 只能"说"，不能"做" |
| context 管理 | 对话会超过 context window，需要 compaction、分支、恢复 | 长任务中途崩溃或丢失历史 |
| 交互与集成 | 终端 UI、一次性输出、RPC、SDK | 只能手动调用，无法嵌入工作流 |

Pi 的定位是一个"最小终端编码 harness"：核心保持小，能力通过 extension、skill、prompt 模板和包来扩展。这个定位直接决定了它的包划分。

### 2.2 五个包的职责

原项目是一个 npm workspaces monorepo，包含五个包：

```text
@earendil-works/pi-ai            统一 LLM 层
        ▲
        │
@earendil-works/pi-agent-core    Agent 循环与状态
        ▲
        │
@earendil-works/pi-coding-agent  编码助手产品层  ◄── @earendil-works/pi-tui
        ▲
        │
@earendil-works/pi-evals         评测
```

| 包 | 职责 | 不负责什么 |
| --- | --- | --- |
| `pi-ai` | 消息/模型/工具类型、provider 注册、streaming 协议、API 适配、认证、图像 | 不知道"Agent"，不执行工具 |
| `pi-agent-core` | 循环、event、工具执行语义、消息队列、中止 | 不知道文件系统，不知道 CLI |
| `pi-tui` | 终端能力、布局、组件、编辑器、按键 | 不知道 LLM，不知道 session |
| `pi-coding-agent` | CLI、session、内置工具、compaction、extension、模式、主题 | 不重复实现底层协议 |
| `pi-evals` | 文档与 extension 示例的冒烟评测 | 不参与运行时 |

关键设计：**依赖是单向的**。`ai` 不知道 `agent`，`tui` 不知道 `ai`。产品层负责把三者粘起来。这让每个包都可以独立测试，也让课程可以逐层推进。

### 2.3 一次请求的完整链路

以用户在终端输入 `把 README 里的标题改成 aer` 为例：

```text
用户输入
  │
  ▼
cli.ts                 进程环境初始化（PI_CODING_AGENT、AI_AGENT、HTTP dispatcher）
  │
  ▼
main.ts                解析参数 → 选择模式 → 创建 AgentSessionRuntime
  │
  ▼
AgentSession.submitUserInput()  组装消息、系统提示、工具列表；写入 session
  │
  ▼
Agent.prompt()         状态检查 → 启动一次 run
  │
  ▼
runAgentLoop()         ┌──────────────────────────────────────────┐
  │                    │ 1. 取 steering 队列                       │
  │                    │ 2. convertToLlm：AgentMessage → Message   │
  │                    │ 3. streamSimple：调模型，消费增量 event      │
  │                    │ 4. 若有 toolCall：校验参数 → 执行工具      │
  │                    │ 5. 工具结果回填 → 回到 2                   │
  │                    └──────────────────────────────────────────┘
  ▼
Models.streamSimple()  解析认证 → 选择 provider → 调用 API adapter
  │
  ▼
openai-completions     发请求 → 解析 SSE → push event → done/error
  │
  ▼
event 回流               AgentEvent → AgentSession → session 落盘 / extension / UI
  │
  ▼
TUI 或 print 输出
```

这条链路里，**每一层只依赖下一层的接口，不依赖实现**：

- `Agent` 只要求一个 `StreamFn`，不知道它是 OpenAI 还是 Anthropic
- `runAgentLoop` 只要求工具满足 `AgentTool`，不知道 read/edit/bash 的区别
- `AgentSession` 只要求 event，不知道 UI 是 TUI 还是 RPC

### 2.4 构建顺序的设计依据

如果把上面的链路倒过来看，就得到课程顺序：

| 顺序 | 构建什么 | 没有它时系统会怎样 |
| --- | --- | --- |
| 1 | 工程基座 | 代码无法编译、测试、运行 |
| 2 | 类型层 | 各层对"消息长什么样"没有共识，无法组合 |
| 3 | streaming 协议 | 只能等完整回复，无法显示进度，工具参数无法边生成边解析 |
| 4 | Provider + adapter | 无法真正调用模型 |
| 5 | Agent 循环 | 无法把模型和工具串起来 |
| 6 | 工具层 | Agent 无法真正读写代码 |
| 7 | session 与 context | 无法保存、恢复、对长对话做 compaction |
| 8 | 应用编排 | 无法作为 CLI 使用，也无法嵌入其他程序 |
| 9 | TUI | 只能用一次性模式，没有交互体验 |
| 10 | 工程设施 | 无法发布、回归、维护 |

注意：**这不是原仓库的目录顺序**。原仓库把 `ai` 的 142 个文件（含生成文件）平铺在一起，课程则把它拆成"类型 → streaming 协议 → registry → adapter → 认证"五步，因为后者才是从零构建的认知顺序。

### 2.5 一个最小可运行系统

在 01–11 完成后，系统应该具备：

- 一个 `Models` 实例，注册了至少一个 provider
- 一个 `Agent`，配置了模型、系统提示、工具
- 一个循环：模型回复 → tool call → 结果回填 → 再回复
- 一个 event 消费者：把增量文本打到 stdout
- 一个 faux provider：测试时不访问真实 API

这时还没有：session 持久化、compaction、extension、TUI、CLI 参数。它们都是"让最小系统变成产品"的增量，而不是重写。

### 2.6 设计取舍

| 问题 | 常见做法 | Pi 的选择 | 取舍 |
| --- | --- | --- | --- |
| 多 provider | 每个 provider 一套消息类型 | 统一 `Message`，adapter 负责转换 | 前期类型设计成本高，后期扩展便宜 |
| streaming 输出 | 回调 / Promise / event stream | `AsyncIterable` event stream + 最终结果 Promise | 消费端既能 `for await` 又能 `await result()` |
| 错误处理 | 抛异常 | 错误编码进 stream event，循环不中断 | 调用方必须检查 `stopReason`，但 UI 不会丢 event |
| 工具执行 | 框架内置固定工具 | 工具是普通对象，由产品层注入 | Agent 核心与文件系统解耦 |
| context compaction | 截断旧消息 | 摘要 + 保留最近轮次 + 分支摘要 | 复杂，但长任务可继续 |
| UI | 直接写终端 | 独立 TUI 包 + 组件树 + 差分渲染 | 学习曲线陡，但可测试、可复用 |

---

### 2.7 与整体系统的关系

- 本篇依赖：无
- 本篇支撑：01–25 的所有课程
- 课程之间的前置关系记录在 `LEARNING_PLAN.md`。

### 2.8 小结

本课的核心结论：

1. 编码 Agent 至少包含模型接入、循环控制、工具执行、context 管理和交互集成五类能力。
2. 五个包按单向依赖组织：`llm` ← `agent` ← `harness`，`tui` 独立，`eval` 依赖产品层。
3. 一次请求从 CLI 进入，经过 session 编排、Agent 循环、模型适配，再通过 event 回流到界面。
4. 课程顺序由构建依赖决定，先有类型和协议，再有循环、工具、session 和界面。
5. 最小可运行系统只需要模型、循环、工具和 event 消费者，其余能力都是产品化增量。

---

## 3. 讨论与确认记录

> 学习本课程时，问题、解释、讨论结论以及对 B 阶段的影响记录在此；已确认决策见 `BUILD_PLAN.md` 决策表。

| 日期 | 类型 | 内容 | 对 B 的影响 |
| --- | --- | --- | --- |
| 2026-10-29 | A 完成 | 用户确认读完 00 的 A 阶段 | 进入 B 讨论 |
| 2026-10-29 | 讨论 | 包结构、命名、`eval` 占位与课程 00 产出 | 见 `BUILD_PLAN.md` 决策表 |
| 2026-10-29 | 待确认 | B 阶段方案等待用户审阅 | 确认后更新状态；00 无构建任务 |
| 2026-10-29 | B 确认 | 用户表示进入课程 01A，视为确认 00 的 B；本课无代码，直接验收通过 | 进入课程 01 |

---

## 4. B：具体实现规划

> 本课不产出代码。B 阶段的产物是一组仓库级约定，作为课程 01 及后续课程的实施前提。

### 4.1 原项目实现

| 关注点 | 原项目位置 | 说明 |
| --- | --- | --- |
| 仓库定义 | `package.json` | npm workspaces，五个包，统一脚本 |
| 入口 | `packages/coding-agent/src/cli.ts` | 进程初始化，调用 `main()` |
| 主流程 | `packages/coding-agent/src/main.ts` | 参数解析、模式选择、运行时创建 |
| 包边界 | `packages/*/package.json` | `exports` 明确公共面 |
| 类型路径 | `tsconfig.json` 的 `paths` | 让源码直接互相引用，测试无需先 build |
| 构建顺序 | 根 `build` 脚本 | tui → ai → agent → coding-agent |

### 4.2 仓库级约定

**目录与包名（已确认）**

| 原项目包 | 新包名 | 目录 | 职责 |
| --- | --- | --- | --- |
| `pi-ai` | `@rook1echan/aer-llm` | `packages/llm` | 统一 LLM 层：类型、streaming 协议、provider、认证 |
| `pi-agent-core` | `@rook1echan/aer-agent` | `packages/agent` | Agent 循环、状态、工具执行 |
| `pi-tui` | `@rook1echan/aer-tui` | `packages/tui` | 终端渲染、布局、组件、编辑器 |
| `pi-coding-agent` | `@rook1echan/aer-harness` | `packages/harness` | 产品组装层：CLI、session、工具、模式、extension |
| `pi-evals` | `@rook1echan/aer-eval` | `packages/eval` | 评测（骨架阶段只建占位包） |

`harness` 指把 LLM、Agent 循环、工具、session、运行模式与 extension 组装成可运行产品的产品层；它不实现模型协议，也不实现 Agent 循环。

```text
aer/
├── AGENTS.md
├── package.json          （课程 01 创建）
├── tsconfig.base.json    （课程 01 创建）
├── tsconfig.json         （课程 01 创建）
├── vitest.base.ts        （课程 01 创建）
├── biome.json            （课程 01 创建）
├── docs/
└── packages/
    ├── llm/
    ├── agent/
    ├── tui/
    ├── harness/
    └── eval/
```

**依赖方向（建议）**

```text
@rook1echan/aer-llm  ←  @rook1echan/aer-agent  ←  @rook1echan/aer-harness
@rook1echan/aer-tui        （独立，不依赖前三者）
@rook1echan/aer-eval   ←  @rook1echan/aer-harness
```

规则：

- `llm` 不依赖 `agent`、`tui`、`harness`
- `agent` 只依赖 `llm`
- `tui` 不依赖其他三个包
- `harness` 可以依赖 `llm`、`agent`、`tui`
- `eval` 只依赖 `harness`（以及测试工具）

**导出与导入约定（建议）**

- 每个包只通过 `src/index.ts` 暴露公共 API
- 包间只用包名导入，不写跨包相对路径
- 包内相对导入带 `.ts` 后缀（配合 `NodeNext` + `allowImportingTsExtensions`）
- 测试通过路径别名指向 `src`，构建产物只用于发布
- 新增子路径导出（如 `@rook1echan/aer-llm/providers/*`）时，同步更新 `exports` 与 `tsconfig` 的 `paths`

**命名约定（建议）**

- 目录使用 kebab-case，包名与目录名一致
- 类型/接口 PascalCase，函数/变量 camelCase
- 课程编号与课程文件名前缀一致

### 4.3 与课程 01 的边界

| 课程 00 决定 | 课程 01 落地 |
| --- | --- |
| 包名与目录 | 创建五个包的 `package.json` 与 `src/index.ts` |
| 依赖方向 | workspace 依赖、构建顺序 |
| 导出/导入约定 | `tsconfig` paths、`vitest` alias、`exports` |
| 五包结构与 `eval` 占位 | 空包与 smoke 测试 |
| 本课不产出代码 | 具体配置、脚本、验证命令 |

### 4.4 实现顺序（跨课程）

| 阶段 | 课程 | 产出 |
| --- | --- | --- |
| 1 | 01 | 根配置、五个空包、测试基线 |
| 2 | 02–03 | 类型层与 streaming 协议 |
| 3 | 04–08 | Provider、adapter、认证、图像 |
| 4 | 09–13 | Agent 循环、工具执行与治理 |
| 5 | 14–16 | session、context 装载、compaction |
| 6 | 17–21 | CLI、session 编排、运行模式、extension |
| 7 | 22–24 | TUI 内核、组件、交互模式 |
| 8 | 25 | 构建、发布、评测 |

### 4.5 本课不产出代码与验收标准

本课不创建任何文件，`BUILD_PLAN.md` 中不应出现课程 00 的任务。第一批构建任务来自课程 01。

验收标准：

1. 包名、目录、依赖方向与 `LEARNING_PLAN.md` 一致
2. 导出与导入约定足以直接指导课程 01
3. 00 与 01 的职责边界没有重叠
4. 没有未决项阻塞课程 01

> 本课相关决策见 `BUILD_PLAN.md` 决策表。

### 4.6 复现选项

| 选项 | 说明 | 建议 |
| --- | --- | --- |
| 原样五包 | 与 `my-pi` 一一对应，包名改为 `@rook1echan/aer-*` | 已确认 |
| 合并 `llm` + `agent` | 少一层依赖 | 不做 |
| 先做单包后拆 | 降低初期成本 | 不做 |
| 舍弃 `eval` | 减少范围 | 已确认保留占位包 |
