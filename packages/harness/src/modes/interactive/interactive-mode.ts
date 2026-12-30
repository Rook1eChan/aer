/**
 * 交互模式：把 AgentSession、TUI、组件、选择器与扩展 UI 组织成常驻终端应用。
 */

import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
	type AssistantMessage,
	getSupportedThinkingLevels,
	type ImageContent,
	type Model,
	type ModelsRefreshResult,
	type Usage,
} from "@rook1echan/aer-llm";
import {
	Box,
	CombinedAutocompleteProvider,
	type Component,
	Container,
	Input,
	type Keybinding,
	Markdown,
	type OverlayHandle,
	ProcessTerminal,
	type ScrollView,
	type SelectItem,
	SelectList,
	type SlashCommand,
	Spacer,
	setKeybindings,
	type Terminal,
	Text,
	type TUI,
	TuiAltScreen,
	TuiMainScreen,
} from "@rook1echan/aer-tui";
import type { AgentSessionEvent } from "../../agent-session/events.ts";
import type { ExtensionHost } from "../../agent-session/extension-host.ts";
import type { AgentSessionRuntime } from "../../agent-session/runtime.ts";
import type { AgentSession } from "../../agent-session/session.ts";
import { processFileArguments } from "../../cli/file-processor.ts";
import { BUILTIN_SLASH_COMMANDS } from "../../commands/slash-commands.ts";
import { APP_NAME, VERSION } from "../../config.ts";
import type { ExtensionUIContext } from "../../extensions/types.ts";
import { ModelRuntime } from "../../model-runtime/runtime.ts";
import { expandPromptTemplate } from "../../resources/prompt-templates.ts";
import { entryToContextMessages } from "../../session/context.ts";
import { listSessions } from "../../session/discovery.ts";
import { getDefaultSessionDir, SessionManager } from "../../session/manager.ts";
import type { SessionEntry, SessionMessageEntry } from "../../session/types.ts";
import { ProjectTrustStore } from "../../settings/trust.ts";
import { DEFAULT_VERBOSITY, normalizeVerbosity, type Settings, type Verbosity } from "../../settings/types.ts";
import { checkForNewAerVersion, type LatestAerRelease } from "../../update/version.ts";
import { AER_ASCII_LOGO } from "../../utils/ascii-logo.ts";
import { copyToClipboard, readClipboardText } from "../../utils/clipboard.ts";
import { execCommand } from "../../utils/exec.ts";
import { parseFrontmatter } from "../../utils/frontmatter.ts";
import { createChatViewport } from "./chat-viewport.ts";
import {
	ActivityGroupComponent,
	AssistantMessageComponent,
	BannerComponent,
	BashExecutionComponent,
	CustomEditor,
	ExpandableText,
	FooterComponent,
	QueuedFollowUpRow,
	resolveToolRenderer,
	ToolExecutionComponent,
	TurnTokenUsageComponent,
	UpdateNoticeComponent,
	UserMessageComponent,
} from "./components/index.ts";
import { editInExternalEditor } from "./external-editor.ts";
import { FooterDataProvider } from "./footer-data-provider.ts";
import { KeybindingsManager as AppKeybindingsManager } from "./keybindings.ts";
import {
	formatKeyText,
	ModelSelectorComponent,
	ScopedModelsSelectorComponent,
	SessionSelectorComponent,
	SettingsSelectorComponent,
	ThinkingSelectorComponent,
	TreeSelectorComponent,
	TrustSelectorComponent,
} from "./selectors/index.ts";
import {
	setTheme as applyTheme,
	getAvailableThemes,
	getCurrentThemeName,
	getEditorTheme,
	getMarkdownTheme,
	getSelectListTheme,
	initTheme,
	theme,
} from "./theme/theme.ts";
import { TranscriptDocumentContainer } from "./transcript-document.ts";
import { createTuiReference } from "./tui-reference.ts";

export interface InteractiveModeOptions {
	initialMessage?: string;
	initialImages?: ImageContent[];
	initialMessages?: string[];
	tuiMode?: "regular" | "fullscreen";
	/** 测试注入；省略时使用 ProcessTerminal。 */
	terminal?: Terminal;
	/** 测试注入；省略时查询 GitHub/npm 最新版本。 */
	checkForUpdate?: (currentVersion: string) => Promise<LatestAerRelease | undefined>;
}

interface PendingTool {
	component: ToolExecutionComponent;
	group?: ActivityGroupComponent;
}

/** 交互模式真正实现的命令名；自动补全只列出可执行的命令。 */
const IMPLEMENTED_COMMANDS = new Set([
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
]);

export class InteractiveMode {
	private readonly runtimeHost: AgentSessionRuntime;
	private readonly options: InteractiveModeOptions;
	private readonly keybindings: AppKeybindingsManager;
	private readonly footerData: FooterDataProvider;
	private tui!: TUI;
	private renderer!: TuiAltScreen | TuiMainScreen;
	private fullscreenLayoutRoot?: Component;
	private transcriptScrollView?: ScrollView;
	private mainScreenRenderState?: ReturnType<TuiMainScreen["captureRenderState"]>;
	private editor!: CustomEditor;
	private footer!: FooterComponent;
	private editorSlot!: Container;
	private footerSlot!: Container;
	private documentContainer!: TranscriptDocumentContainer;
	private banner?: BannerComponent;
	private headerContainer!: Container;
	private headerComponent?: ExpandableText;
	private pendingContainer!: Container;
	private statusContainer!: Container;
	private widgetAbove!: Container;
	private widgetBelow!: Container;
	private unsubscribe?: () => void;
	private streamingComponent?: AssistantMessageComponent;
	private pendingTools = new Map<string, PendingTool>();
	private inputResolver?: (text: string) => void;
	private quit = false;
	private initialized = false;
	private toolExpanded = false;
	private startupHelpExpanded = false;
	private hideThinkingBlock = false;
	private verbosity: Verbosity = DEFAULT_VERBOSITY;
	private currentActivityGroup?: ActivityGroupComponent;
	private streamingThinkingComponent?: Markdown;
	private streamingThinkingGroup?: ActivityGroupComponent;
	private streamingAssistantMounted = false;
	private rebuildOnSettle = false;
	private outputPad = 1;
	private lastCtrlCTime = 0;
	private lastEscapeTime = 0;
	private lastStatusSpacer?: Spacer;
	private lastStatusText?: Text;
	private lastSteeringQueue: string[] = [];
	private pendingSteerMessages: Array<{ text: string; spacer?: Spacer; component: UserMessageComponent }> = [];
	private pendingFollowUps: string[] = [];
	private turnUsages: Usage[] = [];
	private activeOverlay?: OverlayHandle;
	private activeSelectorDispose?: () => void;
	private updateCheckController?: AbortController;

	constructor(runtimeHost: AgentSessionRuntime, options: InteractiveModeOptions = {}) {
		this.runtimeHost = runtimeHost;
		this.options = options;
		this.keybindings = AppKeybindingsManager.create();
		setKeybindings(this.keybindings);
		this.footerData = new FooterDataProvider(runtimeHost.session.projectDir);
	}

	private get session(): AgentSession {
		return this.runtimeHost.session;
	}

