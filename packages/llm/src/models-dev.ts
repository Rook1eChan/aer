/**
 * models.dev v2 模型目录的抓取与到 aer 模型格式的映射。
 *
 * 构建脚本用它刷新仓库里的静态数据文件；harness 在启动刷新时复用同一套映射，
 * 但只暴露 OpenAI 与 DeepSeek 两个 provider 的 chat 模型。
 */

import type {
	Model,
	ModelCost,
	ModelCostRates,
	ModelThinkingLevel,
	OpenAICompletionsCompat,
	ThinkingLevelMap,
} from "./types.ts";

export const MODELS_DEV_URL = "https://models.dev/experimental/v2.0/api.json";

export const MODELS_DEV_PROVIDER_IDS = ["openai", "deepseek"] as const;
export type ModelsDevProviderId = (typeof MODELS_DEV_PROVIDER_IDS)[number];

interface CachePrices {
	read?: number;
	write?: number | Record<string, number>;
	explicit?: {
		read?: number;
		write?: number | Record<string, number>;
	};
}

interface CostOverride {
	when: Record<string, unknown>;
	price?: number;
	cache?: CachePrices;
}

interface ModalityCost {
	input?: {
		unit?: string;
		price?: number;
		cache?: CachePrices;
		overrides?: CostOverride[];
	};
	output?: {
		unit?: string;
		price?: number;
		overrides?: CostOverride[];
	};
}

interface ModelsDevApiEntry {
	base_url?: string;
	path?: string;
	sdk?: { aisdk?: string };
	compatibility?: Record<string, unknown>;
	capabilities?: Record<string, unknown>;
}

export interface ModelsDevV2Model {
	id: string;
	canonical_id?: string;
	type: string;
	name?: string;
	status?: string;
	modalities?: {
		input?: string[];
		output?: string[];
	};
	capabilities?: {
		tools?: { supported?: boolean };
		reasoning?: {
			supported?: boolean;
			toggle?: boolean;
			effort?: string[];
			budget?: { min?: number; max?: number };
		};
		structured_output?: boolean;
	};
	limit?: {
		context?: number;
		input?: number;
		output?: number;
	};
	cost?: {
		text?: ModalityCost;
	};
	api?: Record<string, ModelsDevApiEntry>;
}

export type ModelsDevV2Catalog = Record<string, { models?: Record<string, ModelsDevV2Model> }>;

export interface ModelsDevProviderConfig {
	api: "openai-completions";
	protocol: "chat-completions";
	baseUrl: string;
	compat?: OpenAICompletionsCompat;
}

/** 当前由 models.dev 驱动模型目录的 provider。 */
export const MODELS_DEV_PROVIDER_CONFIGS: Record<ModelsDevProviderId, ModelsDevProviderConfig> = {
	openai: {
		api: "openai-completions",
		protocol: "chat-completions",
		baseUrl: "https://api.openai.com/v1",
	},
	deepseek: {
		api: "openai-completions",
		protocol: "chat-completions",
		baseUrl: "https://api.deepseek.com",
		compat: {
			supportsStore: false,
			supportsDeveloperRole: false,
			maxTokensField: "max_tokens",
			requiresReasoningContentOnAssistantMessages: true,
			thinkingFormat: "deepseek",
		},
	},
};

export interface FetchModelsDevCatalogOptions {
	fetch?: typeof globalThis.fetch;
	signal?: AbortSignal;
}

interface ModelsDevCost {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	tiers?: Array<{
		above: number;
		input?: number;
		output?: number;
		cacheRead?: number;
		cacheWrite?: number;
	}>;
}

function firstPrice(value: number | Record<string, number> | undefined): number | undefined {
	return typeof value === "object" ? Object.values(value)[0] : value;
}

function cacheWritePrice(cache: CachePrices | undefined): number | undefined {
	return firstPrice(cache?.write) ?? firstPrice(cache?.explicit?.write);
}

function contextThreshold(when: Record<string, unknown>): number | undefined {
	const keys = Object.keys(when);
	if (keys.length !== 1 || keys[0] !== "context") return undefined;
	const context = when.context as { gt?: unknown; gte?: unknown } | undefined;
	if (!context || typeof context !== "object") return undefined;
	const size = context.gt ?? context.gte;
	return typeof size === "number" ? size : undefined;
}

function normalizeCost(cost: ModelsDevV2Model["cost"]): ModelsDevCost {
	const input = cost?.text?.input;
	const output = cost?.text?.output;
	const perToken = (unit: string | undefined) => unit === undefined || unit === "token";
	if (!input || !output || typeof input.price !== "number" || typeof output.price !== "number") return {};
	if (!perToken(input.unit) || !perToken(output.unit)) return {};

	const tiers = new Map<number, NonNullable<ModelsDevCost["tiers"]>[number]>();
	const tier = (above: number) => {
		let entry = tiers.get(above);
		if (!entry) {
			entry = { above };
			tiers.set(above, entry);
		}
		return entry;
	};
	for (const override of input.overrides ?? []) {
		const above = contextThreshold(override.when);
		if (above === undefined) continue;
		const entry = tier(above);
		if (override.price !== undefined) entry.input = override.price;
		if (override.cache?.read !== undefined) entry.cacheRead = override.cache.read;
		const cacheWrite = cacheWritePrice(override.cache);
		if (cacheWrite !== undefined) entry.cacheWrite = cacheWrite;
	}
	for (const override of output.overrides ?? []) {
		const above = contextThreshold(override.when);
		if (above === undefined) continue;
		if (override.price !== undefined) tier(above).output = override.price;
	}

	return {
		input: input.price,
		output: output.price,
		cacheRead: input.cache?.read,
		cacheWrite: cacheWritePrice(input.cache),
		...(tiers.size > 0 ? { tiers: [...tiers.values()] } : {}),
	};
}

