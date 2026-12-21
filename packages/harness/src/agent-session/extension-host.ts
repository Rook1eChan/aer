/**
 * 把 ExtensionRunner 适配成 AgentSession 的扩展宿主。
 *
 * 会话只依赖 `AgentExtensionHost` 接口；本文件负责事件映射、工具包装与上下文创建。
 */

import type { AgentMessage } from "@rook1echan/aer-agent";
import type { ImageContent, Model, ModelThinkingLevel, Usage } from "@rook1echan/aer-llm";
import { ExtensionRunner } from "../extensions/runner.ts";
import type {
	ExtensionModelRegistry,
	LoadExtensionsResult,
	Provider,
	ProviderConfig,
	SlashCommandInfo,
	ToolInfo,
} from "../extensions/types.ts";
import { wrapRegisteredTools } from "../extensions/wrapper.ts";
import type { BuildSystemPromptOptions } from "../prompt/system-prompt.ts";
import type { SessionManager } from "../session/manager.ts";
import type { ToolDefinition } from "../tools/definition.ts";
import type { AgentSessionEvent, AgentSessionHostEvent } from "./events.ts";
import type { AgentExtensionHost, AgentModelRuntime, ExtensionToolCallResult } from "./types.ts";

export interface CreateExtensionHostOptions {
	extensions: LoadExtensionsResult;
	cwd: string;
	sessionManager: SessionManager;
	modelRuntime: AgentModelRuntime;
}

/** 扩展宿主：实现 AgentSession 的接缝，并暴露 runner 供 RPC 读取命令。 */
export interface ExtensionHost extends AgentExtensionHost {
	readonly runner: ExtensionRunner;
	getCommands(): SlashCommandInfo[];
}

function providerRegistry(modelRuntime: AgentModelRuntime): ExtensionModelRegistry {
	const registry = modelRuntime as AgentModelRuntime & Partial<ExtensionModelRegistry>;
	return {
		registerProvider: (name: string, config: ProviderConfig) => {
			registry.registerProvider?.(name, config as never);
		},
		registerNativeProvider: (provider: Provider) => {
			registry.registerNativeProvider?.(provider);
		},
		unregisterProvider: (name: string) => {
			registry.unregisterProvider?.(name);
		},
	};
}

/** 扩展事件里的消息替换必须原地修改，保证 agent state、监听器与落盘看到同一份对象。 */
function replaceMessageInPlace(target: AgentMessage, replacement: AgentMessage): void {
	if (target === replacement) return;
	const targetRecord = target as unknown as Record<string, unknown>;
	for (const key of Object.keys(targetRecord)) delete targetRecord[key];
	Object.assign(targetRecord, replacement);
}

