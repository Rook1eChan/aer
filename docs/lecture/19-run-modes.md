# 19 运行模式

> 课程状态：验收通过
> 覆盖模块：`modes/print-mode.ts`、`modes/json-event.ts`、`modes/rpc/*`、`core/output-guard.ts`、`modes/index.ts`、`main.ts` 的模式分发
> 课程文件：19-run-modes.md
> 本课产出：理解 text、JSON、RPC 三种非交互模式各自解决什么问题，以及它们如何复用 AgentSession、如何保证 stdout 协议不被日志污染。

## 1. 构建目标

前面的课程把 agent 的核心能力都建好了：Agent 循环负责调模型和执行工具，AgentSession 负责会话、压缩、扩展和模型选择。但这些能力默认服务于交互式终端：有 TUI、有键盘输入、有光标和主题。

一旦离开终端，需求就变了：

- `pi -p "解释这个文件"`：跑一次，把最终回答打到 stdout，然后退出
- `pi --mode json "重构这个函数"`：把完整的流式事件写成 JSON，交给脚本消费
- 编辑器插件、CI、调度器：长期驻留一个进程，按需发命令、收事件

这三种场景的输入输出形态不同，但业务逻辑完全相同。不能为每种场景复制一套 Agent 循环，也不能要求调用方去解析 TUI 的转义序列。因此系统需要一层“运行模式”，只负责传输，不负责决策。

本课的核心是把“一次会话如何被外部驱动与观察”拆成三个稳定的协议：

```text
text  单次：一段输入 → 最终文本 → 退出码
json  单次：一段输入 → 完整事件流 → 退出码
rpc   常驻：命令流 ↔ 事件流 + 响应
```

三种模式共用同一个 `AgentSessionRuntime` 和同一套 `AgentSessionEvent`，区别只在启动条件、输出封装和生命周期。

## 2. A：概念与功能讲解

### 2.1 本课主线

可以把运行模式理解成“同一台发动机的三套变速箱”：

```text
AgentSessionRuntime（会话生命周期、重建、释放）
        ↓
AgentSession（提交输入、订阅事件、模型与工具）
        ↓
Agent / 工具 / 压缩 / 扩展
```

模式层只做四件事：

1. 决定何时进入非交互模式
2. 把 stdout 变成独占的协议通道
3. 把会话事件编码成文本、JSON 或 RPC 响应
4. 管理退出码、信号和进程生命周期

它不解析模型输出，不执行工具，不修改会话状态，只调用 AgentSession 已有的方法。这个边界是后文所有设计的出发点。

### 2.2 模式选择与启动分发

入口在 `main.ts`。模式由 `resolveAppMode` 决定，优先级是：

```ts
function resolveAppMode(parsed, stdinIsTTY, stdoutIsTTY): AppMode {
	if (parsed.mode === "rpc") return "rpc";
	if (parsed.mode === "json") return "json";
	if (parsed.print || !stdinIsTTY || !stdoutIsTTY) return "print";
	return "interactive";
}
```

三个判断对应三种使用方式：

- 显式 `--mode rpc` / `--mode json`：调用方明确要求协议输出
- `--print` 或 `-p`：用户要求跑完就退出
- stdin 或 stdout 不是 TTY：被管道、重定向或子进程接管，无法运行 TUI，自动降级为 print

`--mode text` 不是独立分支。它是 print 模式的一种输出格式：

```ts
function toPrintOutputMode(appMode: AppMode): Exclude<Mode, "rpc"> {
	return appMode === "json" ? "json" : "text";
}
```

启动阶段还有两条相关规则：

- 非交互模式会调用 `takeOverStdout()`，把 stdout 从“日志通道”改成“协议通道”
- 纯元数据命令（`--help`、`--list-models`，且没有 `--print`、没有 `--mode`）不接管 stdout，因为它们只打印一段给人看的文本

RPC 模式额外禁止 `@file` 参数：

```ts
if (parsed.mode === "rpc" && parsed.fileArgs.length > 0) {
	console.error(chalk.red("Error: @file arguments are not supported in RPC mode"));
	process.exit(1);
}
```

原因是 RPC 的 stdin 被 JSON 命令占用，不能再承担“读取文件内容后拼进 prompt”的语义。

分发发生在启动流程末尾：

```ts
if (appMode === "rpc") {
	await runRpcMode(runtime);
} else if (appMode === "interactive") {
	await interactiveMode.run();
} else {
	const exitCode = await runPrintMode(runtime, {
		mode: toPrintOutputMode(appMode),
		messages: parsed.messages,
		initialMessage,
		initialImages,
	});
	restoreStdout();
	if (exitCode !== 0) process.exitCode = exitCode;
}
```

注意 `runRpcMode` 的返回类型是 `Promise<never>`：它常驻，不通过正常返回结束。print 模式则返回退出码，由入口写入 `process.exitCode`。

### 2.3 输出通道与 stdout 接管

非交互模式最大的工程风险不是业务逻辑，而是输出污染。

普通代码里调用 `console.log`、扩展打印日志、库输出警告，都会写到 stdout。在交互模式下这些内容混在 TUI 里最多是显示问题；在 JSON 或 RPC 模式下，stdout 上每一行都必须是合法协议数据，一行日志就会让调用方解析失败。

`core/output-guard.ts` 用“接管 + 原始写入口”解决：

