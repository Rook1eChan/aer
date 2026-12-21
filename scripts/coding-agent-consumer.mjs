#!/usr/bin/env node

/**
 * 打包公开 workspace 包，在隔离目录中按用户视角安装，并做一次 smoke 测试。
 * 用于发布前验证真实安装体验，不依赖仓库内的源码路径。
 */

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getPublicWorkspacePackages } from "./release-packages.mjs";

const harnessName = "@rook1echan/aer-harness";
const developmentPackages = new Set(["@rook1echan/aer-eval"]);

function run(command, args, options = {}) {
	console.log(`$ ${[command, ...args].join(" ")}`);
	const result = spawnSync(command, args, {
		encoding: "utf8",
		shell: process.platform === "win32",
		timeout: 300_000,
		...options,
	});
	if (result.status !== 0) {
		throw new Error(
			`Command failed: ${command} ${args.join(" ")}\n${result.stdout ?? ""}${result.stderr ?? ""}${result.error?.message ?? ""}`,
		);
	}
	return result.stdout;
}

/** 把每个公开包打成 tarball，返回 包名 → 路径。 */
export function packReleasePackages(packages, tarballDirectory) {
	mkdirSync(tarballDirectory, { recursive: true });
	const tarballs = new Map();
	for (const pkg of packages) {
		const manifest = JSON.parse(readFileSync(join(pkg.directory, "package.json"), "utf8"));
		if (manifest.name !== pkg.name) throw new Error(`Unexpected package name in ${pkg.directory}`);
		const output = run("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", tarballDirectory], {
			cwd: pkg.directory,
		});
		const parsed = JSON.parse(output);
		const packed = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];
		tarballs.set(pkg.name, join(tarballDirectory, packed.filename));
	}
	return tarballs;
}

/** 在隔离目录安装打包产物；overrides 让内部依赖也指向本次 tarball。 */
export function installHarnessConsumer(directory, tarballs) {
	mkdirSync(directory, { recursive: true });
	const overrides = Object.fromEntries(
		[...tarballs].map(([name, path]) => [name, `file:./${relative(directory, path).replaceAll("\\", "/")}`]),
	);
	if (!overrides[harnessName]) throw new Error("Missing harness tarball");
	const manifest = {
		private: true,
		dependencies: { [harnessName]: overrides[harnessName] },
		overrides,
	};
	writeFileSync(join(directory, "package.json"), `${JSON.stringify(manifest, null, "\t")}\n`);
	run("npm", ["install", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund"], { cwd: directory });
}

function checkInstalledPackages(nodeModules, seen = new Set()) {
	if (!existsSync(nodeModules)) return;
	const directories = readdirSync(nodeModules)
		.filter((name) => !name.startsWith("."))
		.flatMap((name) =>
			name.startsWith("@")
				? readdirSync(join(nodeModules, name)).map((child) => join(nodeModules, name, child))
				: [join(nodeModules, name)],
		);
	for (const directory of directories) {
		if (!existsSync(join(directory, "package.json"))) continue;
		const path = realpathSync(directory);
		if (seen.has(path)) continue;
		seen.add(path);
		const manifest = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
		if (developmentPackages.has(manifest.name)) throw new Error(`${manifest.name} must not be installed: ${path}`);
		checkInstalledPackages(join(path, "node_modules"), seen);
	}
}

/** 用隔离的 HOME 运行 SDK 导入检查与 CLI 版本检查。 */
export function smokeTestHarnessConsumer(directory, runtime = process.execPath) {
	checkInstalledPackages(join(directory, "node_modules"));
	const packageDir = join(directory, "node_modules", harnessName);
	const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
	if (!existsSync(join(packageDir, "dist/modes/interactive/theme/dark.json"))) {
		throw new Error("Published package is missing built-in theme JSON files");
	}
	const home = mkdtempSync(join(directory, "smoke-home-"));
	const entry = join(directory, "smoke-sdk.mjs");
	const env = {
		PATH: process.env.PATH,
		HOME: home,
		USERPROFILE: home,
		APPDATA: home,
		LOCALAPPDATA: home,
		XDG_CONFIG_HOME: home,
		XDG_CACHE_HOME: home,
		AER_CODING_AGENT_DIR: join(home, ".aer", "agent"),
		AER_OFFLINE: "1",
	};
	for (const name of ["SystemRoot", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT"]) {
		if (process.env[name]) env[name] = process.env[name];
	}
	try {
		writeFileSync(
			entry,
			`import assert from "node:assert/strict";
import { createAgentSession, SessionManager, ModelRuntime } from "${harnessName}";
assert.equal(typeof createAgentSession, "function");
assert.equal(typeof SessionManager, "function");
assert.equal(typeof ModelRuntime, "function");
assert.ok(import.meta.resolve("${harnessName}/rpc-entry"));
for (const name of ["@rook1echan/aer-eval"]) {
  assert.throws(() => import.meta.resolve(name), /Cannot find|cannot find/, name + " must not be installed");
}
`,
		);
		run(runtime, [entry], { cwd: directory, env, timeout: 30_000 });
		const cli = join(packageDir, manifest.bin.aer);
		const output = run(runtime, [cli, "--version"], { cwd: directory, env, timeout: 30_000 });
		if (output.trim() !== manifest.version) throw new Error(`Unexpected version from ${cli}: ${output}`);
	} finally {
		rmSync(entry, { force: true });
		rmSync(home, { recursive: true, force: true });
	}
	console.log(`Harness SDK and CLI consumer smoke tests passed (${runtime}).`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	if (process.argv.length !== 2) throw new Error("Usage: node scripts/coding-agent-consumer.mjs");
	const root = mkdtempSync(join(tmpdir(), "aer-package-consumer-"));
	try {
		const tarballs = packReleasePackages(getPublicWorkspacePackages(), join(root, "tarballs"));
		const directory = join(root, "consumer");
		installHarnessConsumer(directory, tarballs);
		smokeTestHarnessConsumer(directory);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
