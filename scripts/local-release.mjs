#!/usr/bin/env node

/**
 * 本地发布验证：构建并打包所有公开包，安装到仓库外的隔离目录，
 * 再用用户视角运行 SDK 与 CLI smoke 测试。
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import {
	installHarnessConsumer,
	packReleasePackages,
	smokeTestHarnessConsumer,
} from "./coding-agent-consumer.mjs";
import { getPublicWorkspacePackages } from "./release-packages.mjs";

function printUsage() {
	console.log(`Usage: node scripts/local-release.mjs [options]

Builds and packs the publishable packages, then installs the tarballs into an
isolated directory outside the repository for local release testing.

Options:
  --out <dir>     Output directory. Defaults to a new directory under ${tmpdir()}
  --force         Remove --out first if it already exists
  --skip-check    Do not run npm run check before building
  --skip-test     Do not run npm test before building
  --skip-install  Only create tarballs; do not create an isolated install
  --help          Show this help

Environment:
  AER_RELEASE_SKIP_TESTS=1  Same as --skip-test
`);
}

function parseArgs() {
	const options = {
		force: false,
		outDir: undefined,
		skipCheck: false,
		skipInstall: false,
		skipTest: process.env.AER_RELEASE_SKIP_TESTS === "1",
	};
	const args = process.argv.slice(2);

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--help") {
			printUsage();
			process.exit(0);
		}
		if (arg === "--force") {
			options.force = true;
			continue;
		}
		if (arg === "--skip-check") {
			options.skipCheck = true;
			continue;
		}
		if (arg === "--skip-test") {
			options.skipTest = true;
			continue;
		}
		if (arg === "--skip-install") {
			options.skipInstall = true;
			continue;
		}
		if (arg === "--out") {
			const value = args[++i];
			if (!value) {
				throw new Error("--out requires a directory");
			}
			options.outDir = value;
			continue;
		}
		throw new Error(`Unknown option: ${arg}`);
	}

	return options;
}

function run(command, args, options = {}) {
	console.log(`$ ${[command, ...args].join(" ")}`);
	const result = spawnSync(command, args, {
		cwd: options.cwd,
		encoding: "utf8",
		shell: process.platform === "win32",
		stdio: options.capture ? ["inherit", "pipe", "inherit"] : "inherit",
	});

	if (result.status !== 0) {
		throw new Error(`Command failed: ${[command, ...args].join(" ")}`);
	}

	return result.stdout ?? "";
}

function readPackageJson(directory) {
	return JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
}

function isInsidePath(child, parent) {
	const relativePath = relative(parent, child);
	return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
}

function prepareOutputDirectory(options, repoRoot) {
	if (!options.outDir) {
		return mkdtempSync(join(tmpdir(), "aer-local-release-"));
	}

	const outDir = resolve(options.outDir);

	if (isInsidePath(outDir, repoRoot)) {
		throw new Error(`Output directory must be outside the repository: ${outDir}`);
	}

	if (existsSync(outDir)) {
		if (!options.force) {
			throw new Error(`Output directory already exists. Use --force to replace it: ${outDir}`);
		}
		rmSync(outDir, { force: true, recursive: true });
	}

	mkdirSync(outDir, { recursive: true });
	return outDir;
}

const options = parseArgs();
const repoRoot = process.cwd();
const rootPackageJson = readPackageJson(repoRoot);

if (rootPackageJson.name !== "aer-monorepo") {
	throw new Error("Run this script from the repository root");
}

const outDir = prepareOutputDirectory(options, repoRoot);
const tarballDirectory = join(outDir, "tarballs");
const installDirectory = join(outDir, "node");
mkdirSync(tarballDirectory, { recursive: true });

if (!options.skipCheck) {
	run("npm", ["run", "check"], { cwd: repoRoot });
}

run("npm", ["run", "clean"], { cwd: repoRoot });
run("npm", ["run", "build"], { cwd: repoRoot });

if (options.skipTest) {
	console.log("Skipping tests (--skip-test or AER_RELEASE_SKIP_TESTS=1)\n");
} else {
	run("npm", ["run", "test"], { cwd: repoRoot });
}

const tarballs = packReleasePackages(getPublicWorkspacePackages(), tarballDirectory);

if (!options.skipInstall) {
	installHarnessConsumer(installDirectory, tarballs);
	smokeTestHarnessConsumer(installDirectory);
}

console.log("\nLocal release artifacts created:");
console.log(`  ${outDir}`);
console.log("\nTarballs:");
for (const tarball of tarballs.values()) {
	console.log(`  ${tarball}`);
}

if (!options.skipInstall) {
	console.log("\nIsolated install:");
	console.log(`  ${installDirectory}`);
}