```ts
export function takeOverStdout(): void {
	const rawStdoutWrite = process.stdout.write.bind(process.stdout);
	const rawStderrWrite = process.stderr.write.bind(process.stderr);

	process.stdout.write = ((chunk, encodingOrCallback, callback) => {
		if (typeof encodingOrCallback === "function") {
			return rawStderrWrite(String(chunk), encodingOrCallback);
		}
		return rawStderrWrite(String(chunk), callback);
	}) as typeof process.stdout.write;
	...
}
```

接管之后：

- 普通 `process.stdout.write` / `console.log` 被转到 stderr
- 协议输出只能走 `writeRawStdout`
- `restoreStdout()` 在 print 模式结束后恢复原写入函数

`writeRawStdout` 不是直接写，而是串成一条 Promise 队列：

```ts
export function writeRawStdout(text: string): void {
	if (text.length === 0) return;
	rawStdoutWriteTail = rawStdoutWriteTail.then(() => writeRawStdoutChunk(text));
	void rawStdoutWriteTail.catch(() => {
		process.exit(1);
	});
}
```

这样做的原因有两个。

第一，事件可能从多个异步路径产生，直接写会让同一行 JSON 的多个片段交错。队列保证每次完整写入一段文本。

第二，管道读端可能变慢，写入会遇到 `ENOBUFS`、`EAGAIN`、`EWOULDBLOCK`。`writeRawStdoutChunk` 对这些错误等待 10ms 后重试，而不是丢数据。

会话侧还提供了背压信号：

```ts
export async function waitForRawStdoutBackpressure(): Promise<void> {
	while (true) {
		const tail = rawStdoutWriteTail;
		await tail;
		if (tail === rawStdoutWriteTail) return;
	}
}
```

JSON 与 RPC 模式订阅 agent 事件时，会等待队列排空再继续，避免模型流式输出速度远高于管道消费速度时内存无限增长。

### 2.4 text 模式：只输出最终回答

`runPrintMode` 同时承担 text 和 json 两种单次模式，由 `mode` 字段区分。整体流程是：

```text
注册信号处理
设置 runtimeHost.setRebindSession
rebindSession：绑定扩展 + 订阅事件
（json）先写会话头
提交 initialMessage
依次提交 messages
（text）取最后一条 assistant 消息输出
清理、释放 runtime、flush
```

提交输入的部分很直接：

```ts
if (initialMessage) {
	await session.submitUserInput(initialMessage, { images: initialImages });
}
for (const message of messages) {
	await session.submitUserInput(message);
}
```

`submitUserInput` 会等到这一轮处理结束才返回，所以多条 prompt 是顺序执行的，不会并发争抢会话。

text 模式只关心最后一条消息：

```ts
const state = session.state;
const lastMessage = state.messages[state.messages.length - 1];
if (lastMessage?.role === "assistant") {
	const assistantMsg = lastMessage as AssistantMessage;
	if (assistantMsg.stopReason === "error" || assistantMsg.stopReason === "aborted") {
		console.error(assistantMsg.errorMessage || `Request ${assistantMsg.stopReason}`);
		exitCode = 1;
	} else {
		for (const content of assistantMsg.content) {
			if (content.type === "text") writeRawStdout(`${content.text}\n`);
		}
	}
}
```

这里有两个语义选择：

- 只输出 `text` 内容块。思考内容、工具调用、工具结果都不进入 stdout，避免脚本拿到非回答内容。
- 模型请求失败或被中止时，错误写 stderr，退出码为 1。调用方可以只判断退出码，不必解析输出。

信号处理覆盖 `SIGTERM` 与（非 Windows 的）`SIGHUP`：

```ts
const handler = () => {
	killTrackedDetachedChildren();
	void disposeRuntime().finally(() => {
		process.exit(signal === "SIGHUP" ? 129 : 143);
	});
};
```

`disposeRuntime` 会取消订阅、释放会话，`killTrackedDetachedChildren` 清理工具启动的后台进程。退出码 129/143 是 shell 对 `128 + signal` 的惯例，便于外层脚本区分“被终止”和“正常失败”。

`finally` 中还会 `flushRawStdout()`，确保退出前协议数据已经写完。

### 2.5 JSON 模式：完整事件流

JSON 模式复用同一套 `runPrintMode`，分支只有三处：

- `bindExtensions` 的 mode 传 `"json"`
- 先把会话头写一行
- 订阅每个 `AgentSessionEvent`，用 `toJsonEvent` 转换后写成一行

会话头来自 `sessionManager.getHeader()`：

```ts
if (mode === "json") {
	const header = session.sessionManager.getHeader();
	if (header) writeRawStdout(`${JSON.stringify(header)}\n`);
}
```

它告诉消费者这次运行对应哪个会话文件、哪个 id。后续事件本身不带这些重复信息。

事件转换在 `modes/json-event.ts`。核心问题是 `message_update` 里的 `partial` 字段：

```ts
export function toJsonEvent(event: AgentSessionEvent): JsonAgentSessionEvent {
	if (event.type !== "message_update") return event;
	return {
		type: "message_update",
		usage: event.message.usage,
		assistantMessageEvent: toJsonAssistantMessageEvent(event.assistantMessageEvent),
	};
}
```

`message_update` 的 `partial` 是“到目前为止累积的完整消息”。流式输出时，每个 delta 都带一份越来越大的快照，事件总量会接近平方级。JSON 模式把它去掉，因为消费者已经能重建：

```text
message_start    给出初始消息
message_update   只给增量
message_end      给出最终消息
```

代价是 `toolcall_start` 原本从 `partial.content[index]` 里取工具调用 id 和名字，去掉 `partial` 后就没了。因此这个事件单独补两个字段：

