import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { unlink } from "node:fs/promises";
import * as os from "node:os";
import {
	type Component,
	Container,
	type Focusable,
	getKeybindings,
	Input,
	Spacer,
	Text,
	truncateToWidth,
	visibleWidth,
} from "@rook1echan/aer-tui";
import type { SessionInfo } from "../../../session/types.ts";
import { canonicalizePath } from "../../../utils/paths.ts";
import { theme } from "../theme/theme.ts";
import { appKeyText, keyHint, matchesAppKey, rawKeyHint, SelectorBorder } from "./index.ts";
import { filterAndSortSessions, hasSessionName, type NameFilter, type SortMode } from "./session-selector-search.ts";

type SessionScope = "current" | "all";

export type SessionListProgress = (loaded: number, total: number) => void;

export type SessionsLoader = (onProgress?: SessionListProgress) => Promise<SessionInfo[]>;

export interface SessionSelectorOptions {
	loadCurrentSessions: SessionsLoader;
	loadAllSessions: SessionsLoader;
	onSelect: (sessionPath: string) => void;
	onCancel: () => void;
	onExit?: () => void;
	requestRender?: () => void;
	renameSession?: (sessionPath: string, nextName: string) => Promise<void>;
	onDeleteCurrentSession?: () => void | Promise<void>;
	showRenameHint?: boolean;
	currentSessionFilePath?: string;
}

function shortenPath(path: string): string {
	const home = os.homedir();
	if (!path) return path;
	if (home && path.startsWith(home)) return `~${path.slice(home.length)}`;
	return path;
}

function formatSessionDate(date: Date): string {
	const diffMs = Date.now() - date.getTime();
	const diffMins = Math.floor(diffMs / 60000);
	const diffHours = Math.floor(diffMs / 3600000);
	const diffDays = Math.floor(diffMs / 86400000);

	if (diffMins < 1) return "now";
	if (diffMins < 60) return `${diffMins}m`;
	if (diffHours < 24) return `${diffHours}h`;
	if (diffDays < 7) return `${diffDays}d`;
	if (diffDays < 30) return `${Math.floor(diffDays / 7)}w`;
	if (diffDays < 365) return `${Math.floor(diffDays / 30)}mo`;
	return `${Math.floor(diffDays / 365)}y`;
}

function canonicalize(path: string | undefined): string | undefined {
	if (!path) return path;
	return canonicalizePath(path);
}

class SessionSelectorHeader implements Component {
	private scope: SessionScope;
	private sortMode: SortMode;
	private nameFilter: NameFilter;
	private readonly requestRender: () => void;
	private loading = false;
	private loadProgress: { loaded: number; total: number } | null = null;
	private showPath = false;
	private confirmingDeletePath: string | null = null;
	private statusMessage: { type: "info" | "error"; message: string } | null = null;
	private statusTimeout: ReturnType<typeof setTimeout> | null = null;
	private showRenameHint = false;

	constructor(scope: SessionScope, sortMode: SortMode, nameFilter: NameFilter, requestRender: () => void) {
		this.scope = scope;
		this.sortMode = sortMode;
		this.nameFilter = nameFilter;
		this.requestRender = requestRender;
	}

	setScope(scope: SessionScope): void {
		this.scope = scope;
	}

	setSortMode(sortMode: SortMode): void {
		this.sortMode = sortMode;
	}

	setNameFilter(nameFilter: NameFilter): void {
		this.nameFilter = nameFilter;
	}

	setLoading(loading: boolean): void {
		this.loading = loading;
		this.loadProgress = null;
	}

	setProgress(loaded: number, total: number): void {
		this.loadProgress = { loaded, total };
	}

	setShowPath(showPath: boolean): void {
		this.showPath = showPath;
	}

	setShowRenameHint(show: boolean): void {
		this.showRenameHint = show;
	}

	setConfirmingDeletePath(path: string | null): void {
		this.confirmingDeletePath = path;
	}