	private async refreshModelCatalogs(
		options: { force?: boolean; providers?: readonly string[]; timeoutMs?: number } = {},
	): Promise<ModelsRefreshResult> {
		const runtime = this.session.modelRuntime;
		const empty: ModelsRefreshResult = { aborted: false, errors: new Map() };
		if (!(runtime instanceof ModelRuntime)) return empty;
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000);
		try {
			return await runtime.refresh({
				allowNetwork: true,
				signal: controller.signal,
				...(options.force ? { force: true } : {}),
				...(options.providers ? { providers: options.providers } : {}),
			});
		} catch (error) {
			return {
				aborted: controller.signal.aborted,
				errors: new Map([["models", error instanceof Error ? error : new Error(String(error))]]),
			};
		} finally {
			clearTimeout(timeout);
		}
	}

	private async refreshModelCatalogsInBackground(): Promise<void> {
		if (process.env.AER_OFFLINE !== undefined) return;
		const result = await this.refreshModelCatalogs();
		if (result.aborted) {
			this.showStatus("Model catalog refresh timed out; using cached models.");
		} else if (result.errors.size > 0) {
			const message = [...result.errors].map(([provider, error]) => `${provider}: ${error.message}`).join("; ");
			this.showError(`Model catalog refresh failed; using cached models: ${message}`);
		}
		this.tui.requestRender();
	}

	private async checkForUpdateInBackground(): Promise<void> {
		const controller = new AbortController();
		this.updateCheckController = controller;
		try {
			const check =
				this.options.checkForUpdate ??
				((currentVersion: string) => checkForNewAerVersion(currentVersion, { signal: controller.signal }));
			const release = await check(VERSION);
			if (!release || this.quit || controller.signal.aborted) return;
			this.showNewVersionNotification(release);
		} catch {
			// 启动版本检查失败不影响交互模式。
		} finally {
			if (this.updateCheckController === controller) this.updateCheckController = undefined;
		}
	}

	showNewVersionNotification(release: LatestAerRelease): void {
		this.documentContainer.addChild(new Spacer(1));
		this.documentContainer.addChild(new UpdateNoticeComponent(release));
		this.tui.requestRender();
	}

	async init(): Promise<void> {
		if (this.initialized) return;
		this.initialized = true;
		const settings = this.session.settingsManager;
		initTheme(settings.getTheme());
		this.hideThinkingBlock = settings.getSettings().hideThinkingBlock ?? false;
		this.verbosity = settings.getVerbosity();
		this.toolExpanded = this.verbosity === "high";
		this.outputPad = settings.getOutputPad();
		this.footerData.setCwd(this.session.projectDir);

		const terminal = this.options.terminal ?? new ProcessTerminal();
		const mode = this.options.tuiMode ?? settings.getTuiMode();
		this.renderer = this.createRenderer(mode, terminal);
		this.tui = createTuiReference(() => this.renderer);
		this.renderer.setClearOnShrink(settings.getClearOnShrink());

		this.documentContainer = new TranscriptDocumentContainer();
		this.headerContainer = new Container();
		this.documentContainer.addChild(this.headerContainer);
		this.pendingContainer = new Container();
		this.statusContainer = new Container();
		this.widgetAbove = new Container();
		this.widgetBelow = new Container();

		this.editor = new CustomEditor(this.tui, getEditorTheme(), this.keybindings, {
			paddingX: 1,
			autocompleteMaxVisible: settings.getAutocompleteMaxVisible(),
			boxed: true,
			background: (text) => theme.bg("userMessageBg", text),
		});
		this.editor.onSubmit = (text) => this.onSubmit(text);
		this.bindEditorKeybindings();
		this.editorSlot = new Container();
		this.editorSlot.addChild(new Spacer(1));
		this.editorSlot.addChild(this.editor);
		this.banner = new BannerComponent(this.tui, {
			getTitle: () => this.getSessionTitle(),
			running: this.session.isStreaming || this.session.isCompacting,
		});
		this.footer = new FooterComponent(this.session, this.footerData);
		this.footerSlot = new Container();
		this.footerSlot.addChild(this.footer);
		this.refreshStartupHeader();
		this.setupAutocompleteProvider();

		const viewport = createChatViewport({
			document: this.documentContainer,
			banner: this.banner,
			pendingMessages: this.pendingContainer,
			status: this.statusContainer,
			editor: this.editorSlot,
			footer: this.footerSlot,
			widgetsAbove: this.widgetAbove,
			widgetsBelow: this.widgetBelow,
			scrollbar: settings.getFullscreenScrollbar(),
			scrollbarTrackStyle: (text) => theme.fg("scrollbarTrack", text),
			scrollbarThumbStyle: (text) => theme.fg("scrollbarThumb", text),
		});
		this.fullscreenLayoutRoot = viewport.root;
		this.transcriptScrollView = viewport.transcript;

		this.mountRenderer(this.renderer);
		this.bindSession();
		this.tui.setFocus(this.editor);
		this.renderer.start();
		this.updateTerminalTitle();
		await this.bindExtensions();
		this.tui.requestRender();
		if (process.env.AER_OFFLINE === undefined) {
			void this.refreshModelCatalogsInBackground();
			if (process.env.AER_SKIP_VERSION_CHECK === undefined) {
				void this.checkForUpdateInBackground();
			}
		}

		if (this.options.initialMessage) {
			await this.session.prompt(this.options.initialMessage, {
				images: this.options.initialImages,
				source: "interactive",
			});
		}
		for (const message of this.options.initialMessages ?? []) await this.handleInput(message);
	}

	private toolExecutionOptions(): { showImages: boolean; imageWidthCells: number } {
		const settings = this.session.settingsManager;
		return { showImages: settings.getShowImages(), imageWidthCells: settings.getImageWidthCells() };
	}

	private createAssistantMessageComponent(message?: AssistantMessage): AssistantMessageComponent {
		const component = new AssistantMessageComponent(
			message,
			this.hideThinkingBlock,
			getMarkdownTheme(),
			"Thinking...",
			this.outputPad,
		);
		if (this.verbosity === "low") component.setThinkingMode("omit");
		return component;
	}

	private createToolComponent(name: string, toolCallId: string, args: unknown): ToolExecutionComponent {
		const component = new ToolExecutionComponent(
			name,
			toolCallId,
			args,
			this.toolExecutionOptions(),
			resolveToolRenderer(name, this.session.getToolDefinition(name)),
			this.tui,
			this.session.projectDir,
		);
		component.setExpanded(this.toolExpanded);
		return component;
	}

	private createThinkingComponent(text: string): Markdown {
		return new Markdown(text, 1, 0, getMarkdownTheme(), {
			color: (value) => theme.fg("thinkingText", value),
			italic: true,
		});
	}

	private getOrCreateActivityGroup(): ActivityGroupComponent {
		if (!this.currentActivityGroup) {
			const group = new ActivityGroupComponent(this.tui, { expanded: this.toolExpanded });
			this.documentContainer.addChild(group);
			this.currentActivityGroup = group;
		}
		return this.currentActivityGroup;
	}

	private closeActivityGroup(): void {
		this.currentActivityGroup = undefined;
	}

	private addToolComponentToTranscript(
		component: ToolExecutionComponent,
		name: string,
	): ActivityGroupComponent | undefined {
		if (this.verbosity !== "low") {
			this.documentContainer.addChild(component);
			return undefined;
		}
		const group = this.getOrCreateActivityGroup();
		group.addTool(name, component);
		return group;
	}

	private thinkingTextOf(message: AssistantMessage): string {
		return message.content
			.filter((block) => block.type === "thinking")
			.map((block) => block.thinking.trim())
			.filter(Boolean)
			.join("\n\n");
	}

	/** Low verbosity 下按内容顺序同步流式 assistant 消息到 activity 组与正文组件。 */
	private syncStreamingAssistant(
		message: AssistantMessage,
		component: AssistantMessageComponent,
		isStreaming: boolean,
	): void {
		let thinkingText = "";
		for (const block of message.content) {
			if (block.type === "thinking" && block.thinking.trim()) {
				thinkingText += `${thinkingText ? "\n\n" : ""}${block.thinking.trim()}`;
				if (!this.streamingThinkingComponent) {
					this.streamingThinkingComponent = this.createThinkingComponent(thinkingText);
					const group = this.getOrCreateActivityGroup();
					group.addThinking(this.streamingThinkingComponent);
					this.streamingThinkingGroup = group;
				}
			} else if (block.type === "text" && block.text.trim()) {
				if (!this.streamingAssistantMounted) {
					this.closeActivityGroup();
					component.updateContent(message, isStreaming);
					this.documentContainer.addChild(component);
					this.streamingAssistantMounted = true;
				}
			} else if (block.type === "toolCall") {
				const pending = this.pendingTools.get(block.id);
				if (pending) {
					pending.component.updateArgs(block.arguments);
				} else {
					const toolComponent = this.createToolComponent(block.name, block.id, block.arguments);
					const group = this.addToolComponentToTranscript(toolComponent, block.name);
					this.pendingTools.set(block.id, { component: toolComponent, ...(group ? { group } : {}) });
				}
			}
		}
		if (thinkingText && this.streamingThinkingComponent) {
			this.streamingThinkingComponent.setText(thinkingText);
			this.streamingThinkingGroup?.setThinkingActive(isStreaming);
		}
		if (
			!isStreaming &&
			!this.streamingAssistantMounted &&
			(message.stopReason === "error" || message.stopReason === "aborted") &&
			!message.content.some((block) => block.type === "toolCall")
		) {
			this.closeActivityGroup();
			component.updateContent(message, false);
			this.documentContainer.addChild(component);
			this.streamingAssistantMounted = true;
		}
	}

	/** 切换交互界面 verbosity，持久化到 settings 并重建当前 transcript。 */
	setVerbosity(verbosity: Verbosity): void {
		const normalized = normalizeVerbosity(verbosity);
		this.session.settingsManager.setVerbosity(normalized);
		this.verbosity = normalized;
		this.toolExpanded = normalized === "high";
		if (!this.initialized) return;
		if (this.session.isStreaming) {
			this.rebuildOnSettle = true;
			return;
		}
		this.rebuildTranscript();
	}

	private createRenderer(mode: "regular" | "fullscreen", terminal: Terminal): TuiAltScreen | TuiMainScreen {
		const settings = this.session.settingsManager;
		const showHardwareCursor = settings.getShowHardwareCursor();
		if (mode === "fullscreen") {
			return new TuiAltScreen(terminal, showHardwareCursor, undefined, {
				copyOnSelect: settings.getFullscreenCopyOnSelect(),
				scrollToEndIndicator: () => theme.bg("selectedBg", theme.fg("text", " ↓ Jump ")),
				pinnedHeader: (scrollTop, viewportHeight, hovered) =>
					this.getPinnedActivityHeader(scrollTop, viewportHeight, hovered),
			});
		}
		return new TuiMainScreen(terminal, showHardwareCursor);
	}

	private mountRenderer(renderer: TuiAltScreen | TuiMainScreen): void {
		if (renderer instanceof TuiAltScreen) {
			renderer.setLayoutRoot(this.fullscreenLayoutRoot);
			return;
		}
		renderer.addChild(this.documentContainer);
		renderer.addChild(this.pendingContainer);
		renderer.addChild(this.statusContainer);
		renderer.addChild(this.widgetAbove);
		renderer.addChild(this.editorSlot);
		renderer.addChild(this.widgetBelow);
		renderer.addChild(this.footerSlot);
	}

	/** 切换 main screen 与 alternate screen，复用同一批组件与终端。 */
	private switchTuiMode(mode: "regular" | "fullscreen", restoreProgress = true, startRenderer = true): boolean {
		const previous = this.renderer;
		if (mode === previous.mode) return true;
		if (previous.hasOverlay()) return false;

		const focus = previous.getFocusedComponent();
		const terminal = previous.terminal;
		const showHardwareCursor = previous.getShowHardwareCursor();
		const clearOnShrink = previous.getClearOnShrink();
		if (previous instanceof TuiMainScreen) {
			this.mainScreenRenderState = previous.captureRenderState();
		}

		previous.stop({ preserveScreen: true });
		previous.setFocus(null);
		previous.clear();
		if (previous instanceof TuiAltScreen) previous.setLayoutRoot(undefined);

		const next = this.createRenderer(mode, terminal);
		next.setShowHardwareCursor(showHardwareCursor);
		next.setClearOnShrink(clearOnShrink);
		if (next instanceof TuiMainScreen && this.mainScreenRenderState) {
			next.restoreRenderState(this.mainScreenRenderState);
		}
		this.renderer = next;
		this.mountRenderer(next);
		next.invalidate();
		next.setFocus(focus);
		if (!startRenderer) return true;
		next.start();
		if (
			restoreProgress &&
			this.session.settingsManager.getShowTerminalProgress() &&
			(this.session.isStreaming || this.session.isCompacting)
		) {
			terminal.setProgress(true);
		}
		return true;
	}

	private updateTerminalTitle(): void {
		const cwd = basename(this.session.projectDir);
		const name = this.session.sessionName;
		this.tui?.terminal.setTitle(name ? `${APP_NAME} - ${name} - ${cwd}` : `${APP_NAME} - ${cwd}`);
	}

	/** 会话标题：优先使用 `/name` 设定的名称，未命名时回退到首条用户消息。 */
	private getSessionTitle(): string | undefined {
		const name = this.session.sessionName;
		if (name) return name;
		for (const entry of this.session.sessionManager.getEntries()) {
			if (entry.type !== "message") continue;
			const message = entry.message;
			if (message.role !== "user") continue;
			let text = "";
			if (typeof message.content === "string") {
				text = message.content;
			} else {
				for (const block of message.content) {
					if (block.type === "text") {
						text = block.text;
						break;
					}
				}
			}
			const normalized = text
				.replace(/[\x00-\x1f\x7f]+/g, " ")
				.replace(/\s+/g, " ")
				.trim();
			if (normalized) return normalized;
		}
		return undefined;
	}

	private keyText(binding: Keybinding): string {
		const [key] = this.keybindings.getKeys(binding);
		return key ? formatKeyText(key) : "";
	}

	private keyHint(binding: Keybinding, description: string): string {
		const key = this.keyText(binding);
		return key ? `${key} ${description}` : description;
	}

	private refreshStartupHeader(): void {
		this.headerContainer.clear();
		this.headerComponent = undefined;
		if (this.session.settingsManager.getQuietStartup()) return;

		const logo = [
			theme.bold(theme.fg("accent", AER_ASCII_LOGO)),
			`${theme.bold(theme.fg("accent", APP_NAME))}${theme.fg("dim", ` v${VERSION}`)}`,
		].join("\n");
		const compactHints = [
			this.keyHint("app.interrupt", "interrupt"),
			this.keyHint("app.clear", "clear"),
			this.keyHint("app.exit", "exit"),
			"/ commands",
			"! bash",
			this.keyHint("app.tools.expand", "more"),
		].join(theme.fg("muted", " · "));
		const expandedHints = [
			this.keyHint("app.interrupt", "to interrupt"),
			this.keyHint("app.clear", "to clear"),
			`${this.keyText("app.clear")} twice to exit`,
			this.keyHint("app.exit", "to exit (empty input)"),
			this.keyHint("app.suspend", "to suspend"),
			this.keyHint("tui.editor.deleteToLineEnd", "to delete to end"),
			this.keyHint("app.thinking.cycle", "to cycle thinking level"),
			`${this.keyText("app.model.cycleForward")}/${this.keyText("app.model.cycleBackward")} to cycle models`,
			this.keyHint("app.model.select", "to select model"),
			this.keyHint("app.tools.expand", "to expand tools and startup help"),
			this.keyHint("app.thinking.toggle", "to expand thinking"),
			this.keyHint("app.editor.external", "for external editor"),
			`${this.keyText("app.message.followUp")} to queue follow-up`,
			this.keyHint("app.message.dequeue", "to edit queued messages"),
			this.keyHint("app.clipboard.pasteImage", "to paste image"),
			"/ for commands",
			"! to run bash",
			"!! to run bash (no context)",
			"drop files to attach",
		].join("\n");
		const note = theme.fg(
			"dim",
			`Press ${this.keyText("app.tools.expand")} to show full startup help and loaded resources.`,
		);
		const onboarding = theme.fg(
			"dim",
			`${APP_NAME} can explain its own features and look up its docs. Ask it how to use or extend ${APP_NAME}.`,
		);
		const collapsedResources = this.loadedResourceSections(false);
		const expandedResources = this.loadedResourceSections(true);
		const collapsed = [
			logo,
			compactHints,
			note,
			"",
			onboarding,
			...(collapsedResources.length > 0 ? ["", ...collapsedResources] : []),
		].join("\n");
		const expanded = [
			logo,
			expandedHints,
			"",
			onboarding,
			...(expandedResources.length > 0 ? ["", ...expandedResources] : []),
		].join("\n");

		this.headerContainer.addChild(new Spacer(1));
		const header = new ExpandableText(
			() => collapsed,
			() => expanded,
			this.startupHelpExpanded,
			1,
			0,
		);
		this.headerComponent = header;
		this.headerContainer.addChild(header);
	}

	private loadedResourceSections(expanded: boolean): string[] {
		const loader = this.session.resourceLoader;
		const systemPromptSource = loader.getSystemPromptSource();
		const contextFiles = [
			...(systemPromptSource ? [systemPromptSource.path] : []),
			...loader.getAppendSystemPromptSources().map((source) => source.path),
			...loader.getAgentsFiles().agentsFiles.map((file) => file.path),
		];
		const sections: Array<{ name: string; items: string[] }> = [];
		if (contextFiles.length > 0) sections.push({ name: "Context", items: contextFiles });
		const extensions = loader
			.getExtensions()
			.extensions.filter((extension) => !extension.hidden)
			.map((extension) => extension.path);
		if (extensions.length > 0) sections.push({ name: "Extensions", items: extensions });
		const skills = loader.getSkills().skills.map((skill) => skill.filePath);
		if (skills.length > 0) sections.push({ name: "Skills", items: skills });
		const prompts = loader.getPrompts().prompts.map((prompt) => prompt.filePath);
		if (prompts.length > 0) sections.push({ name: "Prompts", items: prompts });

		const lines: string[] = [];
		for (const section of sections) {
			lines.push(theme.fg("mdHeading", `[${section.name}]`));
			if (expanded) {
				for (const item of section.items) lines.push(theme.fg("dim", `  ${item}`));
			} else {
				lines.push(theme.fg("dim", `  ${section.items.join(", ")}`));
			}
		}
		return lines;
	}

	private bindSession(): void {
		this.unsubscribe?.();
		this.unsubscribe = this.session.subscribe((event) => void this.handleEvent(event));
		this.updateBannerRunning();
	}

	private setupAutocompleteProvider(): void {
		const availableModels = [...this.session.getAvailableModels()];
		const availableThinkingLevels = this.session.model
			? getSupportedThinkingLevels(this.session.model)
			: (["off"] as const);
		const providerIds = this.getLoginProviders().map((provider) => provider.id);
		const argumentCompletions = (items: Array<{ value: string; label: string; description?: string }>) => {
			return (prefix: string) => {
				const normalized = prefix.trim().toLowerCase();
				const filtered = items.filter((item) => item.value.toLowerCase().includes(normalized));
				return filtered.length === 0 ? null : filtered;
			};
		};
		const modelCompletions = argumentCompletions(
			availableModels.map((model) => ({
				value: `${model.provider}/${model.id}`,
				label: model.id,
				description: model.provider,
			})),
		);
		const thinkingCompletions = argumentCompletions(
			availableThinkingLevels.map((level) => ({ value: level, label: level })),
		);
		const loginCompletions = argumentCompletions(
			providerIds.map((providerId) => ({ value: providerId, label: providerId })),
		);

		const builtin: SlashCommand[] = BUILTIN_SLASH_COMMANDS.filter((command) =>
			IMPLEMENTED_COMMANDS.has(command.name),
		).map((command) => ({
			name: command.name,
			description: command.description,
			...(command.argumentHint === undefined ? {} : { argumentHint: command.argumentHint }),
			...(command.name === "model" ? { getArgumentCompletions: modelCompletions } : {}),
			...(command.name === "thinking" ? { getArgumentCompletions: thinkingCompletions } : {}),
			...(command.name === "login" ? { getArgumentCompletions: loginCompletions } : {}),
		}));
		const extensions: SlashCommand[] = this.session.getCommands().map((command) => ({
			name: command.name,
			description: command.description,
		}));
		const templates: SlashCommand[] = this.session.resourceLoader.getPrompts().prompts.map((template) => ({
			name: template.name,
			description: template.description,
			...(template.argumentHint === undefined ? {} : { argumentHint: template.argumentHint }),
		}));
		const skills: SlashCommand[] = this.session.settingsManager.getEnableSkillCommands()
			? this.session.resourceLoader.getSkills().skills.map((skill) => ({
					name: `skill:${skill.name}`,
					description: skill.description,
				}))
			: [];
		this.editor.setAutocompleteProvider(
			new CombinedAutocompleteProvider(
				[...builtin, ...extensions, ...templates, ...skills],
				this.session.projectDir,
			),
		);
	}

	private getLoginProviders(): Array<{ id: string; name: string }> {
		const runtime = this.session.modelRuntime;
		if (!(runtime instanceof ModelRuntime)) return [];
		return runtime
			.getProviders()
			.filter((provider) => provider.auth.apiKey?.login !== undefined)
			.map((provider) => ({ id: provider.id, name: provider.name }));
	}

	private bindEditorKeybindings(): void {
		this.editor.onEscape = () => this.handleEscape();
		this.editor.onCtrlD = () => this.requestQuit();
		this.editor.onPasteImage = () => void this.pasteClipboardText();
		this.editor.onAction("app.clear", () => this.handleCtrlC());
		this.editor.onAction("app.suspend", () => this.handleSuspend());
		this.editor.onAction("app.thinking.cycle", () => this.cycleThinkingLevel());
		this.editor.onAction("app.model.cycleForward", () => void this.cycleModel("forward"));
		this.editor.onAction("app.model.cycleBackward", () => void this.cycleModel("backward"));
		this.editor.onAction("app.model.select", () => this.openModelSelector());
		this.editor.onAction("app.tools.expand", () => this.toggleToolExpansion());
		this.editor.onAction("app.thinking.toggle", () => this.toggleThinkingBlocks());
		this.editor.onAction("app.editor.external", () => void this.openExternalEditor());
		this.editor.onAction("app.message.copy", () => void this.copyLastMessage());
		this.editor.onAction("app.message.followUp", () => void this.queueFollowUp());
		this.editor.onAction("app.message.dequeue", () => void this.restoreQueuedMessages());
		this.editor.onAction("app.session.new", () => void this.handleCommand("new"));
		this.editor.onAction("app.session.tree", () => this.openTreeSelector());
		this.editor.onAction("app.session.resume", () => this.openSessionSelector());
	}

	private requestQuit(): void {
		if (this.quit) return;
		this.quit = true;
		void this.session.abort().catch(() => {});
		this.inputResolver?.("");
	}

	private handleCtrlC(): void {
		const now = Date.now();
		if (now - this.lastCtrlCTime < 500) {
			this.requestQuit();
			return;
		}
		this.lastCtrlCTime = now;
		this.editor.setText("");
	}

	private handleEscape(): void {
		if (this.activeOverlay) {
			this.closeOverlay();
			return;
		}
		if (this.session.isStreaming) {
			void this.session.abort().catch((error) => {
				this.showError(error instanceof Error ? error.message : String(error));
			});
			return;
		}
		if (this.session.isCompacting) {
			this.session.abortCompaction();
			return;
		}
		const action = this.session.settingsManager.getDoubleEscapeAction();
		if (action === "none" || this.editor.getText().trim().length > 0) return;
		const now = Date.now();
		if (now - this.lastEscapeTime < 500) {
			this.lastEscapeTime = 0;
			if (action === "tree") this.openTreeSelector();
			else void this.handleForkCommand();
			return;
		}
		this.lastEscapeTime = now;
	}

	private cycleThinkingLevel(): void {
		const levels = this.session.getAvailableThinkingLevels();
		if (levels.length === 0) {
			this.showStatus("Current model does not support thinking");
			return;
		}
		const index = levels.indexOf(this.session.thinkingLevel);
		const next = levels[(index + 1 + levels.length) % levels.length];
		this.session.setThinkingLevel(next);
		this.showStatus(`Thinking level: ${next}`);
		this.tui.requestRender();
	}

	private async cycleModel(direction: "forward" | "backward"): Promise<void> {
		const scoped = this.session.scopedModels;
		const models = scoped.length > 0 ? scoped.map((entry) => entry.model) : [...this.session.getAvailableModels()];
		if (models.length <= 1) {
			this.showStatus(scoped.length > 0 ? "Only one model in scope" : "Only one model available");
			return;
		}
		const current = this.session.model;
		const index = models.findIndex((model) => model.provider === current?.provider && model.id === current.id);
		const step = direction === "forward" ? 1 : -1;
		const next = models[(index + step + models.length) % models.length];
		try {
			await this.session.setModel(next);
			this.showStatus(`Switched to ${next.name || next.id}`);
			this.tui.requestRender();
		} catch (error) {
			this.showError(error instanceof Error ? error.message : String(error));
		}
	}

	private toggleToolExpansion(): void {
		this.toolExpanded = !this.toolExpanded;
		this.startupHelpExpanded = !this.startupHelpExpanded;
		this.headerComponent?.setExpanded(this.startupHelpExpanded);
		for (const child of this.documentContainer.children) {
			if (child instanceof ToolExecutionComponent) child.setExpanded(this.toolExpanded);
			else if (child instanceof ActivityGroupComponent) child.setExpanded(this.toolExpanded);
		}
		for (const pending of this.pendingTools.values()) pending.component.setExpanded(this.toolExpanded);
		this.showStatus(
			this.verbosity === "low"
				? `Activity: ${this.toolExpanded ? "expanded" : "collapsed"}`
				: `Tool output: ${this.toolExpanded ? "expanded" : "collapsed"}`,
		);
	}

	private toggleThinkingBlocks(): void {
		if (this.verbosity === "low") {
			this.showStatus(
				"Thinking is folded into activity rows at low verbosity; use Ctrl+O to expand or change Verbosity in /settings",
			);
			return;
		}
		this.hideThinkingBlock = !this.hideThinkingBlock;
		for (const child of this.documentContainer.children) {
			if (child instanceof AssistantMessageComponent) child.setHideThinkingBlock(this.hideThinkingBlock);
		}
		this.showStatus(`Thinking blocks: ${this.hideThinkingBlock ? "hidden" : "visible"}`);
	}

	private async queueFollowUp(): Promise<void> {
		const text = this.editor.getText().trim();
		if (!text) return;
		this.editor.addToHistory?.(text);
		this.editor.setText("");
		if (!this.session.isStreaming) {
			await this.handleInput(text);
			return;
		}
		await this.session.followUp(text);
		this.tui.requestRender();
	}

	private async restoreQueuedMessages(): Promise<void> {
		const { steering, followUp } = await this.session.clearQueue();
		this.discardPendingSteeringMessages();
		const queued = [...steering, ...followUp].join("\n\n");
		if (!queued.trim()) {
			this.showStatus("No queued messages to restore");
			return;
		}
		const current = this.editor.getText();
		this.editor.setText([current, queued].filter(Boolean).join("\n\n"));
		this.showStatus(`Restored ${steering.length + followUp.length} queued message(s) to editor`);
	}

	private async copyLastMessage(): Promise<void> {
		const text = this.session.getLastAssistantText();
		if (!text) {
			this.showStatus("No assistant message to copy");
			return;
		}
		try {
			await copyToClipboard(text);
			this.showStatus("Copied message to clipboard");
		} catch (error) {
			this.showError(error instanceof Error ? error.message : String(error));
		}
	}

	private async pasteClipboardText(): Promise<void> {
		try {
			const text = await readClipboardText();
			if (!text) {
				this.showStatus("Clipboard is empty or unavailable");
				return;
			}
			this.editor.setText(this.editor.getText() + text);
			this.tui.requestRender();
		} catch (error) {
			this.showError(error instanceof Error ? error.message : String(error));
		}
	}

	private async openExternalEditor(): Promise<void> {
		const configured = this.session.settingsManager.getSettings().externalEditor;
		const command =
			(typeof configured === "string" && configured.trim() !== "" ? configured : undefined) ??
			process.env.VISUAL ??
			process.env.EDITOR ??
			(process.platform === "win32" ? "notepad" : "nano");
		const content = this.editor.getText();
		this.tui.stop();
		try {
			const result = await editInExternalEditor({ command, content });
			if (result.status === "complete") this.editor.setText(result.content);
		} catch (error) {
			this.showError(error instanceof Error ? error.message : String(error));
		} finally {
			this.tui.start();
			this.tui.requestRender();
		}
	}

	private handleSuspend(): void {
		if (process.platform === "win32") {
			this.showStatus("Suspend to background is not supported on Windows");
			return;
		}
		const keepAlive = setInterval(() => {}, 2 ** 30);
		const ignoreSigint = () => {};
		process.on("SIGINT", ignoreSigint);
		process.once("SIGCONT", () => {
			clearInterval(keepAlive);
			process.removeListener("SIGINT", ignoreSigint);
			this.tui.start();
			this.tui.requestRender();
		});
		try {
			this.tui.stop();
			process.kill(0, "SIGTSTP");
		} catch (error) {
			clearInterval(keepAlive);
			process.removeListener("SIGINT", ignoreSigint);
			this.showError(error instanceof Error ? error.message : String(error));
		}
	}

	private async bindExtensions(): Promise<void> {
		const host = this.session.extensionHost as ExtensionHost | undefined;
		if (!host?.runner) return;
		host.runner.setUIContext(this.createUIContext(), "tui");
	}

	private createUIContext(): ExtensionUIContext {
		const noop = () => {};
		return {
			select: async (title, options) => {
				if (options.length === 0) return undefined;
				return new Promise<string | undefined>((resolve) => {
					this.showOverlay(
						new Text(`${title}\n\n${options.map((option, index) => `${index + 1}. ${option}`).join("\n")}`, 1, 1),
						() => resolve(undefined),
					);
					this.pendingSelect = { options, resolve };
				});
			},
			confirm: async (title, message) => {
				return new Promise<boolean>((resolve) => {
					this.showOverlay(new Text(`${title}\n\n${message}\n\nEnter = yes, Esc = no`, 1, 1), () =>
						resolve(false),
					);
					this.pendingConfirm = resolve;
				});
			},
			input: async (_title, placeholder) => {
				return new Promise<string | undefined>((resolve) => {
					const input = new (class extends Text {})("", 1, 1);
					this.showOverlay(input, () => resolve(undefined));
					void placeholder;
					this.pendingInput = { resolve };
				});
			},
			notify: (message, type = "info") => {
				if (type === "error") {
					this.showError(message);
				} else if (type === "warning") {
					this.showStatus(`Warning: ${message}`);
				} else {
					this.showStatus(message);
				}
			},
			onTerminalInput: () => noop,
			setStatus: (key, text) => {
				this.footerData.setExtensionStatus(key, text);
				this.tui.requestRender();
			},
			setWorkingMessage: noop,
			setWorkingVisible: noop,
			setWorkingIndicator: noop,
			setHiddenThinkingLabel: noop,
			setWidget: (_key, content) => {
				if (content === undefined) return;
				if (Array.isArray(content)) this.widgetAbove.addChild(new Text((content as string[]).join("\n"), 0, 0));
			},
			setFooter: noop,
			setHeader: noop,
			setTitle: (title) => this.tui.terminal.setTitle(title),
			custom: async () => undefined as never,
			pasteToEditor: (text) => this.editor.setText(text),
			setEditorText: (text) => this.editor.setText(text),
			getEditorText: () => this.editor.getText(),
			editor: async (title, prefill) => {
				void title;
				this.editor.setText(prefill ?? "");
				return undefined;
			},
			addAutocompleteProvider: noop,
			setEditorComponent: noop,
			getEditorComponent: () => undefined,
			get theme() {
				return theme as never;
			},
			getToolsExpanded: () => this.toolExpanded,
			setToolsExpanded: (expanded) => {
				this.toolExpanded = expanded;
			},
		};
	}

	private pendingSelect?: { options: string[]; resolve: (value: string | undefined) => void };
	private pendingConfirm?: (value: boolean) => void;
	private pendingInput?: { resolve: (value: string | undefined) => void };

	private showOverlay(component: Component, onCancel: () => void, focus?: Component): void {
		this.hideOverlay();
		this.cancelOverlay = onCancel;
		this.activeOverlay = this.tui.showOverlay(component, {
			width: "80%",
			minWidth: 30,
			maxHeight: "70%",
			margin: 1,
		});
		if (focus !== undefined) this.tui.setFocus(focus);
		this.tui.requestRender();
	}

	private cancelOverlay?: () => void;

	private hideOverlay(): void {
		this.activeOverlay?.hide();
		this.activeOverlay = undefined;
	}

	/** 选择器占据输入区，关闭后恢复编辑器；这样才参与 fullscreen 布局。 */
	private showSelector(component: Component, options: { focus?: Component; dispose?: () => void } = {}): void {
		this.closeOverlay();
		this.activeSelectorDispose?.();
		this.activeSelectorDispose = options.dispose;
		this.editorSlot.clear();
		this.editorSlot.addChild(new Spacer(1));
		this.editorSlot.addChild(component);
		this.tui.setFocus(options.focus ?? component);
		this.tui.requestRender();
	}

	private closeSelector(): void {
		const dispose = this.activeSelectorDispose;
		this.activeSelectorDispose = undefined;
		dispose?.();
		this.editorSlot.clear();
		this.editorSlot.addChild(new Spacer(1));
		this.editorSlot.addChild(this.editor);
		this.tui.setFocus(this.editor);
		this.tui.requestRender();
	}

	private closeOverlay(notifyCancel = true): void {
		const cancel = this.cancelOverlay;
		this.cancelOverlay = undefined;
		this.pendingSelect = undefined;
		this.pendingConfirm = undefined;
		this.pendingInput = undefined;
		this.hideOverlay();
		this.tui.setFocus(this.editor);
		this.tui.requestRender();
		if (notifyCancel) cancel?.();
	}

	/** 展示一个可键盘导航的列表浮层，返回所选值。 */
	private requestChoice(title: string, items: SelectItem[]): Promise<string | undefined> {
		if (items.length === 0) return Promise.resolve(undefined);
		return new Promise((resolve) => {
			const list = new SelectList(items, Math.min(items.length, 12), getSelectListTheme());
			const container = new Box(1, 1, (text: string) => theme.bg("userMessageBg", text));
			container.addChild(new Text(theme.fg("accent", title), 0, 0));
			container.addChild(new Spacer(1));
			container.addChild(list);
			const finish = (value: string | undefined) => {
				this.closeOverlay(false);
				resolve(value);
			};
			list.onSelect = (item) => finish(item.value);
			list.onCancel = () => finish(undefined);
			this.showOverlay(container, () => finish(undefined), list);
		});
	}

	/** 单行文本输入浮层；Esc 取消并返回 undefined。 */
	private requestText(title: string, placeholder?: string): Promise<string | undefined> {
		return new Promise((resolve) => {
			const input = new Input({ placeholder: placeholder ?? "" });
			const container = new Box(1, 1, (text: string) => theme.bg("userMessageBg", text));
			container.addChild(new Text(theme.fg("accent", title), 0, 0));
			container.addChild(input);
			const finish = (value: string | undefined) => {
				this.closeOverlay(false);
				resolve(value);
			};
			input.onSubmit = (value) => finish(value);
			input.onEscape = () => finish(undefined);
			this.showOverlay(container, () => finish(undefined), input);
		});
	}

	async run(): Promise<void> {
		await this.init();
		while (!this.quit) {
			const text = await this.waitForInput();
			await this.handleInput(text);
		}
	}

	private waitForInput(): Promise<string> {
		return new Promise((resolve) => {
			this.inputResolver = resolve;
		});
	}

	private onSubmit(text: string): void {
		if (this.pendingSelect) {
			const index = Number.parseInt(text.trim(), 10) - 1;
			const value = this.pendingSelect.options[index];
			const resolve = this.pendingSelect.resolve;
			this.pendingSelect = undefined;
			this.closeOverlay(false);
			resolve(value);
			return;
		}
		if (this.pendingConfirm) {
			const resolve = this.pendingConfirm;
			this.pendingConfirm = undefined;
			const yes = /^(y|yes)$/i.test(text.trim());
			this.closeOverlay(false);
			resolve(yes);
			return;
		}
		if (this.pendingInput) {
			const resolve = this.pendingInput.resolve;
			this.pendingInput = undefined;
			this.closeOverlay(false);
			resolve(text);
			return;
		}
		if (this.session.isStreaming) {
			void this.handleInput(text);
			return;
		}
		const resolve = this.inputResolver;
		this.inputResolver = undefined;
		this.editor.addToHistory?.(text);
		resolve?.(text);
	}

	private async handleInput(text: string): Promise<void> {
		const trimmed = text.trim();
		if (!trimmed) return;
		if (trimmed.startsWith("/")) {
			const skillExpanded = this.expandSkillCommand(trimmed);
			if (skillExpanded !== trimmed) {
				await this.session.prompt(skillExpanded, {
					source: "interactive",
					...(this.session.isStreaming ? { streamingBehavior: "steer" as const } : {}),
				});
				return;
			}
			const expanded = expandPromptTemplate(trimmed, this.session.resourceLoader.getPrompts().prompts);
			if (expanded !== trimmed) {
				await this.session.prompt(expanded, {
					source: "interactive",
					...(this.session.isStreaming ? { streamingBehavior: "steer" as const } : {}),
				});
				return;
			}
			await this.handleCommand(trimmed.slice(1));
			return;
		}
		if (trimmed.startsWith("!")) {
			await this.handleBash(
				trimmed.startsWith("!!") ? trimmed.slice(2) : trimmed.slice(1),
				trimmed.startsWith("!!"),
			);
			return;
		}
		const { prompt, images } = await this.expandFiles(trimmed);
		if (this.session.isStreaming) {
			await this.session.prompt(prompt, { images, source: "interactive", streamingBehavior: "steer" });
			return;
		}
		await this.session.prompt(prompt, { images, source: "interactive" });
	}

	private async expandFiles(
		text: string,
	): Promise<{ prompt: string; images: Awaited<ReturnType<typeof processFileArguments>>["images"] | undefined }> {
		const tokens = text.split(/\s+/);
		const fileTokens = tokens.filter((token) => token.startsWith("@") && token.length > 1);
		if (fileTokens.length === 0) return { prompt: text, images: undefined };
		const files = await processFileArguments(
			fileTokens.map((token) => token.slice(1)),
			{
				autoResizeImages: this.session.settingsManager.getImageAutoResize(),
				blockImages: this.session.settingsManager.getBlockImages(),
			},
		);
		const prompt = [text, files.text].filter(Boolean).join("\n\n");
		return { prompt, images: files.images.length > 0 ? files.images : undefined };
	}

	private async handleCommand(commandLine: string): Promise<void> {
		const [name, ...rest] = commandLine.split(/\s+/);
		const args = rest.join(" ");
		const host = this.session.extensionHost as ExtensionHost | undefined;
		if (host?.executeCommand && (await host.executeCommand(name ?? "", args))) return;

		switch (name) {
			case "quit":
			case "exit":
				this.requestQuit();
				return;
			case "settings":
				this.openSettingsSelector();
				return;
			case "model":
				await this.handleModelCommand(args || undefined);
				return;
			case "thinking":
				this.handleThinkingCommand(args || undefined);
				return;
			case "session":
				this.openSessionSelector();
				return;
			case "status":
				this.showSessionInfo();
				return;
			case "tree":
				this.openTreeSelector();
				return;
			case "scoped-models":
				this.openScopedModelsSelector();
				return;
			case "import":
				await this.handleImportCommand(args || undefined);
				return;
			case "fork":
				await this.handleForkCommand();
				return;
			case "clone":
				await this.handleCloneCommand();
				return;
			case "trust":
				this.openTrustSelector();
				return;
			case "login":
				await this.handleLoginCommand(args || undefined);
				return;
			case "logout":
				await this.handleLogoutCommand();
				return;
			case "compact":
				this.showStatus("Compacting...");
				try {
					const result = await this.session.compact(args || undefined);
					const after = result.estimatedTokensAfter;
					this.showStatus(
						after === undefined
							? "Session compacted"
							: `Session compacted: ${result.tokensBefore.toLocaleString()} → ${after.toLocaleString()} tokens`,
					);
				} catch (error) {
					this.showError(error instanceof Error ? error.message : String(error));
				}
				return;
			case "new": {
				const result = await this.runtimeHost.newSession();
				if (result.cancelled) return;
				await this.rebind();
				this.documentContainer.addChild(new Spacer(1));
				this.documentContainer.addChild(new Text(theme.fg("accent", "✓ New session started"), 1, 0));
				this.tui.requestRender();
				return;
			}
			case "reload":
				await this.session.reload();
				await this.rebind();
				return;
			case "name": {
				const value = args || (await this.requestText("Session name", "name"));
				if (value) this.session.setSessionName(value);
				return;
			}
			case "export":
				try {
					const filePath = this.session.exportToJsonl(args || undefined);
					this.showStatus(`Session exported to: ${filePath}`);
				} catch (error) {
					this.showError(error instanceof Error ? error.message : String(error));
				}
				return;
			case "copy":
				await this.copyLastMessage();
				return;
			default:
				this.showError(`Unknown command: /${name}`);
		}
	}

	private expandSkillCommand(text: string): string {
		if (!text.startsWith("/skill:")) return text;
		const spaceIndex = text.indexOf(" ");
		const skillName = spaceIndex === -1 ? text.slice(7) : text.slice(7, spaceIndex);
		const args = spaceIndex === -1 ? "" : text.slice(spaceIndex + 1).trim();
		const skill = this.session.resourceLoader.getSkills().skills.find((candidate) => candidate.name === skillName);
		if (!skill) return text;
		try {
			const body = parseFrontmatter(readFileSync(skill.filePath, "utf8")).body;
			const block = `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`;
			return args ? `${block}\n\n${args}` : block;
		} catch (error) {
			this.showError(error instanceof Error ? error.message : String(error));
			return text;
		}
	}

	private async handleModelCommand(searchTerm?: string): Promise<void> {
		if (!searchTerm) {
			this.openModelSelector();
			return;
		}
		const model = this.findModel(searchTerm);
		if (!model) {
			this.openModelSelector(searchTerm);
			return;
		}
		try {
			await this.session.setModel(model);
			this.showStatus(`Model: ${model.id}`);
		} catch (error) {
			this.showError(error instanceof Error ? error.message : String(error));
		}
	}

	private findModel(searchTerm: string): Model | undefined {
		const normalized = searchTerm.trim().toLowerCase();
		const models =
			this.session.scopedModels.length > 0
				? this.session.scopedModels.map((entry) => entry.model)
				: [...this.session.getAvailableModels()];
		return models.find((model) => {
			const reference = `${model.provider}/${model.id}`.toLowerCase();
			return (
				reference === normalized ||
				model.id.toLowerCase() === normalized ||
				(model.name ?? "").toLowerCase() === normalized
			);
		});
	}

	private handleThinkingCommand(searchTerm?: string): void {
		const levels = this.session.getAvailableThinkingLevels();
		if (!searchTerm) {
			this.openThinkingSelector();
			return;
		}
		const normalized = searchTerm.trim().toLowerCase();
		const level = levels.find((candidate) => candidate.toLowerCase() === normalized);
		if (!level) {
			this.showError(`Unknown thinking level "${searchTerm}". Available levels: ${levels.join(", ")}.`);
			return;
		}
		this.session.setThinkingLevel(level);
		this.showStatus(`Thinking level: ${level}`);
	}

	private showSessionInfo(): void {
		const stats = this.session.getSessionStats();
		const name = this.session.sessionName;
		const lines: string[] = [];
		lines.push(theme.bold("Session Info"));
		lines.push("");
		if (name) lines.push(`${theme.fg("muted", "Name:")} ${name}`);
		lines.push(`${theme.fg("muted", "File:")} ${stats.sessionFile ?? "In-memory"}`);
		lines.push(`${theme.fg("muted", "ID:")} ${stats.sessionId}`);
		lines.push("");
		lines.push(theme.bold("Messages"));
		lines.push(`${theme.fg("muted", "Total:")} ${stats.totalMessages}`);
		lines.push(`${theme.fg("muted", "User:")} ${stats.userMessages}`);
		lines.push(`${theme.fg("muted", "Assistant:")} ${stats.assistantMessages}`);
		lines.push(`${theme.fg("muted", "Tools:")} ${stats.toolCalls} calls, ${stats.toolResults} results`);
		lines.push("");
		lines.push(theme.bold("Tokens"));
		lines.push(`${theme.fg("muted", "Input:")} ${stats.tokens.input.toLocaleString()}`);
		if (stats.tokens.cacheRead > 0 || stats.tokens.cacheWrite > 0) {
			lines.push(`  ${theme.fg("muted", "Cached:")} ${stats.tokens.cacheRead.toLocaleString()}`);
		}
		lines.push(`${theme.fg("muted", "Output:")} ${stats.tokens.output.toLocaleString()}`);
		lines.push(`${theme.fg("muted", "Total:")} ${stats.tokens.total.toLocaleString()}`);
		lines.push("");
		lines.push(`${theme.fg("muted", "Cost:")} $${stats.cost.toFixed(3)}`);
		if (stats.contextUsage) {
			const percent = stats.contextUsage.percent;
			const used = stats.contextUsage.tokens;
			lines.push(
				`${theme.fg("muted", "Context:")} ${used === null ? "unknown" : used.toLocaleString()} / ${stats.contextUsage.contextWindow.toLocaleString()}${percent === null ? "" : ` (${percent.toFixed(1)}%)`}`,
			);
		}
		this.documentContainer.addChild(new Spacer(1));
		this.documentContainer.addChild(new Text(lines.join("\n"), 1, 0));
		this.tui.requestRender();
	}

	private async handleImportCommand(path: string | undefined): Promise<void> {
		const inputPath = path || (await this.requestText("Import session JSONL", "path/to/session.jsonl"));
		if (!inputPath) return;
		try {
			const result = await this.runtimeHost.importFromJsonl(inputPath);
			if (!result.cancelled) {
				await this.rebind();
				this.showStatus(`Imported session: ${this.session.sessionFile ?? inputPath}`);
			}
		} catch (error) {
			this.showError(error instanceof Error ? error.message : String(error));
		}
	}

	private async handleForkCommand(): Promise<void> {
		const entries = this.session.sessionManager
			.getEntries()
			.filter((entry): entry is SessionMessageEntry => entry.type === "message" && entry.message.role === "user");
		if (entries.length === 0) {
			this.showStatus("No messages to fork from");
			return;
		}
		const items: SelectItem[] = entries.map((entry) => {
			const content = entry.message.role === "user" ? entry.message.content : [];
			const text =
				typeof content === "string"
					? content
					: content
							.filter((block) => block.type === "text")
							.map((block) => block.text)
							.join(" ");
			const normalized = text.replace(/\s+/g, " ").trim();
			const label = normalized.length > 70 ? `${normalized.slice(0, 69)}…` : normalized;
			return { value: entry.id, label: label || "(empty message)", description: entry.timestamp };
		});
		const entryId = await this.requestChoice("Fork from user message", items);
		if (!entryId) return;
		try {
			const result = await this.runtimeHost.fork(entryId);
			if (result.cancelled) return;
			await this.rebind();
			this.editor.setText(result.selectedText ?? "");
			this.showStatus("Forked to new session");
		} catch (error) {
			this.showError(error instanceof Error ? error.message : String(error));
		}
	}

	private async handleCloneCommand(): Promise<void> {
		const leafId = this.session.sessionManager.getLeafId();
		if (!leafId) {
			this.showStatus("Nothing to clone yet");
			return;
		}
		try {
			const result = await this.runtimeHost.fork(leafId, { position: "at" });
			if (result.cancelled) return;
			await this.rebind();
			this.editor.setText("");
			this.showStatus("Cloned to new session");
		} catch (error) {
			this.showError(error instanceof Error ? error.message : String(error));
		}
	}

	private openTrustSelector(): void {
		const cwd = this.session.projectDir;
		const store = new ProjectTrustStore(this.runtimeHost.services.agentDir);
		const selector = new TrustSelectorComponent({
			cwd,
			savedDecision: store.getEntry(cwd),
			projectTrusted: this.session.settingsManager.isProjectTrusted(),
			onSelect: (selection) => {
				try {
					store.setMany(selection.updates);
					this.closeSelector();
					this.showStatus(
						`Saved trust decision: ${selection.trusted ? "trusted" : "untrusted"}. Restart aer for this to take effect.`,
					);
				} catch (error) {
					this.closeSelector();
					this.showError(error instanceof Error ? error.message : String(error));
				}
			},
			onCancel: () => this.closeSelector(),
		});
		this.showSelector(selector);
	}

	private async handleLoginCommand(providerId: string | undefined): Promise<void> {
		const runtime = this.session.modelRuntime;
		if (!(runtime instanceof ModelRuntime)) {
			this.showError("Auth management is unavailable for this runtime");
			return;
		}
		const providers = this.getLoginProviders();
		if (providers.length === 0) {
			this.showStatus("No provider supports interactive login");
			return;
		}
		const selected =
			providerId ??
			(await this.requestChoice(
				"Select provider to log in",
				providers.map((provider) => ({ value: provider.id, label: provider.name, description: provider.id })),
			));
		if (!selected) return;
		const provider = providers.find((candidate) => candidate.id === selected);
		if (!provider) {
			this.showError(`Provider does not support login: ${selected}`);
			return;
		}
		try {
			await runtime.login(provider.id, {
				prompt: async (prompt) => {
					const value = await this.requestText(prompt.message, prompt.placeholder);
					if (value === undefined) throw new Error("Login cancelled");
					return value;
				},
			});
			const refreshed = await this.refreshModelCatalogs({ providers: [provider.id] });
			if (refreshed.aborted) {
				this.showStatus(`Logged in: ${provider.name}; model catalog refresh timed out`);
			} else if (refreshed.errors.size > 0) {
				const message = [...refreshed.errors]
					.map(([providerId, error]) => `${providerId}: ${error.message}`)
					.join("; ");
				this.showStatus(`Logged in: ${provider.name}; model catalog refresh failed: ${message}`);
			} else {
				this.showStatus(`Logged in: ${provider.name}`);
			}
			this.setupAutocompleteProvider();
			this.tui.requestRender();
		} catch (error) {
			this.showError(error instanceof Error ? error.message : String(error));
		}
	}

	private async handleLogoutCommand(): Promise<void> {
		const runtime = this.session.modelRuntime;
		if (!(runtime instanceof ModelRuntime)) {
			this.showError("Auth management is unavailable for this runtime");
			return;
		}
		try {
			const credentials = await runtime.listCredentials();
			if (credentials.length === 0) {
				this.showStatus("No saved credentials");
				return;
			}
			const providerId = await this.requestChoice(
				"Select provider to log out",
				credentials.map((credential) => ({
					value: credential.providerId,
					label: credential.providerId,
					description: credential.type,
				})),
			);
			if (!providerId) return;
			await runtime.logout(providerId);
			this.showStatus(`Logged out: ${providerId}`);
			this.setupAutocompleteProvider();
			this.tui.requestRender();
		} catch (error) {
			this.showError(error instanceof Error ? error.message : String(error));
		}
	}

	private async rebind(): Promise<void> {
		this.footerData.setCwd(this.session.projectDir);
		this.refreshStartupHeader();
		this.rebuildTranscript();
		this.bindSession();
		await this.bindExtensions();
		this.setupAutocompleteProvider();
		this.footer?.dispose?.();
		this.footer = new FooterComponent(this.session, this.footerData);
		this.footerSlot.clear();
		this.footerSlot.addChild(this.footer);
		this.updateTerminalTitle();
		this.tui.invalidate();
		this.tui.requestRender();
	}

	private async handleBash(command: string, excludeFromContext: boolean): Promise<void> {
		if (!command.trim()) return;
		const component = new BashExecutionComponent(command, this.tui, excludeFromContext);
		this.documentContainer.addChild(component);
		this.tui.requestRender();
		const result = await execCommand("bash", ["-lc", command], this.session.projectDir);
		component.appendOutput(result.stdout);
		component.appendOutput(result.stderr);
		component.setComplete(result.code, result.killed);
		this.tui.requestRender();
		if (!excludeFromContext) {
			const text = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
			await this.session.prompt(`Command: ${command}\n\n${text}`, { source: "interactive" });
		}
	}

	private openModelSelector(initialSearch?: string): void {
		const models = this.session.getAvailableModels();
		const selector = new ModelSelectorComponent({
			currentModel: this.session.model,
			models,
			scopedModels: this.session.scopedModels,
			initialSearch: initialSearch,
			onSelect: (model) => {
				this.closeSelector();
				void this.session
					.setModel(model)
					.then(() => {
						this.showStatus(`Model: ${model.id}`);
						this.tui.requestRender();
					})
					.catch((error: unknown) => this.showError(error instanceof Error ? error.message : String(error)));
			},
			onCancel: () => this.closeSelector(),
			refreshModels: async () => {
				if (process.env.AER_OFFLINE !== undefined) return this.session.getAvailableModels();
				const result = await this.refreshModelCatalogs();
				if (result.aborted) {
					throw new Error("Model catalog refresh timed out; showing cached models.");
				}
				if (result.errors.size > 0) {
					const message = [...result.errors]
						.map(([provider, error]) => `${provider}: ${error.message}`)
						.join("; ");
					throw new Error(`Could not refresh model catalogs: ${message}`);
				}
				this.tui.requestRender();
				return this.session.getAvailableModels();
			},
			tui: this.tui,
		});
		this.showSelector(selector, { dispose: () => selector.dispose() });
	}

	private openSettingsSelector(): void {
		const manager = this.session.settingsManager;
		const settings = manager.getSettings();
		const currentModel = this.session.model;
		const availableThinkingLevels = currentModel ? getSupportedThinkingLevels(currentModel) : ["off" as const];
		const defaultProvider = settings.defaultProvider;
		const defaultModel = settings.defaultModel;
		const defaultModelKey = defaultProvider && defaultModel ? `${defaultProvider}/${defaultModel}` : "not set";
		const updateTerminal = (patch: Partial<NonNullable<Settings["terminal"]>>) => {
			manager.setAgentSetting("terminal", { ...manager.getSettings().terminal, ...patch });
		};
		const updateImages = (patch: Partial<NonNullable<Settings["images"]>>) => {
			manager.setAgentSetting("images", { ...manager.getSettings().images, ...patch });
		};
		const updateMarkdown = (patch: Partial<NonNullable<Settings["markdown"]>>) => {
			manager.setAgentSetting("markdown", { ...manager.getSettings().markdown, ...patch });
		};

		let selector: SettingsSelectorComponent;
		selector = new SettingsSelectorComponent(
			{
				autoCompact: this.session.autoCompactionEnabled,
				defaultModel: defaultModelKey,
				currentModel,
				availableDefaultModels: this.session.getAvailableModels(),
				showImages: manager.getShowImages(),
				imageWidthCells: manager.getImageWidthCells(),
				autoResizeImages: manager.getImageAutoResize(),
				blockImages: manager.getBlockImages(),
				enableSkillCommands: manager.getEnableSkillCommands(),
				steeringMode: this.session.steeringMode,
				followUpMode: this.session.followUpMode,
				transport: manager.getTransport(),
				verbosity: this.verbosity,
				thinkingLevel: manager.getDefaultThinkingLevel() ?? "off",
				availableThinkingLevels,
				modelThinkingLevels: settings.modelThinkingLevels ?? {},
				currentTheme: getCurrentThemeName() ?? manager.getTheme() ?? "dark",
				availableThemes: getAvailableThemes(),
				hideThinkingBlock: this.hideThinkingBlock,
				mermaidRenderingMode: manager.getMermaidRenderingMode(),
				showCacheMissNotices: settings.showCacheMissNotices ?? false,
				collapseChangelog: manager.getCollapseChangelog(),
				enableInstallTelemetry: manager.getEnableInstallTelemetry(),
				doubleEscapeAction: manager.getDoubleEscapeAction(),
				treeFilterMode: manager.getTreeFilterMode(),
				showHardwareCursor: manager.getShowHardwareCursor(),
				editorPaddingX: manager.getEditorPaddingX(),
				outputPad: manager.getOutputPad(),
				autocompleteMaxVisible: manager.getAutocompleteMaxVisible(),
				quietStartup: manager.getQuietStartup(),
				defaultProjectTrust: manager.getDefaultProjectTrust(),
				clearOnShrink: manager.getClearOnShrink(),
				showTerminalProgress: manager.getShowTerminalProgress(),
				tuiMode: manager.getTuiMode(),
				fullscreenExitOutput: manager.getFullscreenExitOutput(),
				fullscreenScrollbar: manager.getFullscreenScrollbar(),
				fullscreenCopyOnSelect: manager.getFullscreenCopyOnSelect(),
				warnings: manager.getWarnings(),
			},
			{
				onAutoCompactChange: (enabled) => this.session.setAutoCompactionEnabled(enabled),
				onShowImagesChange: (enabled) => {
					updateTerminal({ showImages: enabled });
					for (const child of this.documentContainer.children) {
						if (child instanceof ToolExecutionComponent) child.setShowImages(enabled);
					}
					for (const pending of this.pendingTools.values()) pending.component.setShowImages(enabled);
					this.tui.requestRender();
				},
				onImageWidthCellsChange: (width) => {
					updateTerminal({ imageWidthCells: width });
					for (const child of this.documentContainer.children) {
						if (child instanceof ToolExecutionComponent) child.setImageWidthCells(width);
					}
					for (const pending of this.pendingTools.values()) pending.component.setImageWidthCells(width);
					this.tui.requestRender();
				},
				onAutoResizeImagesChange: (enabled) => updateImages({ autoResize: enabled }),
				onBlockImagesChange: (blocked) => updateImages({ blockImages: blocked }),
				onEnableSkillCommandsChange: (enabled) => {
					manager.setAgentSetting("enableSkillCommands", enabled);
					this.setupAutocompleteProvider();
				},
				onSteeringModeChange: (mode) => this.session.setSteeringMode(mode),
				onFollowUpModeChange: (mode) => this.session.setFollowUpMode(mode),
				onTransportChange: (transport) => {
					manager.setTransport(transport);
					this.session.agent.transport = transport;
				},
				onVerbosityChange: (verbosity) => this.setVerbosity(verbosity),
				onModelThinkingLevelChange: (provider, modelId, level) => {
					manager.setModelThinkingLevel(provider, modelId, level);
					const current = this.session.model;
					if (current && current.provider === provider && current.id === modelId) {
						this.session.setThinkingLevel(level);
					}
				},
				onModelThinkingLevelRemove: (provider, modelId) => {
					manager.removeModelThinkingLevel(provider, modelId);
					const current = this.session.model;
					if (current && current.provider === provider && current.id === modelId) {
						this.session.setThinkingLevel(manager.getDefaultThinkingLevel() ?? "off");
					}
				},
				onThemeChange: (name) => {
					manager.setTheme(name);
					const result = applyTheme(name);
					if (!result.success && result.error) {
						this.showError(result.error);
						return;
					}
					this.tui.invalidate();
					this.tui.requestRender();
				},
				onHideThinkingBlockChange: (hidden) => {
					manager.setAgentSetting("hideThinkingBlock", hidden);
					this.hideThinkingBlock = hidden;
					for (const child of this.documentContainer.children) {
						if (child instanceof AssistantMessageComponent) {
							if (this.verbosity === "low") child.setThinkingMode("omit");
							else child.setHideThinkingBlock(hidden);
						}
					}
				},
				onMermaidRenderingModeChange: (mode) => updateMarkdown({ mermaid: mode }),
				onShowCacheMissNoticesChange: (shown) => manager.setAgentSetting("showCacheMissNotices", shown),
				onCollapseChangelogChange: (collapsed) => manager.setAgentSetting("collapseChangelog", collapsed),
				onEnableInstallTelemetryChange: (enabled) => manager.setAgentSetting("enableInstallTelemetry", enabled),
				onDoubleEscapeActionChange: (action) => manager.setAgentSetting("doubleEscapeAction", action),
				onTreeFilterModeChange: (mode) => manager.setAgentSetting("treeFilterMode", mode),
				onShowHardwareCursorChange: (enabled) => {
					manager.setAgentSetting("showHardwareCursor", enabled);
					this.tui.setShowHardwareCursor(enabled);
				},
				onEditorPaddingXChange: (padding) => {
					manager.setAgentSetting("editorPaddingX", padding);
					this.editor.setPaddingX(padding);
				},
				onOutputPadChange: (padding) => {
					manager.setAgentSetting("outputPad", padding);
					this.outputPad = padding;
					for (const child of this.documentContainer.children) {
						if (child instanceof UserMessageComponent || child instanceof AssistantMessageComponent) {
							child.setOutputPad(padding);
						}
					}
					this.streamingComponent?.setOutputPad(padding);
					this.tui.requestRender();
				},
				onAutocompleteMaxVisibleChange: (maxVisible) => {
					manager.setAgentSetting("autocompleteMaxVisible", maxVisible);
					this.editor.setAutocompleteMaxVisible(maxVisible);
				},
				onQuietStartupChange: (enabled) => {
					manager.setQuietStartup(enabled);
					this.refreshStartupHeader();
					this.tui.invalidate();
					this.tui.requestRender();
				},
				onDefaultProjectTrustChange: (trust) => manager.setDefaultProjectTrust(trust),
				onClearOnShrinkChange: (enabled) => {
					updateTerminal({ clearOnShrink: enabled });
					this.tui.setClearOnShrink(enabled);
				},
				onShowTerminalProgressChange: (enabled) => updateTerminal({ showTerminalProgress: enabled }),
				onTuiModeChange: (mode) => {
					if (!this.switchTuiMode(mode)) {
						selector.getSettingsList().updateValue("tui-mode", this.renderer.mode);
						this.showStatus("Close active overlays before changing TUI mode");
						return;
					}
					manager.setTuiMode(mode);
					this.showStatus(`TUI mode: ${mode}`);
				},
				onFullscreenExitOutputChange: (output) => manager.setAgentSetting("fullscreenExitOutput", output),
				onFullscreenScrollbarChange: (mode) => {
					manager.setAgentSetting("fullscreenScrollbar", mode);
					this.transcriptScrollView?.setScrollbar(mode);
				},
				onFullscreenCopyOnSelectChange: (enabled) => {
					manager.setAgentSetting("fullscreenCopyOnSelect", enabled);
					if (this.renderer instanceof TuiAltScreen) this.renderer.setCopyOnSelect(enabled);
				},
				onWarningsChange: (warnings) => manager.setAgentSetting("warnings", warnings),
				onCancel: () => this.closeSelector(),
			},
		);
		this.showSelector(selector, { focus: selector.getSettingsList() });
	}

	private openScopedModelsSelector(): void {
		const models = [...this.session.getAvailableModels()];
		const scopedIds = this.session.scopedModels.map((entry) => `${entry.model.provider}/${entry.model.id}`);
		const selector = new ScopedModelsSelectorComponent(
			{ allModels: models, enabledModelIds: scopedIds.length > 0 ? scopedIds : null },
			{
				onChange: (enabledModelIds) => {
					this.session.setScopedModels(
						enabledModelIds === null
							? []
							: enabledModelIds
									.map((id) => models.find((model) => `${model.provider}/${model.id}` === id))
									.filter((model): model is Model => model !== undefined),
					);
				},
				onPersist: (enabledModelIds) => {
					this.session.settingsManager.setEnabledModels(enabledModelIds ?? undefined);
					this.showStatus("Saved model selection");
				},
				onCancel: () => this.closeSelector(),
			},
		);
		this.showSelector(selector);
	}

	private openThinkingSelector(): void {
		const selector = new ThinkingSelectorComponent({
			currentLevel: this.session.thinkingLevel,
			availableLevels: this.session.getAvailableThinkingLevels(),
			onSelect: (level) => {
				this.closeSelector();
				this.session.setThinkingLevel(level);
				this.tui.requestRender();
			},
			onCancel: () => this.closeSelector(),
		});
		this.showSelector(selector);
	}

	private openSessionSelector(): void {
		const projectDir = this.session.projectDir;
		const selector = new SessionSelectorComponent({
			loadCurrentSessions: async () => listSessions(getDefaultSessionDir(projectDir), projectDir),
			loadAllSessions: async () => listSessions(getDefaultSessionDir(projectDir)),
			currentSessionFilePath: this.session.sessionFile,
			requestRender: () => this.tui.requestRender(),
			renameSession: async (sessionPath, nextName) => {
				const currentFile = this.session.sessionFile;
				if (currentFile && resolve(sessionPath) === resolve(currentFile)) {
					this.session.setSessionName(nextName);
					return;
				}
				SessionManager.open(projectDir, sessionPath).appendSessionInfo(nextName);
			},
			onDeleteCurrentSession: () => {
				this.closeSelector();
				void this.runtimeHost
					.newSession()
					.then(async (result) => {
						if (result.cancelled) return;
						await this.rebind();
					})
					.catch((error: unknown) => this.showError(error instanceof Error ? error.message : String(error)));
			},
			onSelect: (path) => {
				this.closeSelector();
				void this.runtimeHost
					.switchSession(path)
					.then(async () => {
						await this.rebind();
						this.showStatus("Resumed session");
					})
					.catch((error: unknown) => this.showError(error instanceof Error ? error.message : String(error)));
			},
			onCancel: () => this.closeSelector(),
		});
		this.showSelector(selector);
	}

	private openTreeSelector(): void {
		const selector = new TreeSelectorComponent({
			tree: this.session.sessionManager.getTree(),
			currentLeafId: this.session.sessionManager.getLeafId(),
			terminalHeight: this.tui.terminal.rows,
			initialFilterMode: this.session.settingsManager.getTreeFilterMode(),
			onSelect: (entryId) => {
				this.closeSelector();
				void this.session.navigateTree(entryId).then(() => this.tui.requestRender());
			},
			onCancel: () => this.closeSelector(),
		});
		this.showSelector(selector);
	}

	/**
	 * 状态写入会话记录区，而不是固定底栏；连续的状态替换上一行，避免堆叠。
	 */
	private showStatus(message: string): void {
		const children = this.documentContainer.children;
		const last = children[children.length - 1];
		const secondLast = children[children.length - 2];
		if (last && secondLast && last === this.lastStatusText && secondLast === this.lastStatusSpacer) {
			this.lastStatusText.setText(theme.fg("muted", message));
			this.tui.requestRender();
			return;
		}
		const spacer = new Spacer(1);
		const text = new Text(theme.fg("muted", message), 1, 0);
		this.documentContainer.addChild(spacer);
		this.documentContainer.addChild(text);
		this.lastStatusSpacer = spacer;
		this.lastStatusText = text;
		this.tui.requestRender();
	}

	private showError(message: string): void {
		this.documentContainer.addChild(new Spacer(1));
		this.documentContainer.addChild(new Text(theme.fg("error", `Error: ${message}`), 1, 0));
		this.tui.requestRender();
	}

	/** 从当前会话的活动分支重建 transcript；用于恢复、导入、分叉等会话替换。 */
	private rebuildTranscript(): void {
		this.documentContainer.clear();
		this.documentContainer.addChild(this.headerContainer);
		this.pendingContainer.clear();
		this.lastSteeringQueue = [];
		this.pendingSteerMessages = [];
		this.pendingFollowUps = [];
		this.turnUsages = [];
		this.pendingTools.clear();
		this.streamingComponent = undefined;
		this.currentActivityGroup = undefined;
		this.streamingThinkingComponent = undefined;
		this.streamingThinkingGroup = undefined;
		this.streamingAssistantMounted = false;
		this.lastStatusSpacer = undefined;
		this.lastStatusText = undefined;
		this.renderSessionItems(this.session.sessionManager.getSelectedEntryPath());
		this.updateBannerRunning();
		this.tui.requestRender();
	}

	private renderLowAssistantMessage(
		message: AssistantMessage,
		renderedPendingTools: Map<string, { component: ToolExecutionComponent; group?: ActivityGroupComponent }>,
	): void {
		let assistantComponent: AssistantMessageComponent | undefined;
		let assistantMounted = false;
		let thinkingComponent: Markdown | undefined;
		let hasActivity = false;
		const mountAssistant = () => {
			if (assistantMounted) return;
			this.closeActivityGroup();
			assistantComponent ??= this.createAssistantMessageComponent(message);
			this.documentContainer.addChild(assistantComponent);
			assistantMounted = true;
		};

		for (const content of message.content) {
			if (content.type === "thinking" && content.thinking.trim()) {
				if (!thinkingComponent) {
					thinkingComponent = this.createThinkingComponent(this.thinkingTextOf(message));
					const group = this.getOrCreateActivityGroup();
					group.addThinking(thinkingComponent);
					hasActivity = true;
				}
			} else if (content.type === "text" && content.text.trim()) {
				mountAssistant();
			} else if (content.type === "toolCall") {
				const component = this.createToolComponent(content.name, content.id, content.arguments);
				const group = this.addToolComponentToTranscript(component, content.name);
				hasActivity = true;
				if (message.stopReason === "aborted" || message.stopReason === "error") {
					component.updateResult({
						content: [
							{
								type: "text",
								text: message.stopReason === "aborted" ? "Operation aborted" : message.errorMessage || "Error",
							},
						],
						isError: true,
					});
				} else {
					renderedPendingTools.set(content.id, { component, ...(group ? { group } : {}) });
				}
			}
		}
		if (
			!assistantMounted &&
			(message.stopReason === "error" || message.stopReason === "aborted") &&
			!message.content.some((content) => content.type === "toolCall")
		) {
			mountAssistant();
		}
		if (!assistantMounted && !hasActivity) mountAssistant();
	}

	private renderSessionItems(entries: readonly SessionEntry[]): void {
		this.currentActivityGroup = undefined;
		let turnUsages: Usage[] = [];
		const flushTurnUsage = (): void => {
			if (turnUsages.length === 0) return;
			this.closeActivityGroup();
			this.documentContainer.addChild(new Spacer(1));
			this.documentContainer.addChild(new TurnTokenUsageComponent(turnUsages));
			turnUsages = [];
		};
		const renderedPendingTools = new Map<
			string,
			{ component: ToolExecutionComponent; group?: ActivityGroupComponent }
		>();
		for (const entry of entries) {
			if (entry.type === "custom") continue;
			for (const message of entryToContextMessages(entry)) {
				switch (message.role) {
					case "assistant": {
						if (message.usage.totalTokens > 0) turnUsages.push(message.usage);
						if (this.verbosity === "low") {
							this.renderLowAssistantMessage(message, renderedPendingTools);
							break;
						}
						this.documentContainer.addChild(this.createAssistantMessageComponent(message));
						for (const content of message.content) {
							if (content.type !== "toolCall") continue;
							const component = this.createToolComponent(content.name, content.id, content.arguments);
							this.documentContainer.addChild(component);
							if (message.stopReason === "aborted" || message.stopReason === "error") {
								component.updateResult({
									content: [
										{
											type: "text",
											text:
												message.stopReason === "aborted"
													? "Operation aborted"
													: message.errorMessage || "Error",
										},
									],
									isError: true,
								});
							} else {
								renderedPendingTools.set(content.id, { component });
							}
						}
						break;
					}
					case "toolResult": {
						const pending = renderedPendingTools.get(message.toolCallId);
						if (pending) {
							pending.component.updateResult(message);
							renderedPendingTools.delete(message.toolCallId);
						} else {
							const fallback = this.createToolComponent(message.toolName, message.toolCallId, {});
							fallback.updateResult(message);
							this.addToolComponentToTranscript(fallback, message.toolName);
						}
						break;
					}
					case "user": {
						flushTurnUsage();
						this.closeActivityGroup();
						const text = textOf(message);
						if (!text.trim()) break;
						this.documentContainer.addChild(new Spacer(1));
						this.documentContainer.addChild(new UserMessageComponent(text, getMarkdownTheme(), this.outputPad));
						this.editor.addToHistory?.(text);
						break;
					}
					case "compactionSummary":
						flushTurnUsage();
						this.closeActivityGroup();
						this.documentContainer.addChild(new Spacer(1));
						this.documentContainer.addChild(
							new Text(`${theme.bold("Compaction summary")}\n\n${message.summary}`, 1, 0),
						);
						break;
					case "branchSummary":
						flushTurnUsage();
						this.closeActivityGroup();
						this.documentContainer.addChild(new Spacer(1));
						this.documentContainer.addChild(
							new Text(`${theme.bold("Branch summary")}\n\n${message.summary}`, 1, 0),
						);
						break;
					case "custom": {
						this.closeActivityGroup();
						if (!message.display) break;
						const text = textOf(message);
						if (!text.trim()) break;
						this.documentContainer.addChild(new Spacer(1));
						this.documentContainer.addChild(new Text(theme.fg("muted", `[${message.customType}]`), 1, 0));
						this.documentContainer.addChild(new UserMessageComponent(text, getMarkdownTheme(), this.outputPad));
						break;
					}
					default:
						break;
				}
			}
		}
		flushTurnUsage();
		for (const [toolCallId, pending] of renderedPendingTools) {
			this.pendingTools.set(toolCallId, pending);
		}
	}

	/** 追加一条用户消息（与 message_start 共享排版）；返回可回滚的组件引用。 */
	private appendUserMessage(text: string): { spacer?: Spacer; component: UserMessageComponent } {
		this.closeActivityGroup();
		const spacer = new Spacer(1);
		this.documentContainer.addChild(spacer);
		const component = new UserMessageComponent(text, getMarkdownTheme(), this.outputPad);
		this.documentContainer.addChild(component);
		return { spacer, component };
	}

	/** steer 已即时展示到 transcript；若在投递前被撤回，移除这些临时组件。 */
	private discardPendingSteeringMessages(): void {
		for (const entry of this.pendingSteerMessages) {
			if (entry.spacer) this.documentContainer.removeChild(entry.spacer);
			this.documentContainer.removeChild(entry.component);
		}
		this.pendingSteerMessages = [];
	}

	private updatePendingFollowUps(): void {
		this.pendingContainer.clear();
		if (this.pendingFollowUps.length === 0) return;
		this.pendingContainer.addChild(new Spacer(1));
		for (let i = 0; i < this.pendingFollowUps.length; i++) {
			if (i > 0) this.pendingContainer.addChild(new Spacer(1));
			this.pendingContainer.addChild(new QueuedFollowUpRow(this.pendingFollowUps[i]!, this.outputPad));
		}
	}

	/**
	 * 同步队列显示：steer 立即作为用户消息加入 transcript；followUp 渲染在底部待处理区。
	 */
	private handleQueueUpdate(steering: readonly string[], followUp: readonly string[]): void {
		const remaining = new Map<string, number>();
		for (const text of this.lastSteeringQueue) remaining.set(text, (remaining.get(text) ?? 0) + 1);
		const additions: string[] = [];
		for (const text of steering) {
			const count = remaining.get(text) ?? 0;
			if (count > 0) remaining.set(text, count - 1);
			else additions.push(text);
		}
		this.lastSteeringQueue = [...steering];
		for (const text of additions) {
			const entry = this.appendUserMessage(text);
			this.pendingSteerMessages.push({ text, ...entry });
		}
		this.pendingFollowUps = [...followUp];
		this.updatePendingFollowUps();
	}

	private updateBannerRunning(): void {
		this.banner?.setRunning(this.session.isStreaming || this.session.isCompacting);
	}

	/** 展开的活动组头部滚出视口时，把头部吸顶到 banner 下方，便于点击收起。 */
	private getPinnedActivityHeader(
		scrollTop: number,
		_viewportHeight: number,
		hovered = false,
	): { text: string; onPress: () => void } | undefined {
		let target: ActivityGroupComponent | undefined;
		for (const [group, offset] of this.documentContainer.getActivityGroups()) {
			if (!group.isExpanded) continue;
			const headerTop = offset.top + 1; // 组内先渲染 1 行 spacer，再是头部
			const bottom = offset.top + offset.height;
			if (headerTop < scrollTop && bottom > scrollTop) target = group;
		}
		if (!target) return undefined;
		const group = target;
		return {
			text: ` ${group.getHeaderLine(hovered)}`,
			onPress: () => {
				group.setExpanded(false);
				this.tui.requestRender();
			},
		};
	}

	private async handleEvent(event: AgentSessionEvent): Promise<void> {
		switch (event.type) {
			case "message_start":
				if (event.message.role === "user") {
					const text = textOf(event.message);
					const pendingIndex = this.pendingSteerMessages.findIndex((entry) => entry.text === text);
					if (pendingIndex !== -1) {
						this.pendingSteerMessages.splice(pendingIndex, 1);
					} else {
						this.appendUserMessage(text);
					}
				} else if (event.message.role === "assistant") {
					this.streamingComponent = this.createAssistantMessageComponent(event.message);
					if (this.verbosity === "low") {
						this.streamingAssistantMounted = false;
						this.streamingThinkingComponent = undefined;
						this.streamingThinkingGroup = undefined;
					} else {
						this.documentContainer.addChild(this.streamingComponent);
					}
				}
				break;
			case "message_update":
				if (event.message.role === "assistant" && this.streamingComponent) {
					this.streamingComponent.updateContent(event.message, true);
					if (this.verbosity === "low") {
						this.syncStreamingAssistant(event.message, this.streamingComponent, true);
					} else {
						for (const block of event.message.content) {
							if (block.type !== "toolCall") continue;
							const pending = this.pendingTools.get(block.id);
							if (pending) {
								pending.component.updateArgs(block.arguments);
								continue;
							}
							const component = this.createToolComponent(block.name, block.id, block.arguments);
							this.documentContainer.addChild(component);
							this.pendingTools.set(block.id, { component });
						}
					}
				}
				break;
			case "message_end":
				if (event.message.role === "assistant") {
					if (event.message.usage.totalTokens > 0) this.turnUsages.push(event.message.usage);
					if (this.streamingComponent) {
						this.streamingComponent.updateContent(event.message, false);
						if (this.verbosity === "low") {
							this.syncStreamingAssistant(event.message, this.streamingComponent, false);
							this.streamingThinkingGroup?.setThinkingActive(false);
							this.streamingThinkingComponent = undefined;
							this.streamingThinkingGroup = undefined;
							this.streamingAssistantMounted = false;
						}
						this.streamingComponent = undefined;
					}
				}
				break;
			case "tool_execution_start": {
				let pending = this.pendingTools.get(event.toolCallId);
				if (!pending) {
					const component = this.createToolComponent(event.toolName, event.toolCallId, event.args);
					const group = this.addToolComponentToTranscript(component, event.toolName);
					pending = { component, ...(group ? { group } : {}) };
					this.pendingTools.set(event.toolCallId, pending);
				} else {
					pending.component.updateArgs(event.args);
				}
				pending.group?.setToolActive(event.toolCallId, event.toolName);
				pending.component.markExecutionStarted();
				break;
			}
			case "tool_execution_update": {
				{
					const partial = event.partialResult as { content?: unknown; details?: unknown };
					this.pendingTools
						.get(event.toolCallId)
						?.component.updateResult(
							{ content: (partial.content ?? []) as never, details: partial.details, isError: false },
							true,
						);
				}
				break;
			}
			case "tool_execution_end": {
				const pending = this.pendingTools.get(event.toolCallId);
				if (pending) {
					const result = event.result as { content?: unknown; details?: unknown };
					pending.component.updateResult({
						content: (result.content ?? []) as never,
						details: result.details,
						isError: event.isError,
					});
					pending.group?.setToolActive(event.toolCallId, undefined);
					this.pendingTools.delete(event.toolCallId);
				}
				break;
			}
			case "session_info_changed":
				this.updateTerminalTitle();
				break;
			case "queue_update":
				this.handleQueueUpdate(event.steering, event.followUp);
				break;
			case "agent_start":
				if (this.session.settingsManager.getShowTerminalProgress()) this.tui.terminal.setProgress(true);
				break;
			case "agent_end":
				this.pendingTools.clear();
				this.streamingComponent = undefined;
				this.currentActivityGroup = undefined;
				this.streamingThinkingComponent = undefined;
				this.streamingThinkingGroup = undefined;
				this.streamingAssistantMounted = false;
				if (this.session.settingsManager.getShowTerminalProgress()) this.tui.terminal.setProgress(false);
				break;
			case "agent_settled":
				this.editor.setText("");
				if (this.rebuildOnSettle && !this.session.isStreaming) {
					this.rebuildOnSettle = false;
					this.rebuildTranscript();
				} else if (this.turnUsages.length > 0) {
					this.closeActivityGroup();
					this.documentContainer.addChild(new Spacer(1));
					this.documentContainer.addChild(new TurnTokenUsageComponent(this.turnUsages));
					this.turnUsages = [];
				}
				if (this.session.settingsManager.getShowTerminalProgress() && !this.session.isCompacting) {
					this.tui.terminal.setProgress(false);
				}
				break;
			case "compaction_start":
				if (this.session.settingsManager.getShowTerminalProgress()) this.tui.terminal.setProgress(true);
				break;
			case "compaction_end":
				if (this.session.settingsManager.getShowTerminalProgress() && !this.session.isStreaming) {
					this.tui.terminal.setProgress(false);
				}
				break;
			default:
				break;
		}
		this.updateBannerRunning();
		this.tui.requestRender();
	}

	stop(): void {
		this.quit = true;
		this.updateCheckController?.abort();
		this.updateCheckController = undefined;
		this.unsubscribe?.();
		this.activeSelectorDispose?.();
		this.activeSelectorDispose = undefined;
		this.activeOverlay?.hide();
		this.activeOverlay = undefined;
		this.footer?.dispose?.();
		this.banner?.dispose();
		this.footerData.dispose();
		if (this.session.settingsManager.getShowTerminalProgress()) this.tui?.terminal.setProgress(false);
		if (
			this.renderer?.mode === "fullscreen" &&
			this.session.settingsManager.getFullscreenExitOutput() === "transcript"
		) {
			while (this.renderer.hasOverlay()) this.renderer.hideOverlay();
			this.switchTuiMode("regular", false, false);
			this.renderer.renderNow();
		}
		this.renderer?.stop({ preserveScreen: this.renderer.mode === "fullscreen" });
	}
}

function textOf(message: { content: unknown }): string {
	if (typeof message.content === "string") return message.content;
	if (Array.isArray(message.content)) {
		return message.content
			.filter(
				(block): block is { type: "text"; text: string } =>
					typeof block === "object" && block !== null && block.type === "text",
			)
			.map((block) => block.text)
			.join("\n");
	}
	return "";
}