/** 创建扩展宿主；必须在 `ResourceLoader.reload()` 之后调用。 */
export function createExtensionHost(options: CreateExtensionHostOptions): ExtensionHost {
	const { extensions, cwd, sessionManager, modelRuntime } = options;
	let session: AgentExtensionHostSession | undefined;
	let previousThinkingLevel: ModelThinkingLevel = "off";
	let _previousModel: Model | undefined;

	const runner = new ExtensionRunner(
		extensions.extensions,
		extensions.runtime,
		cwd,
		sessionManager,
		providerRegistry(modelRuntime),
	);

	const host: ExtensionHost = {
		runner,

		async executeCommand(name, args) {
			const command = runner.getCommand(name);
			if (!command) return false;
			await command.handler(args, runner.createCommandContext());
			return true;
		},

		getCommands() {
			return runner.getRegisteredCommands().map((command) => ({
				name: command.invocationName,
				description: command.description,
				source: "extension" as const,
				sourceInfo: command.sourceInfo,
			}));
		},

		getTools(): ToolDefinition<unknown, unknown>[] {
			return wrapRegisteredTools(runner.getAllRegisteredTools(), runner);
		},

		async bind(target) {
			session = target as AgentExtensionHostSession;
			runner.bindCore(
				{
					sendMessage: (message, messageOptions) => {
						session?.deliverCustomMessage(message, messageOptions);
					},
					sendUserMessage: (content, messageOptions) => {
						void session?.deliverUserMessage(content, messageOptions);
					},
					appendEntry: (customType, data) => {
						session?.appendCustomEntry(customType, data);
					},
					setSessionName: (name) => {
						session?.setSessionName(name);
					},
					getSessionName: () => session?.sessionName,
					getActiveTools: () => session?.getActiveToolNames() ?? [],
					getAllTools: () => (session?.getAllTools() ?? []) as ToolInfo[],
					setActiveTools: (toolNames) => {
						session?.setActiveToolsByName(toolNames);
					},
					refreshTools: () => {
						session?.refreshExtensionTools();
					},
					getCommands: () => session?.getCommands() ?? [],
					setModel: async (model) => {
						if (!session) return false;
						await session.setModel(model);
						return true;
					},
					getThinkingLevel: () => session?.thinkingLevel ?? "off",
					setThinkingLevel: (level) => {
						session?.setThinkingLevel(level);
					},
				},
				{
					getModel: () => session?.model,
					getScopedModels: () => session?.scopedModels ?? [],
					isIdle: () => session?.isIdle ?? true,
					isProjectTrusted: () => session?.isProjectTrusted() ?? true,
					getSignal: () => session?.getSignal(),
					abort: () => {
						void session?.abort();
					},
					hasPendingMessages: () => (session?.pendingMessageCount ?? 0) > 0,
					shutdown: () => {
						session?.shutdown();
					},
					getContextUsage: () => session?.getContextUsage(),
					compact: (compactOptions) => {
						void session?.compact(compactOptions?.customInstructions).then(
							(result) => compactOptions?.onComplete?.(result as never),
							(error: unknown) =>
								compactOptions?.onError?.(error instanceof Error ? error : new Error(String(error))),
						);
					},
					getSystemPrompt: () => session?.systemPrompt ?? "",
				},
				{
					registerProvider: (name, config) => {
						providerRegistry(modelRuntime).registerProvider(name, config);
					},
					registerNativeProvider: (provider: Provider) => {
						providerRegistry(modelRuntime).registerNativeProvider(provider);
					},
					unregisterProvider: (name) => {
						providerRegistry(modelRuntime).unregisterProvider(name);
					},
				},
			);

			runner.setUIContext(undefined, "print");
			await runner.emit({ type: "session_start", reason: "startup" });
			await extendResources("startup");
		},

		async emit(event) {
			await mapAgentSessionEvent(event);
		},

		hasHandlers(eventType) {
			return runner.hasHandlers(eventType);
		},

		async emitExtensionEvent<T = unknown>(event: AgentSessionHostEvent): Promise<T | undefined> {
			return (await runner.emit(event as never)) as T | undefined;
		},

		invalidate(reason) {
			runner.invalidate(reason);
		},

		getSystemPromptOptions(): BuildSystemPromptOptions {
			return session?.getSystemPromptOptions() ?? { projectDir: cwd };
		},

		async emitBeforeAgentStart(prompt, images, systemPrompt) {
			const result = await runner.emitBeforeAgentStart(
				prompt,
				images,
				systemPrompt,
				session?.getSystemPromptOptions() ?? { projectDir: cwd },
			);
			if (!result) return undefined;
			return {
				messages: result.messages?.map((message) => ({
					customType: message.customType,
					content: message.content,
					display: message.display,
					details: message.details,
				})),
				systemPrompt: result.systemPrompt,
			};
		},

		async emitInput(text, images, source, streamingBehavior) {
			return runner.emitInput(text, images, source, streamingBehavior);
		},

		async emitContext(messages) {
			return runner.emitContext(messages);
		},

		async beforeToolCall(event) {
			if (!runner.hasHandlers("tool_call")) return undefined;
			const result = await runner.emitToolCall({
				type: "tool_call",
				toolName: event.toolName,
				toolCallId: event.toolCallId,
				input: event.args as Record<string, unknown>,
			});
			if (!result) return undefined;
			return {
				block: result.block,
				reason: result.reason,
				terminate: result.terminate,
			} satisfies ExtensionToolCallResult;
		},

		async afterToolCall(event) {
			if (!runner.hasHandlers("tool_result")) return undefined;
			return runner.emitToolResult({
				type: "tool_result",
				toolName: event.toolName,
				toolCallId: event.toolCallId,
				input: event.args as Record<string, unknown>,
				content: event.content,
				details: event.details,
				isError: event.isError,
				usage: event.usage,
			});
		},

		async emitModelSelect(model, previous) {
			await runner.emit({
				type: "model_select",
				model,
				previousModel: previous,
				source: "set",
			});
		},

		async emitThinkingLevelSelect(level) {
			const previous = previousThinkingLevel;
			previousThinkingLevel = level;
			await runner.emit({ type: "thinking_level_select", level, previousLevel: previous });
		},

		async beforeProviderRequest(payload) {
			return runner.emitBeforeProviderRequest(payload);
		},

		async beforeProviderHeaders(headers) {
			return runner.emitBeforeProviderHeaders(headers);
		},

		async afterProviderResponse(status, headers) {
			await runner.emit({ type: "after_provider_response", status, headers });
		},
	};

	async function mapAgentSessionEvent(event: AgentSessionEvent): Promise<void> {
		switch (event.type) {
			case "agent_start":
			case "agent_end":
			case "agent_settled":
			case "turn_start":
			case "turn_end":
			case "message_start":
			case "message_update":
			case "tool_execution_start":
			case "tool_execution_update":
			case "tool_execution_end":
			case "session_tree":
			case "session_info_changed":
				await runner.emit(event as never);
				return;
			case "message_end": {
				const replacement = await runner.emitMessageEnd({ type: "message_end", message: event.message });
				if (replacement && replacement.role === event.message.role)
					replaceMessageInPlace(event.message, replacement);
				return;
			}
			case "thinking_level_changed":
				await host.emitThinkingLevelSelect?.(event.level);
				return;
			case "compaction_end":
				await runner.emit({
					type: "session_compact",
					compactionEntry: undefined,
					fromExtension: false,
					reason: event.reason,
					willRetry: event.willRetry,
				} as never);
				return;
			default:
				return;
		}
	}

	async function extendResources(reason: "startup" | "reload"): Promise<void> {
		if (!runner.hasHandlers("resources_discover") || !session) return;
		const { skillPaths, promptPaths } = await runner.emitResourcesDiscover(cwd, reason);
		if (skillPaths.length === 0 && promptPaths.length === 0) return;
		session.extendResources({
			skillPaths: skillPaths.map((entry) => ({
				path: entry.path,
				metadata: {
					source: `extension:${entry.extensionPath.replace(/[<>]/g, "")}`,
					scope: "temporary",
					origin: "top-level",
					baseDir: entry.extensionPath.startsWith("<") ? undefined : entry.extensionPath.replace(/[^/\\]+$/, ""),
				},
			})),
			promptPaths: promptPaths.map((entry) => ({
				path: entry.path,
				metadata: {
					source: `extension:${entry.extensionPath.replace(/[<>]/g, "")}`,
					scope: "temporary",
					origin: "top-level",
					baseDir: entry.extensionPath.startsWith("<") ? undefined : entry.extensionPath.replace(/[^/\\]+$/, ""),
				},
			})),
		});
	}

	return host;
}

