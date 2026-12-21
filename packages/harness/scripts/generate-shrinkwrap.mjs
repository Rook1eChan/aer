#!/usr/bin/env node
/** 从根 package-lock 生成发布用 npm-shrinkwrap.json（生产依赖子集）。 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(packageDir, "../..");
const lock = JSON.parse(readFileSync(join(repoRoot, "package-lock.json"), "utf8"));
const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
const lockPackages = lock.packages;

function depsOf(entry) {
	return { ...(entry.dependencies ?? {}), ...(entry.optionalDependencies ?? {}) };
}

function findExternal(name, from) {
	const segments = from.split("/");
	while (true) {
		const prefix = segments.join("/");
		const candidate = prefix ? `${prefix}/node_modules/${name}` : `node_modules/${name}`;
		if (lockPackages[candidate] && !lockPackages[candidate].link) return candidate;
		if (segments.length === 0) break;
		segments.pop();
	}
	const suffix = `node_modules/${name}`;
	const matches = Object.entries(lockPackages)
		.filter(([path, entry]) => !entry.link && (path === suffix || path.endsWith(`/${suffix}`)))
		.map(([path]) => path);
	if (matches.length === 1) return matches[0];
	throw new Error(`Cannot resolve ${name} from ${from || "root"}`);
}

function registryUrl(name, version) {
	const base = name.startsWith("@") ? name.split("/")[1] : name;
	return `https://registry.npmjs.org/${name}/-/${base}-${version}.tgz`;
}

const internal = new Map();
for (const [path, entry] of Object.entries(lockPackages)) {
	if (path.startsWith("packages/") && !path.includes("/node_modules/") && entry.name?.startsWith("@rook1echan/aer-")) {
		internal.set(entry.name, entry);
	}
}

const packages = {
	"": {
		name: manifest.name,
		version: manifest.version,
		dependencies: manifest.dependencies,
	},
};
const added = new Set([""]);
const queue = Object.keys(depsOf(manifest)).map((name) => ({ name, from: "" }));

while (queue.length > 0) {
	const item = queue.shift();
	const workspace = internal.get(item.name);
	if (workspace) {
		const outputPath = `node_modules/${item.name}`;
		if (!added.has(outputPath)) {
			packages[outputPath] = {
				version: workspace.version,
				resolved: registryUrl(item.name, workspace.version),
				dependencies: depsOf(workspace),
			};
			added.add(outputPath);
			for (const name of Object.keys(depsOf(workspace))) queue.push({ name, from: outputPath });
		}
		continue;
	}
	const lockPath = findExternal(item.name, item.from);
	if (added.has(lockPath)) continue;
	const { dev: _dev, devOptional: _devOptional, link: _link, ...entry } = lockPackages[lockPath];
	packages[lockPath] = entry;
	added.add(lockPath);
	for (const name of Object.keys(depsOf(entry))) queue.push({ name, from: lockPath });
}

const sorted = Object.fromEntries(Object.entries(packages).sort(([a], [b]) => a.localeCompare(b)));
const shrinkwrap = { name: manifest.name, version: manifest.version, lockfileVersion: 3, requires: true, packages: sorted };
const output = `${JSON.stringify(shrinkwrap, null, "\t")}\n`;
const shrinkwrapPath = join(packageDir, "npm-shrinkwrap.json");

if (process.argv.includes("--check")) {
	let current;
	try {
		current = readFileSync(shrinkwrapPath, "utf8");
	} catch {
		current = undefined;
	}
	if (current !== output) {
		console.error("npm-shrinkwrap.json is out of date; run npm run shrinkwrap");
		process.exit(1);
	}
	console.log(`npm-shrinkwrap.json is up to date (${Object.keys(sorted).length} packages)`);
	process.exit(0);
}

writeFileSync(shrinkwrapPath, output);
console.log(`Wrote npm-shrinkwrap.json (${Object.keys(sorted).length} packages)`);
