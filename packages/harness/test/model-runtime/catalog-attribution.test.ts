import { createProvider, type Model, type ModelsStoreEntry, openAICompletionsApi } from "@rook1echan/aer-llm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mergeProviderAttributionHeaders } from "../../src/model-runtime/attribution.ts";
import { withRemoteCatalog } from "../../src/model-runtime/remote-catalog.ts";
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
		id: "faux",
		name: "Faux",
		auth: { apiKey: { name: "test", resolve: async () => ({ auth: { apiKey: "key" } }) } },
		models: [model()],
		api: openAICompletionsApi(),
	});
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
		expect(mergeProviderAttributionHeaders(other, telemetrySettings(true), "session-1")).toBeUndefined();
	});
});

describe("remote catalog", () => {
	it("restores a persisted overlay without network", async () => {
		const provider = withRemoteCatalog(baseProvider());
		let stored: ModelsStoreEntry = {
			models: [model({ id: "remote-model" })],
			checkedAt: 1,
			lastModified: 2,
			etag: "etag",
		};

		await provider.refreshModels?.({
			stored,
			allowNetwork: false,
			signal: new AbortController().signal,
			publish: async (publication) => {
				if (publication.persist) stored = publication.persist;
				publication.update?.();
				return true;
			},
		});

		expect(provider.getModels().some((entry) => entry.id === "remote-model")).toBe(true);
	});

	it("fetches and publishes a remote catalog", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue(
			new Response(JSON.stringify([model({ id: "remote-fetched" })]), {
				status: 200,
				headers: { "last-modified": new Date(10).toUTCString(), etag: "new-etag" },
			}),
		);
		const provider = withRemoteCatalog(baseProvider());
		let stored: ModelsStoreEntry | null | undefined;

		await provider.refreshModels?.({
			allowNetwork: true,
			force: true,
			signal: new AbortController().signal,
			publish: async (publication) => {
				if (publication.persist !== undefined) stored = publication.persist;
				publication.update?.();
				return true;
			},
		});

		expect(provider.getModels().some((entry) => entry.id === "remote-fetched")).toBe(true);
		expect(stored).toMatchObject({ etag: "new-etag" });
	});
});

describe("remote catalog model type", () => {
	it("keeps provider id on remote models", async () => {
		const remote: Model = model({ id: "remote" });
		expect(remote.provider).toBe("faux");
	});
});