/** 宿主绑定时需要的会话能力；避免与 AgentSession 直接循环依赖。 */
interface AgentExtensionHostSession {
	readonly sessionName: string | undefined;
	readonly thinkingLevel: ModelThinkingLevel;
	readonly model: Model | undefined;
	readonly scopedModels: ReadonlyArray<{ model: Model; thinkingLevel?: ModelThinkingLevel }>;
	readonly isIdle: boolean;
	readonly pendingMessageCount: number;
	readonly systemPrompt: string;
	getActiveToolNames(): string[];
	getAllTools(): ToolInfo[];
	setActiveToolsByName(names: string[]): void;
	refreshExtensionTools(): void;
	getCommands(): SlashCommandInfo[];
	setModel(model: Model): Promise<void>;
	setThinkingLevel(level: ModelThinkingLevel): void;
	isProjectTrusted(): boolean;
	getSignal(): AbortSignal | undefined;
	abort(): Promise<void>;
	compact(customInstructions?: string): Promise<unknown>;
	getContextUsage(): { tokens: number | null; contextWindow: number; percent: number | null } | undefined;
	getSystemPromptOptions(): BuildSystemPromptOptions;
	extendResources(paths: {
		skillPaths?: Array<{ path: string; metadata: Record<string, unknown> }>;
		promptPaths?: Array<{ path: string; metadata: Record<string, unknown> }>;
	}): void;
	deliverCustomMessage(message: unknown, options: unknown): void;
	deliverUserMessage(content: unknown, options: unknown): Promise<void>;
	appendCustomEntry(customType: string, data?: unknown): void;
	setSessionName(name: string): void;
	shutdown(): void;
}

// 类型占位：Usage 与 ImageContent 由宿主接口引用，保留导入以便后续 UI 扩展。
export type { ImageContent, Usage };
