import { homedir } from "node:os";
import { isAbsolute, relative, sep } from "node:path";
import { type Component, Container, Spacer, stripTerminalSequences, Text, type Theme } from "@rook1echan/aer-tui";
import { getLanguageFromPath, highlightCode } from "../theme/theme.ts";
import type { ToolRenderers } from "./tool-execution.ts";

const SHELL_PREVIEW_LINES = 10;
const EDIT_PREVIEW_LINES = 30;
const WRITE_PREVIEW_LINES = 15;
const GENERIC_PREVIEW_LINES = 10;
const GENERIC_SUMMARY_MAX_CHARS = 100;

interface ToolResultLike {
	content: Array<{ type: string; text?: string }>;
	details?: unknown;
}

function formatPath(raw: unknown, cwd: string): string {
	if (typeof raw !== "string" || !raw) return "";
	const abs = isAbsolute(raw) ? raw : undefined;
	if (!abs) return raw;
	const rel = relative(cwd, abs);
	if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return rel.split(sep).join("/");
	const home = homedir();
	if (abs === home) return "~";
	if (home && abs.startsWith(`${home}${sep}`)) return `~${abs.slice(home.length)}`;
	return raw;
}

function resultText(result: ToolResultLike | undefined): string {
	if (!result) return "";
	const parts: string[] = [];
	for (const item of result.content) {
		if (item.type === "text" && item.text) parts.push(stripTerminalSequences(item.text).replace(/\r/g, ""));
	}
	return parts.join("\n").replace(/\s+$/, "");
}

/** 把结果文本尾部的 `[提示...]` 注记与正文分开。 */
function splitResultNote(raw: string): { body: string; note: string | undefined } {
	const trimmed = raw.replace(/\s+$/, "");
	if (!trimmed.endsWith("]")) return { body: trimmed, note: undefined };
	const index = trimmed.lastIndexOf("\n\n[");
	if (index === -1) return { body: trimmed, note: undefined };
	return { body: trimmed.slice(0, index), note: trimmed.slice(index + 2) };
}

function styleLines(lines: readonly string[], color: string, theme: Theme): string {
	return lines.map((line) => (line ? theme.fg(color, line) : "")).join("\n");
}

function expandHint(theme: Theme, hidden: number, noun = "lines"): string {
	return theme.fg("muted", `… (${hidden} more ${noun}, ctrl+o to expand)`);
}

function collapsedLines(
	theme: Theme,
	lines: readonly string[],
	maxLines: number,
	options: { color: string; keep?: "head" | "tail" },
): Component {
	const keep = options.keep ?? "head";
	const visible = keep === "tail" ? lines.slice(-maxLines) : lines.slice(0, maxLines);
	const hidden = lines.length - visible.length;
	const container = new Container();
	if (hidden > 0 && keep === "tail") {
		container.addChild(new Text(theme.fg("muted", `(${hidden} earlier lines, ctrl+o to expand)`), 0, 0));
	}
	if (visible.length > 0) container.addChild(new Text(styleLines(visible, options.color, theme), 0, 0));
	if (hidden > 0 && keep === "head") container.addChild(new Text(expandHint(theme, hidden), 0, 0));
	return container;
}

function errorResult(theme: Theme, result: ToolResultLike): Container {
	const container = new Container();
	const raw = resultText(result);
	if (!raw) return container;
	container.addChild(new Spacer(1));
	const lines = raw.split("\n");
	container.addChild(new Text(styleLines(lines.slice(0, SHELL_PREVIEW_LINES), "error", theme), 0, 0));
	if (lines.length > SHELL_PREVIEW_LINES) {
		container.addChild(new Text(expandHint(theme, lines.length - SHELL_PREVIEW_LINES), 0, 0));
	}
	return container;
}