	private clearStatusTimeout(): void {
		if (!this.statusTimeout) return;
		clearTimeout(this.statusTimeout);
		this.statusTimeout = null;
	}

	setStatusMessage(message: { type: "info" | "error"; message: string } | null, autoHideMs?: number): void {
		this.clearStatusTimeout();
		this.statusMessage = message;
		if (!message || !autoHideMs) return;
		this.statusTimeout = setTimeout(() => {
			this.statusMessage = null;
			this.statusTimeout = null;
			this.requestRender();
		}, autoHideMs);
	}

	invalidate(): void {}

	render(width: number): string[] {
		const title = this.scope === "current" ? "Resume Session (Current Folder)" : "Resume Session (All)";
		const leftText = theme.bold(title);

		const sortLabel = this.sortMode === "threaded" ? "Threaded" : this.sortMode === "recent" ? "Recent" : "Fuzzy";
		const sortText = theme.fg("muted", "Sort: ") + theme.fg("accent", sortLabel);

		const nameLabel = this.nameFilter === "all" ? "All" : "Named";
		const nameText = theme.fg("muted", "Name: ") + theme.fg("accent", nameLabel);

		let scopeText: string;
		if (this.loading) {
			const progress = this.loadProgress ? `${this.loadProgress.loaded}/${this.loadProgress.total}` : "...";
			scopeText = `${theme.fg("muted", "○ Current Folder | ")}${theme.fg("accent", `Loading ${progress}`)}`;
		} else if (this.scope === "current") {
			scopeText = `${theme.fg("accent", "◉ Current Folder")}${theme.fg("muted", " | ○ All")}`;
		} else {
			scopeText = `${theme.fg("muted", "○ Current Folder | ")}${theme.fg("accent", "◉ All")}`;
		}

		const rightText = truncateToWidth(`${scopeText}  ${nameText}  ${sortText}`, width, "");
		const availableLeft = Math.max(0, width - visibleWidth(rightText) - 1);
		const left = truncateToWidth(leftText, availableLeft, "");
		const spacing = Math.max(0, width - visibleWidth(left) - visibleWidth(rightText));

		let hintLine1: string;
		let hintLine2: string;
		if (this.confirmingDeletePath !== null) {
			const kb = getKeybindings();
			const confirmHint = `Press ${appKeyText(kb, "app.session.delete")} again to delete this session · Esc to cancel`;
			hintLine1 = theme.fg("error", truncateToWidth(confirmHint, width, "…"));
			hintLine2 = "";
		} else if (this.statusMessage) {
			const color = this.statusMessage.type === "error" ? "error" : "accent";
			hintLine1 = theme.fg(color, truncateToWidth(this.statusMessage.message, width, "…"));
			hintLine2 = "";
		} else {
			const pathState = this.showPath ? "(on)" : "(off)";
			const separator = theme.fg("muted", " · ");
			const kb = getKeybindings();
			const hint1 =
				keyHint("tui.input.tab", "scope") + separator + theme.fg("muted", 're:<pattern> regex · "phrase" exact');
			const hint2Parts = [
				rawKeyHint(appKeyText(kb, "app.session.toggleSort"), "sort"),
				rawKeyHint(appKeyText(kb, "app.session.toggleNamedFilter"), "named"),
				rawKeyHint(appKeyText(kb, "app.session.delete"), "delete"),
				rawKeyHint(appKeyText(kb, "app.session.togglePath"), `path ${pathState}`),
			];
			if (this.showRenameHint) {
				hint2Parts.push(rawKeyHint(appKeyText(kb, "app.session.rename"), "rename"));
			}
			hintLine1 = truncateToWidth(hint1, width, "…");
			hintLine2 = truncateToWidth(hint2Parts.join(separator), width, "…");
		}

		return [`${left}${" ".repeat(spacing)}${rightText}`, hintLine1, hintLine2];
	}
}

