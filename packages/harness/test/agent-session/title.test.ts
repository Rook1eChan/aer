import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@rook1echan/aer-agent";
import { type AssistantMessage, AssistantMessageEventStream, type Model } from "@rook1echan/aer-llm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSessionEvent } from "../../src/agent-session/events.ts";
import { AgentSession } from "../../src/agent-session/session.ts";
import type { AgentModelRuntime } from "../../src/agent-session/types.ts";
import { ResourceLoader } from "../../src/resources/loader.ts";
import { SessionManager } from "../../src/session/manager.ts";
import { SettingsManager } from "../../src/settings/manager.ts";
import { assistantMessage, model, streamFrom } from "../compaction/fixtures.ts";

const dirs: string[] = [];

async function tempDir(prefix = "aer-session-title-"): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface TitleCall {
	systemPrompt: string | undefined;
	messageText: string;
	reasoning: string | undefined;
}

async function createSession(
	options: {
		modelOverrides?: Partial<Model>;
		titleStream?: () => AssistantMessageEventStream;
		mainStream?: () => AssistantMessageEventStream;
	} = {},
) {
	const projectDir = await tempDir();
	const agentDir = await tempDir();
	const settingsManager = SettingsManager.inMemory({}, {}, projectDir, agentDir);
	const calls: TitleCall[] = [];
	const modelRuntime: AgentModelRuntime = {
		getModel: () => model(options.modelOverrides),
		hasConfiguredAuth: () => true,
		getAuth: async () => undefined,
		streamSimple: (_model, context, streamOptions) => {
			const first = context.messages[0];
			const messageText =
				first && typeof first.content === "string"
					? first.content
					: first && Array.isArray(first.content)
						? first.content
								.filter((block): block is { type: "text"; text: string } => block.type === "text")
								.map((block) => block.text)
								.join("")
						: "";
			calls.push({
				systemPrompt: context.systemPrompt,
				messageText,
				reasoning: streamOptions?.reasoning,
			});
			const stream = options.titleStream?.() ?? new AssistantMessageEventStream();
			if (!options.titleStream) stream.end(assistantMessage("Generated title"));
			return stream as never;
		},
	};
	const resourceLoader = new ResourceLoader({ projectDir, agentDir, settings: undefined });
	await resourceLoader.reload();
	const streamFn = options.mainStream ?? streamFrom([assistantMessage("reply")]);
	const agent = new Agent({
		initialState: { model: model(options.modelOverrides) },
		streamFn: streamFn as never,
	});
	const sessionManager = SessionManager.inMemory(projectDir);
	const session = new AgentSession({
		agent,
		sessionManager,
		settingsManager,
		modelRuntime,
		resourceLoader,
		projectDir,
	});
	return { session, sessionManager, calls };
}

describe("session title generation", () => {
	it("generates a title in parallel for interactive prompts", async () => {
		let endTitle: ((message: AssistantMessage) => void) | undefined;
		let endMain: ((message: AssistantMessage) => void) | undefined;
		const { session, sessionManager, calls } = await createSession({
			titleStream: () => {
				const stream = new AssistantMessageEventStream();
				endTitle = (message) => stream.end(message);
				return stream;
			},
			mainStream: () => {
				const stream = new AssistantMessageEventStream();
				endMain = (message) => stream.end(message);
				return stream;
			},
		});
		const events: AgentSessionEvent[] = [];
		session.subscribe((event) => {
			events.push(event);
		});

		const promptPromise = session.prompt("hello", { source: "interactive" });
		await vi.waitFor(() => expect(endTitle).toBeDefined());
		await vi.waitFor(() => expect(endMain).toBeDefined());
		expect(calls[0]?.systemPrompt).toContain("You name conversations");
		expect(calls[0]?.messageText).toContain("<message>\nhello\n</message>");
		expect(calls[0]?.reasoning).toBeUndefined();

		// Main agent finishes while the title request is still pending.
		endMain?.(assistantMessage("reply"));
		await promptPromise;
		expect(session.sessionName).toBeUndefined();

		endTitle?.(assistantMessage("Generated title\nignored second line"));
		await vi.waitFor(() => expect(session.sessionName).toBe("Generated title"));
		expect(sessionManager.getSessionName()).toBe("Generated title");
		expect(events.some((event) => event.type === "session_info_changed" && event.name === "Generated title")).toBe(
			true,
		);
	});

	it("keeps a manual rename made while generation is in flight", async () => {
		let endTitle: ((message: AssistantMessage) => void) | undefined;
		const { session } = await createSession({
			titleStream: () => {
				const stream = new AssistantMessageEventStream();
				endTitle = (message) => stream.end(message);
				return stream;
			},
		});

		await session.prompt("hello", { source: "interactive" });
		await vi.waitFor(() => expect(endTitle).toBeDefined());

		session.setSessionName("Manual title");
		endTitle?.(assistantMessage("Generated title"));
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(session.sessionName).toBe("Manual title");
	});

	it("uses the lowest thinking level for reasoning models without off", async () => {
		const { session, calls } = await createSession({
			modelOverrides: { reasoning: true, thinkingLevelMap: { off: null } },
		});
		await session.prompt("hello", { source: "interactive" });
		await vi.waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]?.reasoning).toBe("minimal");
	});

	it("skips non-interactive prompts and already named sessions", async () => {
		const { session, calls } = await createSession();
		await session.prompt("hello");
		expect(calls).toHaveLength(0);

		await session.prompt("hello", { source: "interactive" });
		await vi.waitFor(() => expect(session.sessionName).toBe("Generated title"));
		await session.prompt("again", { source: "interactive" });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(calls).toHaveLength(1);
	});
});