function modelCost(cost: ModelsDevCost): ModelCost {
	const base: ModelCostRates = {
		input: cost.input ?? 0,
		output: cost.output ?? 0,
		cacheRead: cost.cacheRead ?? 0,
		cacheWrite: cost.cacheWrite ?? 0,
	};
	const tiers = cost.tiers?.map((tier) => ({
		inputTokensAbove: tier.above,
		input: tier.input ?? base.input,
		output: tier.output ?? base.output,
		cacheRead: tier.cacheRead ?? base.cacheRead,
		cacheWrite: tier.cacheWrite ?? base.cacheWrite,
	}));
	return tiers && tiers.length > 0 ? { ...base, tiers } : base;
}

const THINKING_LEVELS: readonly Exclude<ModelThinkingLevel, "off">[] = [
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

function thinkingLevelMap(model: ModelsDevV2Model): ThinkingLevelMap | undefined {
	const reasoning = model.capabilities?.reasoning;
	if (reasoning?.supported !== true) return undefined;
	const supported = new Set(reasoning.effort ?? []);
	if (!THINKING_LEVELS.some((level) => supported.has(level)) && !supported.has("none")) return undefined;

	const map: ThinkingLevelMap = { off: supported.has("none") ? "none" : null };
	for (const level of THINKING_LEVELS) {
		map[level] = supported.has(level) ? level : null;
	}
	return map;
}

function positiveInteger(value: number | undefined, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback;
}

function hasImageInput(model: ModelsDevV2Model): boolean {
	return (model.modalities?.input ?? []).some((modality) => modality === "image" || modality.startsWith("image/"));
}

function supportsProtocol(model: ModelsDevV2Model, protocol: string): boolean {
	const apis = model.api;
	if (!apis || Object.keys(apis).length === 0) return true;
	return Object.hasOwn(apis, protocol);
}

/** 将 models.dev provider 的模型转换为 aer 的 OpenAI-completions 模型列表。 */
export function modelsFromModelsDevProvider(
	catalog: ModelsDevV2Catalog,
	providerId: ModelsDevProviderId,
): Model<"openai-completions">[] {
	const config = MODELS_DEV_PROVIDER_CONFIGS[providerId];
	const models = new Map<string, Model<"openai-completions">>();

	for (const source of Object.values(catalog[providerId]?.models ?? {})) {
		if (source.type !== "chat") continue;
		if (source.capabilities?.tools?.supported !== true) continue;
		if (!supportsProtocol(source, config.protocol)) continue;

		const id = source.id?.trim();
		if (!id) continue;
		const name = source.name?.trim() || id;
		const reasoning = source.capabilities?.reasoning?.supported === true;
		const reasoningMap = thinkingLevelMap(source);
		const model: Model<"openai-completions"> = {
			id,
			name,
			api: config.api,
			provider: providerId,
			baseUrl: config.baseUrl,
			reasoning,
			input: hasImageInput(source) ? ["text", "image"] : ["text"],
			cost: modelCost(normalizeCost(source.cost)),
			contextWindow: positiveInteger(source.limit?.context, 4096),
			maxTokens: positiveInteger(source.limit?.output, 4096),
		};
		if (reasoningMap) model.thinkingLevelMap = reasoningMap;
		if (config.compat) model.compat = { ...config.compat };
		models.set(id, model);
	}

	return [...models.values()].sort((left, right) => left.id.localeCompare(right.id));
}

export function hasModelsDevProviderConfig(providerId: string): providerId is ModelsDevProviderId {
	return Object.hasOwn(MODELS_DEV_PROVIDER_CONFIGS, providerId);
}

/** 抓取 models.dev v2 完整目录；调用方负责超时/取消和错误处理。 */
export async function fetchModelsDevCatalog(options: FetchModelsDevCatalogOptions = {}): Promise<ModelsDevV2Catalog> {
	const fetchImpl = options.fetch ?? globalThis.fetch;
	const response = await fetchImpl(MODELS_DEV_URL, {
		headers: { accept: "application/json" },
		...(options.signal ? { signal: options.signal } : {}),
	});
	if (!response.ok) {
		throw new Error(`models.dev returned ${response.status}`);
	}
	const data: unknown = await response.json();
	if (typeof data !== "object" || data === null || Array.isArray(data)) {
		throw new Error("models.dev returned an invalid catalog");
	}
	return data as ModelsDevV2Catalog;
}