interface SessionTreeNode {
	session: SessionInfo;
	children: SessionTreeNode[];
	latestActivity: number;
}

interface FlatSessionNode {
	session: SessionInfo;
	depth: number;
	isLast: boolean;
	ancestorContinues: boolean[];
}

function buildSessionTree(sessions: SessionInfo[]): SessionTreeNode[] {
	const byPath = new Map<string, SessionTreeNode>();

	for (const session of sessions) {
		const path = canonicalize(session.path) ?? session.path;
		byPath.set(path, { session, children: [], latestActivity: session.modified.getTime() });
	}

	const roots: SessionTreeNode[] = [];
	for (const session of sessions) {
		const path = canonicalize(session.path) ?? session.path;
		const node = byPath.get(path);
		if (!node) continue;
		const parentPath = canonicalize(session.parentSessionPath);
		const parent = parentPath ? byPath.get(parentPath) : undefined;
		if (parent) parent.children.push(node);
		else roots.push(node);
	}

	const updateLatestActivity = (node: SessionTreeNode): number => {
		let latest = node.session.modified.getTime();
		for (const child of node.children) {
			latest = Math.max(latest, updateLatestActivity(child));
		}
		node.latestActivity = latest;
		return latest;
	};

	for (const root of roots) updateLatestActivity(root);

	const sortNodes = (nodes: SessionTreeNode[]): void => {
		nodes.sort((a, b) => b.latestActivity - a.latestActivity);
		for (const node of nodes) sortNodes(node.children);
	};
	sortNodes(roots);

	return roots;
}

function flattenSessionTree(roots: SessionTreeNode[]): FlatSessionNode[] {
	const result: FlatSessionNode[] = [];

	const walk = (node: SessionTreeNode, depth: number, ancestorContinues: boolean[], isLast: boolean): void => {
		result.push({ session: node.session, depth, isLast, ancestorContinues });
		for (let index = 0; index < node.children.length; index++) {
			const child = node.children[index];
			if (!child) continue;
			const continues = depth > 0 ? !isLast : false;
			walk(child, depth + 1, [...ancestorContinues, continues], index === node.children.length - 1);
		}
	};

	for (let index = 0; index < roots.length; index++) {
		const root = roots[index];
		if (root) walk(root, 0, [], index === roots.length - 1);
	}

	return result;
}

class SessionList implements Component, Focusable {
	private allSessions: SessionInfo[] = [];
	private filteredSessions: FlatSessionNode[] = [];
	private selectedIndex = 0;
	private readonly searchInput = new Input();
	private showCwd = false;
	private sortMode: SortMode = "threaded";
	private nameFilter: NameFilter = "all";
	private showPath = false;
	private confirmingDeletePath: string | null = null;
	private readonly currentSessionCanonicalPath?: string;
	private readonly maxVisible = 10;

	public onSelect?: (sessionPath: string) => void;
	public onCancel?: () => void;
	public onExit: () => void = () => {};
	public onToggleScope?: () => void;
	public onToggleSort?: () => void;
	public onToggleNameFilter?: () => void;
	public onTogglePath?: (showPath: boolean) => void;
	public onDeleteConfirmationChange?: (path: string | null) => void;
	public onDeleteSession?: (sessionPath: string) => Promise<void>;
	public onRenameSession?: (sessionPath: string) => void;
	public onError?: (message: string) => void;

	private _focused = false;
	get focused(): boolean {
		return this._focused;
	}
	set focused(value: boolean) {
		this._focused = value;
		this.searchInput.focused = value;
	}

	constructor(
		sessions: SessionInfo[],
		showCwd: boolean,
		sortMode: SortMode,
		nameFilter: NameFilter,
		currentSessionFilePath?: string,
	) {
		this.allSessions = sessions;
		this.showCwd = showCwd;
		this.sortMode = sortMode;
		this.nameFilter = nameFilter;
		this.currentSessionCanonicalPath = canonicalize(currentSessionFilePath);
		this.filterSessions("");

		this.searchInput.onSubmit = () => {
			const selected = this.filteredSessions[this.selectedIndex];
			if (selected) this.onSelect?.(selected.session.path);
		};
	}

