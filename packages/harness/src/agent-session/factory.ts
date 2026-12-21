import { Agent, type AgentTool } from "@rook1echan/aer-agent";
import { clampThinkingLevel, type Model, type ModelThinkingLevel } from "@rook1echan/aer-llm";
import { mergeProviderAttributionHeaders } from "../model-runtime/attribution.ts";
import { findInitialModel, restoreModelFromSession } from "../model-runtime/resolver.ts";
import { ModelRuntime } from "../model-runtime/runtime.ts";
import type { ResourceLoader, ResourceLoaderOptions } from "../resources/loader.ts";
import { SessionManager } from "../session/manager.ts";
import { convertToLlm } from "../session/messages.ts";
import type { SettingsManager } from "../settings/manager.ts";
import type { ToolDefinition } from "../tools/definition.ts";
import { createExtensionHost } from "./extension-host.ts";
import { createAgentSessionServices } from "./services.ts";
import { AgentSession } from "./session.ts";
import type { AgentExtensionHost, AgentModelRuntime, AgentSessionServices } from "./types.ts";

const DEFAULT_TOOL_NAMES = ["read", "bash", "edit", "write"];

export interface CreateAgentSessionOptions {
	projectDir?: string;
	agentDir?: string;
	settingsManager?: SettingsManager;
	modelRuntime?: AgentModelRuntime;
	resourceLoader?: ResourceLoader;
	resourceLoaderOptions?: Omit<ResourceLoaderOptions, "projectDir" | "agentDir" | "settings">;
	sessionManager?: SessionManager;
	model?: Model;
	thinkingLevel?: ModelThinkingLevel;
	/** `all` 关闭全部工具；`builtin` 只关闭内置工具，保留扩展工具。 */
	noTools?: "all" | "builtin";
	/** 工具白名单；省略时按 settings 与默认内置工具选择。 */
	tools?: string[];
	excludeTools?: string[];
	customTools?: ToolDefinition<unknown, unknown>[];
	baseToolsOverride?: Record<string, AgentTool>;
	scopedModels?: Array<{ model: Model; thinkingLevel?: ModelThinkingLevel }>;
	extensionHost?: AgentExtensionHost;
}

export interface CreateAgentSessionResult {
	session: AgentSession;
	services: AgentSessionServices;
	/** 恢复会话时模型不可用等问题的提示。 */
	modelFallbackMessage?: string;
}

