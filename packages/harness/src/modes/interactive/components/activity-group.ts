import { type Component, Container, MouseRegion, Spacer, Text, type TUI } from "@rook1echan/aer-tui";
import { theme } from "../theme/theme.ts";

type ToolCategory = "command" | "edit" | "thought" | "read" | "tool";

const CATEGORY_LABELS: ReadonlyArray<[ToolCategory, string, string]> = [
	["command", "command", "commands"],
	["edit", "edit", "edits"],
	["thought", "thought", "thoughts"],
	["read", "read", "reads"],
	["tool", "tool", "tools"],
];

function toolCategory(toolName: string): Exclude<ToolCategory, "thought"> {
	const name = toolName.toLowerCase();
	if (name === "bash" || name === "powershell" || name === "shell") return "command";
	if (name === "edit" || name === "write") return "edit";
	if (name === "read" || name === "grep" || name === "find" || name === "ls") return "read";
	return "tool";
}

/**
 * 低 verbosity 下的活动摘要行：折叠一组连续的思考与工具调用，点击后展开。
 */
export class ActivityGroupComponent extends Container {
	private readonly body = new Container();
	private readonly header: Text;
	private readonly headerRegion: MouseRegion;
	private readonly spacer = new Spacer(1);
	private readonly ui: TUI;
	private readonly counts: Record<ToolCategory, number> = {
		command: 0,
		edit: 0,
		thought: 0,
		read: 0,
		tool: 0,
	};
	private readonly activeTools = new Map<string, string>();
	private thinkingActive = false;
	private expanded: boolean;
	private hovered = false;
	private summary = "Activity";

	constructor(ui: TUI, options: { expanded?: boolean } = {}) {
		super();
		this.ui = ui;
		this.expanded = options.expanded ?? false;
		this.header = new Text("", 1, 0);
		this.headerRegion = new MouseRegion(
			this.header,
			(event) => {
				if (event.type === "move") return { handled: true };
				if (event.type !== "click" || event.button !== "left") return undefined;
				this.setExpanded(!this.expanded);
				return { handled: true };
			},
			(hovered) => this.setHovered(hovered),
		);
		this.updateDisplay();
	}

	get isExpanded(): boolean {
		return this.expanded;
	}

	/** 摘要行（含 ANSI 颜色）；可传入指定的悬停状态（吸顶显示用）。 */
	getHeaderLine(hovered: boolean = this.hovered): string {
		const marker = this.expanded ? "▾" : "▸";
		return hovered
			? `${theme.fg("accent", marker)} ${theme.fg("text", this.summary)}`
			: `${theme.fg("accent", marker)} ${theme.fg("muted", this.summary)}`;
	}

	addTool(toolName: string, component: Component): void {
		this.counts[toolCategory(toolName)] += 1;
		this.body.addChild(component);
		if (this.expanded) this.setChildExpanded(component, true);
		this.updateDisplay();
	}

	addThinking(component: Component): void {
		this.counts.thought += 1;
		this.body.addChild(new Spacer(1));
		this.body.addChild(component);
		this.updateDisplay();
	}

	setExpanded(expanded: boolean): void {
		if (this.expanded === expanded) return;
		this.expanded = expanded;
		for (const child of this.body.children) this.setChildExpanded(child, expanded);
		this.updateDisplay();
		this.ui.requestRender();
	}

	/** 鼠标悬停在摘要行时高亮（折叠与展开态均生效）。 */
	setHovered(hovered: boolean): boolean {
		if (this.hovered === hovered) return false;
		this.hovered = hovered;
		this.updateDisplay();
		return true;
	}

	setToolActive(toolCallId: string, toolName: string | undefined): void {
		if (toolName === undefined) {
			if (!this.activeTools.delete(toolCallId)) return;
		} else {
			this.activeTools.set(toolCallId, toolName);
		}
		this.updateDisplay();
	}

	setThinkingActive(active: boolean): void {
		if (this.thinkingActive === active) return;
		this.thinkingActive = active;
		this.updateDisplay();
	}

	private setChildExpanded(component: Component, expanded: boolean): void {
		const candidate = component as Component & { setExpanded?: (value: boolean) => void };
		if (typeof candidate.setExpanded === "function") candidate.setExpanded(expanded);
	}

	private updateDisplay(): void {
		const parts = CATEGORY_LABELS.filter(([category]) => this.counts[category] > 0).map(
			([category, singular, plural]) =>
				`${this.counts[category]} ${this.counts[category] === 1 ? singular : plural}`,
		);
		const activeTool = [...this.activeTools.values()][0];
		const active = activeTool ? `Running ${activeTool}…` : this.thinkingActive ? "Thinking…" : undefined;
		this.summary = [...parts, ...(active ? [active] : [])].join(", ") || "Activity";
		this.header.setText(this.getHeaderLine());

		this.clear();
		this.addChild(this.spacer);
		this.addChild(this.headerRegion);
		if (this.expanded) this.addChild(this.body);
	}
}