	setSortMode(sortMode: SortMode): void {
		this.sortMode = sortMode;
		this.filterSessions(this.searchInput.getValue());
	}

	setNameFilter(nameFilter: NameFilter): void {
		this.nameFilter = nameFilter;
		this.filterSessions(this.searchInput.getValue());
	}

	setSessions(sessions: SessionInfo[], showCwd: boolean): void {
		this.allSessions = sessions;
		this.showCwd = showCwd;
		this.filterSessions(this.searchInput.getValue());
	}

	private filterSessions(query: string): void {
		const trimmed = query.trim();
		const nameFiltered =
			this.nameFilter === "all" ? this.allSessions : this.allSessions.filter((session) => hasSessionName(session));

		if (this.sortMode === "threaded" && !trimmed) {
			this.filteredSessions = flattenSessionTree(buildSessionTree(nameFiltered));
		} else {
			this.filteredSessions = filterAndSortSessions(nameFiltered, query, this.sortMode, "all").map((session) => ({
				session,
				depth: 0,
				isLast: true,
				ancestorContinues: [],
			}));
		}
		this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, this.filteredSessions.length - 1));
	}

	private setConfirmingDeletePath(path: string | null): void {
		this.confirmingDeletePath = path;
		this.onDeleteConfirmationChange?.(path);
	}

	private startDeleteConfirmationForSelectedSession(): void {
		const selected = this.filteredSessions[this.selectedIndex];
		if (!selected) return;
		this.setConfirmingDeletePath(selected.session.path);
	}

	private isCurrentSessionPath(path: string): boolean {
		if (!this.currentSessionCanonicalPath) return false;
		return (canonicalize(path) ?? path) === this.currentSessionCanonicalPath;
	}

	invalidate(): void {}

	render(width: number): string[] {
		const lines: string[] = [];
		lines.push(...this.searchInput.render(width));
		lines.push("");

		if (this.filteredSessions.length === 0) {
			let emptyMessage: string;
			if (this.nameFilter === "named") {
				emptyMessage = this.showCwd
					? "  No named sessions found. Press Ctrl+N to show all."
					: "  No named sessions in current folder. Press Ctrl+N to show all, or Tab to view all.";
			} else if (this.showCwd) {
				emptyMessage = "  No sessions found";
			} else {
				emptyMessage = "  No sessions in current folder. Press Tab to view all.";
			}
			lines.push(theme.fg("muted", truncateToWidth(emptyMessage, width, "…")));
			return lines;
		}

		const startIndex = Math.max(
			0,
			Math.min(this.selectedIndex - Math.floor(this.maxVisible / 2), this.filteredSessions.length - this.maxVisible),
		);
		const endIndex = Math.min(startIndex + this.maxVisible, this.filteredSessions.length);

		for (let index = startIndex; index < endIndex; index++) {
			const node = this.filteredSessions[index];
			if (!node) continue;
			const session = node.session;
			const isSelected = index === this.selectedIndex;
			const isConfirmingDelete = session.path === this.confirmingDeletePath;
			const isCurrent = this.isCurrentSessionPath(session.path);
			const prefix = this.buildTreePrefix(node);

			const displayText = session.name ?? session.firstMessage;
			const normalizedMessage = displayText.replace(/[\x00-\x1f\x7f]/g, " ").trim();

			const age = formatSessionDate(session.modified);
			let rightPart = `${session.messageCount} ${age}`;
			if (this.showCwd && session.projectDir) rightPart = `${shortenPath(session.projectDir)} ${rightPart}`;
			if (this.showPath) rightPart = `${shortenPath(session.path)} ${rightPart}`;

			const cursor = isSelected ? theme.fg("accent", "› ") : "  ";
			const prefixWidth = visibleWidth(prefix);
			const rightWidth = visibleWidth(rightPart) + 2;
			const availableForMessage = width - 2 - prefixWidth - rightWidth;
			const truncatedMessage = truncateToWidth(normalizedMessage, Math.max(10, availableForMessage), "…");

			let messageColor: "error" | "accent" | null = null;
			if (isConfirmingDelete) messageColor = "error";
			else if (isCurrent) messageColor = "accent";
			let styledMessage = messageColor ? theme.fg(messageColor, truncatedMessage) : truncatedMessage;
			if (isSelected) styledMessage = theme.bold(styledMessage);

			const leftPart = cursor + theme.fg("dim", prefix) + styledMessage;
			const leftWidth = visibleWidth(leftPart);
			const spacing = Math.max(1, width - leftWidth - visibleWidth(rightPart));
			const styledRight = theme.fg(isConfirmingDelete ? "error" : "dim", rightPart);

			let line = leftPart + " ".repeat(spacing) + styledRight;
			if (isConfirmingDelete) line = theme.bg("toolErrorBg", line);
			else if (isSelected) line = theme.bg("selectedBg", line);
			lines.push(truncateToWidth(line, width));
		}

		if (startIndex > 0 || endIndex < this.filteredSessions.length) {
			const scrollText = `  (${this.selectedIndex + 1}/${this.filteredSessions.length})`;
			lines.push(theme.fg("muted", truncateToWidth(scrollText, width, "")));
		}

		return lines;
	}

	private buildTreePrefix(node: FlatSessionNode): string {
		if (node.depth === 0) return "";
		const parts = node.ancestorContinues.map((continues) => (continues ? "│  " : "   "));
		return `${parts.join("")}${node.isLast ? "└─ " : "├─ "}`;
	}

	handleInput(keyData: string): void {
		const kb = getKeybindings();

		if (this.confirmingDeletePath !== null) {
			if (matchesAppKey(kb, keyData, "app.session.delete")) {
				const path = this.confirmingDeletePath;
				this.setConfirmingDeletePath(null);
				void this.onDeleteSession?.(path);
				return;
			}
			if (kb.matches(keyData, "tui.select.cancel")) {
				this.setConfirmingDeletePath(null);
				return;
			}
			return;
		}

		if (kb.matches(keyData, "tui.input.tab")) {
			this.onToggleScope?.();
			return;
		}
		if (matchesAppKey(kb, keyData, "app.session.toggleSort")) {
			this.onToggleSort?.();
			return;
		}
		if (matchesAppKey(kb, keyData, "app.session.toggleNamedFilter")) {
			this.onToggleNameFilter?.();
			return;
		}
		if (matchesAppKey(kb, keyData, "app.session.togglePath")) {
			this.showPath = !this.showPath;
			this.onTogglePath?.(this.showPath);
			return;
		}
		if (matchesAppKey(kb, keyData, "app.session.delete")) {
			this.startDeleteConfirmationForSelectedSession();
			return;
		}
		if (matchesAppKey(kb, keyData, "app.session.rename")) {
			const selected = this.filteredSessions[this.selectedIndex];
			if (selected) this.onRenameSession?.(selected.session.path);
			return;
		}
		if (matchesAppKey(kb, keyData, "app.session.deleteNoninvasive")) {
			if (this.searchInput.getValue().length > 0) {
				this.searchInput.handleInput(keyData);
				this.filterSessions(this.searchInput.getValue());
				return;
			}
			this.startDeleteConfirmationForSelectedSession();
			return;
		}

		if (kb.matches(keyData, "tui.select.up")) {
			this.selectedIndex = Math.max(0, this.selectedIndex - 1);
		} else if (kb.matches(keyData, "tui.select.down")) {
			this.selectedIndex = Math.min(this.filteredSessions.length - 1, this.selectedIndex + 1);
		} else if (kb.matches(keyData, "tui.select.pageUp")) {
			this.selectedIndex = Math.max(0, this.selectedIndex - this.maxVisible);
		} else if (kb.matches(keyData, "tui.select.pageDown")) {
			this.selectedIndex = Math.min(this.filteredSessions.length - 1, this.selectedIndex + this.maxVisible);
		} else if (kb.matches(keyData, "tui.select.confirm")) {
			const selected = this.filteredSessions[this.selectedIndex];
			if (selected) this.onSelect?.(selected.session.path);
		} else if (kb.matches(keyData, "tui.select.cancel")) {
			this.onCancel?.();
		} else {
			this.searchInput.handleInput(keyData);
			this.filterSessions(this.searchInput.getValue());
		}
	}

	getSelectedSessionPath(): string | undefined {
		return this.filteredSessions[this.selectedIndex]?.session.path;
	}
}