```ts
const toolCall = event.partial.content[event.contentIndex];
if (toolCall?.type !== "toolCall") {
	throw new Error(`toolcall_start content at index ${event.contentIndex} is not a tool call`);
}
const { partial: _partial, ...deltaEvent } = event;
return { ...deltaEvent, id: toolCall.id, toolName: toolCall.name };
```

结果是一个体积可控、又能完整重建消息的事件流。

JSON 模式的行协议是严格 JSONL。`modes/rpc/jsonl.ts` 刻意不用 Node 的 `readline`：

```ts
export function attachJsonlLineReader(stream: Readable, onLine: (line: string) => void): () => void {
	const decoder = new StringDecoder("utf8");
	let buffer = "";
	...
}
```

原因是 `readline` 会把 `U+2028`、`U+2029` 等字符也当行分隔符，而这些字符在 JSON 字符串里是合法的。严格 JSONL 只以 `\n` 分行。实现同时处理了三种细节：

- 用 `StringDecoder` 拼接多字节 UTF-8，避免一个汉字被 chunk 边界切断
- 每行去掉行尾 `\r`，兼容 CRLF
- 流结束时把剩余 buffer 作为最后一行

写端用 `serializeJsonLine`：

```ts
export function serializeJsonLine(value: unknown): string {
	return `${JSON.stringify(value)}\n`;
}
```

### 2.6 RPC 模式：常驻双向协议

RPC 面向嵌入场景：编辑器插件或上层应用启动一个 agent 子进程，持续发送命令并接收事件。

协议分三类消息：

| 方向 | 消息 | 作用 |
| --- | --- | --- |
| stdin | `RpcCommand` | 调用方下发的命令 |
| stdout | `RpcResponse` | 命令的执行结果，按 `id` 关联 |
| stdout | `JsonAgentSessionEvent` | 会话事件流 |
| stdout | `RpcExtensionUIRequest` | 扩展请求宿主 UI |
| stdin | `RpcExtensionUIResponse` | 宿主对 UI 请求的回复 |

命令统一带可选 `id`，响应回填同一个 `id`：

```ts
export type RpcCommand =
	| { id?: string; type: "prompt"; message: string; images?: ImageContent[]; streamingBehavior?: "steer" | "followUp" }
	| { id?: string; type: "get_state" }
	| { id?: string; type: "set_model"; provider: string; modelId: string }
	| { id?: string; type: "bash"; command: string; excludeFromContext?: boolean }
	...
```

响应统一是：

```ts
{ id?, type: "response", command, success: true, data? }
{ id?, type: "response", command, success: false, error }
```

`runRpcMode` 的启动顺序是：

```text
takeOverStdout
setRebindSession
rebindSession（绑定扩展 UI、订阅事件）
注册信号
读取 stdin 上的 JSONL
```

它返回 `new Promise(() => {})`，进程靠 stdin 和信号退出，不靠函数返回。

命令处理是一个大的 `switch`，按领域分成几组：

| 领域 | 命令 |
| --- | --- |
| 提示 | `prompt`、`steer`、`follow_up`、`abort`、`clear_queue` |
| 会话 | `new_session`、`switch_session`、`fork`、`clone`、`get_tree`、`get_entries`、`set_session_name` |
| 模型 | `set_model`、`cycle_model`、`get_available_models` |
| 思考 | `set_thinking_level`、`cycle_thinking_level`、`get_available_thinking_levels` |
| 队列 | `set_steering_mode`、`set_follow_up_mode` |
| 压缩 | `compact`、`set_auto_compaction` |
| 重试 | `set_auto_retry`、`abort_retry` |
| Bash | `bash`、`abort_bash` |
| 查询 | `get_state`、`get_messages`、`get_session_stats`、`get_commands` |

`prompt` 的响应时机和其它命令不同。它不等待整轮对话结束，而是在“预检成功”时立即回响应：

```ts
void session.submitUserInput(command.message, {
	images: command.images,
	streamingBehavior: command.streamingBehavior,
	source: "rpc",
	preflightResult: (didSucceed) => {
		if (didSucceed) {
			preflightSucceeded = true;
			output(success(id, "prompt"));
		}
	},
}).catch((e) => {
	if (!preflightSucceeded) output(error(id, "prompt", e.message));
});
return undefined;
```

这样调用方可以立刻知道“prompt 被接受了”，随后通过事件流和 `get_state` 观察进度。若等待整轮结束再响应，流式事件和响应会互相阻塞，也失去流式意义。

其它命令是同步或短异步的，直接 `await` 后返回响应。每一行输入独立处理：

```ts
detachInput = attachJsonlLineReader(process.stdin, (line) => {
	void handleInputLine(line);
});
```

因此多条命令可能并发执行。需要严格顺序时，调用方应等上一条响应再发下一条。

解析失败会返回一个 `command: "parse"` 的错误响应，而不是让进程崩溃：

```ts
output(error(undefined, "parse", `Failed to parse command: ${...}`));
```

### 2.6.1 扩展 UI 的桥接

交互模式下，扩展通过 `ExtensionUIContext` 弹选择框、输入框、通知。RPC 模式没有终端，这些调用要变成协议消息。

`createExtensionUIContext` 为每种交互生成请求。需要回复的方法走 `createDialogPromise`：

