#!/usr/bin/env node
/**
 * 入口点也是成本契约。
 *
 * `exports` 是唯一声明公共模块的地方，一个多余的 `export *` 可能让窄入口拖入整条 barrel。
 * 本脚本遍历每个公开包声明的入口，确认入口文件存在，并可按入口限制值导入图的文件数。
 * 只统计值导入，`import type` 在运行时会被擦除。
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getPublicWorkspacePackages } from "./release-packages.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** workspace 包名 → 源码根目录，用于跟随跨包导入。 */
const WORKSPACE = {
	"@rook1echan/aer-agent": "packages/agent/src",
	"@rook1echan/aer-harness": "packages/harness/src",
	"@rook1echan/aer-llm": "packages/llm/src",
	"@rook1echan/aer-tui": "packages/tui/src",
};

/**
 * 窄入口的预算。`.` 是完整入口，不设上限；其他入口必须写明允许到达的图规模。
 */
const BUDGETS = {};

const SPEC = /(?:^|\n)\s*(?:import|export)\s+(?!type\s)([^;]*?\sfrom\s*)?["']([^"']+)["']/g;

function resolveSpec(spec, fromFile) {
	if (spec.startsWith("node:")) return null;
	if (spec.startsWith(".")) {
		const base = resolve(dirname(fromFile), spec);
		for (const candidate of [base, `${base}.ts`, `${base}/index.ts`]) {
			if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
		}
		return null;
	}
	for (const [name, src] of Object.entries(WORKSPACE)) {
		if (spec === name) return resolve(ROOT, src, "index.ts");
		if (!spec.startsWith(`${name}/`)) continue;
		const tail = spec.slice(name.length + 1);
		for (const candidate of [`${tail}.ts`, `${tail}/index.ts`, tail]) {
			const file = resolve(ROOT, src, candidate);
			if (existsSync(file) && statSync(file).isFile()) return file;
		}
	}
	return null;
}

function walk(entryFile) {
	const seen = new Set();
	const queue = [entryFile];
	while (queue.length > 0) {
		const file = queue.pop();
		if (seen.has(file) || file.endsWith(".json")) continue;
		seen.add(file);
		for (const match of readFileSync(file, "utf8").matchAll(SPEC)) {
			const target = resolveSpec(match[2], file);
			if (target) queue.push(target);
		}
	}
	return seen;
}

/** `./dist/foo/bar.js` 对应磁盘上的 `src/foo/bar.ts`。 */
function sourceFor(pkgDir, distPath) {
	const rel = distPath.replace(/^\.\/dist\//, "").replace(/\.js$/, ".ts");
	const candidates = [rel];
	if (rel.startsWith("bundle/")) candidates.push(rel.slice("bundle/".length));
	for (const candidate of candidates) {
		const file = resolve(ROOT, pkgDir, "src", candidate);
		if (existsSync(file)) return file;
	}
	return undefined;
}

function expand(pkgDir, entry, target) {
	if (!entry.includes("*")) return [[entry, target]];
	const dir = resolve(ROOT, pkgDir, "src", dirname(target.replace(/^\.\/dist\//, "")));
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((name) => name.endsWith(".ts"))
		.map((name) => [entry.replace("*", name.replace(/\.ts$/, "")), target.replace("*", name.replace(/\.ts$/, ""))]);
}

let failures = 0;
for (const { directory: pkgDir } of getPublicWorkspacePackages()) {
	const manifest = JSON.parse(readFileSync(resolve(ROOT, pkgDir, "package.json"), "utf8"));
	const budgets = BUDGETS[pkgDir] ?? {};

	for (const [entry, declared] of Object.entries(manifest.exports ?? {})) {
		const target = typeof declared === "string" ? declared : (declared.import ?? declared.types);
		if (!target) {
			console.error(`${pkgDir} export "${entry}" has no import target`);
			failures += 1;
			continue;
		}
		for (const [name, distPath] of expand(pkgDir, entry, target)) {
			const source = sourceFor(pkgDir, distPath);
			if (!source) {
				console.error(`${pkgDir} export "${name}" points at ${distPath}, which has no source file`);
				failures += 1;
				continue;
			}
			const budget = budgets[name] ?? budgets[entry];
			if (!budget) continue;
			const graph = [...walk(source)].map((file) => relative(ROOT, file));
			if (graph.length > budget.maxFiles) {
				console.error(
					`${pkgDir} export "${name}" reaches ${graph.length} files, budget ${budget.maxFiles}\n` +
						graph.map((file) => `    ${file}`).join("\n"),
				);
				failures += 1;
			}
			for (const pattern of budget.forbid ?? []) {
				const hit = graph.filter((file) => file.includes(pattern));
				if (hit.length > 0) {
					console.error(
						`${pkgDir} export "${name}" must not reach ${pattern}:\n${hit.map((file) => `    ${file}`).join("\n")}`,
					);
					failures += 1;
				}
			}
		}
	}
}

if (failures > 0) {
	console.error(`\n${failures} entry-point violation(s).`);
	process.exit(1);
}
console.log("Entry point sources exist and stay within their budgets.");
