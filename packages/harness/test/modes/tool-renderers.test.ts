import { stripTerminalSequences, visibleWidth } from "@rook1echan/aer-tui";
import { describe, expect, it } from "vitest";
import { resolveToolRenderer, ToolExecutionComponent } from "../../src/modes/interactive/components/index.ts";
import { highlightCode, initTheme } from "../../src/modes/interactive/theme/theme.ts";

const tui = {
	terminal: { columns: 100, rows: 30, setTitle: () => {} },
	requestRender: () => {},
} as never;

function renderTool(
	name: string,
	args: unknown,
	result: unknown,
	options: { expanded?: boolean; isError?: boolean } = {},
): string {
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
	component.setExpanded(options.expanded ?? false);
	component.updateResult(
		{
			content: (result as { content: unknown }).content as never,
			isError: options.isError ?? false,
			details: (result as { details?: unknown }).details,
		},
		false,
	);
	return component
		.render(100)
		.map((line) => stripTerminalSequences(line))
		.join("\n");
}

describe("tool renderers", () => {
	it("renders bash command with tail preview when collapsed and full output when expanded", () => {
		const output = Array.from({ length: 14 }, (_, index) => `out ${index + 1}`).join("\n");
		const collapsed = renderTool("bash", { command: "run" }, { content: [{ type: "text", text: output }] });
		expect(collapsed).toContain("$ run");
		expect(collapsed).toContain("(4 earlier lines, ctrl+o to expand)");
		expect(collapsed).toContain("out 14");
		expect(collapsed).not.toContain("out 1\n");

		const expanded = renderTool(
			"bash",
			{ command: "run" },
			{ content: [{ type: "text", text: output }] },
			{ expanded: true },
		);
		expect(expanded).toContain("out 1");
		expect(expanded).not.toContain("earlier lines");
	});

	it("renders edit with file path and colored diff lines", () => {
		const diff = "+     1 const x = 1;\n-     2 const y = 2;\n      3 context";
		const output = renderTool(
			"edit",
			{ path: "packages/a.ts", edits: [{ oldText: "a", newText: "b" }] },
			{ content: [{ type: "text", text: "ok" }], details: { diff } },
		);
		expect(output).toContain("← Edit packages/a.ts");
		expect(output).toContain("+     1 const x = 1;");
		expect(output).toContain("-     2 const y = 2;");
		expect(output).toContain("      3 context");
	});

	it("renders read as a single summary line when collapsed and content when expanded", () => {
		const content = "const a = 1;\nreturn a;";
		const collapsed = renderTool(
			"read",
			{ path: "src/demo.ts", offset: 10, limit: 5 },
			{ content: [{ type: "text", text: content }] },
		);
		expect(collapsed).toContain("→ Read src/demo.ts:10-14");
		expect(collapsed).not.toContain("const a = 1;");

		const expanded = renderTool(
			"read",
			{ path: "src/demo.ts" },
			{ content: [{ type: "text", text: content }] },
			{ expanded: true },
		);
		expect(expanded).toContain("→ Read src/demo.ts");
		expect(expanded).toContain("const a = 1;");
	});

	it("renders grep/find/ls summaries and generic tool fallback", () => {
		const grep = renderTool(
			"grep",
			{ pattern: "foo", path: "src" },
			{ content: [{ type: "text", text: "src/a.ts:2: foo\nsrc/b.ts:4: foo" }] },
		);
		expect(grep).toContain('✱ Grep "foo" in src');
		expect(grep).toContain("2 matches");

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