```ts
const id = crypto.randomUUID();
return new Promise((resolve, reject) => {
	if (opts?.timeout) {
		timeoutId = setTimeout(() => {
			cleanup();
			resolve(defaultValue);
		}, opts.timeout);
	}
	pendingExtensionRequests.set(id, {
		resolve: (response) => {
			cleanup();
			resolve(parseResponse(response));
		},
		reject,
	});
	output({ type: "extension_ui_request", id, ...request });
});
```

三个关键行为：

- 请求带 UUID，宿主用同一个 id 回复 `extension_ui_response`
- 超时或 `AbortSignal` 触发时返回默认值（`undefined`、`false`），而不是永久挂起
- 宿主回复 `cancelled` 时，按各方法的默认值处理

不需要回复的方法（`notify`、`setStatus`、`setWidget`、`setTitle`、`setEditorText`）直接写一行请求，不登记 pending。

依赖 TUI 的能力则显式降级：`setFooter`、`setHeader`、`addAutocompleteProvider`、`setEditorComponent`、`setToolsExpanded` 在 RPC 下是空实现，`custom()` 返回 `undefined`。这不是遗漏，而是协议里没有对应概念；宿主想支持就只能在 UI 侧实现。

### 2.6.2 生命周期与退出

RPC 进程有三种退出路径：

1. stdin 结束（宿主关闭管道）：`process.stdin.on("end") → shutdown()`
2. 收到 `SIGTERM` / `SIGHUP`：清理后台进程后退出 143/129
3. 扩展请求 shutdown：`shutdownHandler` 置位，等 `agent_settled` 事件后退出

`shutdown` 保证只执行一次：

```ts
async function shutdown(exitCode = 0, signal?: NodeJS.Signals): Promise<never> {
	if (shuttingDown) process.exit(exitCode);
	shuttingDown = true;
	for (const cleanup of signalCleanupHandlers) cleanup();
	unsubscribe?.();
	unsubscribeBackpressure?.();
	await runtimeHost.dispose();
	detachInput();
	process.stdin.pause();
	if (signal !== "SIGTERM") await flushRawStdout();
	process.exit(exitCode);
}
```

`flushRawStdout` 只在非 `SIGTERM` 时等待，因为 `SIGTERM` 场景下宿主可能已经不再读取，等待可能卡住。

### 2.6.3 RpcClient

`modes/rpc/rpc-client.ts` 是协议的客户端实现，供上层应用直接使用，不必自己拼 JSON。

启动时 spawn 一个子进程：

```ts
const childProcess = spawn("node", [cliPath, ...args], {
	cwd: this.options.cwd,
	env: { ...process.env, ...this.options.env },
	stdio: ["pipe", "pipe", "pipe"],
});
```

`args` 固定以 `--mode rpc` 开头，再拼 provider、model 和额外参数。stdout 用同一个严格 JSONL 读取器，stderr 原样转发给当前进程并保留一份，便于报错时展示。

请求与响应通过 map 关联：

```ts
private pendingRequests = new Map<string, { resolve; reject }>();
```

`send` 给命令分配自增 id，写入 stdin，然后等待同 id 的响应；`handleLine` 收到事件时分发给 `onEvent` 监听器，收到响应时唤醒对应 Promise。进程退出或 stdin 出错时，所有 pending 请求统一 reject，避免调用方永久等待。

`stop()` 先 `SIGTERM`，1 秒内没退出就 `SIGKILL`，防止子进程卡死。

### 2.7 与整体系统的关系

运行模式依赖前序课程的全部成果，但方向是单向的：

```text
课程 16  CLI 解析、启动流程
课程 17  AgentSessionRuntime / AgentSession
课程 09  事件协议 AgentSessionEvent
课程 10  steering / followUp 队列
课程 12  内置工具与 bash
课程 13  会话文件、分支、树
课程 15  压缩
课程 18  模型运行时与模型选择
课程 20  扩展注册与 UI 钩子（运行时绑定）
        ↓
      运行模式（本课）
```

各模式的复用关系：

- text / json 共用 `runPrintMode`，差别只在输出编码
- text / json / rpc 共用 `rebindSession` 的模式：绑定扩展、订阅事件、重建会话
- 三者共用 `output-guard` 的协议通道

模式层没有自己的状态机，也没有复制 Agent 循环。它唯一的“状态”是当前 `session` 引用，因为新建会话、切换会话、fork 之后必须重新绑定：

```ts
runtimeHost.setRebindSession(async () => {
	await rebindSession();
});
```

这个回调由课程 17 的 `AgentSessionRuntime` 触发，模式层只负责在新会话上重新挂订阅和扩展。

### 2.8 小结

- 运行模式是传输适配层，不是第二套 agent。业务逻辑全部在 AgentSession 及其下层。
- 非交互模式先接管 stdout，把日志改道 stderr，协议输出统一走带队列和背压的 `writeRawStdout`。
- text 模式输出最后一条 assistant 消息的文本，失败时写 stderr 并返回非零退出码。
- JSON 模式输出会话头加完整事件流，通过去掉 `partial` 累积快照控制体积，同时保留 usage、工具 id 与工具名。
- RPC 模式是常驻的 JSONL 双向协议，命令与响应按 `id` 关联，事件与响应共用 stdout，扩展 UI 通过请求/响应桥接。
- 三种模式都通过 `setRebindSession` 在会话切换后重建订阅，保证长时间运行或多次运行都不会观察到旧会话。

## 3. 讨论与确认记录

