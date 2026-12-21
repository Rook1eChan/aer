import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProvider, envApiKeyAuth, openAICompletionsApi } from "@rook1echan/aer-llm";
import { afterEach, describe, expect, it } from "vitest";
import { ModelJson } from "../../src/model-runtime/models-json.ts";
import { composeModelProvider } from "../../src/model-runtime/provider-composer.ts";
import { model } from "../compaction/fixtures.ts";

const dirs: string[] = [];

async function tempDir(prefix = "aer-provider-composer-"): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function baseProvider() {
	return createProvider({
		id: "faux",
		name: "Faux",
		baseUrl: "https://base.test/v1",
		auth: { apiKey: envApiKeyAuth("Faux key", ["FAUX_API_KEY"]) },
		models: [model()],
		api: openAICompletionsApi(),
	});
}

async function configWith(providers: unknown): Promise<ModelJson> {
	const dir = await tempDir();
	const path = join(dir, "models.json");
	await writeFile(path, JSON.stringify({ providers }), "utf-8");
	return ModelJson.load(path);
}

describe("composeModelProvider", () => {
	it("applies models.json models, overrides and headers", async () => {
		const config = await configWith({
			faux: {
				baseUrl: "https://override.test/v1",
				headers: { "x-provider": "yes" },
				models: [{ id: "extra", name: "Extra", api: "openai-completions" }],
				modelOverrides: {
					"faux-model": { name: "Renamed", contextWindow: 4242 },
				},
			},
		});

		const provider = composeModelProvider("faux", baseProvider(), config, undefined);
		const base = provider.getModels().find((entry) => entry.id === "faux-model");
		const extra = provider.getModels().find((entry) => entry.id === "extra");

		expect(base?.name).toBe("Renamed");
		expect(base?.contextWindow).toBe(4242);
		expect(base?.baseUrl).toBe("https://override.test/v1");
		expect(extra).toMatchObject({ id: "extra", provider: "faux", baseUrl: "https://override.test/v1" });
	});

	it("composes extension models and auth", async () => {
		const config = await configWith({});
		const provider = composeModelProvider("faux", baseProvider(), config, {
			name: "Extension Faux",
			baseUrl: "https://extension.test/v1",
			apiKey: "extension-key",
			api: "openai-completions",
			authHeader: true,
			models: [
				{
					id: "extension-model",
					name: "Extension Model",
					reasoning: false,
					input: ["text"],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: 1000,
					maxTokens: 100,
				},
			],
		});

		expect(provider.name).toBe("Extension Faux");
		expect(provider.getModels().some((entry) => entry.id === "extension-model")).toBe(true);

		const auth = await provider.auth.apiKey?.resolve({
			ctx: { env: async () => undefined, fileExists: async () => false },
			signal: new AbortController().signal,
		});
		expect(auth?.auth.headers?.Authorization).toBe("Bearer extension-key");
	});
});