function createShellRenderers(prompt: string): ToolRenderers {
	return {
		renderCall(args, theme) {
			const command = typeof args?.command === "string" ? args.command.trim() : "";
			const timeout = typeof args?.timeout === "number" ? ` ${theme.fg("muted", `(timeout ${args.timeout}s)`)}` : "";
			const commandText = command ? theme.fg("text", command) : theme.fg("muted", "…");
			return new Text(`${theme.fg("toolTitle", theme.bold(prompt))} ${commandText}${timeout}`, 0, 0);
		},
		renderResult(result, options, theme, context) {
			if (context.isError) return errorResult(theme, result);
			const raw = resultText(result);
			if (!raw) return new Container();
			const container = new Container();
			container.addChild(new Spacer(1));
			const lines = raw.split("\n");
			if (options.expanded) {
				container.addChild(new Text(styleLines(lines, "toolOutput", theme), 0, 0));
			} else {
				container.addChild(
					collapsedLines(theme, lines, SHELL_PREVIEW_LINES, { color: "toolOutput", keep: "tail" }),
				);
			}
			return container;
		},
	};
}

function styleDiffLines(lines: readonly string[], theme: Theme): string {
	return lines
		.map((line) => {
			if (!line) return "";
			const marker = line[0];
			const color = marker === "+" ? "toolDiffAdded" : marker === "-" ? "toolDiffRemoved" : "toolDiffContext";
			return theme.fg(color, line);
		})
		.join("\n");
}

const editRenderers: ToolRenderers = {
	renderCall(args, theme, context) {
		const path = formatPath(args?.path, context.cwd);
		return new Text(`${theme.fg("toolTitle", theme.bold("← Edit"))} ${theme.fg("accent", path || "...")}`, 0, 0);
	},
	renderResult(result, options, theme, context) {
		if (context.isError) return errorResult(theme, result);
		const details = result.details as { diff?: string } | undefined;
		const diff = typeof details?.diff === "string" ? details.diff : "";
		const raw = diff || resultText(result);
		if (!raw) return new Container();
		const lines = raw.split("\n");
		const container = new Container();
		container.addChild(new Spacer(1));
		if (!diff) {
			container.addChild(new Text(styleLines(lines, "toolOutput", theme), 0, 0));
			return container;
		}
		const visible = options.expanded ? lines : lines.slice(0, EDIT_PREVIEW_LINES);
		container.addChild(new Text(styleDiffLines(visible, theme), 0, 0));
		const hidden = lines.length - visible.length;
		if (hidden > 0) container.addChild(new Text(expandHint(theme, hidden), 0, 0));
		return container;
	},
};

const writeRenderers: ToolRenderers = {
	renderCall(args, theme, context) {
		const path = formatPath(args?.path, context.cwd);
		const label = context.isPartial ? "← Write" : "# Wrote";
		return new Text(`${theme.fg("toolTitle", theme.bold(label))} ${theme.fg("accent", path || "...")}`, 0, 0);
	},
	renderResult(result, options, theme, context) {
		if (context.isError) return errorResult(theme, result);
		// 流式参数期间 args.content 不完整，等结果完成后再渲染内容。
		const args = context.args as { path?: string; content?: string } | undefined;
		const content = typeof args?.content === "string" ? args.content : "";
		if (!content) return new Container();
		const allLines = content.replace(/\r\n/g, "\n").split("\n");
		while (allLines.length > 0 && allLines[allLines.length - 1] === "") allLines.pop();
		if (allLines.length === 0) return new Container();
		const visibleCount = options.expanded ? allLines.length : Math.min(WRITE_PREVIEW_LINES, allLines.length);
		const visible = allLines.slice(0, visibleCount);
		const lang = getLanguageFromPath(typeof args?.path === "string" ? args.path : "");
		const highlighted = highlightCode(visible.join("\n"), lang);
		const width = String(allLines.length).length;
		const numbered = highlighted.map(
			(line, index) => `${theme.fg("dim", String(index + 1).padStart(width, " "))} ${line}`,
		);
		const container = new Container();
		container.addChild(new Spacer(1));
		container.addChild(new Text(numbered.join("\n"), 0, 0));
		const hidden = allLines.length - visible.length;
		if (hidden > 0) container.addChild(new Text(expandHint(theme, hidden), 0, 0));
		return container;
	},
};

