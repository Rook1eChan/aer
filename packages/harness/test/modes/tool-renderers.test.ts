import { stripTerminalSequences, visibleWidth } from "@rook1echan/aer-tui";
import { describe, expect, it } from "vitest";
import { resolveToolRenderer, ToolExecutionComponent } from "../../src/modes/interactive/components/index.ts";
import { highlightCode, initTheme } from "../../src/modes/interactive/theme/theme.ts";

const tui = {
	terminal: { columns: 100, rows: 30, setTitle: () => {} },
	requestRender: () => {},
} as never;

function clickEvent(y: number, x = 2) {
	return {
		type: "click" as const,
		button: "left" as const,
		x,
		y,
		width: 100,
		height: 30,
		screenX: x,
		screenY: y,
		shift: false,
		alt: false,
		ctrl: false,
	};
}

function createTool(
	name: string,
	args: unknown,
	result: unknown,
	options: { expanded?: boolean; isError?: boolean } = {},
): ToolExecutionComponent {
	initTheme("dark");
	const component = new ToolExecutionComponent(
		name,
		"call-1",
		args,
		{ showImages: false },
		resolveToolRenderer(name, undefined),
		tui,
		"/root/autodl-tmp/aer",
	);
	component.updateResult(
		{
			content: (result as { content: unknown }).content as never,
			isError: options.isError ?? false,
			details: (result as { details?: unknown }).details,
		},
		false,
	);
	if (options.expanded) component.toggleExpanded();
	return component;
}

function renderTool(
	name: string,
	args: unknown,
	result: unknown,
	options: { expanded?: boolean; isError?: boolean } = {},
): string {
	return createTool(name, args, result, options)
		.render(100)
		.map((line) => stripTerminalSequences(line))
		.join("\n");
}

describe("tool renderers", () => {
	it("keeps the first 15 lines including header + result, and toggles on click", () => {
		const output = Array.from({ length: 20 }, (_, index) => `out ${index + 1}`).join("\n");
		const component = createTool("bash", { command: "run" }, { content: [{ type: "text", text: output }] });
		const collapsed = stripTerminalSequences(component.render(100).join("\n"));
		expect(collapsed).toContain("bash $ run");
		expect(collapsed).toContain("out 1");
		expect(collapsed).toContain("out 13");
		expect(collapsed).not.toContain("out 14");
		expect(collapsed).toContain("… (7 more lines, click to expand)");

		// 鼠标单击卡片正文任意位置切换展开
		expect(component.handleMouse(clickEvent(3))).toBeDefined();
		const expanded = stripTerminalSequences(component.render(100).join("\n"));
		expect(expanded).toContain("out 20");
		expect(expanded).not.toContain("more lines, click to expand");

		expect(component.handleMouse(clickEvent(3))).toBeDefined();
		const recollapsed = stripTerminalSequences(component.render(100).join("\n"));
		expect(recollapsed).toContain("… (7 more lines, click to expand)");
		expect(recollapsed).not.toContain("out 14");
	});

	it("renders edit diff and short content without fold hint", () => {
		const diff = "+     1 const x = 1;\n-     2 const y = 2;\n      3 context";
		const output = renderTool(
			"edit",
			{ path: "packages/a.ts", edits: [{ oldText: "a", newText: "b" }] },
			{ content: [{ type: "text", text: "ok" }], details: { diff } },
		);
		expect(output).toContain("edit packages/a.ts");
		expect(output).toContain("+     1 const x = 1;");
		expect(output).toContain("-     2 const y = 2;");
		expect(output).toContain("      3 context");
		expect(output).not.toContain("click to expand");
	});

	it("folds long edit diffs and long read output at 15 card lines", () => {
		const diff = Array.from({ length: 20 }, (_, index) => `+     1 line ${index + 1}`).join("\n");
		const edit = renderTool(
			"edit",
			{ path: "packages/a.ts", edits: [] },
			{ content: [{ type: "text", text: "ok" }], details: { diff } },
		);
		expect(edit).toContain("line 13");
		expect(edit).not.toContain("line 14");
		expect(edit).toContain("… (7 more lines, click to expand)");

		const content = Array.from({ length: 20 }, (_, index) => `const a${index + 1} = ${index + 1};`).join("\n");
		const readCollapsed = renderTool("read", { path: "src/demo.ts" }, { content: [{ type: "text", text: content }] });
		expect(readCollapsed).toContain("read src/demo.ts");
		expect(readCollapsed).toContain("const a1 = 1;");
		expect(readCollapsed).not.toContain("const a20 = 20;");
		expect(readCollapsed).toContain("… (7 more lines, click to expand)");

		const readExpanded = renderTool(
			"read",
			{ path: "src/demo.ts" },
			{ content: [{ type: "text", text: content }] },
			{ expanded: true },
		);
		expect(readExpanded).toContain("const a20 = 20;");
		expect(readExpanded).not.toContain("click to expand");
	});

	it("renders grep/find/ls lists and generic tool fallback", () => {
		const grep = renderTool(
			"grep",
			{ pattern: "foo", path: "src" },
			{ content: [{ type: "text", text: "src/a.ts:2: foo\nsrc/b.ts:4: foo" }] },
		);
		expect(grep).toContain('grep "foo" in src');
		expect(grep).toContain("src/a.ts:2: foo");
		expect(grep).toContain("src/b.ts:4: foo");

		const generic = renderTool(
			"mytool",
			{ url: "https://x", count: 2 },
			{ content: [{ type: "text", text: "result line" }] },
		);
		expect(generic).toContain('mytool url="https://x" count=2');
		expect(generic).toContain("result line");
	});

	it("highlights code with syntax colors and falls back for unknown languages", () => {
		initTheme("dark");
		const lines = highlightCode("export function foo() {\n  return 1; // c\n}", "typescript");
		expect(lines).toHaveLength(3);
		const ansiLines = lines.join("\n");
		expect(ansiLines).toContain("\x1b[");
		expect(new Set(lines.map((line) => line.match(/\x1b\[[0-9;]*m/g)?.join("|"))).size).toBeGreaterThan(1);
		expect(visibleWidth(lines[0]!)).toBe("export function foo() {".length);

		const fallback = highlightCode("plain text", "unknown-lang");
		expect(stripTerminalSequences(fallback[0]!)).toBe("plain text");
	});
});