| 日期 | 类型 | 内容 | 对 B 的影响 |
| --- | --- | --- | --- |
| 2026-11-30 | 进度 | 课程 18 验收通过，开始课程 19 A | 待讨论 B 范围 |
| 2026-11-30 | 范围 | 用户决定跳过 A 的学习，直接补全代码；B 需要同时处理前面课程留下的入口接线 | 立即生成 B |
| 2026-11-30 | 确认 | RPC 队列模式使用 `single`，不映射 `one-at-a-time` | rpc-types 直接使用内部值 |
| 2026-11-30 | 确认 | `prompt` 的预检回调照原项目实现 | 修改 `AgentSession.prompt` 签名 |
| 2026-11-30 | 确认 | 增加 `runCli`，本课不添加 `bin` | main 作为库入口 |

## 4. B：具体实现规划

> B 已确认。任务 T-19-1 至 T-19-7 已写入 `BUILD_PLAN.md`。
> 用户已决定跳过 A 的学习，直接进入 B。

### 4.1 原项目实现

#### `core/output-guard.ts`

职责是让非交互模式的 stdout 只承载协议数据。

```ts
export function takeOverStdout(): void {
	const rawStdoutWrite = process.stdout.write.bind(process.stdout);
	const rawStderrWrite = process.stderr.write.bind(process.stderr);
	const originalStdoutWrite = process.stdout.write;

	process.stdout.write = ((chunk, encodingOrCallback, callback) => {
		if (typeof encodingOrCallback === "function") {
			return rawStderrWrite(String(chunk), encodingOrCallback);
		}
		return rawStderrWrite(String(chunk), callback);
	}) as typeof process.stdout.write;

	stdoutTakeoverState = { rawStdoutWrite, rawStderrWrite, originalStdoutWrite };
}
```

协议写入走独立 API：

- `writeRawStdout(text)`：追加到 Promise 队列，保证整段写入不乱序
- `waitForRawStdoutBackpressure()`：等待队列排空，供事件订阅方限速
- `flushRawStdout()`：退出前排空
- `restoreStdout()`：print 模式结束后恢复

`writeRawStdoutChunk` 对 `ENOBUFS`、`EAGAIN`、`EWOULDBLOCK` 等待 10ms 后重试，其它错误让进程以 1 退出。

#### `modes/print-mode.ts`

`runPrintMode(runtimeHost, options)` 的完整职责：

1. 注册 `SIGTERM` / `SIGHUP`，清理工具子进程并释放 runtime
2. `runtimeHost.setRebindSession(...)`，会话切换后重新绑定
3. `rebindSession()`：`session.bindExtensions(...)`、订阅事件、建立背压订阅
4. JSON 模式先写 `sessionManager.getHeader()`
5. `await session.submitUserInput(initialMessage, { images })`
6. 依次 `await session.submitUserInput(message)`
7. text 模式取最后一条 assistant 消息：成功输出 `text` 块，`error` / `aborted` 写 stderr 并返回 1
8. `finally`：清理信号处理、`runtimeHost.dispose()`、`flushRawStdout()`

关键片段：

```ts
unsubscribe = session.subscribe((event) => {
	if (mode === "json") {
		writeRawStdout(`${JSON.stringify(toJsonEvent(event))}\n`);
	}
});
unsubscribeBackpressure =
	mode === "json"
		? session.agent.subscribe(async () => {
				await waitForRawStdoutBackpressure();
			})
		: undefined;
```

#### `modes/json-event.ts`

把 `AgentSessionEvent` 转成线上事件：

- `message_update` 去掉 `partial`，只保留 `usage` 与增量 `assistantMessageEvent`
- `toolcall_start` 从 `partial` 中取出工具调用，补 `id` 与 `toolName`
- 其它事件原样返回

```ts
if (event.type === "toolcall_start") {
	const toolCall = event.partial.content[event.contentIndex];
	if (toolCall?.type !== "toolCall") {
		throw new Error(`toolcall_start content at index ${event.contentIndex} is not a tool call`);
	}
	const { partial: _partial, ...deltaEvent } = event;
	return { ...deltaEvent, id: toolCall.id, toolName: toolCall.name };
}
```

#### `modes/rpc/jsonl.ts`

严格 JSONL 读写：

- `serializeJsonLine(value)`：`JSON.stringify(value) + "\n"`
- `attachJsonlLineReader(stream, onLine)`：只用 `\n` 分行，`StringDecoder` 处理多字节，CRLF 去 `\r`，结束时补最后一行

#### `modes/rpc/rpc-types.ts`

协议类型分五组：

- `RpcCommand`：stdin 命令，全部带可选 `id`
- `RpcResponse`：`type: "response"`、`command`、`success`、`data` 或 `error`
- `RpcSessionState`：模型、思考档位、流式状态、队列模式、会话信息、消息计数
- `RpcExtensionUIRequest` / `RpcExtensionUIResponse`：扩展 UI 桥接
- `RpcSlashCommand`：可经 prompt 调用的命令

#### `modes/rpc/rpc-mode.ts`

`runRpcMode(runtimeHost)` 是常驻循环：

```text
takeOverStdout
setRebindSession
rebindSession（bindExtensions、订阅事件）
注册信号
attachJsonlLineReader(process.stdin)
```

`handleCommand` 按 `command.type` 分发。`prompt` 不等整轮结束：

```ts
void session.submitUserInput(command.message, {
	images: command.images,
	streamingBehavior: command.streamingBehavior,
	source: "rpc",
	preflightResult: (didSucceed) => {
		if (didSucceed) output(success(id, "prompt"));
	},
}).catch((e) => {
	if (!preflightSucceeded) output(error(id, "prompt", e.message));
});
```