const readRenderers: ToolRenderers = {
	renderCall(args, theme, context) {
		const path = formatPath(args?.path, context.cwd);
		const offset = typeof args?.offset === "number" ? args.offset : undefined;
		const limit = typeof args?.limit === "number" ? args.limit : undefined;
		let range = "";
		if (offset !== undefined || limit !== undefined) {
			const start = offset ?? 1;
			range = limit !== undefined ? `:${start}-${start + limit - 1}` : `:${start}`;
		}
		const target = `${path || "..."}${range}`;
		return new Text(`${theme.fg("toolTitle", theme.bold("→ Read"))} ${theme.fg("accent", target)}`, 0, 0);
	},
	renderResult(result, options, theme, context) {
		if (context.isError) return errorResult(theme, result);
		if (!options.expanded) return new Container();
		const raw = resultText(result);
		if (!raw) return new Container();
		const { body, note } = splitResultNote(raw);
		const container = new Container();
		container.addChild(new Spacer(1));
		if (body) {
			const args = context.args as { path?: string } | undefined;
			const lang = getLanguageFromPath(typeof args?.path === "string" ? args.path : "");
			const styled = lang ? highlightCode(body, lang).join("\n") : styleLines(body.split("\n"), "toolOutput", theme);
			container.addChild(new Text(styled, 0, 0));
		}
		if (note) {
			container.addChild(new Spacer(1));
			container.addChild(new Text(theme.fg("muted", note), 0, 0));
		}
		return container;
	},
};

function createSearchRenderers(kind: "grep" | "find" | "ls"): ToolRenderers {
	return {
		renderCall(args, theme, context) {
			if (kind === "grep") {
				const pattern = typeof args?.pattern === "string" ? args.pattern : "";
				const searchPath = formatPath(args?.path, context.cwd);
				const suffix = searchPath ? ` ${theme.fg("muted", "in")} ${theme.fg("accent", searchPath)}` : "";
				return new Text(
					`${theme.fg("toolTitle", theme.bold("✱ Grep"))} ${theme.fg("accent", `"${pattern}"`)}${suffix}`,
					0,
					0,
				);
			}
			if (kind === "find") {
				const pattern = typeof args?.pattern === "string" ? args.pattern : "";
				const searchPath = formatPath(args?.path, context.cwd);
				const suffix = searchPath ? ` ${theme.fg("muted", "in")} ${theme.fg("accent", searchPath)}` : "";
				return new Text(
					`${theme.fg("toolTitle", theme.bold("✱ Glob"))} ${theme.fg("accent", `"${pattern}"`)}${suffix}`,
					0,
					0,
				);
			}
			const target = formatPath(args?.path, context.cwd) || ".";
			return new Text(`${theme.fg("toolTitle", theme.bold("✱ List"))} ${theme.fg("accent", target)}`, 0, 0);
		},
		renderResult(result, options, theme, context) {
			if (context.isError) return errorResult(theme, result);
			const raw = resultText(result);
			if (!raw) return new Container();
			const { body, note } = splitResultNote(raw);
			const lines = body ? body.split("\n") : [];
			const container = new Container();
			if (!options.expanded) {
				const summary = summarizeSearch(kind, body, lines);
				if (summary) container.addChild(new Text(theme.fg("muted", `  ${summary}`), 0, 0));
				return container;
			}
			container.addChild(new Spacer(1));
			if (body) container.addChild(new Text(styleLines(lines, "toolOutput", theme), 0, 0));
			if (note) {
				container.addChild(new Spacer(1));
				container.addChild(new Text(theme.fg("muted", note), 0, 0));
			}
			return container;
		},
	};
}

