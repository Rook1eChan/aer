import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Terminal } from "@rook1echan/aer-tui";
import { Spacer, stripTerminalSequences, Text } from "@rook1echan/aer-tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentSession } from "../../src/agent-session/factory.ts";
import { AgentSessionRuntime } from "../../src/agent-session/runtime.ts";
import type { AgentModelRuntime } from "../../src/agent-session/types.ts";
import { VERSION } from "../../src/config.ts";
import { ActivityGroupComponent } from "../../src/modes/interactive/components/activity-group.ts";
import { AssistantMessageComponent } from "../../src/modes/interactive/components/assistant-message.ts";
import type { CustomEditor } from "../../src/modes/interactive/components/custom-editor.ts";
import { ToolExecutionComponent } from "../../src/modes/interactive/components/tool-execution.ts";
import { UpdateNoticeComponent } from "../../src/modes/interactive/components/update-notice.ts";
import { UserMessageComponent } from "../../src/modes/interactive/components/user-message.ts";
import { InteractiveMode } from "../../src/modes/interactive/interactive-mode.ts";
import { SessionManager } from "../../src/session/manager.ts";
import type { Verbosity } from "../../src/settings/types.ts";
import { assistantMessage, model, streamFrom } from "../compaction/fixtures.ts";

const dirs: string[] = [];

async function tempDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "aer-interactive-"));
	dirs.push(dir);
	return dir;
}

afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function fakeTerminal(): Terminal {
	return {
		start: () => {},
		stop: () => {},
		drainInput: async () => {},
		write: () => {},
		get columns() {
			return 80;
		},
		get rows() {
			return 24;
		},
		get kittyProtocolActive() {
			return false;
		},
		moveBy: () => {},
		hideCursor: () => {},
		showCursor: () => {},
		clearLine: () => {},
		clearFromCursor: () => {},
		clearScreen: () => {},
		setTitle: () => {},
		setProgress: () => {},
	};
}

async function createModeWithToolConversation(options: { verbosity?: Verbosity; toolResult?: string } = {}): Promise<{
	mode: InteractiveMode;
	host: AgentSessionRuntime;
}> {
	const projectDir = await tempDir();
	const agentDir = await tempDir();
	const modelRuntime = fakeRuntime();
	const sessionManager = SessionManager.inMemory(projectDir);
	sessionManager.appendMessage({ role: "user", content: "do it", timestamp: 1 });
	const toolAssistant = {
		...assistantMessage(""),
		content: [
			{ type: "thinking" as const, thinking: "secret thoughts" },
			{ type: "toolCall" as const, id: "call-1", name: "read", arguments: { path: "a.txt" } },
			{ type: "toolCall" as const, id: "call-2", name: "bash", arguments: { command: "echo hi" } },
		],
		timestamp: 2,
	};
	sessionManager.appendMessage(toolAssistant);
	sessionManager.appendMessage({
		role: "toolResult",
		toolCallId: "call-1",
		toolName: "read",
		content: [{ type: "text", text: options.toolResult ?? "result one" }],
		isError: false,
		timestamp: 3,
	});
	sessionManager.appendMessage({
		role: "toolResult",
		toolCallId: "call-2",
		toolName: "bash",
		content: [{ type: "text", text: "result two" }],
		isError: false,
		timestamp: 4,
	});
	sessionManager.appendMessage(assistantMessage("final answer", { timestamp: 5 }));
	const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
	if (options.verbosity) created.session.settingsManager.setVerbosity(options.verbosity);
	const host = new AgentSessionRuntime(created.session, created.services, async (runtimeOptions) =>
		createAgentSession({ ...runtimeOptions, modelRuntime }),
	);
	const mode = new InteractiveMode(host, {
		terminal: fakeTerminal(),
		tuiMode: "regular",
	});
	await mode.init();
	(mode as unknown as { rebuildTranscript(): void }).rebuildTranscript();
	return { mode, host };
}