其它命令 `await` 后返回响应。`new_session`、`switch_session`、`fork`、`clone` 成功后重新 `rebindSession`。

退出路径：

- stdin `end` → `shutdown()`
- `SIGTERM` / `SIGHUP` → 清理后退出 143/129
- 扩展请求 shutdown → 等 `agent_settled` 后退出

#### `modes/rpc/rpc-client.ts`

- `spawn("node", [cliPath, "--mode", "rpc", ...])`
- stdout 用同一个 JSONL reader
- 命令分配自增 id，`pendingRequests` 按 id 等待响应
- 事件分发给 `onEvent`
- 进程退出或 stdin 出错时 reject 全部 pending
- `stop()` 先 `SIGTERM`，1 秒后 `SIGKILL`

#### `main.ts` 分发

```ts
function resolveAppMode(parsed, stdinIsTTY, stdoutIsTTY): AppMode {
	if (parsed.mode === "rpc") return "rpc";
	if (parsed.mode === "json") return "json";
	if (parsed.print || !stdinIsTTY || !stdoutIsTTY) return "print";
	return "interactive";
}
```

非交互且不是纯元数据命令时 `takeOverStdout()`；RPC 拒绝 `@file`；print 结束后 `restoreStdout()`。

### 4.2 新项目实现

#### 现状与缺口

| 能力 | 当前状态 | 本课处理 |
| --- | --- | --- |
| `AgentSessionRuntime` | 已有新建、切换、fork、dispose、rebind | 直接复用 |
| `AgentSessionEvent` | 已有完整事件类型 | 直接复用 |
| 扩展 UI | 只有 `AgentExtensionHost` 接缝 | 后置到课程 20 |
| `executeBash` | 未实现 | RPC 的 `bash` 后置 |
| `cycleModel` / `cycleThinkingLevel` | 未实现 | 后置到课程 23 |
| HTML 导出 | 只有 `exportToJsonl` | `export_html` 后置 |
| CLI 入口 | 只有 `resolveStartup`，没有运行编排 | 本课补 `main.ts` |
| CLI 模型参数 | `--provider/--model/--thinking/--models/--api-key` 未接线 | 本课在 `main.ts` 接线 |
| 会话参数 | `--session/--no-session` 未接线 | 本课接线；`--continue/--resume` 后置 |

#### 文件清单

```text
packages/harness/src/
├── output-guard.ts
├── main.ts
└── modes/
    ├── index.ts
    ├── json-event.ts
    ├── print-mode.ts
    └── rpc/
        ├── jsonl.ts
        ├── rpc-client.ts
        ├── rpc-mode.ts
        └── rpc-types.ts
```

#### `output-guard.ts`

按原项目实现，但类型用 `NodeJS.ProcessEnv`、`NodeJS.Signals` 时保持现有项目风格。导出：

```ts
export function takeOverStdout(): void;
export function restoreStdout(): void;
export function isStdoutTakenOver(): boolean;
export function writeRawStdout(text: string): void;
export async function waitForRawStdoutBackpressure(): Promise<void>;
export async function flushRawStdout(): Promise<void>;
```

不增加任何测试注入参数。测试用 `vi.spyOn(process.stdout, "write")` 在接管前替换写函数。

#### `modes/json-event.ts`

类型基于 aer 的 `AgentSessionEvent`：

```ts
export type JsonAgentSessionEvent =
	| Exclude<AgentSessionEvent, { type: "message_update" }>
	| {
			type: "message_update";
			usage: Usage;
			assistantMessageEvent: JsonAssistantMessageEvent;
	  };

export function toJsonEvent(event: AgentSessionEvent): JsonAgentSessionEvent;
```

`Usage` 从 `@rook1echan/aer-llm` 导入。`toolcall_start` 的错误信息与原项目一致。

#### `modes/print-mode.ts`

```ts
export interface PrintModeOptions {
	mode: "text" | "json";
	messages?: string[];
	initialMessage?: string;
	initialImages?: ImageContent[];
}

export async function runPrintMode(
	runtimeHost: AgentSessionRuntime,
	options: PrintModeOptions,
): Promise<number>;
```

与原项目的差异：

- `session.submitUserInput(...)` → `session.prompt(text, { images })`
- `session.bindExtensions({ mode, ... })` → `session.bindExtensions()`
- 去掉扩展命令上下文（`commandContextActions`、`onError`）
- 退出码、信号、JSON 头、背压逻辑保持一致

#### `AgentSession.prompt` 的预检回调

为 RPC 的响应语义，按原项目增加：

```ts
export interface PromptOptions {
	images?: ImageContent[];
	/** 在消息真正交给 agent 前通知调用方是否被接受。 */
	preflightResult?: (success: boolean) => void;
}

async prompt(text: string, options: PromptOptions = {}): Promise<void>;
```

实现顺序：

```ts
try {
	// 现有前置检查
	preflightResult?.(true);
	await this.agent.prompt(...);
} catch (error) {
	preflightResult?.(false);
	throw error;
}
```

当前 `prompt` 里没有扩展命令、模板展开、压缩阻塞检查，因此回调点只有“交给 agent 前”和 `catch`。这是对课程 17 接口的修改，影响：

- `session.test.ts` 等现有调用只传文本，不受影响
- `print-mode` 传 `{ images }`
- `rpc-mode` 传 `{ preflightResult }`

#### `modes/rpc/rpc-types.ts`

命令集合限定为现有能力：

