import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore, InMemoryModelsStore, type Model } from "@rook1echan/aer-llm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RuntimeCredentialStore } from "../../src/model-runtime/credentials.ts";
import { ModelJson } from "../../src/model-runtime/models-json.ts";
import { FileModelsStore } from "../../src/model-runtime/models-store.ts";
import { ModelRuntime } from "../../src/model-runtime/runtime.ts";
import { model } from "../compaction/fixtures.ts";

const dirs: string[] = [];

async function tempDir(prefix = "aer-model-runtime-"): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

beforeEach(() => {
	process.env.OPENAI_API_KEY = "test-secret";
});

afterEach(async () => {
	delete process.env.OPENAI_API_KEY;
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function writeModelsJson(dir: string, content: unknown): Promise<string> {
	const path = join(dir, "models.json");
	await writeFile(path, JSON.stringify(content), "utf-8");
	return path;
}

describe("ModelJson", () => {
	it("loads providers and deep freezes them", async () => {
		const dir = await tempDir();
		const path = await writeModelsJson(dir, {
			providers: {
				faux: {
					baseUrl: "https://example.test/v1",
					models: [{ id: "custom", api: "openai-completions", contextWindow: 1000, maxTokens: 100 }],
				},
			},
		});

		const config = await ModelJson.load(path);

		expect(config.getProviderIds()).toEqual(["faux"]);
		expect(Object.isFrozen(config.getProvider("faux"))).toBe(true);
		expect(config.getError()).toBeUndefined();
	});

	it("keeps parse errors as diagnostics", async () => {
		const dir = await tempDir();
		const path = join(dir, "models.json");
		await writeFile(path, "{ invalid", "utf-8");

		const config = await ModelJson.load(path);

		expect(config.getProviderIds()).toEqual([]);
		expect(config.getError()).toContain("Failed to parse models.json");
	});
});

describe("FileModelsStore", () => {
	it("writes, reads and deletes entries", async () => {
		const dir = await tempDir();
		const store = new FileModelsStore(join(dir, "models-store.json"));

		await store.write("faux", { models: [model()], checkedAt: 1 });
		expect(await store.read("faux")).toMatchObject({ checkedAt: 1 });
		await store.delete("faux");
		expect(await store.read("faux")).toBeUndefined();
	});

	it("falls back to empty on corrupt files", async () => {
		const dir = await tempDir();
		const path = join(dir, "models-store.json");
		await writeFile(path, "{ broken", "utf-8");

		const store = new FileModelsStore(path);
		expect(await store.read("faux")).toBeUndefined();
	});
});

describe("RuntimeCredentialStore", () => {
	it("overlays runtime keys over stored credentials", async () => {
		const base = new InMemoryCredentialStore();
		await base.write("faux", { type: "api_key", key: "stored" });
		const credentials = new RuntimeCredentialStore(base);

		credentials.setRuntimeApiKey("faux", "runtime");
		expect(await credentials.read("faux")).toEqual({ type: "api_key", key: "runtime" });
		expect(await credentials.list()).toEqual([{ providerId: "faux", type: "api_key" }]);

		credentials.removeRuntimeApiKey("faux");
		expect(await credentials.read("faux")).toEqual({ type: "api_key", key: "stored" });
	});
});

describe("ModelRuntime", () => {
	it("composes models.json and exposes auth snapshots", async () => {
		const dir = await tempDir();
		const path = await writeModelsJson(dir, {
			providers: {
				openai: {
					models: [{ id: "custom", api: "openai-completions", contextWindow: 1000, maxTokens: 100 }],
				},
			},
		});

		const runtime = await ModelRuntime.create({
			agentDir: dir,
			modelsJsonPath: path,
			modelsStore: new InMemoryModelsStore(),
			allowModelNetwork: false,
		});

		expect(runtime.getModel("openai", "custom")?.contextWindow).toBe(1000);
		expect(runtime.getModel("openai", "gpt-4.1-mini")).toBeDefined();
		expect(runtime.hasConfiguredAuth("openai")).toBe(true);
		expect(runtime.getAvailableSnapshot().some((entry) => entry.id === "custom")).toBe(true);
		expect(runtime.getProviderAuthStatus("openai")).toMatchObject({ configured: true });
	});

	it("accepts and removes runtime api keys", async () => {
		const dir = await tempDir();
		const runtime = await ModelRuntime.create({
			agentDir: dir,
			modelsJsonPath: null,
			allowModelNetwork: false,
		});

		await runtime.setRuntimeApiKey("openai", "runtime-key");
		expect(runtime.getProviderAuthStatus("openai")).toEqual({ configured: true, source: "runtime" });
		expect((await runtime.getAuth("openai"))?.auth.apiKey).toBe("runtime-key");

		await runtime.removeRuntimeApiKey("openai");
		expect(runtime.getProviderAuthStatus("openai")).toMatchObject({ configured: true });
	});

	it("registers and unregisters extension providers", async () => {
		const dir = await tempDir();
		const runtime = await ModelRuntime.create({
			agentDir: dir,
			modelsJsonPath: null,
			allowModelNetwork: false,
		});

		runtime.registerProvider("custom", {
			baseUrl: "https://custom.test/v1",
			api: "openai-completions",
			apiKey: "key-from-config",
			models: [
				{
					id: "custom-model",
					name: "Custom",
					reasoning: false,
					input: ["text"],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: 1000,
					maxTokens: 100,
				},
			],
		});

		expect((runtime.getModel("custom", "custom-model") as Model | undefined)?.baseUrl).toBe("https://custom.test/v1");
		runtime.unregisterProvider("custom");
		expect(runtime.getModel("custom", "custom-model")).toBeUndefined();
	});
});
