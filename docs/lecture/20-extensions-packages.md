# 20 扩展系统与包管理

> 课程状态：验收通过
> 覆盖模块：`core/extensions/*`、`core/event-bus.ts`、`core/exec.ts`、`core/pi-manifest.ts`、`core/slash-commands.ts`、`core/package-manager.ts`、`core/package-manager-cli.ts`（命令面后置）
> 课程文件：20-extensions-packages.md
> 本课产出：理解扩展如何被发现、装载、注册能力并接入 AgentSession；理解 pi 包如何安装、更新，并把包内扩展、技能、模板交给资源解析器。

## 1. 构建目标

前 19 课把 agent 做成了一台完整但封闭的机器：内置工具固定、系统提示固定、命令固定。真实使用中，用户会想：

- 加一个只允许读文件的 plan 模式；
- 拦截 `bash` 工具，危险命令先确认；
- 注册一个公司内部模型 provider；
- 用 npm 或 git 安装一套扩展、技能与提示模板，并分项目启用。

这些需求不能都写进核心代码。系统需要一套扩展机制：外部模块只通过稳定 API 注册能力，核心在固定时机调用它们，而不把每个扩展的逻辑塞进 AgentSession。

同时，扩展往往以“包”的形式分发。包可能来自 npm、git 仓库或本地目录，需要安装到受控目录、记录到 settings、更新与删除，再把包里的 `extensions/`、`skills/`、`prompts/` 或 `package.json` 的 `pi` 清单转换成资源路径。

本课主线：

```text
包管理：source → 安装目录 → 包内资源清单
扩展装载：资源路径 → jiti 导入 → Extension 对象
扩展运行：ExtensionRunner → 事件 / 工具 / 命令 / provider
会话接线：AgentSession → 扩展钩子 → Agent 循环
```

## 2. A：概念与功能讲解

### 2.1 扩展是什么

扩展是一个导出工厂函数的 TypeScript/JavaScript 模块：

```ts
export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName === "bash" && event.input.command.includes("rm -rf")) {
			return { block: true, reason: "refuse destructive command" };
		}
	});

	pi.registerCommand("hello", {
		description: "say hello",
		handler: async (_args, ctx) => ctx.ui.notify("hello"),
	});
}
```

工厂函数在装载阶段执行一次，通过 `pi` 注册事件处理器、工具、命令、快捷键、CLI flag、消息渲染器与 provider。装载完成后，扩展对象保存在内存里，运行期由 `ExtensionRunner` 按事件分发。

扩展不是插件沙箱。它和主进程共享 Node 运行时，可以读写文件、发网络请求。系统只负责生命周期、错误隔离和 API 稳定性，不提供权限隔离。

### 2.2 扩展发现与装载

原项目的装载分两层。

第一层是路径发现（`core/extensions/loader.ts` 的 `discoverExtensionsInDir`）：

1. `extensions/*.ts`、`extensions/*.js` 直接作为扩展；
2. 子目录含 `package.json` 的 `pi.extensions` 时，按清单加载；
3. 子目录含 `index.ts` 或 `index.js` 时，加载该入口；
4. 只向下看一层，复杂包用 `package.json` 清单描述。

第二层是模块导入。项目用 `jiti` 导入扩展，原因是：

- 扩展可以是 TypeScript，直接 `import()` 需要运行时支持类型擦除；
- 编译后的 Node 发行版需要把 `@rook1echan/aer-agent`、`@rook1echan/aer-llm`、`typebox` 等宿主模块映射给扩展，避免扩展自己再装一份；
- 扩展缓存要按工作目录和 reload 代次失效。

装载流程：

```text
loadExtension(path)
  -> resolvePath
  -> jiti.import(path, { default: true })
  -> factory(api)
  -> commit 注册结果
```

`createExtensionAPI` 在工厂执行期间维护一个“装载中”状态：

- 注册类调用（`on`、`registerTool`、`registerCommand`）直接写入扩展对象；
- 运行类调用（`sendMessage`、`setModel`）委托给共享 runtime；
- provider 注册先入队，等 `runner.bindCore()` 拿到模型注册表后再落地；
- 工厂抛错时 `discard()` 清掉事件总线订阅与挂起操作，扩展不会留下半成品。

