import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentSession } from "../../src/agent-session/factory.ts";
import { AgentSessionRuntime } from "../../src/agent-session/runtime.ts";
import { AgentSession } from "../../src/agent-session/session.ts";
import type { AgentModelRuntime } from "../../src/agent-session/types.ts";
import { ModelRuntime } from "../../src/model-runtime/runtime.ts";
import { SessionManager } from "../../src/session/manager.ts";
import { SettingsManager } from "../../src/settings/manager.ts";
import { assistantMessage, model, streamFrom } from "../compaction/fixtures.ts";

const dirs: string[] = [];

async function tempDir(prefix = "aer-session-factory-"): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function fakeRuntime(
	overrides: Partial<AgentModelRuntime> = {},
	messages = [assistantMessage("reply")],
): AgentModelRuntime {
	return {
		getModel: () => model(),
		hasConfiguredAuth: () => true,
		getAuth: async () => undefined,
		streamSimple: (_m, _c, _o) => streamFrom(messages)(_m, _c, _o) as never,
		...overrides,
	};
}

function runtimeFactory(modelRuntime: AgentModelRuntime) {
	return async (options: { projectDir: string; agentDir: string; sessionManager: SessionManager }) =>
		createAgentSession({
			projectDir: options.projectDir,
			agentDir: options.agentDir,
			sessionManager: options.sessionManager,
			modelRuntime,
		});
}

async function createPersistedSession(
	projectDir: string,
	agentDir: string,
	modelRuntime: AgentModelRuntime,
): Promise<{
	session: AgentSession;
	sessionManager: SessionManager;
	services: Awaited<ReturnType<typeof createAgentSession>>["services"];
}> {
	const sessionManager = new SessionManager(projectDir, { sessionDir: join(projectDir, "sessions") });
	const { session, services } = await createAgentSession({
		projectDir,
		agentDir,
		sessionManager,
		modelRuntime,
	});
	await session.prompt("hello");
	return { session, sessionManager, services };
}

describe("createAgentSession", () => {
	it("creates a session with default tools and can prompt", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const sessionManager = SessionManager.inMemory(projectDir);

		const { session } = await createAgentSession({
			projectDir,
			agentDir,
			sessionManager,
			modelRuntime: fakeRuntime(),
			settingsManager: SettingsManager.inMemory({}, {}, projectDir, agentDir),
		});

		expect(session).toBeInstanceOf(AgentSession);
		expect(session.getActiveToolNames()).toEqual(["read", "bash", "edit", "write"]);

		await session.prompt("hello");
		expect(session.messages).toHaveLength(2);
		expect(sessionManager.getSessionContext().messages).toHaveLength(2);
	});

	it("writes initial model and thinking entries for a new session", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const sessionManager = SessionManager.inMemory(projectDir);
		const settingsManager = SettingsManager.inMemory({}, {}, projectDir, agentDir);

		await createAgentSession({
			projectDir,
			agentDir,
			sessionManager,
			modelRuntime: fakeRuntime(),
			settingsManager,
			model: model({ id: "chosen", reasoning: true }),
			thinkingLevel: "high",
		});

		expect(sessionManager.getSessionContext().model).toEqual({ provider: "faux", modelId: "chosen" });
		expect(sessionManager.getSessionContext().thinkingLevel).toBe("high");
		expect(
			sessionManager
				.getEntryPath()
				.filter((entry) => entry.type === "model_change" || entry.type === "thinking_level_change"),
		).toHaveLength(2);
	});

	it("restores the model from the session when auth is configured", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const settingsManager = SettingsManager.inMemory({}, {}, projectDir, agentDir);
		const sessionManager = SessionManager.inMemory(projectDir);
		sessionManager.appendMessage({ role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1 });
		sessionManager.appendModelChange("faux", "restored");

		const { session, modelFallbackMessage } = await createAgentSession({
			projectDir,
			agentDir,
			sessionManager,
			settingsManager,
			modelRuntime: fakeRuntime({
				getModel: (provider, id) => (provider === "faux" && id === "restored" ? model({ id }) : undefined),
			}),
		});

		expect(session.model?.id).toBe("restored");
		expect(modelFallbackMessage).toBeUndefined();
	});

	it("reports a fallback when the restored model has no auth", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const settingsManager = SettingsManager.inMemory({}, {}, projectDir, agentDir);
		const sessionManager = SessionManager.inMemory(projectDir);
		sessionManager.appendMessage({ role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1 });
		sessionManager.appendModelChange("faux", "restored");

		const { modelFallbackMessage } = await createAgentSession({
			projectDir,
			agentDir,
			sessionManager,
			settingsManager,
			modelRuntime: fakeRuntime({
				getModel: (provider, id) => (provider === "faux" && id === "restored" ? model({ id }) : undefined),
				hasConfiguredAuth: () => false,
			}),
		});

		expect(modelFallbackMessage).toContain("Could not restore model faux/restored");
	});

	it("keeps an explicitly restored off thinking level", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const settingsManager = SettingsManager.inMemory({ defaultThinkingLevel: "high" }, {}, projectDir, agentDir);
		const sessionManager = SessionManager.inMemory(projectDir);
		const modelRuntime = fakeRuntime();

		const first = await createAgentSession({
			projectDir,
			agentDir,
			sessionManager,
			settingsManager,
			modelRuntime,
			model: model({ reasoning: true }),
			thinkingLevel: "off",
		});
		await first.session.prompt("hello");

		const second = await createAgentSession({
			projectDir,
			agentDir,
			sessionManager,
			settingsManager,
			modelRuntime,
		});

		expect(second.session.thinkingLevel).toBe("off");
	});

	it("uses a real ModelRuntime to resolve the settings default", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const previous = process.env.OPENAI_API_KEY;
		process.env.OPENAI_API_KEY = "test-key";
		try {
			const modelRuntime = await ModelRuntime.create({ agentDir, allowModelNetwork: false });
			const settingsManager = SettingsManager.inMemory(
				{ defaultProvider: "openai", defaultModel: "gpt-4.1-mini" },
				{},
				projectDir,
				agentDir,
			);

			const { session } = await createAgentSession({
				projectDir,
				agentDir,
				settingsManager,
				sessionManager: SessionManager.inMemory(projectDir),
				modelRuntime,
			});

			expect(session.model?.id).toBe("gpt-4.1-mini");
		} finally {
			if (previous === undefined) delete process.env.OPENAI_API_KEY;
			else process.env.OPENAI_API_KEY = previous;
		}
	});

	it("respects the tool allowlist and noTools modes", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const settingsManager = SettingsManager.inMemory({}, {}, projectDir, agentDir);

		const allowed = await createAgentSession({
			projectDir,
			agentDir,
			settingsManager,
			sessionManager: SessionManager.inMemory(projectDir),
			modelRuntime: fakeRuntime(),
			tools: ["read"],
		});
		expect(allowed.session.getActiveToolNames()).toEqual(["read"]);
		allowed.session.setActiveToolsByName(["bash"]);
		expect(allowed.session.getActiveToolNames()).toEqual([]);

		const noBuiltin = await createAgentSession({
			projectDir,
			agentDir,
			settingsManager,
			sessionManager: SessionManager.inMemory(projectDir),
			modelRuntime: fakeRuntime(),
			noTools: "builtin",
		});
		expect(noBuiltin.session.getActiveToolNames()).toEqual([]);
	});
});

