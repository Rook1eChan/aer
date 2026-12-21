import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentSession } from "../../src/agent-session/factory.ts";
import type { AgentExtensionHost, AgentModelRuntime } from "../../src/agent-session/types.ts";
import { SessionManager } from "../../src/session/manager.ts";
import { assistantMessage, model, streamFrom } from "../compaction/fixtures.ts";

const dirs: string[] = [];

async function tempDir(prefix = "aer-extension-hooks-"): Promise<string> {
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
		streamSimple: (_model, _context, _options) => stream(_model, _context, _options) as never,
	};
}

async function createSession(extensionHost: AgentExtensionHost) {
	const projectDir = await tempDir();
	const agentDir = await tempDir();
	return createAgentSession({
		projectDir,
		agentDir,
		sessionManager: SessionManager.inMemory(projectDir),
		modelRuntime: fakeRuntime(),
		extensionHost,
	});
}

describe("AgentSession extension hooks", () => {
	it("transforms input before it reaches the agent", async () => {
		const host: AgentExtensionHost = {
			emitInput: async (text) => ({ action: "transform", text: `transformed:${text}` }),
		};
		const { session } = await createSession(host);

		await session.prompt("hello");

		const userMessage = session.messages.find((message) => message.role === "user");
		expect(userMessage).toMatchObject({ content: [{ type: "text", text: "transformed:hello" }] });
	});

	it("stops when an input handler marks the message handled", async () => {
		const host: AgentExtensionHost = { emitInput: async () => ({ action: "handled" }) };
		const { session } = await createSession(host);
		const preflight = vi.fn();

		await session.prompt("hello", { preflightResult: preflight });

		expect(preflight).toHaveBeenCalledWith(true);
		expect(session.messages).toHaveLength(0);
	});

	it("injects custom messages returned by before_agent_start", async () => {
		const host: AgentExtensionHost = {
			emitBeforeAgentStart: async () => ({
				messages: [{ customType: "notice", content: [{ type: "text", text: "injected" }], display: true }],
				systemPrompt: "custom prompt",
			}),
		};
		const { session } = await createSession(host);

		await session.prompt("hello");

		const custom = session.messages.find((message) => message.role === "custom");
		expect(custom).toMatchObject({ customType: "notice" });
		expect(session.agent.state.systemPrompt).toBe("custom prompt");
	});

	it("blocks tool calls through the extension hook", async () => {
		const host: AgentExtensionHost = {
			beforeToolCall: async () => ({ block: true, reason: "not allowed" }),
		};
		const { session } = await createSession(host);
		const beforeToolCall = session.agent.beforeToolCall;

		const result = await beforeToolCall?.({
			assistantMessage: assistantMessage(""),
			toolCall: { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "rm -rf /" } },
			args: { command: "rm -rf /" },
			context: {} as never,
		});

		expect(result).toEqual({ block: true, reason: "not allowed" });
	});

	it("registers extension tools in the session registry", async () => {
		const host: AgentExtensionHost = {
			getTools: () => [
				{
					name: "extension_tool",
					label: "Extension Tool",
					description: "from extension",
					parameters: { type: "object", properties: {} },
					execute: async () => ({ content: [] }),
				},
			],
		};
		const { session } = await createSession(host);

		expect(session.getActiveToolNames()).toContain("extension_tool");
	});
});
