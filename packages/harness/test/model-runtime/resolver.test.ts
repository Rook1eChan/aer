import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Model } from "@rook1echan/aer-llm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	findInitialModel,
	parseModelPattern,
	resolveModelScopeFromModels,
	restoreModelFromSession,
} from "../../src/model-runtime/resolver.ts";
import { ModelRuntime } from "../../src/model-runtime/runtime.ts";
import { model } from "../compaction/fixtures.ts";

const dirs: string[] = [];

async function tempDir(prefix = "aer-model-resolver-"): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

let runtime: ModelRuntime;

beforeEach(async () => {
	process.env.OPENAI_API_KEY = "test-key";
	runtime = await ModelRuntime.create({
		agentDir: await tempDir(),
		modelsJsonPath: null,
		allowModelNetwork: false,
	});
});

afterEach(async () => {
	delete process.env.OPENAI_API_KEY;
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function models(): Model[] {
	return [
		model({ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" }),
		model({ id: "claude-sonnet-4-5-20250101", name: "Claude Sonnet 4.5 old" }),
		model({ id: "deepseek-v4-flash", name: "DeepSeek Flash", provider: "deepseek" }),
	];
}

describe("model resolver", () => {
	it("parses thinking suffix and prefers aliases", () => {
		const parsed = parseModelPattern("sonnet:high", models());

		expect(parsed.model?.id).toBe("claude-sonnet-4-5");
		expect(parsed.thinkingLevel).toBe("high");
	});

	it("resolves scoped globs", () => {
		const result = resolveModelScopeFromModels(["*sonnet*", "deepseek/*:low"], models());

		expect(result.scopedModels.map((entry) => entry.model.id)).toEqual([
			"claude-sonnet-4-5",
			"claude-sonnet-4-5-20250101",
			"deepseek-v4-flash",
		]);
		expect(result.scopedModels[2].thinkingLevel).toBe("low");
	});

	it("selects settings default in findInitialModel", async () => {
		const result = await findInitialModel({
			scopedModels: [],
			isContinuing: false,
			defaultProvider: "openai",
			defaultModelId: "gpt-4.1-mini",
			modelRuntime: runtime,
		});

		expect(result.model?.id).toBe("gpt-4.1-mini");
	});

	it("falls back when restoring a missing model", async () => {
		const result = await restoreModelFromSession("openai", "missing", undefined, false, runtime);

		expect(result.model?.id).toBe("gpt-4.1-mini");
		expect(result.fallbackMessage).toContain("Could not restore model");
	});
});