每个 `Extension` 保存自己的注册表：

```ts
interface Extension {
	path: string;
	resolvedPath: string;
	sourceInfo: SourceInfo;
	handlers: Map<string, HandlerFn[]>;
	tools: Map<string, RegisteredTool>;
	commands: Map<string, RegisteredCommand>;
	flags: Map<string, ExtensionFlag>;
	shortcuts: Map<KeyId, ExtensionShortcut>;
	messageRenderers: Map<string, MessageRenderer>;
	entryRenderers?: Map<string, EntryRenderer>;
	markdownTransformer?: MarkdownTransformer;
}
```

`sourceInfo` 记录扩展来自本地、包还是临时路径，后续资源冲突提示与 UI 展示都依赖它。

### 2.3 扩展 API 的能力面

`ExtensionAPI`（`core/extensions/types.ts`）按职责分为几组。

**事件订阅。** `on(event, handler)` 覆盖项目、资源发现、会话、Agent、消息、工具、模型、输入、bash 等生命周期。事件分三类：

- 通知型：`agent_start`、`message_start`，返回值忽略；
- 可改写型：`context`、`message_end`、`tool_result`，返回值替换内容；
- 可阻止型：`tool_call`、`session_before_*`，返回 `{ cancel: true }` 或 `{ block: true }`。

**工具注册。** `registerTool` 接收带 `parameters`（TypeBox schema）、`execute` 与可选渲染函数的定义。工具执行时拿到 `ExtensionContext`，可以调用 `ctx.ui`、读取会话、切模型。

**命令、快捷键与 flag。** 命令进入 slash command 列表；快捷键在交互模式注册；flag 进入 CLI 解析。三者在非交互模式下的可用范围不同，运行模式负责裁剪。

**动作。** `sendMessage` 注入 custom message，`sendUserMessage` 触发一轮，`appendEntry` 写会话但不进模型上下文，`exec` 执行外部命令。

**provider。** `registerProvider`/`unregisterProvider` 允许扩展声明模型 provider 或覆盖内置 base URL。装载期调用先入队，绑定后立即生效。

**事件总线。** `pi.events` 是扩展之间的共享通道，不经过 AgentSession。

### 2.4 ExtensionRunner 的职责

`ExtensionRunner`（`core/extensions/runner.ts`）把“扩展注册表”变成“可调用的运行时”。

它持有：

- 扩展列表与共享 runtime；
- 当前 UI context 与运行模式；
- 会话管理器与模型注册表；
- 一组动作回调（`getModel`、`isIdle`、`abort`、`compact`、`newSession`、`reload` 等）。

`bindCore()` 把 AgentSession 的实现填入 runtime，并落地装载期挂起的 provider 注册。`bindCommandContext()` 填入只在用户主动命令中安全的动作（等待空闲、切会话、重载）。

事件分发有两种：

- `emit(event)` 处理普通通知与 `session_before_*`，捕获每个 handler 的异常并写入错误监听器；
- 专用方法处理需要合并结果的事件：`emitMessageEnd`、`emitToolCall`、`emitToolResult`、`emitContext`、`emitBeforeAgentStart`、`emitResourcesDiscover`、`emitInput`。

错误隔离是重点：某个扩展的 handler 抛错时，记录 `{ extensionPath, event, error, stack }`，继续执行其他扩展。只有工具调用的 `beforeToolCall` 例外：异常会阻止工具执行，因为放行可能造成更危险的副作用。

`createContext()` 返回的 `ExtensionContext` 是惰性 getter。会话被替换或重载后，`invalidate()` 让旧 context 抛错，避免扩展继续操作已经销毁的会话。

### 2.5 包管理

包管理解决三个问题：

1. 把外部 source 安装到受控目录；
2. 记住用户装了什么（settings 的 `packages`）；
3. 把包内资源转换成解析器能消费的路径。

**source 解析。** 支持三种：

- `npm:package` 或 `npm:@scope/name@1.2.3`；
- git URL：`https://host/user/repo`、`git@host:user/repo`，可带 `@ref`；
- 本地路径。