async function deleteSessionFile(
	sessionPath: string,
): Promise<{ ok: boolean; method: "trash" | "unlink"; error?: string }> {
	const trashArgs = sessionPath.startsWith("-") ? ["--", sessionPath] : [sessionPath];
	const trashResult = spawnSync("trash", trashArgs, { encoding: "utf-8" });

	const getTrashErrorHint = (): string | null => {
		const parts: string[] = [];
		if (trashResult.error) parts.push(trashResult.error.message);
		const stderr = trashResult.stderr?.trim();
		if (stderr) parts.push(stderr.split("\n")[0] ?? stderr);
		if (parts.length === 0) return null;
		return `trash: ${parts.join(" · ").slice(0, 200)}`;
	};

	if (trashResult.status === 0 || !existsSync(sessionPath)) {
		return { ok: true, method: "trash" };
	}

	try {
		await unlink(sessionPath);
		return { ok: true, method: "unlink" };
	} catch (error) {
		const unlinkError = error instanceof Error ? error.message : String(error);
		const trashErrorHint = getTrashErrorHint();
		return {
			ok: false,
			method: "unlink",
			error: trashErrorHint ? `${unlinkError} (${trashErrorHint})` : unlinkError,
		};
	}
}

/** Session selector with scope, sort, rename and delete support. */
export class SessionSelectorComponent extends Container implements Focusable {
	private readonly sessionList: SessionList;
	private readonly header: SessionSelectorHeader;
	private readonly options: SessionSelectorOptions;
	private readonly renameInput = new Input();

