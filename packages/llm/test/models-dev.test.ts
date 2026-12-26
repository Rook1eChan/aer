import { describe, expect, it, vi } from "vitest";
import {
	fetchModelsDevCatalog,
	MODELS_DEV_URL,
	type ModelsDevV2Catalog,
	modelsFromModelsDevProvider,
} from "../src/models-dev.ts";

const catalog: ModelsDevV2Catalog = {
	openai: {
		models: {
			"chat-model": {
				id: "chat-model",
				type: "chat",
				name: "Chat Model",
				modalities: { input: ["text", "image/png"], output: ["text"] },
				capabilities: {
					tools: { supported: true },
					reasoning: { supported: true, effort: ["none", "low", "high", "max"] },
				},
				limit: { context: 128000, output: 16384 },
				cost: {
					text: {
						input: {
							price: 2,
							cache: { read: 0.5 },
							overrides: [{ when: { context: { gt: 64000 } }, price: 4 }],
						},
						output: { price: 8 },
					},
				},
				api: { "chat-completions": {} },
			},
			"responses-only": {
				id: "responses-only",
				type: "chat",
				capabilities: { tools: { supported: true } },
				api: { responses: {} },
			},
			"no-tools": {
				id: "no-tools",
				type: "chat",
				capabilities: { tools: { supported: false } },
				api: { "chat-completions": {} },
			},
			"not-chat": {
				id: "not-chat",
				type: "embedding",
				capabilities: { tools: { supported: true } },
				api: { "chat-completions": {} },
			},
		},
	},
	deepseek: {
		models: {
			"deepseek-chat": {
				id: "deepseek-chat",
				type: "chat",
				name: "DeepSeek Chat",
				modalities: { input: ["text"], output: ["text"] },
				capabilities: { tools: { supported: true }, reasoning: { supported: true, effort: ["low", "high"] } },
				limit: { context: 65536, output: 8192 },
				cost: { text: { input: { price: 0.14 }, output: { price: 0.28 } } },
				api: { "chat-completions": {} },
			},
		},
	},
};

describe("models.dev mapping", () => {
	it("maps tool-capable chat-completions models for openai", () => {
		const models = modelsFromModelsDevProvider(catalog, "openai");
		expect(models.map((entry) => entry.id)).toEqual(["chat-model"]);

		const model = models[0];
		expect(model).toMatchObject({
			id: "chat-model",
			name: "Chat Model",
			api: "openai-completions",
			provider: "openai",
			baseUrl: "https://api.openai.com/v1",
			reasoning: true,
			input: ["text", "image"],
			contextWindow: 128000,
			maxTokens: 16384,
			cost: {
				input: 2,
				output: 8,
				cacheRead: 0.5,
				cacheWrite: 0,
				tiers: [{ inputTokensAbove: 64000, input: 4, output: 8, cacheRead: 0.5, cacheWrite: 0 }],
			},
		});
		expect(model.thinkingLevelMap).toEqual({
			off: "none",
			minimal: null,
			low: "low",
			medium: null,
			high: "high",
			xhigh: null,
			max: "max",
		});
	});

	it("maps deepseek models with deepseek compat", () => {
		const models = modelsFromModelsDevProvider(catalog, "deepseek");
		expect(models).toHaveLength(1);
		expect(models[0]).toMatchObject({
			id: "deepseek-chat",
			api: "openai-completions",
			provider: "deepseek",
			baseUrl: "https://api.deepseek.com",
			compat: {
				supportsStore: false,
				supportsDeveloperRole: false,
				maxTokensField: "max_tokens",
				requiresReasoningContentOnAssistantMessages: true,
				thinkingFormat: "deepseek",
			},
		});
	});
});

describe("fetchModelsDevCatalog", () => {
	it("fetches the v2 catalog", async () => {
		const mockFetch = vi.fn(async (input: string | URL | Request) => {
			expect(String(input)).toBe(MODELS_DEV_URL);
			return new Response(JSON.stringify(catalog), { status: 200 });
		});
		await expect(fetchModelsDevCatalog({ fetch: mockFetch as typeof fetch })).resolves.toEqual(catalog);
		expect(mockFetch).toHaveBeenCalledOnce();
	});

	it("rejects non-ok and invalid responses", async () => {
		await expect(
			fetchModelsDevCatalog({ fetch: (async () => new Response("nope", { status: 503 })) as typeof fetch }),
		).rejects.toThrow("models.dev returned 503");
		await expect(
			fetchModelsDevCatalog({ fetch: (async () => new Response("[]", { status: 200 })) as typeof fetch }),
		).rejects.toThrow("models.dev returned an invalid catalog");
	});
});
