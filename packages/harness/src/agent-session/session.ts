import type {
	AfterToolCallResult,
	Agent,
	AgentContext,
	AgentEvent,
	AgentMessage,
	AgentTool,
	BeforeToolCallResult,
	PrepareNextTurnContext,
} from "@rook1echan/aer-agent";
import {
	type AssistantMessage,
	clampThinkingLevel,
	getSupportedThinkingLevels,
	type ImageContent,
	isContextOverflow,
	isRecoverableLength,
	isRetryableAssistantError,
	type Model,
	type ModelThinkingLevel,
	type RetryCallbacks,
	type Usage,
} from "@rook1echan/aer-llm";
import type { SlashCommandInfo } from "../commands/slash-commands.ts";
import { collectEntriesForBranchSummary, generateBranchSummary } from "../compaction/branch-summarization.ts";
import { compact, prepareCompaction } from "../compaction/compaction.ts";
import { calculateContextTokens, estimateContextTokens, estimateTokens } from "../compaction/estimate.ts";
import { shouldCompact } from "../compaction/index.ts";
import type { CompactionPreparation, CompactionResult } from "../compaction/types.ts";
import { contentText } from "../compaction/utils.ts";
import { ModelRuntime } from "../model-runtime/runtime.ts";
import { type BuildSystemPromptOptions, buildSystemPrompt } from "../prompt/system-prompt.ts";
import type { ResourceExtensionPaths } from "../resources/loader.ts";
import { exportSessionToJsonl } from "../session/export.ts";
import { getLatestCompactionEntry } from "../session/manager.ts";
import type { BranchSummaryEntry } from "../session/types.ts";
import { toResourceSettings } from "../settings/resource-settings.ts";
import { type ToolDefinition, wrapToolDefinition } from "../tools/definition.ts";
import { createToolDefinitions, type ToolName } from "../tools/index.ts";
import { addUsageToTotals, createUsageTotals } from "../usage-totals.ts";
import type { AgentSessionEvent, AgentSessionEventListener, AgentSessionHostEvent } from "./events.ts";
import { generateSessionTitle } from "./title.ts";
import type { AgentSessionConfig } from "./types.ts";

const DEFAULT_TOOL_NAMES: ToolName[] = ["read", "bash", "edit", "write"];

/** 一次输入附带的选项。 */
export interface PromptOptions {
	images?: ImageContent[];
	/** 输入来源；扩展 input 事件据此判断上下文。 */
	source?: "interactive" | "rpc" | "extension";
	/** 运行中提交时的排队方式；空闲时忽略。 */
	streamingBehavior?: "steer" | "followUp";
	/** RPC 模式内部回调：在消息交给 agent 前通知是否被接受。 */
	preflightResult?: (success: boolean) => void;
}

export interface SessionStats {
	sessionFile: string | undefined;
	sessionId: string;
	userMessages: number;
	assistantMessages: number;
	toolCalls: number;
	toolResults: number;
	totalMessages: number;
	tokens: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		total: number;
	};
	cost: number;
	contextUsage?: ContextUsage;
}

export interface NavigateTreeOptions {
	summarize?: boolean;
	customInstructions?: string;
	replaceInstructions?: boolean;
}

export interface NavigateTreeResult {
	editorText?: string;
	cancelled: boolean;
	aborted?: boolean;
	summaryEntry?: BranchSummaryEntry;
}

export interface ContextUsage {
	tokens: number | null;
	contextWindow: number;
	percent: number | null;
}

export interface ModelMutationOptions {
	/** 同时写入 agent 级 settings，作为下次启动的默认值。 */
	persist?: boolean;
}

function estimateMessagesTokens(messages: AgentMessage[]): number {
	let tokens = 0;
	for (const message of messages) tokens += estimateTokens(message);
	return tokens;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			const error = new Error("Retry cancelled");
			error.name = "AbortError";
			reject(error);
			return;
		}
		const timeout = setTimeout(
			() => {
				signal.removeEventListener("abort", onAbort);
				resolve();
			},
			Math.max(0, ms),
		);
		const onAbort = (): void => {
			clearTimeout(timeout);
			const error = new Error("Retry cancelled");
			error.name = "AbortError";
			reject(error);
		};
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

/** AgentSession：Agent 生命周期与会话管理的核心抽象，由所有运行模式共享。 */
export class AgentSession {
	readonly agent: Agent;
	readonly sessionManager: AgentSessionConfig["sessionManager"];
	readonly settingsManager: AgentSessionConfig["settingsManager"];

	private readonly _projectDir: string;
	private readonly _resourceLoader: AgentSessionConfig["resourceLoader"];
	private readonly _modelRuntime: AgentSessionConfig["modelRuntime"];
	private readonly _customTools: ToolDefinition<unknown, unknown>[];
	private readonly _extensionHost?: AgentSessionConfig["extensionHost"];
	private readonly _initialActiveToolNames?: string[];
	private readonly _allowedToolNames?: Set<string>;
	private readonly _excludedToolNames?: Set<string>;
	private readonly _scopedModels: Array<{ model: Model; thinkingLevel?: ModelThinkingLevel }>;
	private readonly _baseToolsOverride?: Record<string, AgentTool>;

	private toolDefinitions = new Map<string, ToolDefinition<unknown, unknown>>();
	private activeToolNames = new Set<string>();
	private listeners = new Set<AgentSessionEventListener>();
	private readonly unsubscribeAgent: () => void;

	private isAgentRunActive = false;
	private lastAssistantMessage?: AssistantMessage;
	private retryAttempt = 0;
	private overflowRecoveryAttempted = false;

	private compactionAbortController?: AbortController;
	private autoCompactionAbortController?: AbortController;
	private branchSummaryAbortController?: AbortController;
	private retryAbortController?: AbortController;
	private titleGeneration?: AbortController;
	private sessionNameRevision = 0;

	private pendingSteering: string[] = [];
	private pendingFollowUp: string[] = [];
	private pendingInjectedMessages: AgentMessage[] = [];
	private baseSystemPrompt = "";
	private systemPromptOptions: BuildSystemPromptOptions = { projectDir: "" };
	private idleWaitPromise?: Promise<void>;
	private resolveIdleWait?: () => void;

	constructor(config: AgentSessionConfig) {
		this.agent = config.agent;
		this.sessionManager = config.sessionManager;
		this.settingsManager = config.settingsManager;
		this._projectDir = config.projectDir;
		this.systemPromptOptions = { projectDir: this._projectDir };
		this._resourceLoader = config.resourceLoader;
		this._modelRuntime = config.modelRuntime;
		this._customTools = config.customTools ?? [];
		this._extensionHost = config.extensionHost;
		this._initialActiveToolNames = config.initialActiveToolNames;
		this._allowedToolNames = config.allowedToolNames ? new Set(config.allowedToolNames) : undefined;
		this._excludedToolNames = config.excludedToolNames ? new Set(config.excludedToolNames) : undefined;
		this._scopedModels = config.scopedModels ?? [];
		this._baseToolsOverride = config.baseToolsOverride;

		this.unsubscribeAgent = this.agent.subscribe((event, signal) => this.handleAgentEvent(event, signal));
		this.installExtensionToolHooks();
		this.syncQueueModesFromSettings();
		this.installNextTurnRefresh();
		this.buildTools();
		this.refreshSystemPrompt();
	}