function screenChildren(mode: InteractiveMode): unknown[] {
	return (mode as unknown as { documentContainer: { children: unknown[] } }).documentContainer.children;
}

function fakeRuntime(): AgentModelRuntime {
	const stream = streamFrom([assistantMessage("reply")]);
	return {
		getModel: () => model(),
		hasConfiguredAuth: () => true,
		getAuth: async () => undefined,
		streamSimple: (_model, _context, _options) => stream(_model, _context, _options) as never,
	};
}

describe("InteractiveMode", () => {
	it("mounts and stops without a real TTY", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		const mode = new InteractiveMode(host, { terminal: fakeTerminal(), tuiMode: "regular" });

		await mode.init();
		mode.stop();

		expect(host.session).toBe(created.session);
	});

	it("wires editor keybindings and clears the editor on Ctrl+C", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		const mode = new InteractiveMode(host, { terminal: fakeTerminal(), tuiMode: "regular" });
		await mode.init();
		const editor = (mode as unknown as { editor: CustomEditor }).editor;

		expect(editor.onCtrlD).toBeTypeOf("function");
		expect(editor.onEscape).toBeTypeOf("function");
		expect(editor.onPasteImage).toBeTypeOf("function");
		for (const action of [
			"app.clear",
			"app.suspend",
			"app.thinking.cycle",
			"app.model.cycleForward",
			"app.model.cycleBackward",
			"app.model.select",
			"app.thinking.toggle",
			"app.editor.external",
			"app.message.copy",
			"app.message.followUp",
			"app.message.dequeue",
			"app.session.new",
			"app.session.tree",
			"app.session.resume",
		] as const) {
			expect(editor.actionHandlers.has(action)).toBe(true);
		}
		expect(editor.actionHandlers.has("app.tools.expand" as never)).toBe(false);

		editor.setText("draft");
		editor.handleInput("\x03");
		expect(editor.getText()).toBe("");
		mode.stop();
	});

	it("fills the fullscreen viewport and provides slash command completion", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		const mode = new InteractiveMode(host, { terminal: fakeTerminal(), tuiMode: "fullscreen" });
		await mode.init();

		const tui = (
			mode as unknown as { tui: { renderNow(force?: boolean): void; currentLayout?: { lines: string[] } } }
		).tui;
		tui.renderNow(true);
		expect(tui.currentLayout?.lines.length).toBe(24);

		const editor = (mode as unknown as { editor: CustomEditor }).editor;
		const provider = (
			editor as unknown as {
				autocompleteProvider: {
					getSuggestions(
						lines: string[],
						line: number,
						col: number,
						options: { signal: AbortSignal },
					): Promise<{ items: Array<{ value: string }> } | null>;
				};
			}
		).autocompleteProvider;
		const suggestions = await provider.getSuggestions(["/"], 0, 1, { signal: new AbortController().signal });
		const values = suggestions?.items.map((item) => item.value) ?? [];
		for (const command of [
			"session",
			"status",
			"settings",
			"model",
			"tree",
			"thinking",
			"scoped-models",
			"export",
			"import",
			"copy",
			"name",
			"session",
			"fork",
			"clone",
			"trust",
			"login",
			"logout",
			"new",
			"compact",
			"reload",
			"quit",
		]) {
			expect(values).toContain(command);
		}
		expect(values).not.toContain("help");
		expect(values).not.toContain("share");
		expect(values).not.toContain("hotkeys");
		expect(values.indexOf("session")).toBeLessThan(values.indexOf("settings"));
		const se = await provider.getSuggestions(["/se"], 0, 3, { signal: new AbortController().signal });
		expect(se?.items[0]?.value).toBe("session");
		expect(values).not.toContain("changelog");
		mode.stop();
	});

	it("offers model and thinking argument completions", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		const mode = new InteractiveMode(host, { terminal: fakeTerminal(), tuiMode: "regular" });
		await mode.init();
		const editor = (mode as unknown as { editor: CustomEditor }).editor;
		const provider = (
			editor as unknown as {
				autocompleteProvider: {
					getSuggestions(
						lines: string[],
						line: number,
						col: number,
						options: { signal: AbortSignal },
					): Promise<{ items: Array<{ value: string }> } | null>;
				};
			}
		).autocompleteProvider;
		const modelArgs = await provider.getSuggestions(["/model "], 0, 7, {
			signal: new AbortController().signal,
		});
		const currentModel = host.session.model;
		expect(currentModel).toBeDefined();
		expect(modelArgs?.items[0]?.value).toBe(`${currentModel?.provider}/${currentModel?.id}`);
		const thinkingArgs = await provider.getSuggestions(["/thinking "], 0, 10, {
			signal: new AbortController().signal,
		});
		expect(thinkingArgs?.items.map((item) => item.value)).toContain("off");
		mode.stop();
	});

	it("restores the editor after closing a selector", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		const mode = new InteractiveMode(host, { terminal: fakeTerminal(), tuiMode: "regular" });
		await mode.init();
		const internals = mode as unknown as {
			editor: CustomEditor;
			editorSlot: { children: unknown[] };
			openModelSelector(): void;
			tui: { getFocusedComponent(): { handleInput?(data: string): void } | null };
		};
		internals.openModelSelector();
		expect(internals.editorSlot.children[1]).not.toBe(internals.editor);

		internals.tui.getFocusedComponent()?.handleInput?.("\x1b");
		expect(internals.editorSlot.children[1]).toBe(internals.editor);
		mode.stop();
	});

	it("closes the settings selector on escape", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		const mode = new InteractiveMode(host, { terminal: fakeTerminal(), tuiMode: "regular" });
		await mode.init();
		const internals = mode as unknown as {
			editor: CustomEditor;
			editorSlot: { children: unknown[] };
			openSettingsSelector(): void;
			tui: { getFocusedComponent(): { handleInput?(data: string): void } | null };
		};
		internals.openSettingsSelector();
		expect(internals.editorSlot.children[1]).not.toBe(internals.editor);

		internals.tui.getFocusedComponent()?.handleInput?.("\x1b");
		expect(internals.editorSlot.children[1]).toBe(internals.editor);
		mode.stop();
	});

	it("cancels choice overlays on escape", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		const mode = new InteractiveMode(host, { terminal: fakeTerminal(), tuiMode: "regular" });
		await mode.init();
		const internals = mode as unknown as {
			requestChoice(title: string, items: Array<{ value: string; label: string }>): Promise<string | undefined>;
			tui: { getFocusedComponent(): { handleInput?(data: string): void } | null };
		};
		const pending = internals.requestChoice("Pick", [{ value: "a", label: "a" }]);
		internals.tui.getFocusedComponent()?.handleInput?.("\x1b");
		await expect(pending).resolves.toBeUndefined();
		mode.stop();
	});

	it("writes statuses to the transcript and coalesces consecutive ones", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		const mode = new InteractiveMode(host, { terminal: fakeTerminal(), tuiMode: "regular" });
		await mode.init();
		const internals = mode as unknown as {
			documentContainer: { children: unknown[] };
			statusContainer: { children: unknown[] };
			showStatus(message: string): void;
			showError(message: string): void;
		};
		const before = internals.documentContainer.children.length;
		internals.showStatus("first");
		internals.showStatus("second");
		expect(internals.documentContainer.children.length).toBe(before + 2);
		internals.showError("third");
		expect(internals.documentContainer.children.length).toBe(before + 4);
		expect(internals.statusContainer.children.length).toBe(0);
		mode.stop();
	});

	it("adds a spacer before subsequent user messages", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		const mode = new InteractiveMode(host, { terminal: fakeTerminal(), tuiMode: "regular" });
		await mode.init();
		const internals = mode as unknown as {
			documentContainer: { children: unknown[] };
			handleEvent(event: unknown): Promise<void>;
		};
		const before = internals.documentContainer.children.length;
		await internals.handleEvent({ type: "message_start", message: { role: "user", content: "one" } });
		const afterFirst = internals.documentContainer.children.length;
		expect(afterFirst).toBeGreaterThan(before);
		await internals.handleEvent({ type: "message_start", message: { role: "user", content: "two" } });
		expect(internals.documentContainer.children.length).toBe(afterFirst + 2);
		expect(internals.documentContainer.children[afterFirst]).toBeInstanceOf(Spacer);
		mode.stop();
	});

	it("starts a new session and announces it", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		const mode = new InteractiveMode(host, { terminal: fakeTerminal(), tuiMode: "regular" });
		await mode.init();
		const internals = mode as unknown as {
			documentContainer: { children: unknown[] };
			handleCommand(line: string): Promise<void>;
		};
		const beforeId = host.session.sessionId;
		await internals.handleCommand("new");
		expect(host.session.sessionId).not.toBe(beforeId);
		const last = internals.documentContainer.children.at(-1);
		expect(last).toBeInstanceOf(Text);
		expect((last as Text).render(80).join("")).toContain("New session started");
		mode.stop();
	});

	it("rebuilds the transcript from session entries", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		sessionManager.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
		sessionManager.appendMessage(assistantMessage("reply"));
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		const mode = new InteractiveMode(host, { terminal: fakeTerminal(), tuiMode: "regular" });
		await mode.init();
		const internals = mode as unknown as {
			documentContainer: { children: unknown[] };
			rebuildTranscript(): void;
		};
		internals.rebuildTranscript();
		const children = internals.documentContainer.children;
		expect(children.some((child) => child instanceof UserMessageComponent)).toBe(true);
		expect(children.some((child) => child instanceof AssistantMessageComponent)).toBe(true);
		mode.stop();
	});

	it("switches TUI mode without rebuilding components", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		const mode = new InteractiveMode(host, { terminal: fakeTerminal(), tuiMode: "fullscreen" });
		await mode.init();
		const internals = mode as unknown as {
			renderer: { mode: "regular" | "fullscreen" };
			editor: CustomEditor;
			switchTuiMode(mode: "regular" | "fullscreen"): boolean;
		};
		const editor = internals.editor;
		expect(internals.renderer.mode).toBe("fullscreen");
		expect(internals.switchTuiMode("regular")).toBe(true);
		expect(internals.renderer.mode).toBe("regular");
		expect(internals.editor).toBe(editor);
		expect(internals.switchTuiMode("fullscreen")).toBe(true);
		expect(internals.renderer.mode).toBe("fullscreen");
		mode.stop();
	});

	it("renders a static startup header without expanded state", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		const mode = new InteractiveMode(host, { terminal: fakeTerminal(), tuiMode: "regular" });
		await mode.init();
		const internals = mode as unknown as {
			headerContainer: { children: Array<{ render(width: number): string[] }> };
		};
		const header = internals.headerContainer.children.map((child) => child.render(120).join("\n")).join("\n");
		expect(header).toContain("aer");
		expect(header).toContain("█████╗");
		expect(header).toContain("██████╗");
		expect(header).toContain("/ commands");
		expect(header).not.toContain("to interrupt");
		expect(header).not.toContain("to cycle thinking level");
		mode.stop();
	});

	it("keeps the startup header independent of verbosity", async () => {
		const { mode } = await createModeWithToolConversation({ verbosity: "high" });
		const internals = mode as unknown as {
			headerContainer: { children: Array<{ render(width: number): string[] }> };
		};
		const renderHeader = () =>
			internals.headerContainer.children.map((child) => child.render(120).join("\n")).join("\n");
		const initial = renderHeader();
		expect(initial).toContain("/ commands");
		expect(initial).not.toContain("to interrupt");

		mode.setVerbosity("low");
		mode.setVerbosity("high");
		expect(renderHeader()).toBe(initial);
		mode.stop();
	});

	it("folds thinking and tools into an activity group whose tools stay collapsed when expanded", async () => {
		const { mode } = await createModeWithToolConversation();
		const children = screenChildren(mode);
		const group = children.find((child) => child instanceof ActivityGroupComponent) as
			| ActivityGroupComponent
			| undefined;
		expect(group).toBeDefined();
		const collapsed = group?.render(120).join("\n") ?? "";
		expect(collapsed).toContain("1 command");
		expect(collapsed).toContain("1 read");
		expect(collapsed).toContain("1 thought");
		expect(collapsed).not.toContain("result one");
		expect(collapsed).not.toContain("secret thoughts");

		const assistantText = children
			.filter((child): child is AssistantMessageComponent => child instanceof AssistantMessageComponent)
			.map((child) => child.render(120).join("\n"))
			.join("\n");
		expect(assistantText).toContain("final answer");
		expect(assistantText).not.toContain("secret thoughts");

		group?.setExpanded(true);
		const expanded = stripTerminalSequences(group?.render(120).join("\n") ?? "");
		expect(expanded).toContain("secret thoughts");
		expect(expanded).toContain("read a.txt");
		expect(expanded).toContain("bash $ echo hi");
		expect(expanded).toContain("result one");
		expect(expanded).toContain("result two");
		mode.stop();
	});

	it("keeps long tool cards collapsed regardless of verbosity", async () => {
		const longLines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n");
		const medium = await createModeWithToolConversation({ verbosity: "medium", toolResult: longLines });
		const mediumChildren = screenChildren(medium.mode);
		expect(mediumChildren.some((child) => child instanceof ActivityGroupComponent)).toBe(false);
		const mediumTools = mediumChildren.filter(
			(child): child is ToolExecutionComponent => child instanceof ToolExecutionComponent,
		);
		expect(mediumTools).toHaveLength(2);
		const mediumAssistant = mediumChildren
			.filter((child): child is AssistantMessageComponent => child instanceof AssistantMessageComponent)
			.map((child) => child.render(120).join("\n"))
			.join("\n");
		expect(mediumAssistant).toContain("secret thoughts");
		const mediumToolText = mediumTools.map((tool) => tool.render(120).join("\n")).join("\n");
		expect(mediumToolText).not.toContain("line 20");
		medium.mode.stop();

		const highLong = await createModeWithToolConversation({ verbosity: "high", toolResult: longLines });
		const highLongTools = screenChildren(highLong.mode).filter(
			(child): child is ToolExecutionComponent => child instanceof ToolExecutionComponent,
		);
		const highLongText = stripTerminalSequences(highLongTools.map((tool) => tool.render(120).join("\n")).join("\n"));
		expect(highLongText).not.toContain("line 20");
		expect(highLongText).toContain("read a.txt");
		highLong.mode.stop();

		const shortLines = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n");
		const highShort = await createModeWithToolConversation({ verbosity: "high", toolResult: shortLines });
		const highShortTools = screenChildren(highShort.mode).filter(
			(child): child is ToolExecutionComponent => child instanceof ToolExecutionComponent,
		);
		expect(highShortTools.map((tool) => tool.render(120).join("\n")).join("\n")).toContain("line 10");
		highShort.mode.stop();
	});

	it("switches verbosity across three levels in /settings and persists it", async () => {
		const { mode, host } = await createModeWithToolConversation();
		const internals = mode as unknown as {
			openSettingsSelector(): void;
			editorSlot: {
				children: Array<{ getSettingsList(): { selectItem(id: string): void } }>;
			};
			tui: { getFocusedComponent(): { handleInput?(data: string): void } | null };
		};
		internals.openSettingsSelector();
		internals.editorSlot.children[1]?.getSettingsList().selectItem("verbosity");
		const input = internals.tui.getFocusedComponent();

		expect(screenChildren(mode).some((child) => child instanceof ActivityGroupComponent)).toBe(true);

		// 回车打开 Verbosity 子菜单（当前为 low），方向键选择 medium 后回车确认
		input?.handleInput?.("\r");
		expect(host.session.settingsManager.getVerbosity()).toBe("low");
		input?.handleInput?.("\x1b[B");
		input?.handleInput?.("\r");
		expect(host.session.settingsManager.getVerbosity()).toBe("medium");
		let children = screenChildren(mode);
		expect(children.some((child) => child instanceof ActivityGroupComponent)).toBe(false);
		let assistantText = children
			.filter((child): child is AssistantMessageComponent => child instanceof AssistantMessageComponent)
			.map((child) => child.render(120).join("\n"))
			.join("\n");
		expect(assistantText).toContain("secret thoughts");

		// 再次打开子菜单（预设为 medium），方向键选择 high
		input?.handleInput?.("\r");
		input?.handleInput?.("\x1b[B");
		input?.handleInput?.("\r");
		expect(host.session.settingsManager.getVerbosity()).toBe("high");
		expect(screenChildren(mode).some((child) => child instanceof ActivityGroupComponent)).toBe(false);

		// 再次打开子菜单（预设为 high），向下循环到 low
		input?.handleInput?.("\r");
		input?.handleInput?.("\x1b[B");
		input?.handleInput?.("\r");
		expect(host.session.settingsManager.getVerbosity()).toBe("low");
		children = screenChildren(mode);
		expect(children.some((child) => child instanceof ActivityGroupComponent)).toBe(true);
		assistantText = children
			.filter((child): child is AssistantMessageComponent => child instanceof AssistantMessageComponent)
			.map((child) => child.render(120).join("\n"))
			.join("\n");
		expect(assistantText).not.toContain("secret thoughts");

		await host.session.settingsManager.flush();
		const saved = JSON.parse(await readFile(join(host.services.agentDir, "settings.json"), "utf-8")) as {
			verbosity?: string;
		};
		expect(saved.verbosity).toBe("low");
		mode.stop();
	});

	it("groups streaming thinking and mounts assistant text after the activity row", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		const mode = new InteractiveMode(host, { terminal: fakeTerminal(), tuiMode: "regular" });
		await mode.init();
		const internals = mode as unknown as { handleEvent(event: unknown): Promise<void> };
		const thinkingMessage = {
			...assistantMessage(""),
			content: [{ type: "thinking" as const, thinking: "plan first" }],
			timestamp: 2,
		};
		await internals.handleEvent({ type: "message_start", message: thinkingMessage });
		await internals.handleEvent({ type: "message_update", message: thinkingMessage });
		let children = screenChildren(mode);
		expect(children.some((child) => child instanceof ActivityGroupComponent)).toBe(true);
		expect(children.some((child) => child instanceof AssistantMessageComponent)).toBe(false);

		const withText = {
			...thinkingMessage,
			content: [...thinkingMessage.content, { type: "text" as const, text: "streamed answer" }],
		};
		await internals.handleEvent({ type: "message_update", message: withText });
		children = screenChildren(mode);
		const groupIndex = children.findIndex((child) => child instanceof ActivityGroupComponent);
		const assistantIndex = children.findIndex((child) => child instanceof AssistantMessageComponent);
		expect(groupIndex).toBeGreaterThanOrEqual(0);
		expect(assistantIndex).toBeGreaterThan(groupIndex);
		const assistant = children[assistantIndex] as AssistantMessageComponent;
		expect(assistant.render(120).join("\n")).toContain("streamed answer");
		await internals.handleEvent({ type: "message_end", message: withText });
		mode.stop();
	});

	it("mounts an error-only assistant message immediately at low verbosity", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		const mode = new InteractiveMode(host, { terminal: fakeTerminal(), tuiMode: "regular" });
		await mode.init();
		const internals = mode as unknown as { handleEvent(event: unknown): Promise<void> };
		const errorMessage = {
			...assistantMessage(""),
			content: [],
			stopReason: "error" as const,
			errorMessage: "Insufficient Balance",
		};
		await internals.handleEvent({ type: "message_start", message: errorMessage });
		await internals.handleEvent({ type: "message_end", message: errorMessage });
		const assistant = screenChildren(mode).find((child) => child instanceof AssistantMessageComponent);
		expect(assistant).toBeInstanceOf(AssistantMessageComponent);
		expect((assistant as AssistantMessageComponent).render(120).join("\n")).toContain("Insufficient Balance");
		mode.stop();
	});

	it("sets the terminal title to aer", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		const titles: string[] = [];
		const terminal = { ...fakeTerminal(), setTitle: (title: string) => titles.push(title) };
		const mode = new InteractiveMode(host, { terminal, tuiMode: "regular" });
		await mode.init();
		expect(titles.at(-1)).toContain("aer");
		mode.stop();
	});

	it("shows a new version notice from the startup check", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const modelRuntime = fakeRuntime();
		const sessionManager = SessionManager.inMemory(projectDir);
		const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
		const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
			createAgentSession({ ...options, modelRuntime }),
		);
		let resolveCheck: (release: { version: string; releaseUrl?: string } | undefined) => void = () => {};
		const checkForUpdate = vi.fn(
			() =>
				new Promise<{ version: string; releaseUrl?: string } | undefined>((resolve) => {
					resolveCheck = resolve;
				}),
		);
		const mode = new InteractiveMode(host, {
			terminal: fakeTerminal(),
			tuiMode: "regular",
			checkForUpdate,
		});
		await mode.init();
		expect(checkForUpdate).toHaveBeenCalledWith(VERSION);

		resolveCheck({ version: "9.9.9", releaseUrl: "https://github.com/Rook1eChan/aer/releases/tag/v9.9.9" });
		await new Promise((resolve) => setTimeout(resolve, 0));

		const children = (mode as unknown as { documentContainer: { children: unknown[] } }).documentContainer.children;
		const notice = children.find((child) => child instanceof UpdateNoticeComponent) as
			| UpdateNoticeComponent
			| undefined;
		expect(notice).toBeDefined();
		const rendered = notice?.render(80).join("\n") ?? "";
		expect(rendered).toContain("Update Available");
		expect(rendered).toContain("9.9.9");
		expect(rendered).toContain("aer update");
		mode.stop();
	});

	it("skips the startup version check when disabled", async () => {
		const previousOffline = process.env.AER_OFFLINE;
		const previousSkip = process.env.AER_SKIP_VERSION_CHECK;
		delete process.env.AER_OFFLINE;
		process.env.AER_SKIP_VERSION_CHECK = "1";
		try {
			const projectDir = await tempDir();
			const agentDir = await tempDir();
			const modelRuntime = fakeRuntime();
			const sessionManager = SessionManager.inMemory(projectDir);
			const created = await createAgentSession({ projectDir, agentDir, sessionManager, modelRuntime });
			const host = new AgentSessionRuntime(created.session, created.services, async (options) =>
				createAgentSession({ ...options, modelRuntime }),
			);
			const checkForUpdate = vi.fn(async () => ({ version: "9.9.9" }));
			const mode = new InteractiveMode(host, {
				terminal: fakeTerminal(),
				tuiMode: "regular",
				checkForUpdate,
			});
			await mode.init();
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(checkForUpdate).not.toHaveBeenCalled();
			mode.stop();
		} finally {
			if (previousOffline === undefined) delete process.env.AER_OFFLINE;
			else process.env.AER_OFFLINE = previousOffline;
			if (previousSkip === undefined) delete process.env.AER_SKIP_VERSION_CHECK;
			else process.env.AER_SKIP_VERSION_CHECK = previousSkip;
		}
	});
});
