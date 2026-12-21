import type { Agent, AgentMessage, AgentTool } from "@rook1echan/aer-agent";
import type {
	AssistantMessageEventStream,
	AuthResult,
	Context,
	ImageContent,
	Model,
	ModelThinkingLevel,
	SimpleStreamOptions,
	TextContent,
	Usage,
} from "@rook1echan/aer-llm";
import type { BuildSystemPromptOptions } from "../prompt/system-prompt.ts";
import type { ResourceLoader, ResourceLoaderOptions } from "../resources/loader.ts";
import type { SessionManager } from "../session/manager.ts";
import type { SettingsDiagnostic } from "../settings/diagnostics.ts";
import type { SettingsManager } from "../settings/manager.ts";
import type { ToolDefinition } from "../tools/definition.ts";
import type { AgentSessionEvent, AgentSessionHostEvent } from "./events.ts";

/** AgentSession 需要的模型运行时能力；课程 18 提供真实实现。 */
export interface AgentModelRuntime {
	getModel(provider: string, modelId: string): Model | undefined;
	/** 该 provider 是否有可用 credential；恢复与切换模型前必须检查。 */
	hasConfiguredAuth(provider: string): boolean;
	getAuth(model: Model): Promise<AuthResult | undefined>;
	streamSimple(model: Model, context: Context, options?: SimpleStreamOptions): AssistantMessageEventStream;
}

/** 工具调用前扩展返回值。 */
export interface ExtensionToolCallResult {
	block?: boolean;
	reason?: string;
	terminate?: boolean;
}

/** 工具调用后扩展返回值；未提供的字段保留原值。 */
export interface ExtensionToolResult {
	content?: (TextContent | ImageContent)[];
	details?: unknown;
	isError?: boolean;
	usage?: Usage;
}

/** 输入改写结果。 */
export type ExtensionInputResult =
	| { action: "continue" }
	| { action: "transform"; text: string; images?: ImageContent[] }
	| { action: "handled" };

/** before_agent_start 的合并结果。 */
export interface ExtensionBeforeAgentStartResult {
	messages?: Array<{
		customType: string;
		content: string | (TextContent | ImageContent)[];
		display: boolean;
		details?: unknown;
	}>;
	systemPrompt?: string;
}

/** 扩展系统接缝；课程 20 提供真实实现。 */
export interface AgentExtensionHost {
	bind?(session: unknown): void | Promise<void>;
	emit?(event: AgentSessionEvent): void | Promise<void>;
	emitExtensionEvent?<T = unknown>(event: AgentSessionHostEvent): Promise<T | undefined>;
	hasHandlers?(eventType: string): boolean;
	/** 会话被替换后让旧上下文失效。 */
	invalidate?(reason: string): void;

	getTools?(): ToolDefinition<unknown, unknown>[];
	getCommands?(): import("../extensions/types.ts").SlashCommandInfo[];
	executeCommand?(name: string, args: string): Promise<boolean>;
	getSystemPromptOptions?(): BuildSystemPromptOptions;

	emitBeforeAgentStart?(
		prompt: string,
		images: ImageContent[] | undefined,
		systemPrompt: string,
	): Promise<ExtensionBeforeAgentStartResult | undefined>;
	emitInput?(
		text: string,
		images: ImageContent[] | undefined,
		source: "interactive" | "rpc" | "extension",
		streamingBehavior?: "steer" | "followUp",
	): Promise<ExtensionInputResult>;
	emitContext?(messages: AgentMessage[]): Promise<AgentMessage[]>;
	beforeToolCall?(event: {
		toolCallId: string;
		toolName: string;
		args: unknown;
	}): Promise<ExtensionToolCallResult | undefined>;
	afterToolCall?(event: {
		toolCallId: string;
		toolName: string;
		args: unknown;
		content: (TextContent | ImageContent)[];
		details: unknown;
		isError: boolean;
		usage?: Usage;
	}): Promise<ExtensionToolResult | undefined>;
	emitModelSelect?(model: Model, previousModel: Model | undefined): Promise<void>;
	emitThinkingLevelSelect?(level: ModelThinkingLevel): Promise<void>;
	beforeProviderRequest?(payload: unknown): Promise<unknown>;
	beforeProviderHeaders?(headers: Record<string, string | null>): Promise<Record<string, string | null>>;
	afterProviderResponse?(status: number, headers: Record<string, string>): Promise<void>;
}

export interface AgentSessionConfig {
	agent: Agent;
	sessionManager: SessionManager;
	settingsManager: SettingsManager;
	modelRuntime: AgentModelRuntime;
	resourceLoader: ResourceLoader;
	/** 项目目录，用于系统提示、工具路径与会话上下文。 */
	projectDir: string;
	/** Ctrl+P 循环的模型范围。 */
	scopedModels?: Array<{ model: Model; thinkingLevel?: ModelThinkingLevel }>;
	/** 调用方注册的自定义工具。 */
	customTools?: ToolDefinition<unknown, unknown>[];
	initialActiveToolNames?: string[];
	allowedToolNames?: string[];
	excludedToolNames?: string[];
	/** 覆盖基础工具集合，主要给自定义运行时使用。 */
	baseToolsOverride?: Record<string, AgentTool>;
	extensionHost?: AgentExtensionHost;
}

/** 绑定 projectDir 的基础设施。 */
export interface AgentSessionServices {
	projectDir: string;
	agentDir: string;
	settingsManager: SettingsManager;
	modelRuntime: AgentModelRuntime;
	resourceLoader: ResourceLoader;
	packageManager: import("../resources/package-manager.ts").DefaultPackageManager;
	diagnostics: SettingsDiagnostic[];
}

export interface CreateAgentSessionServicesOptions {
	projectDir: string;
	agentDir?: string;
	settingsManager?: SettingsManager;
	modelRuntime?: AgentModelRuntime;
	resourceLoader?: ResourceLoader;
	resourceLoaderOptions?: Omit<ResourceLoaderOptions, "projectDir" | "agentDir" | "settings">;
}