`parseSource()` 产出 `NpmSource | GitSource | LocalSource`。npm 精确版本视为 pinned，不自动更新；git 带 ref 也视为 pinned。

**安装目录。** 原项目把包放进入口目录下的托管位置：

```text
~/.aer/agent/npm/node_modules/<pkg>     用户级 npm
<project>/.aer/npm/node_modules/<pkg>   项目级 npm
~/.aer/agent/git/<host>/<path>          用户级 git
<project>/.aer/git/<host>/<path>        项目级 git
~/.aer/agent/tmp/extensions/...         临时包
```

项目级安装前必须确认项目已信任，否则拒绝写入项目目录。

**安装与更新。** npm 使用 `npm install <spec> --prefix <root> --legacy-peer-deps`，并通过 `npmCommand` 设置支持 bun/pnpm。git 使用 `git clone`、`git fetch`、`git reset --hard`，更新时清理未跟踪文件并重装依赖。更新检查并发执行，npm 用 `npm view`，git 用 `ls-remote`。

**settings。** `packages` 是字符串或带筛选的对象：

```ts
type PackageSource =
	| string
	| {
			source: string;
			autoload?: boolean;
			extensions?: string[];
			skills?: string[];
			prompts?: string[];
	  };
```

对象形式可以只启用部分资源；`autoload: false` 表示“在用户级包的基础上做增量”，不重复装载默认资源。

### 2.6 包内资源解析与优先级

`DefaultPackageManager.resolve()` 的结果和本地资源合并成同一份 `ResolvedPaths`：

```ts
interface ResolvedPaths {
	extensions: ResolvedResource[];
	skills: ResolvedResource[];
	prompts: ResolvedResource[];
}
```

包资源的 metadata 是 `{ source, scope, origin: "package", baseDir }`。优先级由 `resourcePrecedenceRank` 决定：

```text
0 项目 + settings 显式路径
1 项目 + 自动发现
2 用户 + settings 显式路径
3 用户 + 自动发现
4 包资源
```

数字越小越优先。排序后按真实路径去重，因此项目级同名资源会覆盖用户级与包内资源。冲突不只丢弃，还会生成 collision diagnostic，告诉用户谁赢了。

包内资源有三种声明方式，优先级从高到低：

1. `package.json` 的 `pi.extensions` / `pi.skills` / `pi.prompts` 清单；
2. 包根目录下同名的 `extensions/`、`skills/`、`prompts/` 目录；
3. settings 对象里的筛选模式。

清单条目支持 glob 与 `!`/`+`/`-` 覆盖模式，和本地资源使用同一套 `applyPatterns`。

### 2.7 资源加载器的位置

`ResourceLoader` 是最终消费者。它的顺序是：

```text
1. resolver 计算路径、enabled、来源
2. 扩展：把 enabled 的扩展路径交给扩展装载器
3. 技能
4. 提示模板
5. 项目规则
6. 系统提示与追加提示
```

扩展装载结果写回 `extensionsResult`，包含扩展对象、错误与共享 runtime。AgentSession 之后用这份结果构造 `ExtensionRunner`。

包管理与资源加载器的边界是：包管理只产出路径与 metadata，不读取技能内容、不构造扩展对象；装载器只消费路径，不关心路径来自 npm、git 还是本地。

### 2.8 与 AgentSession 的接线

扩展真正生效靠 AgentSession 在固定时机调用 runner：

| 时机 | 扩展事件 | 作用 |
| --- | --- | --- |
| 提交输入 | `input` | 改写、拦截，或标记已处理 |
| 交给 agent 前 | `before_agent_start` | 注入 custom message、临时替换系统提示 |
| 每轮模型调用前 | `context` | 增删消息 |
| 工具执行前/后 | `tool_call` / `tool_result` | 阻止、改参数、改结果 |
| Agent 事件 | `message_*` / `tool_execution_*` / `turn_*` | 观察与渲染 |
| 会话切换/分叉/压缩 | `session_before_*` | 取消或提供自定义结果 |
| 启动/重载 | `session_start` / `resources_discover` | 追加技能与模板路径 |
| 模型与思考档位变化 | `model_select` / `thinking_level_select` | 同步外部状态 |
| provider 请求 | `before_provider_request` / `before_provider_headers` / `after_provider_response` | 改 payload、注入 header |