	/** 安装扩展工具钩子；保留调用方已有钩子，扩展拦不住时继续走原逻辑。 */
	private installExtensionToolHooks(): void {
		const host = this._extensionHost;
		if (!host?.beforeToolCall && !host?.afterToolCall) return;

		const previousBefore = this.agent.beforeToolCall;
		this.agent.beforeToolCall = async (context): Promise<BeforeToolCallResult | undefined> => {
			const previousResult = await previousBefore?.(context);
			if (previousResult?.block) return previousResult;
			const result = await host.beforeToolCall?.({
				toolCallId: context.toolCall.id,
				toolName: context.toolCall.name,
				args: context.args,
			});
			return result ?? previousResult;
		};

		const previousAfter = this.agent.afterToolCall;
		this.agent.afterToolCall = async (context): Promise<AfterToolCallResult | undefined> => {
			const previousResult = await previousAfter?.(context);
			const baseContent = previousResult?.content ?? context.result.content;
			const baseDetails = previousResult?.details ?? context.result.details;
			const baseIsError = previousResult?.isError ?? context.isError;
			const baseUsage = previousResult?.usage ?? context.result.usage;
			const result = await host.afterToolCall?.({
				toolCallId: context.toolCall.id,
				toolName: context.toolCall.name,
				args: context.args,
				content: baseContent,
				details: baseDetails,
				isError: baseIsError,
				usage: baseUsage,
			});
			if (!result) return previousResult;
			return {
				content: result.content ?? baseContent,
				details: result.details ?? baseDetails,
				isError: result.isError ?? baseIsError,
				usage: result.usage ?? baseUsage,
			};
		};
	}

	/** 把宿主接入会话；工厂在构造完成后调用。 */
	async bindExtensions(): Promise<void> {
		await this._extensionHost?.bind?.(this);
	}

	get projectDir(): string {
		return this._projectDir;
	}

	get resourceLoader(): AgentSessionConfig["resourceLoader"] {
		return this._resourceLoader;
	}

	get modelRuntime(): AgentSessionConfig["modelRuntime"] {
		return this._modelRuntime;
	}

	/** 当前可用模型：真实运行时返回认证后的快照，fake 运行时只返回当前模型。 */
	getAvailableModels(): readonly Model[] {
		if (this._modelRuntime instanceof ModelRuntime) return this._modelRuntime.getAvailableSnapshot();
		return this.model ? [this.model] : [];
	}

	get extensionHost(): AgentSessionConfig["extensionHost"] {
		return this._extensionHost;
	}

	// ---------------------------------------------------------------------
	// 事件
	// ---------------------------------------------------------------------

