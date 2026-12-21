import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@rook1echan/aer-agent";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentSessionEvent } from "../../src/agent-session/events.ts";
import { AgentSession } from "../../src/agent-session/session.ts";
import type { AgentModelRuntime } from "../../src/agent-session/types.ts";
import { ResourceLoader } from "../../src/resources/loader.ts";
import { SessionManager } from "../../src/session/manager.ts";
import { SettingsManager } from "../../src/settings/manager.ts";
import type { Settings } from "../../src/settings/types.ts";
import { assistantMessage, model, streamFrom, usage } from "../compaction/fixtures.ts";

const dirs: string[] = [];

async function tempDir(prefix = "aer-agent-session-"): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setupStream(
	messages = [assistantMessage("reply")],
	settings: Partial<Settings> = {},
	modelOverrides: Parameters<typeof model>[0] = {},
) {
	const projectDir = await tempDir();
	const agentDir = await tempDir();
	const settingsManager = SettingsManager.inMemory(settings, {}, projectDir, agentDir);
	const modelRuntime: AgentModelRuntime = {
		getModel: () => model(modelOverrides),
		hasConfiguredAuth: () => true,
		getAuth: async () => undefined,
		streamSimple: (_m, _c, _o) => streamFrom(messages)(_m, _c, _o) as never,
	};
	const resourceLoader = new ResourceLoader({ projectDir, agentDir, settings: undefined });
	await resourceLoader.reload();
	const agent = new Agent({ initialState: { model: model(modelOverrides) }, streamFn: streamFrom(messages) });
	const sessionManager = SessionManager.inMemory(projectDir);
	const session = new AgentSession({
		agent,
		sessionManager,
		settingsManager,
		modelRuntime,
		resourceLoader,
		projectDir,
	});
	return { session, sessionManager, settingsManager, projectDir, agentDir };
}