	private scope: SessionScope = "current";
	private sortMode: SortMode = "threaded";
	private nameFilter: NameFilter = "all";
	private currentSessions: SessionInfo[] | null = null;
	private allSessions: SessionInfo[] | null = null;
	private currentLoading = false;
	private allLoading = false;
	private allLoadSequence = 0;
	private mode: "list" | "rename" = "list";
	private renameTargetPath: string | null = null;

	private _focused = false;
	get focused(): boolean {
		return this._focused;
	}
	set focused(value: boolean) {
		this._focused = value;
		this.sessionList.focused = value;
		this.renameInput.focused = value;
		if (value && this.mode === "rename") this.renameInput.focused = true;
	}

	constructor(options: SessionSelectorOptions) {
		super();
		this.options = options;
		this.header = new SessionSelectorHeader(this.scope, this.sortMode, this.nameFilter, () => this.requestRender());
		this.header.setShowRenameHint(options.showRenameHint ?? options.renameSession !== undefined);

		this.sessionList = new SessionList([], false, this.sortMode, this.nameFilter, options.currentSessionFilePath);

		this.renameInput.onSubmit = (value) => {
			void this.confirmRename(value);
		};

		this.buildBaseLayout(this.sessionList);

		this.sessionList.onSelect = (sessionPath) => {
			this.header.setStatusMessage(null);
			options.onSelect(sessionPath);
		};
		this.sessionList.onCancel = () => {
			this.header.setStatusMessage(null);
			options.onCancel();
		};
		this.sessionList.onExit = () => {
			this.header.setStatusMessage(null);
			options.onExit?.();
		};
		this.sessionList.onToggleScope = () => this.toggleScope();
		this.sessionList.onToggleSort = () => this.toggleSortMode();
		this.sessionList.onToggleNameFilter = () => this.toggleNameFilter();
		this.sessionList.onTogglePath = (showPath) => {
			this.header.setShowPath(showPath);
			this.requestRender();
		};
		this.sessionList.onDeleteConfirmationChange = (path) => {
			this.header.setConfirmingDeletePath(path);
			this.requestRender();
		};
		this.sessionList.onError = (message) => {
			this.header.setStatusMessage({ type: "error", message }, 3000);
			this.requestRender();
		};
		this.sessionList.onRenameSession = (sessionPath) => {
			if (!options.renameSession) return;
			if (this.scope === "current" && this.currentLoading) return;
			if (this.scope === "all" && this.allLoading) return;
			const sessions = this.scope === "all" ? (this.allSessions ?? []) : (this.currentSessions ?? []);
			const session = sessions.find((entry) => entry.path === sessionPath);
			this.enterRenameMode(sessionPath, session?.name);
		};
		this.sessionList.onDeleteSession = async (sessionPath) => {
			const currentFile = options.currentSessionFilePath;
			const wasCurrent =
				currentFile !== undefined &&
				(canonicalize(sessionPath) ?? sessionPath) === (canonicalize(currentFile) ?? currentFile);
			const result = await deleteSessionFile(sessionPath);
			if (result.ok) {
				if (wasCurrent && options.onDeleteCurrentSession) {
					await options.onDeleteCurrentSession();
					return;
				}
				this.currentSessions = this.currentSessions?.filter((session) => session.path !== sessionPath) ?? null;
				this.allSessions = this.allSessions?.filter((session) => session.path !== sessionPath) ?? null;
				const sessions = this.scope === "all" ? (this.allSessions ?? []) : (this.currentSessions ?? []);
				this.sessionList.setSessions(sessions, this.scope === "all");
				this.header.setStatusMessage(
					{ type: "info", message: result.method === "trash" ? "Session moved to trash" : "Session deleted" },
					2000,
				);
				await this.refreshSessionsAfterMutation();
			} else {
				this.header.setStatusMessage(
					{ type: "error", message: `Failed to delete: ${result.error ?? "Unknown error"}` },
					3000,
				);
			}
			this.requestRender();
		};

		this.loadCurrentSessions();
	}