扩展注册的工具进入 AgentSession 的工具注册表，默认激活；`--tools` 白名单可以限制。工具执行时由 runner 提供 `ExtensionContext`，因此扩展工具能访问会话与 UI。

### 2.9 与整体系统的关系

- 课程 14 的资源解析器提供本地资源与优先级；本课补上包资源。
- 课程 16 的 settings 提供 `packages` 存储；本课实现安装、删除、更新。
- 课程 17 的 AgentSession 预留了 `AgentExtensionHost` 接缝；本课用 `ExtensionRunner` 实现它。
- 课程 18 的 ModelRuntime 提供 `registerProvider`；本课的扩展 provider 直接落到这里。
- 课程 19 的 RPC `get_commands` 之前只返回模板与技能；本课追加扩展命令。
- 课程 21/22 的 TUI 与课程 23 的交互模式会实现 `ExtensionUIContext` 的真实版本；本课先提供 no-op 与类型。

### 2.10 小结

扩展系统把“能力注册”和“能力调用”分开：装载阶段只收集注册表，运行阶段由 runner 在固定事件点调用。包管理把外部 source 变成受控目录中的路径，再交给资源解析器。两者共同让核心保持封闭，同时把可编程能力留给外部。

## 3. 讨论与确认记录

| 日期 | 类型 | 内容 | 对 B 的影响 |
| --- | --- | --- | --- |
| 2026-11-30 | 用户决定 | 课程 20–22 不再逐课监督，按“先文档、后代码”的顺序自主推进；参照原项目，遵守既有决策，适配现有代码 | B 视为已确认，可直接写入 `BUILD_PLAN.md` 并实现 |

## 4. B：具体实现规划

### 4.1 原项目实现

| 文件 | 职责 |
| --- | --- |
| `core/extensions/types.ts` | 全部扩展事件、上下文、API、注册表、provider 配置类型 |
| `core/extensions/loader.ts` | jiti 导入、扩展 API 构造、缓存、目录发现、批量装载 |
| `core/extensions/runner.ts` | 运行时绑定、事件分发、上下文、命令/快捷键/flag、错误隔离 |
| `core/extensions/wrapper.ts` | 把扩展工具包装成 AgentTool，补充动态新增工具名 |
| `core/extensions/index.ts` | 对外导出 |
| `core/event-bus.ts` | 扩展间共享事件通道 |
| `core/exec.ts` | 扩展 `pi.exec` 的子进程执行 |
| `core/pi-manifest.ts` | 读取 `package.json` 的 `pi` 清单 |
| `core/slash-commands.ts` | 内置命令表与命令信息类型 |
| `core/package-manager.ts` | source 解析、npm/git/local 安装、更新、删除、资源解析 |
| `core/package-manager-cli.ts` | `install` / `remove` / `update` / `list` / `config` 命令面 |

关键行为：

- 装载期 provider 注册入队，`bindCore()` 时落地；
- `message_end` 允许替换消息，但角色必须一致；
- `context` 使用 `structuredClone`，扩展不能直接改 agent 状态；
- `tool_call` 的 `input` 原地修改会传递给后续 handler；
- 包资源按项目、用户、包的顺序收集，最后按优先级排序去重；
- 项目级包安装要求项目已信任。

### 4.2 新项目实现建议

1. **基础模块直接复现。** `event-bus`、`exec`、`pi-manifest`、`slash-commands` 与平台无关，按原项目实现；`APP_NAME` 换成 aer 的 `AER` 常量。原因：这些是稳定小模块，重写没有收益。

2. **扩展类型裁剪 UI 细节。** 保留全部事件、工具、命令、provider 类型；`KeyId`、`Component`、`TUI`、`EditorTheme` 等 TUI 类型先在 `@rook1echan/aer-tui` 放类型声明，交互模式课程再实现。原因：课程 21 才实现 TUI，不能在本课引入 TUI 运行时。