	/** 订阅会话事件；返回取消订阅函数。 */
	subscribe(listener: AgentSessionEventListener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private async emit(event: AgentSessionEvent): Promise<void> {
		await this._extensionHost?.emit?.(event);
		for (const listener of this.listeners) await listener(event);
	}

	/** 是否有扩展处理某类宿主事件。 */
	hasExtensionHandlers(eventType: string): boolean {
		return this._extensionHost?.hasHandlers?.(eventType) ?? false;
	}

	/** 请求扩展宿主处理会话生命周期事件；返回值可阻止切换。 */
	async requestExtensionEvent<T = unknown>(event: AgentSessionHostEvent): Promise<T | undefined> {
		return (await this._extensionHost?.emitExtensionEvent?.(event)) as T | undefined;
	}

	private async handleAgentEvent(event: AgentEvent, _signal: AbortSignal): Promise<void> {
		if (event.type === "message_start" && event.message.role === "user") {
			this.overflowRecoveryAttempted = false;
			const messageText = contentText(event.message.content, "");
			if (messageText) {
				const steeringIndex = this.pendingSteering.indexOf(messageText);
				const followUpIndex = this.pendingFollowUp.indexOf(messageText);
				if (steeringIndex !== -1) {
					this.pendingSteering.splice(steeringIndex, 1);
					await this.emitQueueUpdate();
				} else if (followUpIndex !== -1) {
					this.pendingFollowUp.splice(followUpIndex, 1);
					await this.emitQueueUpdate();
				}
			}
		}

		if (event.type === "message_end") {
			this.persistMessage(event.message);
			await this.emit(event);
			if (event.message.role === "assistant") {
				this.lastAssistantMessage = event.message;
				if (event.message.stopReason !== "error" && event.message.stopReason !== "length") {
					this.overflowRecoveryAttempted = false;
				}
				if (event.message.stopReason !== "error" && this.retryAttempt > 0) {
					const attempt = this.retryAttempt;
					this.retryAttempt = 0;
					await this.emit({ type: "auto_retry_end", success: true, attempt });
				}
			}
			return;
		}

		if (event.type === "agent_end") {
			await this.emit({
				type: "agent_end",
				messages: event.messages,
				willRetry: this.willRetryAfterAgentEnd(event.messages),
			});
			return;
		}

		await this.emit(event);
	}

	private persistMessage(message: AgentMessage): void {
		if (message.role === "user" || message.role === "assistant" || message.role === "toolResult") {
			this.sessionManager.appendMessage(message);
			return;
		}
		if (message.role === "custom") {
			const id = this.sessionManager.appendCustomMessageEntry(
				message.customType,
				message.content,
				message.display,
				message.details,
			);
			const entry = this.sessionManager.getEntry(id);
			if (entry) void this.emit({ type: "entry_appended", entry });
		}
	}

	private willRetryAfterAgentEnd(messages: AgentMessage[]): boolean {
		const settings = this.settingsManager.getRetrySettings();
		if (!settings.enabled || this.retryAttempt >= settings.maxRetries) return false;
		for (let index = messages.length - 1; index >= 0; index--) {
			const message = messages[index];
			if (message.role === "assistant") return this.isRetryableError(message);
		}
		return false;
	}

	// ---------------------------------------------------------------------
	// 输入与生命周期
	// ---------------------------------------------------------------------

	/** 发送一条用户输入，并处理重试、压缩等后置循环。 */
	async prompt(text: string, options: PromptOptions = {}): Promise<void> {
		const preflightResult = options.preflightResult;
		let preflightSucceeded = false;
		let runStarted = false;
		try {
			let currentText = text;
			let currentImages = options.images;

			// 扩展可以改写输入，或直接把这条输入处理掉。
			const shouldHandleInput = this._extensionHost?.hasHandlers
				? this._extensionHost.hasHandlers("input")
				: Boolean(this._extensionHost?.emitInput);
			if (shouldHandleInput && this._extensionHost?.emitInput) {
				const inputResult = await this._extensionHost.emitInput(
					currentText,
					currentImages,
					options.source ?? "interactive",
					this.isStreaming ? options.streamingBehavior : undefined,
				);
				if (inputResult?.action === "handled") {
					preflightResult?.(true);
					return;
				}
				if (inputResult?.action === "transform") {
					currentText = inputResult.text;
					currentImages = inputResult.images ?? currentImages;
				}
			}

			if (this.isStreaming) {
				if (!options.streamingBehavior) {
					throw new Error(
						"Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.",
					);
				}
				if (options.streamingBehavior === "followUp") await this.followUp(currentText, currentImages);
				else await this.steer(currentText, currentImages);
				preflightResult?.(true);
				return;
			}

			this.isAgentRunActive = true;
			runStarted = true;

			// 没有 before_agent_start handler 时同步确认，保证 RPC 立即收到 ack。
			const hasBeforeAgentStart = this._extensionHost?.hasHandlers
				? this._extensionHost.hasHandlers("before_agent_start")
				: Boolean(this._extensionHost?.emitBeforeAgentStart);
			if (!hasBeforeAgentStart) {
				preflightResult?.(true);
				preflightSucceeded = true;
			}

			// 扩展可以在交给 agent 前注入 custom message 或临时替换系统提示。
			const beforeStart = hasBeforeAgentStart
				? await this._extensionHost?.emitBeforeAgentStart?.(currentText, currentImages, this.baseSystemPrompt)
				: undefined;
			this.agent.state.systemPrompt = beforeStart?.systemPrompt ?? this.baseSystemPrompt;
			if (hasBeforeAgentStart) {
				preflightResult?.(true);
				preflightSucceeded = true;
			}

			const content: Array<{ type: "text"; text: string } | ImageContent> = [{ type: "text", text: currentText }];
			if (currentImages && currentImages.length > 0) content.push(...currentImages);
			const messages: AgentMessage[] = [
				{ role: "user", content, timestamp: Date.now() } as AgentMessage,
				...this.pendingInjectedMessages,
			];
			this.pendingInjectedMessages = [];
			for (const message of beforeStart?.messages ?? []) {
				messages.push({
					role: "custom",
					customType: message.customType,
					content: message.content,
					display: message.display,
					details: message.details,
					timestamp: Date.now(),
				} as unknown as AgentMessage);
			}

			if (options.source === "interactive") this.startTitleGeneration(currentText);
			await this.agent.prompt(messages);
			while (await this.handlePostAgentRun()) {
				await this.agent.continue();
			}
		} catch (error) {
			// 只有还没进入 agent 的前置失败才通知 false，运行中的失败由事件流体现。
			if (!preflightSucceeded) preflightResult?.(false);
			throw error;
		} finally {
			this.isAgentRunActive = false;
			if (runStarted) await this.emitAgentSettled();
		}
	}

	private async handlePostAgentRun(): Promise<boolean> {
		const message = this.lastAssistantMessage;
		this.lastAssistantMessage = undefined;
		if (!message) return false;

		if (this.isRetryableError(message) && (await this.prepareRetry(message))) {
			return true;
		}

		if (message.stopReason === "error" && this.retryAttempt > 0) {
			const attempt = this.retryAttempt;
			this.retryAttempt = 0;
			await this.emit({
				type: "auto_retry_end",
				success: false,
				attempt,
				finalError: message.errorMessage,
			});
		}

		if (await this.checkCompaction(message)) return true;
		return this.agent.hasQueuedMessages();
	}

	/** 运行中插队，下一次模型调用前注入。 */
	async steer(text: string, images?: Array<{ type: "image"; data: string; mimeType: string }>): Promise<void> {
		this.pendingSteering.push(text);
		await this.emitQueueUpdate();
		const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [
			{ type: "text", text },
		];
		if (images) content.push(...images);
		this.agent.steer({ role: "user", content, timestamp: Date.now() });
	}

	/** 当前回复结束后再处理，会开启新一轮。 */
	async followUp(text: string, images?: Array<{ type: "image"; data: string; mimeType: string }>): Promise<void> {
		this.pendingFollowUp.push(text);
		await this.emitQueueUpdate();
		const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [
			{ type: "text", text },
		];
		if (images) content.push(...images);
		this.agent.followUp({ role: "user", content, timestamp: Date.now() });
	}

	private async emitQueueUpdate(): Promise<void> {
		await this.emit({
			type: "queue_update",
			steering: [...this.pendingSteering],
			followUp: [...this.pendingFollowUp],
		});
	}

	get pendingMessageCount(): number {
		return this.pendingSteering.length + this.pendingFollowUp.length;
	}

	getSteeringMessages(): readonly string[] {
		return this.pendingSteering;
	}

	getFollowUpMessages(): readonly string[] {
		return this.pendingFollowUp;
	}

	async clearQueue(): Promise<{ steering: string[]; followUp: string[] }> {
		const steering = [...this.pendingSteering];
		const followUp = [...this.pendingFollowUp];
		this.pendingSteering = [];
		this.pendingFollowUp = [];
		this.agent.clearAllQueues();
		await this.emitQueueUpdate();
		return { steering, followUp };
	}

	async abort(): Promise<void> {
		this.abortRetry();
		this.abortCompaction();
		this.abortBranchSummary();
		this.agent.abort();
		await this.waitForIdle();
	}

	async waitForIdle(): Promise<void> {
		if (this.isIdle) return;
		await this.getIdleWaitPromise();
	}

	private getIdleWaitPromise(): Promise<void> {
		if (!this.idleWaitPromise) {
			this.idleWaitPromise = new Promise((resolve) => {
				this.resolveIdleWait = resolve;
			});
		}
		return this.idleWaitPromise;
	}

	private resolveIdleWaitIfIdle(): void {
		if (!this.isIdle || !this.resolveIdleWait) return;
		const resolve = this.resolveIdleWait;
		this.idleWaitPromise = undefined;
		this.resolveIdleWait = undefined;
		resolve();
	}

	private async emitAgentSettled(): Promise<void> {
		try {
			await this.emit({ type: "agent_settled" });
		} finally {
			this.resolveIdleWaitIfIdle();
		}
	}

	/** 取消订阅并中止后台任务；不会删除会话文件。 */
	dispose(): void {
		this.titleGeneration?.abort();
		this.titleGeneration = undefined;
		this.abortRetry();
		this.abortCompaction();
		this.abortBranchSummary();
		try {
			this.agent.abort();
		} catch {
			// dispose 必须完成，即使底层 abort 失败。
		}
		this._extensionHost?.invalidate?.("This extension context is stale after session replacement.");
		this.unsubscribeAgent();
		this.listeners.clear();
	}

	// ---------------------------------------------------------------------
	// 状态与模型
	// ---------------------------------------------------------------------

	get state() {
		return this.agent.state;
	}

	get model(): Model | undefined {
		return this.agent.state.model;
	}

	get thinkingLevel(): ModelThinkingLevel {
		return this.agent.state.thinkingLevel;
	}

	get systemPrompt(): string {
		return this.agent.state.systemPrompt;
	}

	get messages(): AgentMessage[] {
		return this.agent.state.messages;
	}

	get isStreaming(): boolean {
		return this.isAgentRunActive || this.agent.state.isRunning;
	}

	get isIdle(): boolean {
		return !this.isAgentRunActive && !this.isCompacting;
	}

	get isCompacting(): boolean {
		return (
			this.compactionAbortController !== undefined ||
			this.autoCompactionAbortController !== undefined ||
			this.branchSummaryAbortController !== undefined
		);
	}

	get sessionId(): string {
		return this.sessionManager.getSessionId();
	}

	get sessionFile(): string | undefined {
		return this.sessionManager.getSessionFile();
	}

	get sessionName(): string | undefined {
		return this.sessionManager.getSessionName();
	}

	get scopedModels(): ReadonlyArray<{ model: Model; thinkingLevel?: ModelThinkingLevel }> {
		return this._scopedModels;
	}

	/** 替换 Ctrl+P 循环所用的模型范围；空数组表示使用全部可用模型。 */
	setScopedModels(models: readonly Model[]): void {
		this._scopedModels.splice(0, this._scopedModels.length, ...models.map((model) => ({ model })));
	}

	get steeringMode(): "all" | "single" {
		return this.agent.steeringMode;
	}

	get followUpMode(): "all" | "single" {
		return this.agent.followUpMode;
	}

	async setModel(model: Model, options: ModelMutationOptions = {}): Promise<void> {
		if (!this._modelRuntime.hasConfiguredAuth(model.provider)) {
			throw new Error(`No API key for ${model.provider}/${model.id}`);
		}

		const previousModel = this.agent.state.model;
		const thinkingLevel = this.getThinkingLevelForModelSwitch(model);
		this.agent.state.model = model;
		this.sessionManager.appendModelChange(model.provider, model.id);
		if (options.persist) {
			this.settingsManager.setDefaultModelAndProvider(model.provider, model.id);
		}
		this.setThinkingLevel(thinkingLevel);
		await this._extensionHost?.emitModelSelect?.(model, previousModel);
	}

	setThinkingLevel(level: ModelThinkingLevel, options: ModelMutationOptions = {}): void {
		const effectiveLevel = clampThinkingLevel(this.agent.state.model, level);
		const previousLevel = this.agent.state.thinkingLevel;
		this.agent.state.thinkingLevel = effectiveLevel;

		if (options.persist && level !== "off") {
			this.settingsManager.setDefaultThinkingLevel(level);
		}

		if (effectiveLevel !== previousLevel) {
			this.sessionManager.appendThinkingLevelChange(effectiveLevel);
			void this.emit({ type: "thinking_level_changed", level: effectiveLevel });
		}
	}

	getAvailableThinkingLevels(): ModelThinkingLevel[] {
		return getSupportedThinkingLevels(this.agent.state.model);
	}

	supportsThinking(): boolean {
		return this.agent.state.model.reasoning;
	}

	private getThinkingLevelForModelSwitch(model: Model): ModelThinkingLevel {
		const perModel = this.settingsManager.getModelThinkingLevel(model.provider, model.id);
		if (perModel !== undefined) return clampThinkingLevel(model, perModel);
		return clampThinkingLevel(model, this.settingsManager.getDefaultThinkingLevel() ?? this.thinkingLevel);
	}

	setSteeringMode(mode: "all" | "single"): void {
		this.agent.steeringMode = mode;
		this.settingsManager.setSteeringMode(mode);
	}

	setFollowUpMode(mode: "all" | "single"): void {
		this.agent.followUpMode = mode;
		this.settingsManager.setFollowUpMode(mode);
	}

	private syncQueueModesFromSettings(): void {
		this.agent.steeringMode = this.settingsManager.getSteeringMode();
		this.agent.followUpMode = this.settingsManager.getFollowUpMode();
	}

	getActiveToolNames(): string[] {
		return [...this.activeToolNames];
	}

	getAllTools(): Array<{
		name: string;
		label: string;
		description: string;
		parameters: ToolDefinition<unknown, unknown>["parameters"];
		promptGuidelines?: readonly string[];
	}> {
		return [...this.toolDefinitions.values()].map((definition) => ({
			name: definition.name,
			label: definition.label,
			description: definition.description,
			parameters: definition.parameters,
			promptGuidelines: definition.promptGuidelines,
		}));
	}

	getToolDefinition(name: string): ToolDefinition<unknown, unknown> | undefined {
		return this.toolDefinitions.get(name);
	}

	setActiveToolsByName(names: string[]): void {
		this.activeToolNames = new Set(names.filter((name) => this.isAllowedTool(name)));
		this.applyActiveTools();
		this.refreshSystemPrompt();
	}

	// ---------------------------------------------------------------------
	// 系统提示与工具
	// ---------------------------------------------------------------------

	private isAllowedTool(name: string): boolean {
		return (
			this.toolDefinitions.has(name) &&
			(!this._allowedToolNames || this._allowedToolNames.has(name)) &&
			!this._excludedToolNames?.has(name)
		);
	}

	private buildTools(activeNames?: string[]): void {
		this.toolDefinitions.clear();
		const baseDefinitions = this._baseToolsOverride
			? Object.entries(this._baseToolsOverride).map(([name, tool]) => this.convertBaseTool(name, tool))
			: (createToolDefinitions(this._projectDir, {
					read: {
						autoResizeImages: this.settingsManager.getImageAutoResize(),
						blockImages: this.settingsManager.getBlockImages(),
						modelSupportsImages: this.agent.state.model?.input?.includes("image") ?? true,
					},
					bash: {
						shellPath: this.settingsManager.getShellPath(),
						commandPrefix: this.settingsManager.getShellCommandPrefix(),
					},
				}) as ToolDefinition<unknown, unknown>[]);

		const extensionTools = this._extensionHost?.getTools?.() ?? [];
		for (const definition of [...baseDefinitions, ...this._customTools, ...extensionTools]) {
			this.toolDefinitions.set(definition.name, definition);
		}

		const configured = this.settingsManager.getDefaultTools() ?? DEFAULT_TOOL_NAMES;
		const desired = activeNames ?? this._initialActiveToolNames ?? configured;
		this.activeToolNames = new Set(desired.filter((name) => this.isAllowedTool(name)));
		// 没有显式工具白名单时，扩展工具默认激活（对应原项目 includeAllExtensionTools）。
		if (!this._allowedToolNames) {
			for (const tool of extensionTools) this.activeToolNames.add(tool.name);
		}
		this.applyActiveTools();
	}

	private convertBaseTool(name: string, tool: AgentTool): ToolDefinition<unknown, unknown> {
		return {
			name: tool.name || name,
			label: tool.label,
			description: tool.description,
			parameters: tool.parameters,
			prepareArguments: tool.prepareArguments as ((args: unknown) => Record<string, unknown>) | undefined,
			executionMode: tool.executionMode,
			execute: (toolCallId, input, signal, onUpdate) =>
				tool.execute(toolCallId, input as Record<string, unknown>, signal, onUpdate),
		};
	}

	private applyActiveTools(): void {
		const tools: AgentTool[] = [...this.activeToolNames]
			.map((name) => this.toolDefinitions.get(name))
			.filter((definition): definition is ToolDefinition<unknown, unknown> => Boolean(definition))
			.map((definition) => wrapToolDefinition(definition) as AgentTool);
		this.agent.state.tools = tools;
	}

	private refreshSystemPrompt(): void {
		const skills = this._resourceLoader.getSkills().skills;
		const contextFiles = this._resourceLoader.getAgentsFiles().agentsFiles;
		const toolSnippets: Record<string, string> = {};
		const promptGuidelines: string[] = [];
		for (const name of this.activeToolNames) {
			const definition = this.toolDefinitions.get(name);
			if (!definition) continue;
			if (definition.promptSnippet) toolSnippets[name] = definition.promptSnippet;
			promptGuidelines.push(...(definition.promptGuidelines ?? []));
		}

		const options: BuildSystemPromptOptions = {
			projectDir: this._projectDir,
			skills,
			contextFiles,
			customPrompt: this._resourceLoader.getSystemPrompt(),
			appendSystemPrompt: this._resourceLoader.getAppendSystemPrompt().join("\n\n") || undefined,
			selectedTools: [...this.activeToolNames],
			toolSnippets,
			promptGuidelines,
		};
		this.systemPromptOptions = options;
		this.baseSystemPrompt = buildSystemPrompt(options);
		this.agent.state.systemPrompt = this.baseSystemPrompt;
	}

	/** 重新加载 settings 与资源，重建工具和系统提示。 */
	async reload(): Promise<void> {
		await this.settingsManager.reload();
		this.syncQueueModesFromSettings();
		this._resourceLoader.updateSettings(toResourceSettings(this.settingsManager));
		await this._resourceLoader.reload();
		this.buildTools(this.getActiveToolNames());
		this.refreshSystemPrompt();
	}

	// ---------------------------------------------------------------------
	// 下一轮刷新
	// ---------------------------------------------------------------------

	private installNextTurnRefresh(): void {
		const previous = this.agent.prepareNextTurnWithContext
			? this.agent.prepareNextTurnWithContext
			: this.agent.prepareNextTurn
				? async (_turn: PrepareNextTurnContext, signal?: AbortSignal) => this.agent.prepareNextTurn?.(signal)
				: undefined;

		this.agent.prepareNextTurnWithContext = async (turn, signal) => {
			const compacted = await this.compactBeforeNextAssistantResponse(turn.context);
			const context = this._extensionHost?.emitContext
				? { ...compacted, messages: await this._extensionHost.emitContext(compacted.messages) }
				: compacted;
			const previousSnapshot = await previous?.({ ...turn, context }, signal);
			const nextContext = previousSnapshot?.context ?? context;
			return {
				...previousSnapshot,
				context: {
					...nextContext,
					systemPrompt: this.agent.state.systemPrompt,
					tools: this.agent.state.tools.slice(),
				},
				model: this.agent.state.model,
				thinkingLevel: this.agent.state.thinkingLevel,
			};
		};
	}

	private async compactBeforeNextAssistantResponse(context: AgentContext): Promise<AgentContext> {
		const model = this.agent.state.model;
		const settings = this.settingsManager.getCompactionSettings();
		const contextWindow = model.contextWindow ?? 0;
		if (contextWindow <= 0) return context;
		if (!shouldCompact(estimateContextTokens(context.messages).tokens, contextWindow, settings)) {
			return context;
		}
		await this.runAutoCompaction("threshold", false);
		return { ...context, messages: this.agent.state.messages.slice() };
	}

	// ---------------------------------------------------------------------
	// 重试
	// ---------------------------------------------------------------------

	abortRetry(): void {
		this.retryAbortController?.abort();
	}

	get isRetrying(): boolean {
		return this.retryAbortController !== undefined;
	}

	get autoRetryEnabled(): boolean {
		return this.settingsManager.getRetrySettings().enabled;
	}

	setAutoRetryEnabled(enabled: boolean): void {
		this.settingsManager.setRetryEnabled(enabled);
	}

	private isRetryableError(message: AssistantMessage): boolean {
		if (isContextOverflow(message, this.agent.state.model.contextWindow ?? 0)) return false;
		return isRetryableAssistantError(message);
	}

	private async prepareRetry(message: AssistantMessage): Promise<boolean> {
		const settings = this.settingsManager.getRetrySettings();
		if (!settings.enabled) return false;

		this.retryAttempt++;
		if (this.retryAttempt > settings.maxRetries) {
			this.retryAttempt--;
			return false;
		}

		const delayMs = settings.baseDelayMs * 2 ** (this.retryAttempt - 1);
		await this.emit({
			type: "auto_retry_start",
			attempt: this.retryAttempt,
			maxAttempts: settings.maxRetries,
			delayMs,
			errorMessage: message.errorMessage || "Unknown error",
		});

		const messages = this.agent.state.messages;
		if (messages.length > 0 && messages[messages.length - 1].role === "assistant") {
			this.agent.state.messages = messages.slice(0, -1);
		}

		this.retryAbortController = new AbortController();
		try {
			await sleep(delayMs, this.retryAbortController.signal);
		} catch {
			const attempt = this.retryAttempt;
			this.retryAttempt = 0;
			await this.emit({ type: "auto_retry_end", success: false, attempt, finalError: "Retry cancelled" });
			return false;
		} finally {
			this.retryAbortController = undefined;
		}

		return true;
	}

	// ---------------------------------------------------------------------
	// 压缩
	// ---------------------------------------------------------------------

	get autoCompactionEnabled(): boolean {
		return this.settingsManager.getCompactionSettings().enabled;
	}

	setAutoCompactionEnabled(enabled: boolean): void {
		this.settingsManager.setCompactionEnabled(enabled);
	}

	abortCompaction(): void {
		this.compactionAbortController?.abort();
		this.autoCompactionAbortController?.abort();
	}

	abortBranchSummary(): void {
		this.branchSummaryAbortController?.abort();
	}

	private summarizationRetryCallbacks(
		source: { source: "branchSummary" } | { source: "compaction"; reason: "manual" | "threshold" | "overflow" },
	): RetryCallbacks {
		return {
			onRetryScheduled: async (attempt, maxAttempts, delayMs, errorMessage) => {
				await this.emit({ type: "summarization_retry_scheduled", attempt, maxAttempts, delayMs, errorMessage });
			},
			onRetryAttemptStart: async () => {
				if (source.source === "branchSummary") {
					await this.emit({ type: "summarization_retry_attempt_start", source: "branchSummary" });
				} else {
					await this.emit({
						type: "summarization_retry_attempt_start",
						source: "compaction",
						reason: source.reason,
					});
				}
			},
			onRetryFinished: async () => {
				await this.emit({ type: "summarization_retry_finished" });
			},
		};
	}

	private async emitBeforeCompact(
		preparation: CompactionPreparation,
		customInstructions: string | undefined,
		reason: "manual" | "threshold" | "overflow",
		willRetry: boolean,
		signal: AbortSignal,
	): Promise<{ cancelled: boolean; compaction?: CompactionResult }> {
		if (!this._extensionHost?.hasHandlers?.("session_before_compact")) return { cancelled: false };
		const result = await this._extensionHost?.emitExtensionEvent?.<{
			cancel?: boolean;
			compaction?: CompactionResult;
		}>({
			type: "session_before_compact",
			preparation,
			branchEntries: this.sessionManager.getEntryPath(),
			customInstructions,
			reason,
			willRetry,
			signal,
		});
		return { cancelled: result?.cancel === true, compaction: result?.compaction };
	}

	private async emitSessionCompact(
		compactionId: string,
		fromExtension: boolean,
		reason: "manual" | "threshold" | "overflow",
		willRetry: boolean,
	): Promise<void> {
		const entry = this.sessionManager.getEntry(compactionId);
		if (!entry || entry.type !== "compaction") return;
		await this._extensionHost?.emitExtensionEvent?.({
			type: "session_compact",
			compactionEntry: entry,
			fromExtension,
			reason,
			willRetry,
		});
	}

	private async runDefaultCompaction(
		preparation: CompactionPreparation,
		customInstructions: string | undefined,
		signal: AbortSignal,
		reason: "manual" | "threshold" | "overflow",
	): Promise<CompactionResult> {
		return compact(preparation, {
			model: this.agent.state.model,
			streamFn: this.agent.streamFunction,
			customInstructions,
			thinkingLevel: this.thinkingLevel === "off" ? undefined : this.thinkingLevel,
			signal,
			retry: this.settingsManager.getRetrySettings(),
			retryCallbacks: this.summarizationRetryCallbacks({ source: "compaction", reason }),
		});
	}

	/** 手动压缩：先中止当前运行，再生成摘要并写入会话。 */
	async compact(customInstructions?: string): Promise<CompactionResult> {
		await this.abort();
		this.compactionAbortController = new AbortController();
		await this.emit({ type: "compaction_start", reason: "manual" });

		try {
			const path = this.sessionManager.getEntryPath();
			const settings = this.settingsManager.getCompactionSettings();
			const preparation = prepareCompaction(path, settings);
			if (!preparation) {
				const lastEntry = path[path.length - 1];
				throw new Error(
					lastEntry?.type === "compaction" ? "Already compacted" : "Nothing to compact (session too small)",
				);
			}

			const before = await this.emitBeforeCompact(
				preparation,
				customInstructions,
				"manual",
				false,
				this.compactionAbortController.signal,
			);
			if (before.cancelled) throw new Error("Compaction cancelled");
			const result =
				before.compaction ??
				(await this.runDefaultCompaction(
					preparation,
					customInstructions,
					this.compactionAbortController.signal,
					"manual",
				));
			if (this.compactionAbortController.signal.aborted) {
				throw new Error("Compaction cancelled");
			}

			const compactionId = this.sessionManager.appendCompaction(
				result.summary,
				result.firstKeptEntryId,
				result.tokensBefore,
				result.details,
				before.compaction !== undefined,
				result.usage,
			);
			this.agent.state.messages = this.sessionManager.getSessionContext().messages;
			const finalResult: CompactionResult = {
				...result,
				estimatedTokensAfter: estimateMessagesTokens(this.agent.state.messages),
			};
			this.clearCompactionState();
			await this.emitSessionCompact(compactionId, before.compaction !== undefined, "manual", false);
			await this.emit({
				type: "compaction_end",
				reason: "manual",
				result: finalResult,
				aborted: false,
				willRetry: false,
			});
			return finalResult;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const aborted = message === "Compaction cancelled" || (error instanceof Error && error.name === "AbortError");
			this.clearCompactionState();
			await this._extensionHost?.emitExtensionEvent?.({
				type: "session_compact_failed",
				reason: "manual",
				errorMessage: aborted ? undefined : message,
				aborted,
				willRetry: false,
				fromExtension: false,
			});
			await this.emit({
				type: "compaction_end",
				reason: "manual",
				result: undefined,
				aborted,
				willRetry: false,
				errorMessage: aborted ? undefined : `Compaction failed: ${message}`,
			});
			throw error;
		} finally {
			this.clearCompactionState();
		}
	}

	private clearCompactionState(): void {
		this.compactionAbortController = undefined;
		this.resolveIdleWaitIfIdle();
	}

	private async checkCompaction(message: AssistantMessage, skipAbortedCheck = true): Promise<boolean> {
		const settings = this.settingsManager.getCompactionSettings();
		if (!settings.enabled) return false;
		if (skipAbortedCheck && message.stopReason === "aborted") return false;

		const model = this.agent.state.model;
		const contextWindow = model.contextWindow ?? 0;
		if (contextWindow <= 0) return false;
		const sameModel = message.provider === model.provider && message.model === model.id;

		const pathEntries = this.sessionManager.getEntryPath();
		const compactionEntry = getLatestCompactionEntry(pathEntries);
		const assistantIsFromBeforeCompaction =
			compactionEntry !== null && message.timestamp <= new Date(compactionEntry.timestamp).getTime();
		if (assistantIsFromBeforeCompaction) return false;

		const contextOverflow = sameModel && isContextOverflow(message, contextWindow);
		const recoverableLength = sameModel && isRecoverableLength(message, model.maxTokens);

		if (contextOverflow || recoverableLength) {
			const willRetry = message.stopReason !== "stop";
			if (!willRetry) return this.runAutoCompaction("overflow", false);

			if (this.overflowRecoveryAttempted) {
				const errorMessage = contextOverflow
					? "Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model."
					: "Truncated response recovery failed after one compact-and-retry attempt.";
				await this.emit({
					type: "compaction_end",
					reason: "overflow",
					result: undefined,
					aborted: false,
					willRetry: false,
					errorMessage,
				});
				return false;
			}

			this.overflowRecoveryAttempted = true;
			const messages = this.agent.state.messages;
			if (messages.length > 0 && messages[messages.length - 1].role === "assistant") {
				this.agent.state.messages = messages.slice(0, -1);
			}
			return this.runAutoCompaction("overflow", willRetry);
		}

		let contextTokens: number;
		const directContextTokens = calculateContextTokens(message.usage);
		if (message.stopReason === "error" || directContextTokens === 0) {
			const messages = this.agent.state.messages;
			const estimate = estimateContextTokens(messages);
			if (estimate.lastUsageIndex !== null) {
				const usageMessage = messages[estimate.lastUsageIndex];
				if (
					compactionEntry &&
					usageMessage.role === "assistant" &&
					usageMessage.timestamp <= new Date(compactionEntry.timestamp).getTime()
				) {
					return false;
				}
			}
			contextTokens = estimate.tokens;
		} else {
			contextTokens = directContextTokens;
		}

		if (shouldCompact(contextTokens, contextWindow, settings)) {
			return this.runAutoCompaction("threshold", false);
		}
		return false;
	}

	private async runAutoCompaction(reason: "overflow" | "threshold", willRetry: boolean): Promise<boolean> {
		const settings = this.settingsManager.getCompactionSettings();
		let started = false;

		try {
			const pathEntries = this.sessionManager.getEntryPath();
			const preparation = prepareCompaction(pathEntries, settings);
			if (!preparation) return false;

			await this.emit({ type: "compaction_start", reason });
			this.autoCompactionAbortController = new AbortController();
			started = true;

			const before = await this.emitBeforeCompact(
				preparation,
				undefined,
				reason,
				willRetry,
				this.autoCompactionAbortController.signal,
			);
			if (before.cancelled) {
				this.clearAutoCompactionState();
				await this.emit({ type: "compaction_end", reason, result: undefined, aborted: true, willRetry: false });
				return false;
			}
			const result =
				before.compaction ??
				(await this.runDefaultCompaction(
					preparation,
					undefined,
					this.autoCompactionAbortController.signal,
					reason,
				));

			if (this.autoCompactionAbortController.signal.aborted) {
				this.clearAutoCompactionState();
				await this.emit({ type: "compaction_end", reason, result: undefined, aborted: true, willRetry: false });
				return false;
			}

			const compactionId = this.sessionManager.appendCompaction(
				result.summary,
				result.firstKeptEntryId,
				result.tokensBefore,
				result.details,
				before.compaction !== undefined,
				result.usage,
			);
			this.agent.state.messages = this.sessionManager.getSessionContext().messages;
			const finalResult: CompactionResult = {
				...result,
				estimatedTokensAfter: estimateMessagesTokens(this.agent.state.messages),
			};
			this.clearAutoCompactionState();
			await this.emitSessionCompact(compactionId, before.compaction !== undefined, reason, willRetry);
			await this.emit({ type: "compaction_end", reason, result: finalResult, aborted: false, willRetry });

			if (willRetry) {
				const messages = this.agent.state.messages;
				const lastMessage = messages[messages.length - 1];
				if (
					lastMessage?.role === "assistant" &&
					(lastMessage.stopReason === "error" || lastMessage.stopReason === "length")
				) {
					this.agent.state.messages = messages.slice(0, -1);
				}
				return true;
			}

			return this.agent.hasQueuedMessages();
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : "compaction failed";
			if (started) {
				await this._extensionHost?.emitExtensionEvent?.({
					type: "session_compact_failed",
					reason,
					errorMessage,
					aborted: false,
					willRetry: false,
					fromExtension: false,
				});
				const formatted =
					reason === "overflow"
						? `Context overflow recovery failed: ${errorMessage}`
						: `Auto-compaction failed: ${errorMessage}`;
				await this.emit({
					type: "compaction_end",
					reason,
					result: undefined,
					aborted: false,
					willRetry: false,
					errorMessage: formatted,
				});
			}
			return false;
		} finally {
			this.clearAutoCompactionState();
		}
	}

	private clearAutoCompactionState(): void {
		this.autoCompactionAbortController = undefined;
		this.resolveIdleWaitIfIdle();
	}

	// ---------------------------------------------------------------------
	// 导航、统计与导出
	// ---------------------------------------------------------------------

	/** 在当前会话树内切换位置；可选择给放弃的分支生成摘要。 */
	async navigateTree(targetId: string, options: NavigateTreeOptions = {}): Promise<NavigateTreeResult> {
		if (this.isStreaming) {
			throw new Error("Wait for the current response to finish before navigating the session tree.");
		}
		if (this.isCompacting) {
			throw new Error(
				"Wait for the current compaction or tree navigation to finish before navigating the session tree.",
			);
		}

		const oldLeafId = this.sessionManager.getLeafId();
		if (targetId === oldLeafId) return { cancelled: false };

		const targetEntry = this.sessionManager.getEntry(targetId);
		if (!targetEntry) throw new Error(`Entry ${targetId} not found`);

		const { entries: entriesToSummarize } = collectEntriesForBranchSummary(this.sessionManager, oldLeafId, targetId);

		this.branchSummaryAbortController = new AbortController();
		try {
			let summaryText: string | undefined;
			let summaryDetails: unknown;
			let summaryUsage: Usage | undefined;

			if (options.summarize && entriesToSummarize.length > 0) {
				const result = await generateBranchSummary(entriesToSummarize, {
					model: this.agent.state.model,
					signal: this.branchSummaryAbortController.signal,
					customInstructions: options.customInstructions,
					replaceInstructions: options.replaceInstructions,
					reserveTokens: this.settingsManager.getBranchSummarySettings().reserveTokens,
					streamFn: this.agent.streamFunction,
					retry: this.settingsManager.getRetrySettings(),
					retryCallbacks: this.summarizationRetryCallbacks({ source: "branchSummary" }),
				});
				if (result.aborted) return { cancelled: true, aborted: true };
				if (result.error) throw new Error(result.error);
				summaryText = result.summary;
				summaryUsage = result.usage;
				summaryDetails = {
					readFiles: result.readFiles ?? [],
					modifiedFiles: result.modifiedFiles ?? [],
				};
			}

			let newLeafId: string | null;
			let editorText: string | undefined;

			if (targetEntry.type === "message" && targetEntry.message.role === "user") {
				newLeafId = targetEntry.parentId;
				editorText = contentText(targetEntry.message.content, "");
			} else if (targetEntry.type === "custom_message") {
				newLeafId = targetEntry.parentId;
				editorText = contentText(targetEntry.content, "");
			} else {
				newLeafId = targetId;
			}

			let summaryEntry: BranchSummaryEntry | undefined;
			if (summaryText) {
				const summaryId = this.sessionManager.branchWithSummary(
					newLeafId,
					summaryText,
					summaryDetails,
					false,
					summaryUsage,
				);
				summaryEntry = this.sessionManager.getEntry(summaryId) as BranchSummaryEntry | undefined;
			} else if (newLeafId === null) {
				this.sessionManager.resetLeaf();
			} else {
				this.sessionManager.branch(newLeafId);
			}

			this.agent.state.messages = this.sessionManager.getSessionContext().messages;
			await this.emit({
				type: "session_tree",
				newLeafId: this.sessionManager.getLeafId(),
				oldLeafId,
				summaryEntry,
			});
			return { editorText, cancelled: false, summaryEntry };
		} finally {
			this.branchSummaryAbortController = undefined;
			this.resolveIdleWaitIfIdle();
		}
	}

	getUserMessagesForForking(): Array<{ entryId: string; text: string }> {
		const result: Array<{ entryId: string; text: string }> = [];
		for (const entry of this.sessionManager.getEntries()) {
			if (entry.type !== "message" || entry.message.role !== "user") continue;
			const text = contentText(entry.message.content, "");
			if (text) result.push({ entryId: entry.id, text });
		}
		return result;
	}

	setSessionName(name: string): void {
		this.sessionNameRevision += 1;
		this.titleGeneration?.abort();
		this.sessionManager.appendSessionInfo(name);
		void this.emit({ type: "session_info_changed", name: this.sessionManager.getSessionName() });
	}

	private firstUserMessageText(): string | undefined {
		for (const entry of this.sessionManager.getEntries()) {
			if (entry.type !== "message" || entry.message.role !== "user") continue;
			const text = contentText(entry.message.content, "");
			if (text) return text;
		}
		return undefined;
	}

	/** 首次新一轮对话时并行生成会话标题；生成期间的手动重命名优先。 */
	private startTitleGeneration(fallbackText: string): void {
		if (this.sessionName !== undefined || this.titleGeneration) return;
		const text = this.firstUserMessageText() ?? fallbackText;
		if (!text.trim()) return;
		const model = this.model;
		if (!model || !this._modelRuntime.hasConfiguredAuth(model.provider)) return;
		const controller = new AbortController();
		const revision = this.sessionNameRevision;
		this.titleGeneration = controller;
		void generateSessionTitle({ model, modelRuntime: this._modelRuntime, text, signal: controller.signal })
			.then((title) => {
				if (!title || controller.signal.aborted) return;
				if (this.sessionNameRevision !== revision || this.sessionName !== undefined) return;
				this.setSessionName(title);
			})
			.catch(() => {})
			.finally(() => {
				if (this.titleGeneration === controller) this.titleGeneration = undefined;
			});
	}

	/** 统计整个会话的用量；包含被压缩掉的历史。 */
	getSessionStats(): SessionStats {
		let userMessages = 0;
		let assistantMessages = 0;
		let toolResults = 0;
		let totalMessages = 0;
		let toolCalls = 0;
		const usageTotals = createUsageTotals();

		for (const entry of this.sessionManager.getEntries()) {
			if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
				addUsageToTotals(usageTotals, entry.usage);
			}
			if (entry.type !== "message") continue;
			totalMessages++;
			const message = entry.message;
			if (message.role === "user") {
				userMessages++;
			} else if (message.role === "toolResult") {
				toolResults++;
				if (message.usage) addUsageToTotals(usageTotals, message.usage);
			} else if (message.role === "assistant") {
				assistantMessages++;
				if (Array.isArray(message.content)) {
					toolCalls += message.content.filter((block) => block.type === "toolCall").length;
				}
				addUsageToTotals(usageTotals, message.usage);
			}
		}

		return {
			sessionFile: this.sessionFile,
			sessionId: this.sessionId,
			userMessages,
			assistantMessages,
			toolCalls,
			toolResults,
			totalMessages,
			tokens: {
				input: usageTotals.input,
				output: usageTotals.output,
				cacheRead: usageTotals.cacheRead,
				cacheWrite: usageTotals.cacheWrite,
				total: usageTotals.input + usageTotals.output + usageTotals.cacheRead + usageTotals.cacheWrite,
			},
			cost: usageTotals.cost,
			contextUsage: this.getContextUsage(),
		};
	}