function summarizeSearch(kind: "grep" | "find" | "ls", body: string, lines: readonly string[]): string {
	if (kind === "grep") {
		if (body === "No matches found") return body;
		const matches = lines.filter((line) => /:\d+: /.test(line)).length;
		return `${matches} ${matches === 1 ? "match" : "matches"}`;
	}
	if (kind === "find") {
		if (body === "No files found matching pattern") return body;
		return `${lines.length} ${lines.length === 1 ? "file" : "files"}`;
	}
	if (body === "(empty directory)") return body;
	return `${lines.length} ${lines.length === 1 ? "entry" : "entries"}`;
}

function summarizeArgs(args: unknown): string {
	if (!args || typeof args !== "object" || Array.isArray(args)) return "";
	const entries: string[] = [];
	for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
		if (value === null || value === undefined) continue;
		if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
			entries.push(`${key}=${JSON.stringify(value)}`);
		}
	}
	if (entries.length === 0) return "";
	const text = entries.join(" ");
	return text.length > GENERIC_SUMMARY_MAX_CHARS ? `${text.slice(0, GENERIC_SUMMARY_MAX_CHARS - 3)}...` : text;
}

function formatArgValue(value: unknown): string {
	if (typeof value === "string") return value.replace(/\r/g, "");
	return JSON.stringify(value, null, 2) ?? String(value);
}

function createGenericRenderers(toolName: string): ToolRenderers {
	return {
		renderCall(args, theme) {
			const summary = summarizeArgs(args);
			const suffix = summary ? ` ${theme.fg("muted", summary)}` : "";
			return new Text(`${theme.fg("toolTitle", theme.bold(toolName))}${suffix}`, 0, 0);
		},
		renderResult(result, options, theme, context) {
			if (context.isError) return errorResult(theme, result);
			const raw = resultText(result);
			const container = new Container();
			if (options.expanded) {
				const args = context.args;
				if (args && typeof args === "object" && !Array.isArray(args)) {
					const details: string[] = [];
					for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
						if (value === undefined) continue;
						const text = formatArgValue(value)
							.split("\n")
							.map((line) => `  ${line}`)
							.join("\n");
						details.push(`${theme.fg("muted", `${key}:`)}\n${text}`);
					}
					if (details.length > 0) {
						container.addChild(new Spacer(1));
						container.addChild(new Text(details.join("\n"), 0, 0));
					}
				}
				if (raw) {
					container.addChild(new Spacer(1));
					container.addChild(new Text(styleLines(raw.split("\n"), "toolOutput", theme), 0, 0));
				}
				return container;
			}
			if (!raw) return container;
			container.addChild(new Spacer(1));
			const lines = raw.split("\n");
			container.addChild(collapsedLines(theme, lines, GENERIC_PREVIEW_LINES, { color: "toolOutput", keep: "head" }));
			return container;
		},
	};
}

const BUILT_IN_RENDERERS: Record<string, ToolRenderers> = {
	bash: createShellRenderers("$"),
	powershell: createShellRenderers("PS>"),
	edit: editRenderers,
	write: writeRenderers,
	read: readRenderers,
	grep: createSearchRenderers("grep"),
	find: createSearchRenderers("find"),
	ls: createSearchRenderers("ls"),
};

/**
 * 解析一个工具实际使用的 renderer：扩展自带 renderer 优先，内置工具用内置 renderer，其余走通用渲染。
 */
export function resolveToolRenderer(toolName: string, definition: unknown): ToolRenderers {
	const provided = definition as (ToolRenderers & { renderShell?: "default" | "self" }) | undefined;
	if (provided && (typeof provided.renderCall === "function" || typeof provided.renderResult === "function")) {
		return {
			...(provided.renderShell ? { renderShell: provided.renderShell } : {}),
			...(provided.renderCall ? { renderCall: provided.renderCall } : {}),
			...(provided.renderResult ? { renderResult: provided.renderResult } : {}),
		};
	}
	return BUILT_IN_RENDERERS[toolName] ?? createGenericRenderers(toolName);
}
