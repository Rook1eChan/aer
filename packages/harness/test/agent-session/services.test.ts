import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentSessionServices } from "../../src/agent-session/services.ts";
import type { AgentModelRuntime } from "../../src/agent-session/types.ts";
import { SettingsManager } from "../../src/settings/manager.ts";
import { model } from "../compaction/fixtures.ts";

const dirs: string[] = [];

async function tempDir(prefix = "aer-session-services-"): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function fakeRuntime(): AgentModelRuntime {
	return {
		getModel: () => model(),
		hasConfiguredAuth: () => true,
		getAuth: async () => undefined,
		streamSimple: () => {
			throw new Error("not used");
		},
	};
}

describe("createAgentSessionServices", () => {
	it("creates settings, model runtime and resource loader", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const settingsManager = SettingsManager.inMemory({}, {}, projectDir, agentDir);

		const services = await createAgentSessionServices({ projectDir, agentDir, settingsManager, modelRuntime });

		expect(services).toMatchObject({ projectDir, agentDir, settingsManager, modelRuntime });
		expect(services.resourceLoader).toBeDefined();
		expect(services.diagnostics).toEqual([]);
	});

	it("reuses an injected resource loader", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const settingsManager = SettingsManager.inMemory({}, {}, projectDir, agentDir);
		const first = await createAgentSessionServices({
			projectDir,
			agentDir,
			settingsManager,
			modelRuntime: fakeRuntime(),
		});

		const second = await createAgentSessionServices({
			projectDir,
			agentDir,
			settingsManager,
			modelRuntime: fakeRuntime(),
			resourceLoader: first.resourceLoader,
		});

		expect(second.resourceLoader).toBe(first.resourceLoader);
	});

	it("creates a real ModelRuntime by default", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const settingsManager = SettingsManager.inMemory({}, {}, projectDir, agentDir);

		const services = await createAgentSessionServices({ projectDir, agentDir, settingsManager });

		expect(services.modelRuntime.getModel("missing", "model")).toBeUndefined();
	});
});
