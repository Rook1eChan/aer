import { createRequire } from "node:module";

/** 单次高亮的最大行数，超出部分回退为纯色，避免大文件阻塞渲染。 */
export const MAX_HIGHLIGHT_LINES = 200;

const CACHE_MAX_ENTRIES = 128;
const CACHE_MAX_CHARS = 300_000;

export interface HighlightSegment {
	text: string;
	scope?: string;
}

export type HighlightLine = HighlightSegment[];

interface HighlightJs {
	highlight(code: string, options: { language: string; ignoreIllegals?: boolean }): { value: string };
	registerLanguage(name: string, language: unknown): void;
}

const require = createRequire(import.meta.url);

/** 只按需加载实际用到的语言模块（同步 require，避免 ESM/CJS interop 的启动开销）。 */
const LANGUAGE_LOADERS: Record<string, () => unknown> = {
	bash: () => require("highlight.js/lib/languages/bash.js"),
	c: () => require("highlight.js/lib/languages/c.js"),
	clojure: () => require("highlight.js/lib/languages/clojure.js"),
	cmake: () => require("highlight.js/lib/languages/cmake.js"),
	cpp: () => require("highlight.js/lib/languages/cpp.js"),
	csharp: () => require("highlight.js/lib/languages/csharp.js"),
	css: () => require("highlight.js/lib/languages/css.js"),
	diff: () => require("highlight.js/lib/languages/diff.js"),
	dockerfile: () => require("highlight.js/lib/languages/dockerfile.js"),
	elixir: () => require("highlight.js/lib/languages/elixir.js"),
	erlang: () => require("highlight.js/lib/languages/erlang.js"),
	go: () => require("highlight.js/lib/languages/go.js"),
	haskell: () => require("highlight.js/lib/languages/haskell.js"),
	java: () => require("highlight.js/lib/languages/java.js"),
	javascript: () => require("highlight.js/lib/languages/javascript.js"),
	json: () => require("highlight.js/lib/languages/json.js"),
	kotlin: () => require("highlight.js/lib/languages/kotlin.js"),
	less: () => require("highlight.js/lib/languages/less.js"),
	lua: () => require("highlight.js/lib/languages/lua.js"),
	makefile: () => require("highlight.js/lib/languages/makefile.js"),
	markdown: () => require("highlight.js/lib/languages/markdown.js"),
	nix: () => require("highlight.js/lib/languages/nix.js"),
	ocaml: () => require("highlight.js/lib/languages/ocaml.js"),
	perl: () => require("highlight.js/lib/languages/perl.js"),
	php: () => require("highlight.js/lib/languages/php.js"),
	powershell: () => require("highlight.js/lib/languages/powershell.js"),
	protobuf: () => require("highlight.js/lib/languages/protobuf.js"),
	python: () => require("highlight.js/lib/languages/python.js"),
	r: () => require("highlight.js/lib/languages/r.js"),
	ruby: () => require("highlight.js/lib/languages/ruby.js"),
	rust: () => require("highlight.js/lib/languages/rust.js"),
	scala: () => require("highlight.js/lib/languages/scala.js"),
	scss: () => require("highlight.js/lib/languages/scss.js"),
	sql: () => require("highlight.js/lib/languages/sql.js"),
	swift: () => require("highlight.js/lib/languages/swift.js"),
	typescript: () => require("highlight.js/lib/languages/typescript.js"),
	vim: () => require("highlight.js/lib/languages/vim.js"),
	xml: () => require("highlight.js/lib/languages/xml.js"),
	yaml: () => require("highlight.js/lib/languages/yaml.js"),
};

const LANGUAGE_ALIASES: Record<string, string> = {
	ts: "typescript",
	tsx: "typescript",
	js: "javascript",
	jsx: "javascript",
	mjs: "javascript",
	cjs: "javascript",
	py: "python",
	rb: "ruby",
	rs: "rust",
	kt: "kotlin",
	cs: "csharp",
	sh: "bash",
	shell: "bash",
	zsh: "bash",
	yml: "yaml",
	md: "markdown",
	html: "xml",
	htm: "xml",
	cxx: "cpp",
	cc: "cpp",
	h: "c",
	hpp: "cpp",
	ps1: "powershell",
	proto: "protobuf",
	console: "bash",
	diff: "diff",
	patch: "diff",
};

function normalizeLanguage(lang: string | undefined): string | undefined {
	if (!lang) return undefined;
	const lower = lang.trim().toLowerCase().split(/\s+/)[0] ?? "";
	const canonical = LANGUAGE_ALIASES[lower] ?? lower;
	return Object.hasOwn(LANGUAGE_LOADERS, canonical) ? canonical : undefined;
}

let hljs: HighlightJs | undefined;
let hljsUnavailable = false;
const registered = new Set<string>();