	private requestRender(): void {
		this.options.requestRender?.();
	}

	private buildBaseLayout(content: Component, showHeader = true): void {
		this.clear();
		this.addChild(new Spacer(1));
		this.addChild(new SelectorBorder((text) => theme.fg("accent", text)));
		this.addChild(new Spacer(1));
		if (showHeader) {
			this.addChild(this.header);
			this.addChild(new Spacer(1));
		}
		this.addChild(content);
		this.addChild(new Spacer(1));
		this.addChild(new SelectorBorder((text) => theme.fg("accent", text)));
	}

	private loadCurrentSessions(): void {
		void this.loadScope("current", "initial");
	}

	private enterRenameMode(sessionPath: string, currentName: string | undefined): void {
		this.mode = "rename";
		this.renameTargetPath = sessionPath;
		this.renameInput.setValue(currentName ?? "");
		this.renameInput.focused = true;

		const panel = new Container();
		panel.addChild(new Text(theme.bold("Rename Session"), 1, 0));
		panel.addChild(new Spacer(1));
		panel.addChild(this.renameInput);
		panel.addChild(new Spacer(1));
		panel.addChild(new Text(theme.fg("muted", "Enter to save · Esc to cancel"), 1, 0));

		this.buildBaseLayout(panel, false);
		this.requestRender();
	}