describe("AgentSession", () => {
	it("persists messages and forwards events", async () => {
		const { session, sessionManager } = await setupStream();
		const events: AgentSessionEvent[] = [];
		session.subscribe((event) => {
			events.push(event);
		});

		await session.prompt("hello");

		expect(session.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
		expect(sessionManager.getSessionContext().messages).toHaveLength(2);
		expect(events.some((event) => event.type === "agent_end")).toBe(true);
		expect(events.some((event) => event.type === "agent_settled")).toBe(true);
		expect(events.some((event) => event.type === "entry_appended")).toBe(false);
	});

	it("tracks steering and follow-up queues", async () => {
		const { session } = await setupStream();
		const updates: Array<{ steering: readonly string[]; followUp: readonly string[] }> = [];
		session.subscribe((event) => {
			if (event.type === "queue_update") updates.push(event);
		});

		await session.steer("one");
		await session.followUp("two");

		expect(updates.at(-1)).toEqual({ type: "queue_update", steering: ["one"], followUp: ["two"] });

		const cleared = await session.clearQueue();
		expect(cleared).toEqual({ steering: ["one"], followUp: ["two"] });
		expect(session.pendingMessageCount).toBe(0);
		expect(updates.at(-1)).toEqual({ type: "queue_update", steering: [], followUp: [] });
	});

	it("switches model and thinking level with session entries", async () => {
		const { session, sessionManager } = await setupStream();
		const nextModel = model({ id: "next-model", reasoning: true });

		await session.setModel(nextModel);
		session.setThinkingLevel("high");

		expect(session.model?.id).toBe("next-model");
		expect(session.thinkingLevel).toBe("high");
		expect(sessionManager.getSessionContext().model).toEqual({ provider: "faux", modelId: "next-model" });
		expect(sessionManager.getSessionContext().thinkingLevel).toBe("high");
	});

	it("rejects a model without configured auth", async () => {
		const { session } = await setupStream();
		session.modelRuntime.hasConfiguredAuth = () => false;

		await expect(session.setModel(model({ id: "other" }))).rejects.toThrow("No API key");
	});

	it("reports context usage and stats", async () => {
		const { session } = await setupStream();
		await session.prompt("hello");

		expect(session.getContextUsage()?.tokens).toBeGreaterThan(0);
		const stats = session.getSessionStats();
		expect(stats.totalMessages).toBe(2);
		expect(stats.userMessages).toBe(1);
		expect(stats.assistantMessages).toBe(1);
		expect(stats.tokens.total).toBeGreaterThan(0);
	});

	it("navigates the session tree back to the parent of a user message", async () => {
		const { session, sessionManager } = await setupStream();
		await session.prompt("hello");
		const firstUser = sessionManager.getEntryPath()[0];

		const result = await session.navigateTree(firstUser.id);

		expect(result.editorText).toBe("hello");
		expect(sessionManager.getLeafId()).toBeNull();
		expect(session.messages).toHaveLength(0);
	});

	it("generates a branch summary when navigating with summarize", async () => {
		const { session, sessionManager } = await setupStream([
			assistantMessage("reply"),
			assistantMessage("abandoned branch summary"),
		]);
		await session.prompt("hello");
		const firstUser = sessionManager.getEntryPath()[0];

		const result = await session.navigateTree(firstUser.id, { summarize: true });

		expect(result.summaryEntry).toMatchObject({ type: "branch_summary" });
		expect(sessionManager.getEntryPath().at(-1)).toMatchObject({
			type: "branch_summary",
		});
		expect((sessionManager.getEntryPath().at(-1) as { summary: string }).summary).toContain(
			"abandoned branch summary",
		);
	});

	it("reloads settings and resources without losing active tools", async () => {
		const { session } = await setupStream();
		const before = session.getActiveToolNames();

		await session.reload();

		expect(session.getActiveToolNames()).toEqual(before);
		expect(session.systemPrompt.length).toBeGreaterThan(0);
	});

	it("compacts the session manually", async () => {
		const { session, sessionManager } = await setupStream(
			[
				assistantMessage("one"),
				assistantMessage("two"),
				assistantMessage("summary"),
				assistantMessage("prefix summary"),
			],
			{ compaction: { keepRecentTokens: 1 } },
		);
		await session.prompt("first");
		await session.prompt("second");

		await session.compact();

		expect(sessionManager.getEntryPath().some((entry) => entry.type === "compaction")).toBe(true);
	});

	it("retries a retryable assistant error and emits retry events", async () => {
		const { session } = await setupStream(
			[assistantMessage("first", { stopReason: "error", errorMessage: "server error" }), assistantMessage("second")],
			{ retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 } },
		);
		const events: AgentSessionEvent[] = [];
		session.subscribe((event) => {
			events.push(event);
		});

		await session.prompt("hello");

		expect(events.some((event) => event.type === "auto_retry_start")).toBe(true);
		expect(events.some((event) => event.type === "auto_retry_end" && event.success)).toBe(true);
		expect(session.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "stop" });
	});

	it("compacts automatically after the run reaches the threshold", async () => {
		const { session, sessionManager } = await setupStream(
			[
				assistantMessage("first", { usage: usage(200) }),
				assistantMessage("summary"),
				assistantMessage("prefix summary"),
			],
			{ compaction: { enabled: true, reserveTokens: 10, keepRecentTokens: 1 } },
			{ contextWindow: 100 },
		);

		await session.prompt("hello");

		expect(sessionManager.getEntryPath().some((entry) => entry.type === "compaction")).toBe(true);
	});

	it("recovers from a context overflow by compacting and retrying", async () => {
		const { session, sessionManager } = await setupStream(
			[
				assistantMessage("too long", {
					stopReason: "error",
					errorMessage: "prompt is too long: 200 tokens > 100 maximum",
					usage: usage(200),
				}),
				assistantMessage("summary"),
				assistantMessage("prefix summary"),
				assistantMessage("recovered"),
			],
			{ compaction: { enabled: true, reserveTokens: 10, keepRecentTokens: 1 } },
			{ contextWindow: 100 },
		);
		const events: AgentSessionEvent[] = [];
		session.subscribe((event) => {
			events.push(event);
		});

		await session.prompt("hello");

		const compactionEnd = events.find((event) => event.type === "compaction_end" && event.reason === "overflow");
		expect(compactionEnd).toMatchObject({ aborted: false, willRetry: true });
		expect(sessionManager.getEntryPath().some((entry) => entry.type === "compaction")).toBe(true);
		expect(session.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "stop" });
	});

	it("emits summarization retry events during manual compaction", async () => {
		const { session } = await setupStream(
			[
				assistantMessage("one"),
				assistantMessage("two"),
				assistantMessage("summary attempt failed", {
					stopReason: "error",
					errorMessage: "server error",
				}),
				assistantMessage("summary"),
				assistantMessage("prefix summary"),
			],
			{
				compaction: { keepRecentTokens: 1 },
				retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 },
			},
		);
		await session.prompt("first");
		await session.prompt("second");
		const events: AgentSessionEvent[] = [];
		session.subscribe((event) => {
			events.push(event);
		});

		await session.compact();

		expect(events.some((event) => event.type === "summarization_retry_scheduled")).toBe(true);
		expect(events.some((event) => event.type === "summarization_retry_attempt_start")).toBe(true);
		expect(events.some((event) => event.type === "summarization_retry_finished")).toBe(true);
	});

	it("reports prompt preflight success before the turn completes", async () => {
		const { session } = await setupStream();
		const order: string[] = [];

		const prompt = session.prompt("hello", {
			preflightResult: (success) => order.push(`preflight:${success}`),
		});
		order.push("returned");
		await prompt;

		expect(order[0]).toBe("preflight:true");
	});
});