```ts
export type RpcCommand =
	| { id?: string; type: "prompt"; message: string; images?: ImageContent[] }
	| { id?: string; type: "steer"; message: string; images?: ImageContent[] }
	| { id?: string; type: "follow_up"; message: string; images?: ImageContent[] }
	| { id?: string; type: "abort" }
	| { id?: string; type: "clear_queue" }
	| { id?: string; type: "new_session"; parentSession?: string }
	| { id?: string; type: "get_state" }
	| { id?: string; type: "set_model"; provider: string; modelId: string }
	| { id?: string; type: "get_available_models" }
	| { id?: string; type: "set_thinking_level"; level: ModelThinkingLevel }
	| { id?: string; type: "get_available_thinking_levels" }
	| { id?: string; type: "set_steering_mode"; mode: "all" | "single" }
	| { id?: string; type: "set_follow_up_mode"; mode: "all" | "single" }
	| { id?: string; type: "compact"; customInstructions?: string }
	| { id?: string; type: "set_auto_compaction"; enabled: boolean }
	| { id?: string; type: "set_auto_retry"; enabled: boolean }
	| { id?: string; type: "abort_retry" }
	| { id?: string; type: "get_session_stats" }
	| { id?: string; type: "switch_session"; sessionPath: string }
	| { id?: string; type: "fork"; entryId: string }
	| { id?: string; type: "clone" }
	| { id?: string; type: "get_fork_messages" }
	| { id?: string; type: "get_entries"; since?: string }
	| { id?: string; type: "get_tree" }
	| { id?: string; type: "get_last_assistant_text" }
	| { id?: string; type: "set_session_name"; name: string }
	| { id?: string; type: "get_messages" }
	| { id?: string; type: "get_commands" };
```

`RpcSessionState`：

```ts
export interface RpcSessionState {
	model?: Model;
	thinkingLevel: ModelThinkingLevel;
	isStreaming: boolean;
	isCompacting: boolean;
	steeringMode: "all" | "single";
	followUpMode: "all" | "single";
	sessionFile?: string;
	sessionId: string;
	sessionName?: string;
	autoCompactionEnabled: boolean;
	messageCount: number;
	pendingMessageCount: number;
}
```

`get_commands` 只返回 prompt templates 与 skills：

```ts
for (const template of session.resourceLoader.getPrompts().prompts) {
	commands.push({ name: template.name, description: template.description, source: "prompt", sourceInfo: template.sourceInfo });
}
for (const skill of session.resourceLoader.getSkills().skills) {
	commands.push({ name: `skill:${skill.name}`, description: skill.description, source: "skill", sourceInfo: skill.sourceInfo });
}
```

扩展命令在课程 20 追加。

`RpcResponse` 只保留上述命令的成功响应，外加通用错误响应。

#### `modes/rpc/rpc-mode.ts`

导出：

```ts
export async function runRpcMode(runtimeHost: AgentSessionRuntime): Promise<never>;
```

内部结构：

```ts
function createHandler(
	runtimeHost: AgentSessionRuntime,
	write: (value: RpcResponse | JsonAgentSessionEvent) => void,
): { handleLine(line: string): Promise<void> };
```

`write` 由 `runRpcMode` 绑定到 `writeRawStdout`。这是内部函数，不暴露为公共选项。

行为：

- `prompt`：调用 `session.prompt(message, { images, preflightResult })`；成功回调写 `success`，失败写 `error`
- `set_model`：`session.modelRuntime.getModel(provider, modelId)`，再 `session.setModel(model)`
- `get_available_models`：`session.modelRuntime.getAvailableSnapshot()`
- 会话切换、fork、clone 后重新 `rebindSession`
- `get_state` 映射到 `RpcSessionState`
- 解析失败返回 `command: "parse"` 错误
- stdin `end` 与信号触发 `shutdown`，返回 `Promise<never>`

不实现：

- 扩展 UI 请求/响应（课程 20）
- `bash` / `abort_bash`
- `cycle_model` / `cycle_thinking_level`
- `export_html`
- 扩展命令的 `get_commands` 部分

#### `modes/rpc/rpc-client.ts`

按原项目实现，适配点：

- 默认 CLI 路径改为 `dist/main.js`（本课不生成 `bin`）
- `RpcCommandBody` 只覆盖本课命令集
- 事件类型用 `JsonAgentSessionEvent`
- 其余进程管理、pending map、`stop()` 逻辑保持一致

#### `modes/index.ts`

```ts
export type { JsonAgentSessionEvent } from "./json-event.ts";
export { type PrintModeOptions, runPrintMode } from "./print-mode.ts";
export { RpcClient, type RpcClientOptions, type RpcEventListener } from "./rpc/rpc-client.ts";
export { runRpcMode } from "./rpc/rpc-mode.ts";
export type { RpcCommand, RpcResponse, RpcSessionState } from "./rpc/rpc-types.ts";
```

#### `main.ts`

```ts
export type AppMode = "interactive" | "print" | "json" | "rpc";

export function resolveAppMode(args: Args, stdinIsTTY: boolean, stdoutIsTTY: boolean): AppMode;

export async function runCli(argv?: string[]): Promise<number>;
```

`runCli` 顺序：

