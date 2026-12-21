import {
	type Component,
	Container,
	type Focusable,
	getKeybindings,
	Spacer,
	sliceByColumn,
	Text,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@rook1echan/aer-tui";
import type { SessionTreeNode } from "../../../session/types.ts";
import { theme } from "../theme/theme.ts";
import { matchesAppKey, SelectorBorder } from "./index.ts";

interface GutterInfo {
	position: number;
	show: boolean;
}

interface FlatNode {
	node: SessionTreeNode;
	indent: number;
	showConnector: boolean;
	isLast: boolean;
	gutters: GutterInfo[];
	isVirtualRootChild: boolean;
}

interface HorizontalViewportRow {
	gutter: string;
	body: string;
	anchorCol: number;
	bodyWidth: number;
	isSelected: boolean;
}

const TREE_GUTTER_WIDTH = 2;
const MIN_VISIBLE_ANCHOR_CONTENT_WIDTH = 4;
const MAX_VISIBLE_ANCHOR_CONTENT_WIDTH = 20;
const MIN_ANCHOR_CONTEXT_WIDTH = 2;
const MAX_ANCHOR_CONTEXT_WIDTH = 12;

function renderHorizontalViewport(rows: HorizontalViewportRow[], width: number): string[] {
	const viewportWidth = Math.max(0, width - TREE_GUTTER_WIDTH);
	const maxBodyWidth = rows.reduce((max, row) => Math.max(max, row.bodyWidth), 0);
	const maxHorizontalScroll = Math.max(0, maxBodyWidth - viewportWidth);
	const selectedRow = rows.find((row) => row.isSelected);

	let horizontalScroll = 0;
	if (selectedRow && maxHorizontalScroll > 0) {
		const minVisibleAnchorContentWidth = Math.min(
			MAX_VISIBLE_ANCHOR_CONTENT_WIDTH,
			Math.max(MIN_VISIBLE_ANCHOR_CONTENT_WIDTH, Math.floor(viewportWidth / 3)),
		);
		if (selectedRow.anchorCol > viewportWidth - minVisibleAnchorContentWidth) {
			const anchorContextWidth = Math.min(
				MAX_ANCHOR_CONTEXT_WIDTH,
				Math.max(MIN_ANCHOR_CONTEXT_WIDTH, Math.floor(viewportWidth / 4)),
			);
			horizontalScroll = Math.min(maxHorizontalScroll, selectedRow.anchorCol - anchorContextWidth);
		}
	}

	return rows.map((row) => {
		const line =
			horizontalScroll > 0
				? `${row.gutter}${sliceByColumn(row.body, horizontalScroll, viewportWidth, true)}\x1b[0m`
				: row.gutter + row.body;
		return truncateToWidth(line, width, "");
	});
}

/** Filter mode for tree display. */
export type FilterMode = "default" | "no-tools" | "user-only" | "all";

interface ToolCallInfo {
	name: string;
	arguments: Record<string, unknown>;
}

class TreeList implements Component {
	private flatNodes: FlatNode[] = [];
	private filteredNodes: FlatNode[] = [];
	private selectedIndex = 0;
	private readonly currentLeafId: string | null;
	private readonly maxVisibleLines: number;
	private filterMode: FilterMode = "default";
	private searchQuery = "";
	private toolCallMap = new Map<string, ToolCallInfo>();
	private multipleRoots = false;
	private activePathIds = new Set<string>();
	private visibleParentMap = new Map<string, string | null>();
	private visibleChildrenMap = new Map<string | null, string[]>();
	private lastSelectedId: string | null = null;
	private foldedNodes = new Set<string>();

	public onSelect?: (entryId: string) => void;
	public onCancel?: () => void;
	public onCopy?: (text: string | undefined) => void;

	constructor(
		tree: SessionTreeNode[],
		currentLeafId: string | null,
		maxVisibleLines: number,
		initialSelectedId?: string,
		initialFilterMode?: FilterMode,
	) {
		this.currentLeafId = currentLeafId;
		this.maxVisibleLines = maxVisibleLines;
		this.filterMode = initialFilterMode ?? "default";
		this.multipleRoots = tree.length > 1;
		this.flatNodes = this.flattenTree(tree);
		this.buildActivePath();
		this.applyFilter();

		const targetId = initialSelectedId ?? currentLeafId;
		this.selectedIndex = this.findNearestVisibleIndex(targetId);
		this.lastSelectedId = this.filteredNodes[this.selectedIndex]?.node.entry.id ?? null;
	}

	private findNearestVisibleIndex(entryId: string | null): number {
		if (this.filteredNodes.length === 0) return 0;
		const entryMap = new Map<string, FlatNode>();
		for (const flatNode of this.flatNodes) entryMap.set(flatNode.node.entry.id, flatNode);
		const visibleIdToIndex = new Map<string, number>(
			this.filteredNodes.map((node, index) => [node.node.entry.id, index]),
		);

		let currentId = entryId;
		while (currentId !== null) {
			const index = visibleIdToIndex.get(currentId);
			if (index !== undefined) return index;
			const node = entryMap.get(currentId);
			if (!node) break;
			currentId = node.node.entry.parentId ?? null;
		}
		return this.filteredNodes.length - 1;
	}

	private buildActivePath(): void {
		this.activePathIds.clear();
		if (!this.currentLeafId) return;
		const entryMap = new Map<string, FlatNode>();
		for (const flatNode of this.flatNodes) entryMap.set(flatNode.node.entry.id, flatNode);

		let currentId: string | null = this.currentLeafId;
		while (currentId) {
			this.activePathIds.add(currentId);
			const node = entryMap.get(currentId);
			if (!node) break;
			currentId = node.node.entry.parentId ?? null;
		}
	}

	private flattenTree(roots: SessionTreeNode[]): FlatNode[] {
		const result: FlatNode[] = [];
		this.toolCallMap.clear();

		type StackItem = [SessionTreeNode, number, boolean, boolean, boolean, GutterInfo[], boolean];
		const stack: StackItem[] = [];

		const containsActive = new Map<SessionTreeNode, boolean>();
		const leafId = this.currentLeafId;
		{
			const allNodes: SessionTreeNode[] = [];
			const preOrderStack: SessionTreeNode[] = [...roots];
			while (preOrderStack.length > 0) {
				const node = preOrderStack.pop();
				if (!node) continue;
				allNodes.push(node);
				for (let index = node.children.length - 1; index >= 0; index--) {
					const child = node.children[index];
					if (child) preOrderStack.push(child);
				}
			}
			for (let index = allNodes.length - 1; index >= 0; index--) {
				const node = allNodes[index];
				if (!node) continue;
				let has = leafId !== null && node.entry.id === leafId;
				for (const child of node.children) {
					if (containsActive.get(child)) has = true;
				}
				containsActive.set(node, has);
			}
		}

		const multipleRoots = roots.length > 1;
		const orderedRoots = [...roots].sort((a, b) => Number(containsActive.get(b)) - Number(containsActive.get(a)));
		for (let index = orderedRoots.length - 1; index >= 0; index--) {
			const root = orderedRoots[index];
			if (!root) continue;
			const isLast = index === orderedRoots.length - 1;
			stack.push([root, multipleRoots ? 1 : 0, multipleRoots, multipleRoots, isLast, [], multipleRoots]);
		}

		while (stack.length > 0) {
			const item = stack.pop();
			if (!item) continue;
			const [node, indent, justBranched, showConnector, isLast, gutters, isVirtualRootChild] = item;

			const entry = node.entry;
			if (entry.type === "message" && entry.message.role === "assistant") {
				const content = (entry.message as { content?: unknown }).content;
				if (Array.isArray(content)) {
					for (const block of content) {
						if (typeof block === "object" && block !== null && "type" in block && block.type === "toolCall") {
							const toolCall = block as { id: string; name: string; arguments: Record<string, unknown> };
							this.toolCallMap.set(toolCall.id, { name: toolCall.name, arguments: toolCall.arguments });
						}
					}
				}
			}

			result.push({ node, indent, showConnector, isLast, gutters, isVirtualRootChild });

			const children = node.children;
			const multipleChildren = children.length > 1;
			const prioritized: SessionTreeNode[] = [];
			const rest: SessionTreeNode[] = [];
			for (const child of children) {
				if (containsActive.get(child)) prioritized.push(child);
				else rest.push(child);
			}
			const orderedChildren = [...prioritized, ...rest];

			let childIndent: number;
			if (multipleChildren) childIndent = indent + 1;
			else if (justBranched && indent > 0) childIndent = indent + 1;
			else childIndent = indent;

			const connectorDisplayed = showConnector && !isVirtualRootChild;
			const currentDisplayIndent = this.multipleRoots ? Math.max(0, indent - 1) : indent;
			const connectorPosition = Math.max(0, currentDisplayIndent - 1);
			const childGutters: GutterInfo[] = connectorDisplayed
				? [...gutters, { position: connectorPosition, show: !isLast }]
				: gutters;

			for (let index = orderedChildren.length - 1; index >= 0; index--) {
				const child = orderedChildren[index];
				if (!child) continue;
				stack.push([
					child,
					childIndent,
					multipleChildren,
					multipleChildren,
					index === orderedChildren.length - 1,
					childGutters,
					false,
				]);
			}
		}

		return result;
	}

	private applyFilter(): void {
		if (this.filteredNodes.length > 0) {
			this.lastSelectedId = this.filteredNodes[this.selectedIndex]?.node.entry.id ?? this.lastSelectedId;
		}

		const searchTokens = this.searchQuery.toLowerCase().split(/\s+/).filter(Boolean);

		this.filteredNodes = this.flatNodes.filter((flatNode) => {
			const entry = flatNode.node.entry;
			const isCurrentLeaf = entry.id === this.currentLeafId;

			if (entry.type === "message" && entry.message.role === "assistant" && !isCurrentLeaf) {
				const message = entry.message as { stopReason?: string; content?: unknown };
				const hasText = this.hasTextContent(message.content);
				const isErrorOrAborted =
					message.stopReason !== undefined && message.stopReason !== "stop" && message.stopReason !== "toolUse";
				if (!hasText && !isErrorOrAborted) return false;
			}

			const isSettingsEntry =
				entry.type === "custom" ||
				entry.type === "model_change" ||
				entry.type === "thinking_level_change" ||
				entry.type === "session_info";

			let passesFilter = true;
			switch (this.filterMode) {
				case "user-only":
					passesFilter = entry.type === "message" && entry.message.role === "user";
					break;
				case "no-tools":
					passesFilter = !isSettingsEntry && !(entry.type === "message" && entry.message.role === "toolResult");
					break;
				case "all":
					passesFilter = true;
					break;
				default:
					passesFilter = !isSettingsEntry;
					break;
			}
			if (!passesFilter) return false;

			if (searchTokens.length > 0) {
				const nodeText = this.getSearchableText(flatNode.node).toLowerCase();
				return searchTokens.every((token) => nodeText.includes(token));
			}
			return true;
		});

		if (this.foldedNodes.size > 0) {
			const skipSet = new Set<string>();
			for (const flatNode of this.flatNodes) {
				const { id, parentId } = flatNode.node.entry;
				if (parentId != null && (this.foldedNodes.has(parentId) || skipSet.has(parentId))) {
					skipSet.add(id);
				}
			}
			this.filteredNodes = this.filteredNodes.filter((flatNode) => !skipSet.has(flatNode.node.entry.id));
		}

		this.recalculateVisualStructure();

		if (this.lastSelectedId) {
			this.selectedIndex = this.findNearestVisibleIndex(this.lastSelectedId);
		} else if (this.selectedIndex >= this.filteredNodes.length) {
			this.selectedIndex = Math.max(0, this.filteredNodes.length - 1);
		}

		if (this.filteredNodes.length > 0) {
			this.lastSelectedId = this.filteredNodes[this.selectedIndex]?.node.entry.id ?? this.lastSelectedId;
		}
	}

	private recalculateVisualStructure(): void {
		if (this.filteredNodes.length === 0) return;

		const visibleIds = new Set(this.filteredNodes.map((node) => node.node.entry.id));
		const entryMap = new Map<string, FlatNode>();
		for (const flatNode of this.flatNodes) entryMap.set(flatNode.node.entry.id, flatNode);

		const findVisibleAncestor = (nodeId: string): string | null => {
			let currentId = entryMap.get(nodeId)?.node.entry.parentId ?? null;
			while (currentId !== null) {
				if (visibleIds.has(currentId)) return currentId;
				currentId = entryMap.get(currentId)?.node.entry.parentId ?? null;
			}
			return null;
		};

		const visibleParent = new Map<string, string | null>();
		const visibleChildren = new Map<string | null, string[]>();
		visibleChildren.set(null, []);

		for (const flatNode of this.filteredNodes) {
			const nodeId = flatNode.node.entry.id;
			const ancestorId = findVisibleAncestor(nodeId);
			visibleParent.set(nodeId, ancestorId);
			const children = visibleChildren.get(ancestorId);
			if (children) children.push(nodeId);
			else visibleChildren.set(ancestorId, [nodeId]);
		}

		const visibleRootIds = visibleChildren.get(null) ?? [];
		this.multipleRoots = visibleRootIds.length > 1;

		const filteredNodeMap = new Map<string, FlatNode>();
		for (const flatNode of this.filteredNodes) filteredNodeMap.set(flatNode.node.entry.id, flatNode);

		type StackItem = [string, number, boolean, boolean, boolean, GutterInfo[], boolean];
		const stack: StackItem[] = [];
		for (let index = visibleRootIds.length - 1; index >= 0; index--) {
			const id = visibleRootIds[index];
			if (!id) continue;
			stack.push([
				id,
				this.multipleRoots ? 1 : 0,
				this.multipleRoots,
				this.multipleRoots,
				index === visibleRootIds.length - 1,
				[],
				this.multipleRoots,
			]);
		}

		while (stack.length > 0) {
			const item = stack.pop();
			if (!item) continue;
			const [nodeId, indent, justBranched, showConnector, isLast, gutters, isVirtualRootChild] = item;
			const flatNode = filteredNodeMap.get(nodeId);
			if (!flatNode) continue;

			flatNode.indent = indent;
			flatNode.showConnector = showConnector;
			flatNode.isLast = isLast;
			flatNode.gutters = gutters;
			flatNode.isVirtualRootChild = isVirtualRootChild;

			const children = visibleChildren.get(nodeId) ?? [];
			const multipleChildren = children.length > 1;

			let childIndent: number;
			if (multipleChildren) childIndent = indent + 1;
			else if (justBranched && indent > 0) childIndent = indent + 1;
			else childIndent = indent;

			const connectorDisplayed = showConnector && !isVirtualRootChild;
			const currentDisplayIndent = this.multipleRoots ? Math.max(0, indent - 1) : indent;
			const connectorPosition = Math.max(0, currentDisplayIndent - 1);
			const childGutters: GutterInfo[] = connectorDisplayed
				? [...gutters, { position: connectorPosition, show: !isLast }]
				: gutters;

			for (let index = children.length - 1; index >= 0; index--) {
				const childId = children[index];
				if (!childId) continue;
				stack.push([
					childId,
					childIndent,
					multipleChildren,
					multipleChildren,
					index === children.length - 1,
					childGutters,
					false,
				]);
			}
		}

		this.visibleParentMap = visibleParent;
		this.visibleChildrenMap = visibleChildren;
	}

	private getSearchableText(node: SessionTreeNode): string {
		const entry = node.entry;
		const parts: string[] = [];

		switch (entry.type) {
			case "message": {
				const message = entry.message;
				parts.push(message.role);
				if ("content" in message && message.content) parts.push(this.extractContent(message.content));
				break;
			}
			case "custom_message": {
				parts.push(entry.customType);
				if (typeof entry.content === "string") parts.push(entry.content);
				else parts.push(this.extractContent(entry.content));
				break;
			}
			case "compaction":
				parts.push("compaction");
				break;
			case "branch_summary":
				parts.push("branch summary", entry.summary);
				break;
			case "session_info":
				parts.push("title");
				if (entry.name) parts.push(entry.name);
				break;
			case "model_change":
				parts.push("model", entry.modelId);
				break;
			case "thinking_level_change":
				parts.push("thinking", entry.thinkingLevel);
				break;
			case "custom":
				parts.push("custom", entry.customType);
				break;
		}

		return parts.join(" ");
	}

	invalidate(): void {}

	getSearchQuery(): string {
		return this.searchQuery;
	}

	getSelectedNode(): SessionTreeNode | undefined {
		return this.filteredNodes[this.selectedIndex]?.node;
	}

	copySelected(): void {
		const node = this.getSelectedNode();
		this.onCopy?.(node ? this.getEntryCopyText(node) : undefined);
	}

	private getStatusLabels(): string {
		switch (this.filterMode) {
			case "no-tools":
				return " [no-tools]";
			case "user-only":
				return " [user]";
			case "all":
				return " [all]";
			default:
				return "";
		}
	}

	render(width: number): string[] {
		const lines: string[] = [];

		if (this.filteredNodes.length === 0) {
			lines.push(truncateToWidth(theme.fg("muted", "  No entries found"), width));
			lines.push(truncateToWidth(theme.fg("muted", `  (0/0)${this.getStatusLabels()}`), width));
			return lines;
		}

		const startIndex = Math.max(
			0,
			Math.min(
				this.selectedIndex - Math.floor(this.maxVisibleLines / 2),
				this.filteredNodes.length - this.maxVisibleLines,
			),
		);
		const endIndex = Math.min(startIndex + this.maxVisibleLines, this.filteredNodes.length);

		const renderedRows: HorizontalViewportRow[] = [];
		for (let index = startIndex; index < endIndex; index++) {
			const flatNode = this.filteredNodes[index];
			if (!flatNode) continue;
			const entry = flatNode.node.entry;
			const isSelected = index === this.selectedIndex;
			const cursor = isSelected ? theme.fg("accent", "› ") : "  ";

			const displayIndent = this.multipleRoots ? Math.max(0, flatNode.indent - 1) : flatNode.indent;
			const connector =
				flatNode.showConnector && !flatNode.isVirtualRootChild ? (flatNode.isLast ? "└─ " : "├─ ") : "";
			const connectorPosition = connector ? displayIndent - 1 : -1;

			const totalChars = displayIndent * 3;
			const prefixChars: string[] = [];
			const isFolded = this.foldedNodes.has(entry.id);
			for (let charIndex = 0; charIndex < totalChars; charIndex++) {
				const level = Math.floor(charIndex / 3);
				const posInLevel = charIndex % 3;
				const gutter = flatNode.gutters.find((entryGutter) => entryGutter.position === level);
				if (gutter) {
					prefixChars.push(posInLevel === 0 ? (gutter.show ? "│" : " ") : " ");
				} else if (connector && level === connectorPosition) {
					if (posInLevel === 0) prefixChars.push(flatNode.isLast ? "└" : "├");
					else if (posInLevel === 1) {
						const foldable = this.isFoldable(entry.id);
						prefixChars.push(isFolded ? "⊞" : foldable ? "⊟" : "─");
					} else prefixChars.push(" ");
				} else {
					prefixChars.push(" ");
				}
			}
			const prefix = prefixChars.join("");

			const showsFoldInConnector = flatNode.showConnector && !flatNode.isVirtualRootChild;
			const foldMarker = isFolded && !showsFoldInConnector ? theme.fg("accent", "⊞ ") : "";
			const pathMarker = this.activePathIds.has(entry.id) ? theme.fg("accent", "• ") : "";
			const content = this.getEntryDisplayText(flatNode.node, isSelected);
			const prefixPart = theme.fg("dim", prefix) + foldMarker + pathMarker;
			const anchorCol = visibleWidth(prefixPart);
			let gutter = cursor;
			let body = prefixPart + content;
			if (isSelected) {
				gutter = theme.bg("selectedBg", gutter);
				body = theme.bg("selectedBg", body);
			}
			renderedRows.push({ gutter, body, anchorCol, bodyWidth: visibleWidth(body), isSelected });
		}

		lines.push(...renderHorizontalViewport(renderedRows, width));
		lines.push(
			truncateToWidth(
				theme.fg("muted", `  (${this.selectedIndex + 1}/${this.filteredNodes.length})${this.getStatusLabels()}`),
				width,
			),
		);

		return lines;
	}

	private getEntryDisplayText(node: SessionTreeNode, isSelected: boolean): string {
		const entry = node.entry;
		let result: string;

		const normalize = (text: string): string => text.replace(/[\n\t]/g, " ").trim();

		switch (entry.type) {
			case "message": {
				const message = entry.message;
				const role = message.role;
				if (role === "user") {
					const content = normalize(this.extractContent((message as { content?: unknown }).content));
					result = theme.fg("accent", "user: ") + content;
				} else if (role === "assistant") {
					const assistant = message as { content?: unknown; stopReason?: string; errorMessage?: string };
					const textContent = normalize(this.extractContent(assistant.content));
					if (textContent) {
						result = theme.fg("success", "assistant: ") + textContent;
					} else if (assistant.stopReason === "aborted") {
						result = theme.fg("success", "assistant: ") + theme.fg("muted", "(aborted)");
					} else if (assistant.errorMessage) {
						result =
							theme.fg("success", "assistant: ") +
							theme.fg("error", normalize(assistant.errorMessage).slice(0, 80));
					} else {
						result = theme.fg("success", "assistant: ") + theme.fg("muted", "(no content)");
					}
				} else if (role === "toolResult") {
					const toolMessage = message as { toolCallId?: string; toolName?: string };
					const toolCall = toolMessage.toolCallId ? this.toolCallMap.get(toolMessage.toolCallId) : undefined;
					result = toolCall
						? theme.fg("muted", this.formatToolCall(toolCall.name, toolCall.arguments))
						: theme.fg("muted", `[${toolMessage.toolName ?? "tool"}]`);
				} else {
					result = theme.fg("dim", `[${role}]`);
				}
				break;
			}
			case "custom_message": {
				const content =
					typeof entry.content === "string"
						? entry.content
						: entry.content
								.filter((block): block is { type: "text"; text: string } => block.type === "text")
								.map((block) => block.text)
								.join("");
				result = theme.fg("customMessageLabel", `[${entry.customType}]: `) + normalize(content);
				break;
			}
			case "compaction": {
				const tokens = Math.round(entry.tokensBefore / 1000);
				result = theme.fg("borderAccent", `[compaction: ${tokens}k tokens]`);
				break;
			}
			case "branch_summary":
				result = theme.fg("warning", "[branch summary]: ") + normalize(entry.summary);
				break;
			case "model_change":
				result = theme.fg("dim", `[model: ${entry.modelId}]`);
				break;
			case "thinking_level_change":
				result = theme.fg("dim", `[thinking: ${entry.thinkingLevel}]`);
				break;
			case "custom":
				result = theme.fg("dim", `[custom: ${entry.customType}]`);
				break;
			case "session_info":
				result = entry.name
					? [theme.fg("dim", "[title: "), theme.fg("dim", entry.name), theme.fg("dim", "]")].join("")
					: [theme.fg("dim", "[title: "), theme.fg("muted", "empty"), theme.fg("dim", "]")].join("");
				break;
			default:
				result = "";
		}

		return isSelected ? theme.bold(result) : result;
	}

	private extractContent(content: unknown): string {
		return this.extractFullContent(content).slice(0, 200);
	}

	private extractFullContent(content: unknown): string {
		if (typeof content === "string") return content;
		if (!Array.isArray(content)) return "";

		let result = "";
		for (const block of content) {
			if (typeof block === "object" && block !== null && "type" in block && block.type === "text") {
				result += (block as { text: string }).text;
			}
		}
		return result;
	}

	private getEntryCopyText(node: SessionTreeNode): string | undefined {
		const entry = node.entry;
		let text: string | undefined;

		switch (entry.type) {
			case "message":
				if ("content" in entry.message) {
					text = this.extractFullContent(entry.message.content);
					if (!text && entry.message.role === "assistant") text = entry.message.errorMessage;
				}
				break;
			case "custom_message":
				text = this.extractFullContent(entry.content);
				break;
			case "compaction":
				text = entry.summary;
				break;
			case "branch_summary":
				text = entry.summary;
				break;
		}

		return text?.trim() ? text : undefined;
	}

	private hasTextContent(content: unknown): boolean {
		if (typeof content === "string") return content.trim().length > 0;
		if (Array.isArray(content)) {
			for (const block of content) {
				if (typeof block === "object" && block !== null && "type" in block && block.type === "text") {
					const text = (block as { text?: string }).text;
					if (text && text.trim().length > 0) return true;
				}
			}
		}
		return false;
	}

	private formatToolCall(name: string, args: Record<string, unknown>): string {
		const shorten = (path: string): string => {
			const home = process.env.HOME || process.env.USERPROFILE || "";
			if (home && path.startsWith(home)) return `~${path.slice(home.length)}`;
			return path;
		};

		switch (name) {
			case "read": {
				const path = shorten(String(args.path || args.file_path || ""));
				const offset = args.offset as number | undefined;
				const limit = args.limit as number | undefined;
				let display = path;
				if (offset !== undefined || limit !== undefined) {
					const start = offset ?? 1;
					const end = limit !== undefined ? start + limit - 1 : "";
					display += `:${start}${end ? `-${end}` : ""}`;
				}
				return `[read: ${display}]`;
			}
			case "write":
				return `[write: ${shorten(String(args.path || args.file_path || ""))}]`;
			case "edit":
				return `[edit: ${shorten(String(args.path || args.file_path || ""))}]`;
			case "bash": {
				const rawCommand = String(args.command || "");
				const command = rawCommand
					.replace(/[\n\t]/g, " ")
					.trim()
					.slice(0, 50);
				return `[bash: ${command}${rawCommand.length > 50 ? "..." : ""}]`;
			}
			case "grep":
				return `[grep: /${String(args.pattern || "")}/ in ${shorten(String(args.path || "."))}]`;
			case "find":
				return `[find: ${String(args.pattern || "")} in ${shorten(String(args.path || "."))}]`;
			case "ls":
				return `[ls: ${shorten(String(args.path || "."))}]`;
			default: {
				const serialized = JSON.stringify(args);
				return `[${name}: ${serialized.slice(0, 40)}${serialized.length > 40 ? "..." : ""}]`;
			}
		}
	}

	handleInput(keyData: string): void {
		const kb = getKeybindings();
		const foldOrUp = matchesAppKey(kb, keyData, "app.tree.foldOrUp");
		const unfoldOrDown = matchesAppKey(kb, keyData, "app.tree.unfoldOrDown");

		if (kb.matches(keyData, "tui.select.up")) {
			this.selectedIndex = this.selectedIndex === 0 ? this.filteredNodes.length - 1 : this.selectedIndex - 1;
		} else if (kb.matches(keyData, "tui.select.down")) {
			this.selectedIndex = this.selectedIndex === this.filteredNodes.length - 1 ? 0 : this.selectedIndex + 1;
		} else if (foldOrUp) {
			const currentId = this.filteredNodes[this.selectedIndex]?.node.entry.id;
			if (currentId && this.isFoldable(currentId) && !this.foldedNodes.has(currentId)) {
				this.foldedNodes.add(currentId);
				this.applyFilter();
			} else {
				this.selectedIndex = this.findBranchSegmentStart("up");
			}
		} else if (unfoldOrDown) {
			const currentId = this.filteredNodes[this.selectedIndex]?.node.entry.id;
			if (currentId && this.foldedNodes.has(currentId)) {
				this.foldedNodes.delete(currentId);
				this.applyFilter();
			} else {
				this.selectedIndex = this.findBranchSegmentStart("down");
			}
		} else if (kb.matches(keyData, "tui.editor.cursorLeft") || kb.matches(keyData, "tui.select.pageUp")) {
			this.selectedIndex = Math.max(0, this.selectedIndex - this.maxVisibleLines);
		} else if (kb.matches(keyData, "tui.editor.cursorRight") || kb.matches(keyData, "tui.select.pageDown")) {
			this.selectedIndex = Math.min(this.filteredNodes.length - 1, this.selectedIndex + this.maxVisibleLines);
		} else if (kb.matches(keyData, "tui.select.confirm")) {
			const selected = this.filteredNodes[this.selectedIndex];
			if (selected) this.onSelect?.(selected.node.entry.id);
		} else if (matchesAppKey(kb, keyData, "app.message.copy")) {
			this.copySelected();
		} else if (kb.matches(keyData, "tui.select.cancel")) {
			if (this.searchQuery) {
				this.searchQuery = "";
				this.foldedNodes.clear();
				this.applyFilter();
			} else {
				this.onCancel?.();
			}
		} else if (matchesAppKey(kb, keyData, "app.tree.filter.default")) {
			this.filterMode = "default";
			this.foldedNodes.clear();
			this.applyFilter();
		} else if (matchesAppKey(kb, keyData, "app.tree.filter.noTools")) {
			this.filterMode = this.filterMode === "no-tools" ? "default" : "no-tools";
			this.foldedNodes.clear();
			this.applyFilter();
		} else if (matchesAppKey(kb, keyData, "app.tree.filter.userOnly")) {
			this.filterMode = this.filterMode === "user-only" ? "default" : "user-only";
			this.foldedNodes.clear();
			this.applyFilter();
		} else if (matchesAppKey(kb, keyData, "app.tree.filter.all")) {
			this.filterMode = this.filterMode === "all" ? "default" : "all";
			this.foldedNodes.clear();
			this.applyFilter();
		} else if (matchesAppKey(kb, keyData, "app.tree.filter.cycleBackward")) {
			const modes: FilterMode[] = ["default", "no-tools", "user-only", "all"];
			const currentIndex = modes.indexOf(this.filterMode);
			this.filterMode = modes[(currentIndex - 1 + modes.length) % modes.length] ?? "default";
			this.foldedNodes.clear();
			this.applyFilter();
		} else if (matchesAppKey(kb, keyData, "app.tree.filter.cycleForward")) {
			const modes: FilterMode[] = ["default", "no-tools", "user-only", "all"];
			const currentIndex = modes.indexOf(this.filterMode);
			this.filterMode = modes[(currentIndex + 1) % modes.length] ?? "default";
			this.foldedNodes.clear();
			this.applyFilter();
		} else if (kb.matches(keyData, "tui.editor.deleteCharBackward")) {
			if (this.searchQuery.length > 0) {
				this.searchQuery = this.searchQuery.slice(0, -1);
				this.foldedNodes.clear();
				this.applyFilter();
			}
		} else {
			const hasControlChars = [...keyData].some((ch) => {
				const code = ch.charCodeAt(0);
				return code < 32 || code === 0x7f || (code >= 0x80 && code <= 0x9f);
			});
			if (!hasControlChars && keyData.length > 0) {
				this.searchQuery += keyData;
				this.foldedNodes.clear();
				this.applyFilter();
			}
		}
	}

	private isFoldable(entryId: string): boolean {
		const children = this.visibleChildrenMap.get(entryId);
		if (!children || children.length === 0) return false;
		const parentId = this.visibleParentMap.get(entryId);
		if (parentId === null || parentId === undefined) return true;
		const siblings = this.visibleChildrenMap.get(parentId);
		return siblings !== undefined && siblings.length > 1;
	}

	private findBranchSegmentStart(direction: "up" | "down"): number {
		const selectedId = this.filteredNodes[this.selectedIndex]?.node.entry.id;
		if (!selectedId) return this.selectedIndex;

		const indexByEntryId = new Map(this.filteredNodes.map((node, index) => [node.node.entry.id, index]));
		let currentId: string = selectedId;
		if (direction === "down") {
			while (true) {
				const children: string[] = this.visibleChildrenMap.get(currentId) ?? [];
				if (children.length === 0) return indexByEntryId.get(currentId) ?? this.selectedIndex;
				if (children.length > 1) return indexByEntryId.get(children[0] ?? "") ?? this.selectedIndex;
				currentId = children[0] ?? currentId;
			}
		}

		while (true) {
			const parentId: string | null = this.visibleParentMap.get(currentId) ?? null;
			if (parentId === null) return indexByEntryId.get(currentId) ?? this.selectedIndex;
			const children = this.visibleChildrenMap.get(parentId) ?? [];
			if (children.length > 1) {
				const segmentStart = indexByEntryId.get(currentId);
				if (segmentStart !== undefined && segmentStart < this.selectedIndex) return segmentStart;
			}
			currentId = parentId;
		}
	}
}

class SearchLine implements Component {
	private readonly treeList: TreeList;

	constructor(treeList: TreeList) {
		this.treeList = treeList;
	}

	invalidate(): void {}

	render(width: number): string[] {
		const query = this.treeList.getSearchQuery();
		if (query) {
			return [truncateToWidth(`  ${theme.fg("muted", "Type to search:")} ${theme.fg("accent", query)}`, width)];
		}
		return [truncateToWidth(`  ${theme.fg("muted", "Type to search:")}`, width)];
	}

	handleInput(_keyData: string): void {}
}

class TreeHelp implements Component {
	invalidate(): void {}

	render(width: number): string[] {
		const availableWidth = Math.max(1, width);
		const indent = "  ";
		const separator = " · ";
		const lines: string[] = [];
		let currentLine = "";

		for (const item of TREE_HELP_ITEMS) {
			const candidate = currentLine
				? `${currentLine}${separator}${item}`
				: visibleWidth(`${indent}${item}`) <= availableWidth
					? `${indent}${item}`
					: item;
			if (!currentLine || visibleWidth(candidate) <= availableWidth) {
				currentLine = candidate;
				continue;
			}
			lines.push(...wrapTextWithAnsi(currentLine.trimEnd(), availableWidth));
			currentLine = visibleWidth(`${indent}${item}`) <= availableWidth ? `${indent}${item}` : item;
		}

		if (currentLine) lines.push(...wrapTextWithAnsi(currentLine.trimEnd(), availableWidth));
		return lines.map((line) => theme.fg("muted", line));
	}
}

const TREE_HELP_ITEMS = [
	"↑↓ move",
	"←→ page",
	"Ctrl+←/→ branch",
	"Ctrl+X copy",
	"Ctrl+D/T/U/A filters",
	"Ctrl+O cycle",
];

export interface TreeSelectorOptions {
	tree: SessionTreeNode[];
	currentLeafId: string | null;
	terminalHeight: number;
	onSelect: (entryId: string) => void;
	onCancel: () => void;
	initialSelectedId?: string;
	initialFilterMode?: FilterMode;
	onCopy?: (text: string | undefined) => void;
}

/** Session tree selector for navigating branches. */
export class TreeSelectorComponent extends Container implements Focusable {
	private readonly treeList: TreeList;
	private readonly treeContainer = new Container();
	public onCopy?: (text: string | undefined) => void;

	private _focused = false;
	get focused(): boolean {
		return this._focused;
	}
	set focused(value: boolean) {
		this._focused = value;
	}

	constructor(options: TreeSelectorOptions) {
		super();
		const maxVisibleLines = Math.max(5, Math.floor(options.terminalHeight / 2));
		this.treeList = new TreeList(
			options.tree,
			options.currentLeafId,
			maxVisibleLines,
			options.initialSelectedId,
			options.initialFilterMode,
		);
		this.treeList.onSelect = options.onSelect;
		this.treeList.onCancel = options.onCancel;
		this.treeList.onCopy = (text) => (this.onCopy ?? options.onCopy)?.(text);

		this.treeContainer.addChild(this.treeList);

		this.addChild(new Spacer(1));
		this.addChild(new SelectorBorder());
		this.addChild(new Text(theme.bold("  Session Tree"), 1, 0));
		this.addChild(new TreeHelp());
		this.addChild(new SearchLine(this.treeList));
		this.addChild(new SelectorBorder());
		this.addChild(new Spacer(1));
		this.addChild(this.treeContainer);
		this.addChild(new Spacer(1));
		this.addChild(new SelectorBorder());

		if (options.tree.length === 0) {
			setTimeout(() => options.onCancel(), 100);
		}
	}

	handleInput(keyData: string): void {
		this.treeList.handleInput(keyData);
	}

	getTreeList(): TreeList {
		return this.treeList;
	}
}
