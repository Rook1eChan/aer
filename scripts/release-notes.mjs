#!/usr/bin/env node
/**
 * 从 packages/harness/CHANGELOG.md 提取指定版本的说明，作为 GitHub Release body。
 *
 * Usage:
 *   node scripts/release-notes.mjs --version <x.y.z> [--tag vX.Y.Z]
 *     [--changelog packages/harness/CHANGELOG.md] [--repo Rook1eChan/aer]
 *     [--previous-tag vX.Y.Z] [--out RELEASE_NOTES.md]
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_CHANGELOG = "packages/harness/CHANGELOG.md";
const DEFAULT_REPO = "Rook1eChan/aer";

function parseOptions(argv) {
	const options = { changelog: DEFAULT_CHANGELOG, repo: DEFAULT_REPO };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--help" || arg === "-h") {
			console.log(
				"Usage: node scripts/release-notes.mjs --version <x.y.z> [--tag vX.Y.Z] [--previous-tag vX.Y.Z] [--changelog path] [--repo owner/repo] [--out path]",
			);
			process.exit(0);
		}
		if (!["--version", "--tag", "--previous-tag", "--changelog", "--repo", "--out"].includes(arg)) {
			throw new Error(`Unknown option: ${arg}`);
		}
		const value = argv[++i];
		if (!value || value.startsWith("--")) throw new Error(`${arg} requires a value`);
		if (arg === "--version") options.version = value.replace(/^v/, "");
		if (arg === "--tag") options.tag = value.startsWith("v") ? value : `v${value}`;
		if (arg === "--previous-tag") options.previousTag = value.startsWith("v") ? value : `v${value}`;
		if (arg === "--changelog") options.changelog = value;
		if (arg === "--repo") options.repo = value;
		if (arg === "--out") options.out = value;
	}
	if (!options.version && options.tag) options.version = options.tag.slice(1);
	if (!options.version) throw new Error("--version or --tag is required");
	if (!options.tag) options.tag = `v${options.version}`;
	return options;
}

function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 去掉没有条目的空分节，避免 Release 里出现空标题。 */
function dropEmptySections(section) {
	const lines = section.split("\n");
	const out = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (/^###\s/.test(line)) {
			let j = i + 1;
			while (j < lines.length && !/^#{2,3}\s/.test(lines[j])) j++;
			const body = lines.slice(i + 1, j).join("\n").trim();
			if (!body) {
				i = j - 1;
				continue;
			}
		}
		out.push(line);
	}
	return out
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

export function extractReleaseNotes(markdown, options) {
	const headingRe = new RegExp(`^## \\[${escapeRegExp(options.version)}\\](?:\\s+-\\s+\\d{4}-\\d{2}-\\d{2})?\\s*$`, "m");
	const heading = headingRe.exec(markdown);
	if (!heading) throw new Error(`Changelog has no section for version ${options.version}`);

	const start = heading.index + heading[0].length;
	const rest = markdown.slice(start);
	const next = rest.search(/^## \[/m);
	const raw = (next === -1 ? rest : rest.slice(0, next)).trim();
	const notes = dropEmptySections(raw);
	if (!notes) throw new Error(`Changelog section for version ${options.version} is empty`);

	const parts = [notes];
	if (options.previousTag) {
		parts.push(
			`**Full Changelog**: https://github.com/${options.repo}/compare/${options.previousTag}...${options.tag}`,
		);
	}
	return `${parts.join("\n\n")}\n`;
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
	const options = parseOptions(process.argv.slice(2));
	if (!existsSync(options.changelog)) throw new Error(`Changelog does not exist: ${options.changelog}`);
	const content = extractReleaseNotes(readFileSync(options.changelog, "utf8"), options);
	if (options.out) {
		writeFileSync(options.out, content);
		console.log(`Wrote ${options.out}`);
	} else {
		process.stdout.write(content);
	}
}
