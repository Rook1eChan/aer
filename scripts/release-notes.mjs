#!/usr/bin/env node
/**
 * 从所有公开包的 CHANGELOG.md 提取指定版本的说明，作为 GitHub Release body。
 * 每个包一个一级标题，包内分节（Added / Changed / Fixed / …）为二级标题。
 *
 * Usage:
 *   node scripts/release-notes.mjs --version <x.y.z> [--tag vX.Y.Z]
 *     [--previous-tag vX.Y.Z] [--repo Rook1eChan/aer] [--out RELEASE_NOTES.md]
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getPublicWorkspacePackages } from "./release-packages.mjs";

const DEFAULT_REPO = "Rook1eChan/aer";
/** 展示顺序：面向用户的 harness 在最前，其余按依赖层次排列。 */
const PACKAGE_ORDER = ["harness", "tui", "llm", "agent"];

function parseOptions(argv) {
	const options = { repo: DEFAULT_REPO };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--help" || arg === "-h") {
			console.log(
				"Usage: node scripts/release-notes.mjs --version <x.y.z> [--tag vX.Y.Z] [--previous-tag vX.Y.Z] [--repo owner/repo] [--out path]",
			);
			process.exit(0);
		}
		if (!["--version", "--tag", "--previous-tag", "--repo", "--out"].includes(arg)) {
			throw new Error(`Unknown option: ${arg}`);
		}
		const value = argv[++i];
		if (!value || value.startsWith("--")) throw new Error(`${arg} requires a value`);
		if (arg === "--version") options.version = value.replace(/^v/, "");
		if (arg === "--tag") options.tag = value.startsWith("v") ? value : `v${value}`;
		if (arg === "--previous-tag") options.previousTag = value.startsWith("v") ? value : `v${value}`;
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

/** 去掉没有条目的空分节，并把 ### 降为 ##（包标题占一级）。 */
function formatSections(section) {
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
			out.push(line.replace(/^###\s/, "## "));
			continue;
		}
		if (/^####\s/.test(line)) {
			out.push(line.replace(/^####\s/, "### "));
			continue;
		}
		out.push(line);
	}
	return out
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

export function extractReleaseNotes(markdown, version) {
	const headingRe = new RegExp(`^## \\[${escapeRegExp(version)}\\](?:\\s+-\\s+\\d{4}-\\d{2}-\\d{2})?\\s*$`, "m");
	const heading = headingRe.exec(markdown);
	if (!heading) return "";

	const start = heading.index + heading[0].length;
	const rest = markdown.slice(start);
	const next = rest.search(/^## \[/m);
	const raw = (next === -1 ? rest : rest.slice(0, next)).trim();
	return formatSections(raw);
}

function buildReleaseNotes(options) {
	const packages = getPublicWorkspacePackages()
		.map((pkg) => ({ ...pkg, key: pkg.directory.split("/").pop() ?? pkg.name }))
		.sort((a, b) => {
			const ai = PACKAGE_ORDER.indexOf(a.key);
			const bi = PACKAGE_ORDER.indexOf(b.key);
			return (ai === -1 ? PACKAGE_ORDER.length : ai) - (bi === -1 ? PACKAGE_ORDER.length : bi) || a.name.localeCompare(b.name);
		});

	const sections = [];
	for (const pkg of packages) {
		const changelog = join(pkg.directory, "CHANGELOG.md");
		if (!existsSync(changelog)) continue;
		const notes = extractReleaseNotes(readFileSync(changelog, "utf8"), options.version);
		if (!notes) continue;
		sections.push(`# ${pkg.name}\n\n${notes}`);
	}
	if (sections.length === 0) throw new Error(`No changelog entries found for version ${options.version}`);

	const compare = options.previousTag
		? `https://github.com/${options.repo}/compare/${options.previousTag}...${options.tag}`
		: `https://github.com/${options.repo}/commits/${options.tag}`;
	sections.push(`**Full Changelog**: ${compare}`);
	return `${sections.join("\n\n")}\n`;
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
	const options = parseOptions(process.argv.slice(2));
	const content = buildReleaseNotes(options);
	if (options.out) {
		writeFileSync(options.out, content);
		console.log(`Wrote ${options.out}`);
	} else {
		process.stdout.write(content);
	}
}