	getContextUsage(): ContextUsage | undefined {
		const model = this.agent.state.model;
		const contextWindow = model.contextWindow ?? 0;
		if (contextWindow <= 0) return undefined;

		const pathEntries = this.sessionManager.getEntryPath();
		const latestCompaction = getLatestCompactionEntry(pathEntries);

		if (latestCompaction) {
			const compactionIndex = pathEntries.lastIndexOf(latestCompaction);
			let hasPostCompactionUsage = false;
			for (let index = pathEntries.length - 1; index > compactionIndex; index--) {
				const entry = pathEntries[index];
				if (entry.type !== "message" || entry.message.role !== "assistant") continue;
				if (entry.message.stopReason === "aborted" || entry.message.stopReason === "error") continue;
				if (calculateContextTokens(entry.message.usage) > 0) {
					hasPostCompactionUsage = true;
					break;
				}
			}
			if (!hasPostCompactionUsage) {
				return { tokens: null, contextWindow, percent: null };
			}
		}

		const estimate = estimateContextTokens(this.agent.state.messages);
		return {
			tokens: estimate.tokens,
			contextWindow,
			percent: (estimate.tokens / contextWindow) * 100,
		};
	}

	exportToJsonl(outputPath?: string): string {
		return exportSessionToJsonl(this.sessionManager, outputPath);
	}

