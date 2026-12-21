import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentSession } from "../../src/agent-session/factory.ts";
import { AgentSessionRuntime } from "../../src/agent-session/runtime.ts";
import type { AgentModelRuntime } from "../../src/agent-session/types.ts";
import { createRpcCommandHandler } from "../../src/modes/rpc/rpc-mode.ts";
import type { RpcResponse } from "../../src/modes/rpc/rpc-types.ts";
import { SessionManager } from "../../src/session/manager.ts";
import { assistantMessage, model, streamFrom } from "../compaction/fixtures.ts";

const dirs: string[] = [];

async function tempDir(prefix = "aer-rpc-mode-"): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

afterEach(async () => {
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

async function createHost(): Promise<AgentSessionRuntime> {
	const projectDir = await tempDir();
	const agentDir = await tempDir();
	const modelRuntime = fakeRuntime();
	const sessionManager = SessionManager.inMemory(projectDir);
	const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
	const factory = async (options: { projectDir: string; agentDir: string; sessionManager: SessionManager }) =>
		createAgentSession({ ...options, modelRuntime });
	return new AgentSessionRuntime(created.session, created.services, factory);
}

function setup(host: AgentSessionRuntime) {
	const responses: RpcResponse[] = [];
	const rebinds: number[] = [];
	const handler = createRpcCommandHandler(
		host,
		(value) => {
			if ("type" in value && value.type === "response") responses.push(value as RpcResponse);
		},
		{
			rebind: async () => {
				rebinds.push(1);
			},
		},
	);
	return { handler, responses, rebinds };
}

describe("RPC command handler", () => {
	it("reports session state", async () => {
		const host = await createHost();
		const { handler, responses } = setup(host);

		await handler.handleLine(JSON.stringify({ id: "1", type: "get_state" }));

		expect(responses[0]).toMatchObject({ id: "1", command: "get_state", success: true });
		expect((responses[0] as { data: { sessionId: string } }).data.sessionId).toBe(host.session.sessionId);
	});

	it("sets the model and lists available models", async () => {
		const host = await createHost();
		const { handler, responses } = setup(host);

		await handler.handleLine(JSON.stringify({ id: "1", type: "set_model", provider: "faux", modelId: "faux-model" }));
		await handler.handleLine(JSON.stringify({ id: "2", type: "get_available_models" }));

		expect(responses[0]).toMatchObject({ command: "set_model", success: true });
		expect((responses[1] as unknown as { data: { models: unknown[] } }).data.models).toHaveLength(1);
	});

	it("acknowledges a prompt before the turn completes", async () => {
		const host = await createHost();
		const { handler, responses } = setup(host);

		await handler.handleLine(JSON.stringify({ id: "1", type: "prompt", message: "hello" }));

		expect(responses[0]).toMatchObject({ id: "1", command: "prompt", success: true });
		await new Promise((resolve) => setTimeout(resolve, 50));
	});

	it("returns parse errors without crashing", async () => {
		const host = await createHost();
		const { handler, responses } = setup(host);

		await handler.handleLine("{not json");

		expect(responses[0]).toMatchObject({ command: "parse", success: false });
	});

	it("returns errors for unknown commands", async () => {
		const host = await createHost();
		const { handler, responses } = setup(host);

		await handler.handleLine(JSON.stringify({ id: "1", type: "nope" }));

		expect(responses[0]).toMatchObject({ id: "1", success: false });
		expect((responses[0] as { error: string }).error).toContain("Unknown command");
	});

	it("rebinds after creating a new session", async () => {
		const host = await createHost();
		const { handler, rebinds } = setup(host);

		await handler.handleLine(JSON.stringify({ id: "1", type: "new_session" }));

		expect(rebinds).toHaveLength(1);
	});
});