	private exitRenameMode(): void {
		this.mode = "list";
		this.renameTargetPath = null;
		this.buildBaseLayout(this.sessionList);
		this.requestRender();
	}

	private async confirmRename(value: string): Promise<void> {
		const next = value.trim();
		if (!next) return;
		const target = this.renameTargetPath;
		const rename = this.options.renameSession;
		if (!target || !rename) {
			this.exitRenameMode();
			return;
		}
		try {
			await rename(target, next);
			await this.refreshSessionsAfterMutation();
		} finally {
			this.exitRenameMode();
		}
	}

	private async loadScope(scope: SessionScope, reason: "initial" | "refresh" | "toggle"): Promise<void> {
		const showCwd = scope === "all";
		if (scope === "current") this.currentLoading = true;
		else this.allLoading = true;

		const sequence = scope === "all" ? ++this.allLoadSequence : undefined;
		this.header.setScope(scope);
		this.header.setLoading(true);
		this.requestRender();

		const onProgress = (loaded: number, total: number) => {
			if (scope !== this.scope) return;
			if (sequence !== undefined && sequence !== this.allLoadSequence) return;
			this.header.setProgress(loaded, total);
			this.requestRender();
		};

		try {
			const sessions = await (scope === "current"
				? this.options.loadCurrentSessions(onProgress)
				: this.options.loadAllSessions(onProgress));

			if (scope === "current") {
				this.currentSessions = sessions;
				this.currentLoading = false;
			} else {
				this.allSessions = sessions;
				this.allLoading = false;
			}

			if (scope !== this.scope) return;
			if (sequence !== undefined && sequence !== this.allLoadSequence) return;

			this.header.setLoading(false);
			this.sessionList.setSessions(sessions, showCwd);
			this.requestRender();
		} catch (error) {
			if (scope === "current") this.currentLoading = false;
			else this.allLoading = false;

			if (scope !== this.scope) return;
			if (sequence !== undefined && sequence !== this.allLoadSequence) return;

			const message = error instanceof Error ? error.message : String(error);
			this.header.setLoading(false);
			this.header.setStatusMessage({ type: "error", message: `Failed to load sessions: ${message}` }, 4000);
			if (reason === "initial") this.sessionList.setSessions([], showCwd);
			this.requestRender();
		}
	}

	private toggleSortMode(): void {
		this.sortMode = this.sortMode === "threaded" ? "recent" : this.sortMode === "recent" ? "relevance" : "threaded";
		this.header.setSortMode(this.sortMode);
		this.sessionList.setSortMode(this.sortMode);
		this.requestRender();
	}

	private toggleNameFilter(): void {
		this.nameFilter = this.nameFilter === "all" ? "named" : "all";
		this.header.setNameFilter(this.nameFilter);
		this.sessionList.setNameFilter(this.nameFilter);
		this.requestRender();
	}

	private async refreshSessionsAfterMutation(): Promise<void> {
		await this.loadScope(this.scope, "refresh");
	}

	private toggleScope(): void {
		if (this.scope === "current") {
			this.scope = "all";
			this.header.setScope(this.scope);
			if (this.allSessions !== null) {
				this.header.setLoading(false);
				this.sessionList.setSessions(this.allSessions, true);
				this.requestRender();
				return;
			}
			if (!this.allLoading) void this.loadScope("all", "toggle");
			return;
		}

		this.scope = "current";
		this.header.setScope(this.scope);
		this.header.setLoading(this.currentLoading);
		this.sessionList.setSessions(this.currentSessions ?? [], false);
		this.requestRender();
	}

	handleInput(data: string): void {
		if (this.mode === "rename") {
			if (getKeybindings().matches(data, "tui.select.cancel")) {
				this.exitRenameMode();
				return;
			}
			this.renameInput.handleInput(data);
			return;
		}
		this.sessionList.handleInput(data);
	}

	getSessionList(): SessionList {
		return this.sessionList;
	}
}