/** 创建 AgentSession：准备服务、恢复模型与思考档位、构造 Agent 与会话对象。 */
export async function createAgentSession(options: CreateAgentSessionOptions = {}): Promise<CreateAgentSessionResult> {
	const projectDir = options.projectDir ?? options.sessionManager?.getProjectDir() ?? process.cwd();
	const sessionManager = options.sessionManager ?? new SessionManager(projectDir);
	const services = await createAgentSessionServices({
		projectDir,
		agentDir: options.agentDir,
		settingsManager: options.settingsManager,
		modelRuntime: options.modelRuntime,
		resourceLoader: options.resourceLoader,
		resourceLoaderOptions: options.resourceLoaderOptions,
	});
	const settings = services.settingsManager;

	const existingSession = sessionManager.getSessionContext();
	const hasExistingSession = existingSession.messages.length > 0;
	const hasThinkingEntry = sessionManager.getEntryPath().some((entry) => entry.type === "thinking_level_change");

	let model = options.model;
	let modelFallbackMessage: string | undefined;
	let resolvedThinking: ModelThinkingLevel | undefined;
	const resolverRuntime = services.modelRuntime instanceof ModelRuntime ? services.modelRuntime : undefined;

	if (!model && hasExistingSession && existingSession.model) {
		if (resolverRuntime) {
			const restored = await restoreModelFromSession(
				existingSession.model.provider,
				existingSession.model.modelId,
				undefined,
				false,
				resolverRuntime,
			);
			model = restored.model;
			modelFallbackMessage = restored.fallbackMessage;
		} else {
			const restoredModel = services.modelRuntime.getModel(
				existingSession.model.provider,
				existingSession.model.modelId,
			);
			if (restoredModel && services.modelRuntime.hasConfiguredAuth(restoredModel.provider)) {
				model = restoredModel;
			}
			if (!model) {
				modelFallbackMessage = `Could not restore model ${existingSession.model.provider}/${existingSession.model.modelId}`;
			}
		}
	}

	if (!model) {
		if (resolverRuntime) {
			const initial = await findInitialModel({
				scopedModels: options.scopedModels ?? [],
				isContinuing: hasExistingSession,
				defaultProvider: settings.getSettings().defaultProvider,
				defaultModelId: settings.getSettings().defaultModel,
				defaultThinkingLevel: settings.getDefaultThinkingLevel(),
				modelThinkingLevels: settings.getSettings().modelThinkingLevels as
					| Record<string, ModelThinkingLevel>
					| undefined,
				modelRuntime: resolverRuntime,
			});
			model = initial.model;
			resolvedThinking = initial.thinkingLevel;
			if (!modelFallbackMessage) modelFallbackMessage = initial.fallbackMessage;
		} else {
			const provider = settings.getSettings().defaultProvider;
			const modelId = settings.getSettings().defaultModel;
			if (provider && modelId) {
				const defaultModel = services.modelRuntime.getModel(provider, modelId);
				if (defaultModel && services.modelRuntime.hasConfiguredAuth(defaultModel.provider)) {
					model = defaultModel;
				}
			}
		}
	}

	if (!model) {
		const noModelsMessage = "No models available. Configure a provider with a valid credential.";
		modelFallbackMessage = modelFallbackMessage ? `${modelFallbackMessage}. ${noModelsMessage}` : noModelsMessage;
	}

	let thinkingLevel = options.thinkingLevel;
	if (thinkingLevel === undefined && hasExistingSession) {
		thinkingLevel = hasThinkingEntry
			? (existingSession.thinkingLevel as ModelThinkingLevel)
			: (settings.getDefaultThinkingLevel() ?? resolvedThinking ?? "off");
	}
	if (thinkingLevel === undefined) thinkingLevel = resolvedThinking;
	if (thinkingLevel === undefined && model) {
		const perModel = settings.getModelThinkingLevel(model.provider, model.id);
		if (perModel) thinkingLevel = perModel;
	}
	if (thinkingLevel === undefined) thinkingLevel = settings.getDefaultThinkingLevel() ?? "off";
	thinkingLevel = model ? clampThinkingLevel(model, thinkingLevel) : "off";

	const allowedToolNames = options.tools ?? (options.noTools === "all" ? [] : undefined);
	const excludedToolNames = options.excludeTools;
	const excludedToolNameSet = excludedToolNames ? new Set(excludedToolNames) : undefined;
	const customToolNames = (options.customTools ?? []).map((tool) => tool.name);
	const initialActiveToolNames = (
		options.tools ??
		(options.noTools === "builtin"
			? customToolNames
			: options.noTools
				? []
				: (settings.getDefaultTools() ?? DEFAULT_TOOL_NAMES))
	).filter((name) => !excludedToolNameSet?.has(name));

	const extensionHost =
		options.extensionHost ??
		createExtensionHost({
			extensions: services.resourceLoader.getExtensions(),
			cwd: services.projectDir,
			sessionManager,
			modelRuntime: services.modelRuntime,
		});

	const providerRetry = settings.getProviderRetrySettings();
	const agent = new Agent({
		initialState: {
			systemPrompt: "",
			model,
			thinkingLevel,
			tools: [],
			messages: existingSession.messages,
		},
		convertToLlm,
		streamFn: async (requestModel, context, streamOptions) => {
			let headers = mergeProviderAttributionHeaders(
				requestModel,
				settings,
				sessionManager.getSessionId(),
				streamOptions?.headers,
			);
			headers = headers ?? {};
			if (extensionHost.beforeProviderHeaders) {
				headers = await extensionHost.beforeProviderHeaders(headers);
			}
			return services.modelRuntime.streamSimple(requestModel, context, {
				...streamOptions,
				headers,
				timeoutMs: streamOptions?.timeoutMs ?? providerRetry.timeoutMs,
				maxRetries: streamOptions?.maxRetries ?? providerRetry.maxRetries,
				maxRetryDelayMs: streamOptions?.maxRetryDelayMs ?? providerRetry.maxRetryDelayMs,
				onPayload: async (payload: unknown) => {
					const next = await extensionHost.beforeProviderRequest?.(payload);
					return next ?? payload;
				},
				onResponse: async (response: { status: number; headers: Record<string, string> }) => {
					await extensionHost.afterProviderResponse?.(response.status, response.headers);
				},
			});
		},
		sessionId: sessionManager.getSessionId(),
		steeringMode: settings.getSteeringMode(),
		followUpMode: settings.getFollowUpMode(),
		transport: settings.getTransport(),
		thinkingBudgets: settings.getThinkingBudgets(),
		maxRetryDelayMs: providerRetry.maxRetryDelayMs,
	});

	if (hasExistingSession) {
		if (!hasThinkingEntry) sessionManager.appendThinkingLevelChange(thinkingLevel);
	} else {
		if (model) sessionManager.appendModelChange(model.provider, model.id);
		sessionManager.appendThinkingLevelChange(thinkingLevel);
	}

	const session = new AgentSession({
		agent,
		sessionManager,
		settingsManager: settings,
		modelRuntime: services.modelRuntime,
		resourceLoader: services.resourceLoader,
		projectDir: services.projectDir,
		scopedModels: options.scopedModels,
		customTools: options.customTools,
		baseToolsOverride: options.baseToolsOverride,
		initialActiveToolNames,
		allowedToolNames,
		excludedToolNames,
		extensionHost,
	});
	await session.bindExtensions();

	return { session, services, modelFallbackMessage };
}