describe("AgentSessionRuntime", () => {
	it("replaces the current session with a new one and rebinds", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const settingsManager = SettingsManager.inMemory({}, {}, projectDir, agentDir);
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime, settingsManager });

		const runtime = new AgentSessionRuntime(created.session, created.services, runtimeFactory(modelRuntime));
		const rebound: AgentSession[] = [];
		runtime.setRebindSession((session) => {
			rebound.push(session);
		});
		const before = runtime.session.sessionId;

		await runtime.newSession();

		expect(runtime.session.sessionId).not.toBe(before);
		expect(runtime.projectDir).toBe(projectDir);
		expect(rebound).toEqual([runtime.session]);
	});

	it("switches to a session in another project using the header projectDir", async () => {
		const projectA = await tempDir();
		const projectB = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const first = await createPersistedSession(projectA, agentDir, modelRuntime);
		const second = await createPersistedSession(projectB, agentDir, modelRuntime);

		const runtime = new AgentSessionRuntime(first.session, first.services, runtimeFactory(modelRuntime));

		await runtime.switchSession(second.session.sessionFile!);

		expect(runtime.projectDir).toBe(projectB);
		expect(runtime.session.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
	});

	it("forks before a user message into a new session", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const persisted = await createPersistedSession(projectDir, agentDir, modelRuntime);
		const runtime = new AgentSessionRuntime(persisted.session, persisted.services, runtimeFactory(modelRuntime));
		const [userEntry] = runtime.session.getUserMessagesForForking();

		const result = await runtime.fork(userEntry.entryId);

		expect(result.cancelled).toBe(false);
		expect(result.selectedText).toBe("hello");
		expect(runtime.session.messages).toHaveLength(0);
		expect(runtime.session.sessionManager.getHeader()?.parentSession).toBe(persisted.session.sessionFile);
	});

	it("cancels a session switch when the extension host requests it", async () => {
		const projectA = await tempDir();
		const projectB = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const first = await createPersistedSession(projectA, agentDir, modelRuntime);
		const second = await createPersistedSession(projectB, agentDir, modelRuntime);
		const host = {
			hasHandlers: (eventType: string) => eventType === "session_before_switch",
			emitExtensionEvent: async <T>() => ({ cancel: true }) as T,
		};
		const created = await createAgentSession({
			projectDir: projectA,
			agentDir,
			sessionManager: first.sessionManager,
			modelRuntime,
			extensionHost: host,
		});
		const runtime = new AgentSessionRuntime(created.session, created.services, runtimeFactory(modelRuntime));
		const before = runtime.session.sessionId;

		const result = await runtime.switchSession(second.session.sessionFile!);

		expect(result.cancelled).toBe(true);
		expect(runtime.session.sessionId).toBe(before);
		expect(runtime.projectDir).toBe(projectA);
	});

	it("imports a JSONL file and restores its projectDir", async () => {
		const projectA = await tempDir();
		const projectB = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const first = await createPersistedSession(projectA, agentDir, modelRuntime);
		const second = await createPersistedSession(projectB, agentDir, modelRuntime);
		const exportedPath = first.session.exportToJsonl(join(projectA, "export.jsonl"));

		const runtime = new AgentSessionRuntime(second.session, second.services, runtimeFactory(modelRuntime));

		await runtime.importFromJsonl(exportedPath);

		expect(runtime.projectDir).toBe(projectA);
		expect(runtime.session.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
	});
});