3. **loader 使用 jiti。** 增加 `jiti@2.7.0`。虚拟模块映射改为 `@rook1echan/aer-agent`、`@rook1echan/aer-llm`、`@rook1echan/aer-harness`、`typebox`、`@rook1echan/aer-tui`。原因：与 Node 类型擦除相比，jiti 对扩展的 TS 语法、路径别名与缓存控制更稳。

4. **runner 去掉 keybinding 冲突逻辑。** `getShortcuts()` 先返回扩展快捷键并只做扩展间去重；内置键位冲突等课程 23 有 KeybindingsManager 后再补。原因：当前没有键位系统，提前模拟会产生无法验证的死代码。

5. **UI context 先 no-op。** `ExtensionUIContext` 保留完整接口，`theme` 暂为 `unknown`；`setUIContext` 默认为 no-op，`hasUI()` 为 false。RPC UI 桥接仍按 D-100 后置。原因：交互模式与 RPC UI 分别在课程 23/20 之后，类型先稳定。

6. **包管理拆成独立类。** `DefaultPackageManager` 复现 source 解析、安装、更新、删除与 `resolvePackages`；`ResourceResolver` 通过 `PackageResourceProvider` 接口调用它，保持资源解析层不依赖 settings manager。原因：aer 的 resolver 已经承担本地/自动资源，直接合并会破坏现有边界。

7. **git 解析与子进程不引入新依赖。** 用原生 `node:child_process` 与显式 URL 解析替代 `cross-spawn`、`hosted-git-info`；npm 版本比较引入 `semver` 与 `@types/semver`。原因：现有锁文件只差 semver；跨平台进程细节由 shell 工具层已有能力兜底。

8. **扩展命令面后置。** 本课实现 `PackageManager` 库与资源接入，不实现 `package-manager-cli.ts` 的 `aer install/remove/update/list` 命令；这些命令与首次启动 UI、CLI 完整帮助一起留到课程 23/24。原因：D-101 已限定本阶段 CLI 范围，当前没有可验证的交互入口。

9. **AgentSession 增加扩展接缝。** 扩展宿主实现为独立适配器，向会话提供 `getTools`、`emitContext`、`emitBeforeAgentStart`、`emitInput`、`emitMessageEnd`、工具前后钩子与压缩钩子。会话只依赖接口，不直接依赖 runner。原因：保持会话层可测试，fake host 仍可用于现有测试。

10. **扩展工具默认激活。** 没有 `--tools` 白名单时，扩展注册的工具默认加入活动工具集；有白名单时只在名单内激活。原因：与原项目 `includeAllExtensionTools` 行为一致。

### 4.3 任务拆分

| 任务 | 范围 | 依赖 | 验收 |
| --- | --- | --- | --- |
| T-20-1 | `event-bus`、`exec`、`pi-manifest`、`slash-commands`、`utils/child-process`、`utils/git-url` | T-19-7 | 事件订阅、命令捕获、manifest 解析、git source 解析测试通过 |
| T-20-2 | 扩展类型、loader、wrapper、TUI 类型占位 | T-20-1 | 工厂注册、装载错误、缓存失效、工具包装测试通过 |
| T-20-3 | `ExtensionRunner` | T-20-2 | 事件分发、错误隔离、上下文失效、命令/flag 测试通过 |
| T-20-4 | `DefaultPackageManager`、resolver 包资源接入、settings 快照 | T-20-1 | source 解析、包资源收集、优先级、项目信任测试通过 |
| T-20-5 | 扩展宿主适配器与 AgentSession 钩子 | T-20-3、T-20-4 | 工具前后钩子、输入改写、消息替换、压缩取消测试通过 |
| T-20-6 | services/factory/runCli/RPC 接线 | T-20-5 | 扩展真实装载、工具进注册表、`get_commands` 含扩展命令测试通过 |
| T-20-7 | 导出、测试、changelog、验收 | T-20-1..6 | `npm run check`、harness 全量测试通过 |

### 4.4 决策与待确认

本课不新增偏离原项目的决策。适配点已在 4.2 说明；如实现中出现会改变接口或磁盘行为的问题，再记录到 `BUILD_PLAN.md` 决策表。
