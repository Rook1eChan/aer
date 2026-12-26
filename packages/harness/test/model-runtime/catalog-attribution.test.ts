import {
	createProvider,
	type ModelsDevV2Catalog,
	type ModelsStoreEntry,
	openAICompletionsApi,
	type RefreshModelsContext,
} from "@rook1echan/aer-llm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mergeProviderAttributionHeaders } from "../../src/model-runtime/attribution.ts";
import {
	createModelsDevCatalogLoader,
	MODELS_DEV_REFRESH_INTERVAL_MS,
	withModelsDevCatalog,
} from "../../src/model-runtime/remote-catalog.ts";
import { SettingsManager } from "../../src/settings/manager.ts";
import { model } from "../compaction/fixtures.ts";

function telemetrySettings(enabled: boolean): SettingsManager {
	return SettingsManager.inMemory({ enableInstallTelemetry: enabled }, {}, process.cwd(), process.cwd());
}

afterEach(() => {
	vi.restoreAllMocks();
});

function baseProvider() {
	return createProvider({
		id: "openai",
		name: "OpenAI",
		auth: { apiKey: { name: "test", resolve: async () => ({ auth: { apiKey: "key" } }) } },
		models: [model({ provider: "openai", id: "base" })],
		api: openAICompletionsApi(),
	});
}

const catalog: ModelsDevV2Catalog = {
	openai: {
		models: {
			"remote-model": {
				id: "remote-model",
				type: "chat",
				name: "Remote Model",
				modalities: { input: ["text"], output: ["text"] },
				capabilities: { tools: { supported: true } },
				limit: { context: 1000, output: 100 },
				api: { "chat-completions": {} },
			},
		},
	},
};

function refreshContext(overrides: Partial<RefreshModelsContext> = {}): RefreshModelsContext {
	return {
		allowNetwork: false,
		signal: new AbortController().signal,
		publish: async (publication) => {
			publication.update?.();
			return true;
		},
		...overrides,
	};
}

describe("provider attribution", () => {
	it("adds OpenRouter headers when telemetry is enabled", () => {
		const openrouter = model({ provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1" });
		const headers = mergeProviderAttributionHeaders(openrouter, telemetrySettings(true), undefined);

		expect(headers).toMatchObject({ "HTTP-Referer": "https://pi.dev", "X-OpenRouter-Title": "pi" });
	});

	it("adds OpenCode session headers and respects telemetry", () => {
		const opencode = model({ provider: "opencode", baseUrl: "https://opencode.ai/api" });
		expect(mergeProviderAttributionHeaders(opencode, telemetrySettings(false), "session-1")).toEqual({
			"x-opencode-session": "session-1",
			"x-opencode-client": "pi",
		});

		const other = model({ provider: "faux", baseUrl: "https://example.test" });
		expect(mergeProviderAttributionHeaders(other, telemetrySettings(true), undefined)).toBeUndefined();
	});
});

describe("models.dev catalog refresh", () => {
	it("restores a persisted overlay without network", async () => {
		const loader = vi.fn(async () => catalog);
		const provider = withModelsDevCatalog(baseProvider(), loader);
		const stored: ModelsStoreEntry = {
			models: [model({ provider: "openai", id: "remote-model" })],
			checkedAt: 1,
			etag: "models.dev:v2",
		};

		await provider.refreshModels?.(refreshContext({ stored }));

		expect(provider.getModels().some((entry) => entry.id === "remote-model")).toBe(true);
		expect(loader).not.toHaveBeenCalled();
	});

	it("uses the cached catalog inside the 4 hour window", async () => {
		const loader = vi.fn(async () => catalog);
		const provider = withModelsDevCatalog(baseProvider(), loader);
		const stored: ModelsStoreEntry = {
			models: [model({ provider: "openai", id: "cached" })],
			checkedAt: Date.now() - MODELS_DEV_REFRESH_INTERVAL_MS + 1000,
			etag: "models.dev:v2",
		};

		await provider.refreshModels?.(refreshContext({ stored, allowNetwork: true }));

		expect(provider.getModels().some((entry) => entry.id === "cached")).toBe(true);
		expect(loader).not.toHaveBeenCalled();
	});

	it("fetches and persists the catalog when stale", async () => {
		const loader = vi.fn(async () => catalog);
		const provider = withModelsDevCatalog(baseProvider(), loader);
		const stored: ModelsStoreEntry = {
			models: [model({ provider: "openai", id: "old" })],
			checkedAt: Date.now() - MODELS_DEV_REFRESH_INTERVAL_MS - 1000,
			etag: "models.dev:v2",
		};
		let published: ModelsStoreEntry | undefined;

		await provider.refreshModels?.(
			refreshContext({
				stored,
				allowNetwork: true,
				publish: async (publication) => {
					published = publication.persist ?? undefined;
					publication.update?.();
					return true;
				},
			}),
		);

		expect(loader).toHaveBeenCalledOnce();
		expect(provider.getModels().map((entry) => entry.id)).toEqual(["remote-model"]);
		expect(published).toMatchObject({ etag: "models.dev:v2" });
		expect(typeof published?.checkedAt).toBe("number");
	});

	it("keeps old models and reports errors when the fetch fails", async () => {
		const loader = vi.fn(async () => {
			throw new Error("network down");
		});
		const provider = withModelsDevCatalog(baseProvider(), loader);
		let published: ModelsStoreEntry | undefined;

		await expect(
			provider.refreshModels?.(
				refreshContext({
					allowNetwork: true,
					publish: async (publication) => {
						published = publication.persist ?? undefined;
						publication.update?.();
						return true;
					},
				}),
			),
		).rejects.toThrow("network down");

		expect(provider.getModels().map((entry) => entry.id)).toEqual(["base"]);
		expect(published).toMatchObject({ models: [], etag: "models.dev:v2" });
		expect(typeof published?.checkedAt).toBe("number");
	});
});

describe("models.dev catalog loader", () => {
	it("shares one fetch between concurrent providers", async () => {
		const mockFetch = vi.fn(async () => new Response(JSON.stringify(catalog), { status: 200 }));
		const loader = createModelsDevCatalogLoader(mockFetch as typeof fetch);
		const [left, right] = await Promise.all([loader(), loader()]);
		expect(left).toBe(right);
		expect(mockFetch).toHaveBeenCalledOnce();
	});
});