	getLastAssistantText(): string | undefined {
		const lastAssistant = this.agent.state.messages
			.slice()
			.reverse()
			.find((message) => {
				if (message.role !== "assistant") return false;
				if (message.stopReason === "aborted" && message.content.length === 0) return false;
				return true;
			});
		if (!lastAssistant || lastAssistant.role !== "assistant") return undefined;

		let text = "";
		for (const content of lastAssistant.content) {
			if (content.type === "text") text += content.text;
		}
		return text.trim() || undefined;
	}
	// ---------------------------------------------------------------------
	// 扩展宿主支撑
	// ---------------------------------------------------------------------

	/** 扩展注册新工具后刷新工具注册表；没有白名单时新工具默认激活。 */
	refreshExtensionTools(): void {
		const previous = this.getActiveToolNames();
		const extensionTools = this._extensionHost?.getTools?.() ?? [];
		const active = this._allowedToolNames ? previous : [...previous, ...extensionTools.map((tool) => tool.name)];
		this.buildTools(active);
		this.refreshSystemPrompt();
	}

	/** 追加扩展发现的技能与模板路径。 */
	extendResources(paths: ResourceExtensionPaths): void {
		this._resourceLoader.extendResources(paths);
		this.refreshSystemPrompt();
	}

	isProjectTrusted(): boolean {
		return this.settingsManager.isProjectTrusted();
	}