1. `resolveStartup({ args: argv, projectDir, agentDir })`
2. 诊断写 stderr；`args.help/version` 暂不处理（后续课程）
3. `ModelRuntime.create({ agentDir, modelsJsonPath, allowModelNetwork: false })`
4. `resolveCliModel({ cliProvider, cliModel, cliThinking, modelRuntime })`；错误时打印并返回 1
5. `resolveModelScope(args.models ?? [], modelRuntime)` 得到 `scopedModels`
6. `args.apiKey` 时先确定 provider，再 `modelRuntime.setRuntimeApiKey(provider, key)`
7. `SessionManager`：
   - `args.noSession` → `SessionManager.inMemory(projectDir)`
   - `args.session` → `SessionManager.open(projectDir, resolvePath(args.session))`
   - 其它 → `new SessionManager(projectDir)`
8. `createAgentSessionRuntime((options) => createAgentSession({ ...options, settingsManager, modelRuntime, model, thinkingLevel, scopedModels, tools: args.tools, excludeTools: args.excludeTools, noTools: ... }), { projectDir, agentDir, sessionManager })`
9. `appMode = resolveAppMode(...)`
10. `interactive` 分支暂返回错误：`Interactive mode is not implemented yet`
11. 非交互：`takeOverStdout()`；`rpc` → `runRpcMode`；否则 `runPrintMode`；结束时 `restoreStdout()`
12. 返回退出码

`resolveAppMode` 与原项目一致，`--mode text` 不强制非交互。

后置：`--continue`、`--resume`、`--fork`、`--session-id`、`--list-models`、`--help`、`--version`、`--export`。

#### 导出

`packages/harness/src/index.ts` 增加：

```ts
export * from "./modes/index.ts";
export * from "./output-guard.ts";
export * from "./main.ts";
```

### 4.3 测试与验收

| 文件 | 覆盖点 |
| --- | --- |
| `test/output-guard.test.ts` | 接管后普通写转 stderr；raw 写顺序；flush 排空；restore 恢复 |
| `test/modes/jsonl.test.ts` | LF 分行、CRLF、U+2028/U+2029 保留、多字节 chunk 边界、结尾无换行 |
| `test/modes/json-event.test.ts` | `message_update` 去 `partial`、`toolcall_start` 补 id/toolName、非 assistant 抛错 |
| `test/modes/print-mode.test.ts` | text 输出最后一条 assistant 文本；error/aborted 退出码 1；json 先写头再写事件；多条 prompt 顺序执行 |
| `test/modes/rpc.test.ts` | `get_state`、`set_model`、`get_available_models`、prompt 预检成功/失败、parse 错误、未知命令、会话切换后 rebind |
| `test/main.test.ts` | `resolveAppMode` 四种分支；`runCli` 在无模型配置时返回 1 |
| `test/agent-session/session.test.ts` | 增加 `preflightResult` 成功/失败回调测试 |

测试基础：

- print / rpc 用真实 `AgentSession` + faux provider 的 fake runtime（课程 17 的测试辅助）
- stdout 捕获：接管前 `vi.spyOn(process.stdout, "write")`
- RPC 不启动子进程；直接测试内部 handler
- 不访问网络，不使用真实 API key

验收标准：

- `npm run check` 退出码 0
- `@rook1echan/aer-harness` 全部测试通过
- `pi-print` 等价路径：真实 AgentSession 下 text 与 json 均能产出，退出码符合约定
- RPC handler 覆盖本课命令集，未知命令与解析错误不会崩溃
- `runCli` 在 `--mode json`、`--mode rpc`、`--print`、非 TTY 四种入口下选择正确模式

### 4.4 实现顺序

```text
T-19-1  output-guard + 测试
T-19-2  jsonl + json-event + 测试
T-19-3  AgentSession.prompt 预检回调 + print-mode + 测试
T-19-4  rpc-types + rpc-mode（handler + runRpcMode）+ 测试
T-19-5  rpc-client + 测试
T-19-6  main.ts 接线（模型、api key、scoped models、SessionManager、模式分发）+ 测试
T-19-7  index 导出、changelog、文档与验收
```

T-19-6 依赖课程 18 的 `resolveCliModel`、`resolveModelScope`、`setRuntimeApiKey`，这些接口已经存在。

### 4.5 复现选项与待确认决策

| 事项 | 原项目做法 | 本项目方案 | 状态 |
| --- | --- | --- | --- |
| 队列模式协议值 | `all` / `one-at-a-time` | 直接用内部值 `all` / `single` | 已确认 |
| `prompt` 预检 | `submitUserInput` 的 `preflightResult` 回调 | 给 `prompt` 增加可选 `preflightResult` | 已确认 |
| CLI 入口 | `main.ts` + 构建后的 `cli.js` | 增加 `runCli`，本课不加 `bin` | 已确认 |
| 扩展 UI 桥接 | `extension_ui_request/response` | 课程 20 实现，本课 RPC 不含 UI 消息 | 已确认 |
| `bash` / `abort_bash` | AgentSession 有 `executeBash` | 后置到课程 23 | 已确认 |
| `cycle_model` / `cycle_thinking_level` | AgentSession 提供循环方法 | 后置到课程 23 | 已确认 |
| `export_html` | 有 HTML 导出 | 后置，当前只有 JSONL 导出 | 已确认 |
| `get_commands` | 扩展 + 模板 + 技能 | 本课只返回模板与技能，扩展课程 20 追加 | 已确认 |
| 交互模式 | TUI | 本课 `runCli` 遇到 interactive 返回错误，课程 23 接入 | 已确认 |
| `RpcClient` 默认 CLI 路径 | `dist/cli.js` | `dist/main.js`，等课程 24 打包 | 已确认 |
| 会话续接 | `--continue` / `--resume` / `--fork` | 本课只接 `--session` 与 `--no-session` | 已确认 |

