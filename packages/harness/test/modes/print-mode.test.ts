import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentSession } from "../../src/agent-session/factory.ts";
import { AgentSessionRuntime } from "../../src/agent-session/runtime.ts";
import type { AgentModelRuntime } from "../../src/agent-session/types.ts";
import { runPrintMode } from "../../src/modes/print-mode.ts";
import { restoreStdout, takeOverStdout } from "../../src/output-guard.ts";
import { SessionManager } from "../../src/session/manager.ts";
import { assistantMessage, model, streamFrom } from "../compaction/fixtures.ts";

const dirs: string[] = [];

async function tempDir(prefix = "aer-print-mode-"): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

afterEach(async () => {
	restoreStdout();
	vi.restoreAllMocks();
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function fakeRuntime(messages = [assistantMessage("reply")]): AgentModelRuntime {
	const stream = streamFrom(messages);
	return {
		getModel: () => model(),
		hasConfiguredAuth: () => true,
		getAuth: async () => undefined,
		streamSimple: (_m, _c, _o) => stream(_m, _c, _o) as never,
	};
}

async function createHost(messages = [assistantMessage("reply")]): Promise<AgentSessionRuntime> {
	const projectDir = await tempDir();
	const agentDir = await tempDir();
	const modelRuntime = fakeRuntime(messages);
	const sessionManager = SessionManager.inMemory(projectDir);
	const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
	const factory = async (options: { projectDir: string; agentDir: string; sessionManager: SessionManager }) =>
		createAgentSession({ ...options, modelRuntime });
	return new AgentSessionRuntime(created.session, created.services, factory);
}

function captureOutput(): { chunks: string[] } {
	const chunks: string[] = [];
	vi.spyOn(process.stdout, "write").mockImplementation(((
		chunk: string | Uint8Array,
		encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
		callback?: (error?: Error | null) => void,
	) => {
		chunks.push(String(chunk));
		const cb = typeof encodingOrCallback === "function" ? encodingOrCallback : callback;
		cb?.();
		return true;
	}) as typeof process.stdout.write);
	vi.spyOn(process.stderr, "write").mockImplementation((() => true) as typeof process.stderr.write);
	takeOverStdout();
	return { chunks };
}

describe("runPrintMode", () => {
	it("prints the final assistant text", async () => {
		const { chunks } = captureOutput();
		const host = await createHost();

		const code = await runPrintMode(host, { mode: "text", initialMessage: "hi" });

		expect(code).toBe(0);
		expect(chunks.join("")).toBe("reply\n");
	});

	it("returns 1 and writes stderr for an aborted assistant message", async () => {
		const { chunks } = captureOutput();
		const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
		const host = await createHost([assistantMessage("", { stopReason: "aborted" })]);

		const code = await runPrintMode(host, { mode: "text", initialMessage: "hi" });

		expect(code).toBe(1);
		expect(chunks.filter((chunk) => chunk.length > 0)).toEqual([]);
		expect(stderr).toHaveBeenCalled();
	});

	it("writes the session header before JSON events", async () => {
		const { chunks } = captureOutput();
		const host = await createHost();

		const code = await runPrintMode(host, { mode: "json", initialMessage: "hi" });

		expect(code).toBe(0);
		const lines = chunks
			.join("")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(lines[0]).toMatchObject({ type: "session" });
		expect(lines.some((event) => event.type === "message_end")).toBe(true);
	});

	it("runs multiple prompts in order", async () => {
		const { chunks } = captureOutput();
		const host = await createHost([assistantMessage("first"), assistantMessage("second")]);

		const code = await runPrintMode(host, { mode: "text", messages: ["one", "two"] });

		expect(code).toBe(0);
		expect(chunks.join("")).toContain("second");
	});
});