	getSystemPromptOptions(): BuildSystemPromptOptions {
		return this.systemPromptOptions;
	}

	getSignal(): AbortSignal | undefined {
		return undefined;
	}

	getCommands(): SlashCommandInfo[] {
		return (this._extensionHost?.getCommands?.() ?? []).map((command) => ({
			name: command.name,
			description: command.description,
			source: command.source,
			sourceInfo: command.sourceInfo,
		}));
	}

	/** 扩展请求退出；非交互模式下直接结束进程。 */
	shutdown(): void {
		void this.abort().finally(() => process.exit(0));
	}

	/** 扩展注入 custom message；可排队或触发新一轮。 */
	deliverCustomMessage(
		message: { customType: string; content: unknown; display: boolean; details?: unknown },
		options: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" } = {},
	): void {
		const customMessage = {
			role: "custom",
			customType: message.customType,
			content: (message.content ?? []) as never,
			display: message.display,
			details: message.details,
			timestamp: Date.now(),
		} as unknown as AgentMessage;

		if (options.deliverAs === "steer") {
			this.agent.steer(customMessage);
			return;
		}
		if (options.deliverAs === "followUp") {
			this.agent.followUp(customMessage);
			return;
		}
		this.pendingInjectedMessages.push(customMessage);
		if (options.triggerTurn && this.isIdle) void this.agent.prompt([customMessage]);
	}

	/** 扩展注入用户消息；等价于 prompt，但可指定排队方式。 */
	async deliverUserMessage(
		content: string | Array<{ type: "text"; text: string } | ImageContent>,
		options: { deliverAs?: "steer" | "followUp" } = {},
	): Promise<void> {
		if (typeof content === "string") {
			await this.prompt(content, { source: "extension", streamingBehavior: options.deliverAs });
			return;
		}
		const text = content
			.filter((block): block is { type: "text"; text: string } => block.type === "text")
			.map((block) => block.text)
			.join("\n");
		const images = content.filter((block): block is ImageContent => block.type === "image");
		await this.prompt(text, { source: "extension", images, streamingBehavior: options.deliverAs });
	}

	/** 追加不进入模型上下文的 custom entry。 */
	appendCustomEntry(customType: string, data?: unknown): void {
		const id = this.sessionManager.appendCustomEntry(customType, data);
		const entry = this.sessionManager.getEntry(id);
		if (entry) void this.emit({ type: "entry_appended", entry });
	}
}