function ensureHighlighter(lang: string): HighlightJs | undefined {
	if (hljsUnavailable) return undefined;
	if (!hljs) {
		try {
			hljs = require("highlight.js/lib/core.js") as HighlightJs;
		} catch {
			hljsUnavailable = true;
			return undefined;
		}
	}
	if (!registered.has(lang)) {
		try {
			const loader = LANGUAGE_LOADERS[lang];
			if (!loader) return undefined;
			const mod = loader() as { default?: unknown };
			hljs.registerLanguage(lang, mod.default ?? mod);
			registered.add(lang);
		} catch {
			return undefined;
		}
	}
	return hljs;
}

function decodeEntity(html: string, index: number): { text: string; length: number } | undefined {
	const end = html.indexOf(";", index + 1);
	if (end === -1 || end - index > 12) return undefined;
	const entity = html.slice(index + 1, end);
	const length = end - index + 1;
	switch (entity) {
		case "amp":
			return { text: "&", length };
		case "lt":
			return { text: "<", length };
		case "gt":
			return { text: ">", length };
		case "quot":
			return { text: '"', length };
		case "apos":
		case "#39":
			return { text: "'", length };
		case "nbsp":
			return { text: " ", length };
	}
	let codePoint: number | undefined;
	if (entity.startsWith("#x") || entity.startsWith("#X")) codePoint = Number.parseInt(entity.slice(2), 16);
	else if (entity.startsWith("#")) codePoint = Number.parseInt(entity.slice(1), 10);
	if (codePoint === undefined || !Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff)
		return undefined;
	return { text: String.fromCodePoint(codePoint), length };
}

function parseHighlightHtml(html: string): HighlightLine[] {
	const lines: HighlightLine[] = [[]];
	const scopes: Array<string | undefined> = [];
	let buffer = "";

	const flush = () => {
		if (!buffer) return;
		const scope = [...scopes].reverse().find((entry) => entry !== undefined);
		const parts = buffer.split("\n");
		for (let index = 0; index < parts.length; index++) {
			if (index > 0) lines.push([]);
			const part = parts[index]!;
			if (part) lines[lines.length - 1]!.push(scope ? { text: part, scope } : { text: part });
		}
		buffer = "";
	};

	let index = 0;
	while (index < html.length) {
		if (html.startsWith("<span", index)) {
			const tagEnd = html.indexOf(">", index + 5);
			if (tagEnd !== -1) {
				flush();
				const tag = html.slice(index, tagEnd + 1);
				const match = /class="([^"]*)"/.exec(tag);
				const classValue = match?.[1] ?? "";
				const scopeClass = classValue.split(/\s+/).find((entry) => entry.startsWith("hljs-"));
				scopes.push(scopeClass ? scopeClass.slice(5) : undefined);
				index = tagEnd + 1;
				continue;
			}
		}
		if (html.startsWith("</span>", index)) {
			flush();
			scopes.pop();
			index += 7;
			continue;
		}
		if (html[index] === "&") {
			const decoded = decodeEntity(html, index);
			if (decoded) {
				buffer += decoded.text;
				index += decoded.length;
				continue;
			}
		}
		buffer += html[index];
		index++;
	}
	flush();
	return lines;
}

const cache = new Map<string, HighlightLine[]>();
let cacheChars = 0;

function cachePut(key: string, lines: HighlightLine[]): void {
	if (key.length > CACHE_MAX_CHARS / 2) return;
	while (cache.size > 0 && (cache.size >= CACHE_MAX_ENTRIES || cacheChars + key.length > CACHE_MAX_CHARS)) {
		const oldest = cache.keys().next().value;
		if (oldest === undefined) break;
		cache.delete(oldest);
		cacheChars -= oldest.length;
	}
	cache.set(key, lines);
	cacheChars += key.length;
}

/**
 * 惰性高亮代码，返回按行拆分的着色片段（与主题无关，结果带 LRU 缓存）。
 * 语言不支持或高亮库加载失败时返回 undefined，调用方回退到纯色。
 */
export function tokenizeCode(
	code: string,
	lang: string | undefined,
	maxLines: number = MAX_HIGHLIGHT_LINES,
): HighlightLine[] | undefined {
	const canonical = normalizeLanguage(lang);
	if (!canonical || !code) return undefined;

	const rawLines = code.split("\n");
	const limit = Math.max(1, Math.floor(maxLines));
	const truncated = rawLines.length > limit;
	const key = `${canonical}\0${limit}\0${truncated ? rawLines.slice(0, limit).join("\n") : code}`;
	const cached = cache.get(key);
	if (cached) {
		cache.delete(key);
		cache.set(key, cached);
		return cached;
	}

	const highlighter = ensureHighlighter(canonical);
	if (!highlighter) return undefined;

	const input = truncated ? rawLines.slice(0, limit).join("\n") : code;
	let lines: HighlightLine[];
	try {
		const html = highlighter.highlight(input, { language: canonical, ignoreIllegals: true }).value;
		lines = parseHighlightHtml(html);
	} catch {
		return undefined;
	}
	if (truncated) {
		for (const line of rawLines.slice(limit)) lines.push(line ? [{ text: line }] : []);
	}
	cachePut(key, lines);
	return lines;
}
