import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { createEventBus } from "../../src/extensions/event-bus.ts";
import { createExtensionRuntime, loadExtensionFromFactory, loadExtensions } from "../../src/extensions/loader.ts";
import { ExtensionRunner } from "../../src/extensions/runner.ts";
import type { Extension, ExtensionError } from "../../src/extensions/types.ts";
import { SessionManager } from "../../src/session/manager.ts";

const dirs: string[] = [];

async function tempDir(prefix = "aer-extension-"): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function createRunner(extensions: Extension[], cwd: string): Promise<ExtensionRunner> {
	const runtime = createExtensionRuntime();
	const sessionManager = SessionManager.inMemory(cwd);
	return new ExtensionRunner(extensions, runtime, cwd, sessionManager, {
		registerProvider: () => {},
		registerNativeProvider: () => {},
		unregisterProvider: () => {},
	});
}

describe("extension loader", () => {
	it("loads a TypeScript extension and registers commands and handlers", async () => {
		const dir = await tempDir();
		const extensionPath = join(dir, "hello.ts");
		await writeFile(
			extensionPath,
			`export default function (pi) {
				pi.on("agent_start", () => {});
				pi.registerCommand("hello", { description: "say hello", handler: async () => {} });
			}`,
		);

		const result = await loadExtensions([extensionPath], dir);

		expect(result.errors).toEqual([]);
		expect(result.extensions).toHaveLength(1);
		expect(result.extensions[0].commands.has("hello")).toBe(true);
		expect(result.extensions[0].handlers.get("agent_start")).toHaveLength(1);
	});

	it("reports invalid modules instead of throwing", async () => {
		const dir = await tempDir();
		const extensionPath = join(dir, "bad.ts");
		await writeFile(extensionPath, "export default 1;");

		const result = await loadExtensions([extensionPath], dir);

		expect(result.extensions).toEqual([]);
		expect(result.errors[0]?.error).toContain("valid factory");
	});

	it("creates an extension from an inline factory", async () => {
		const dir = await tempDir();
		const extension = await loadExtensionFromFactory(
			(pi) => {
				pi.registerTool({
					name: "echo",
					label: "Echo",
					description: "echo input",
					parameters: Type.Object({ text: Type.String() }),
					execute: async (_id, params) => ({ content: [{ type: "text", text: params.text }] }),
				});
			},
			dir,
			createEventBus(),
			createExtensionRuntime(),
		);

		expect(extension.tools.has("echo")).toBe(true);
	});
});

describe("extension runner", () => {
	it("dispatches events to every handler and isolates errors", async () => {
		const dir = await tempDir();
		const seen: string[] = [];
		const extension = await loadExtensionFromFactory(
			(pi) => {
				pi.on("agent_start", () => {
					throw new Error("handler failed");
				});
				pi.on("agent_start", () => {
					seen.push("second");
				});
			},
			dir,
			createEventBus(),
			createExtensionRuntime(),
		);
		const runner = await createRunner([extension], dir);
		const errors: ExtensionError[] = [];
		runner.onError((error) => errors.push(error));

		await runner.emit({ type: "agent_start" });

		expect(seen).toEqual(["second"]);
		expect(errors[0]?.error).toBe("handler failed");
	});

	it("invalidates captured contexts after reload", async () => {
		const dir = await tempDir();
		const runner = await createRunner([], dir);
		const context = runner.createContext();

		runner.invalidate("stale context");

		expect(() => context.cwd).toThrow("stale context");
	});

	it("resolves duplicate command names with suffixes", async () => {
		const dir = await tempDir();
		const first = await loadExtensionFromFactory(
			(pi) => pi.registerCommand("dup", { handler: async () => {} }),
			dir,
			createEventBus(),
			createExtensionRuntime(),
			"<first>",
		);
		const second = await loadExtensionFromFactory(
			(pi) => pi.registerCommand("dup", { handler: async () => {} }),
			dir,
			createEventBus(),
			createExtensionRuntime(),
			"<second>",
		);
		const runner = await createRunner([first, second], dir);

		expect(runner.getRegisteredCommands().map((command) => command.invocationName)).toEqual(["dup:1", "dup:2"]);
	});
});
