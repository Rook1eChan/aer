#!/usr/bin/env node

/**
 * 构建 Linux 发布归档：打包公开 workspace 包，在仓库外的临时目录安装生产依赖，
 * 生成 aer-<version>.tar.gz 与 SHA256SUMS，供 GitHub Release 上传。
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	installHarnessConsumer,
	packReleasePackages,
	smokeTestHarnessConsumer,
} from "./coding-agent-consumer.mjs";
import { getPublicWorkspacePackages } from "./release-packages.mjs";

const launcherScript = [
	"#!/bin/sh",
	"set -eu",
	"",
	"self=$0",
	'while [ -L "$self" ]; do',
	'	link=$(readlink "$self")',
	"	case $link in",
	"		/*) self=$link ;;",
	'		*) self=$(dirname "$self")/$link ;;',
	"	esac",
	"done",
	"",
	'bin_dir=$(CDPATH= cd -- "$(dirname -- "$self")" && pwd)',
	'install_dir=$(CDPATH= cd -- "$bin_dir/.." && pwd)',
	'exec node "$install_dir/node_modules/@rook1echan/aer-harness/dist/bundle/cli.js" "$@"',
	"",
].join("\n");

function run(command, args) {
	const result = spawnSync(command, args, { encoding: "utf8" });
	if (result.status !== 0) {
		const output = [result.stdout, result.stderr, result.error?.message].filter(Boolean).join("\n");
		throw new Error(output ? `Command failed: ${command} ${args.join(" ")}\n${output}` : `Command failed: ${command} ${args.join(" ")}`);
	}
	return result.stdout ?? "";
}

function smokeTestLauncher(launcherPath, version) {
	const home = mkdtempSync(join(tmpdir(), "aer-release-smoke-"));
	try {
		const result = spawnSync(launcherPath, ["--version"], {
			encoding: "utf8",
			env: {
				PATH: process.env.PATH,
				HOME: home,
				XDG_CONFIG_HOME: join(home, ".config"),
				XDG_CACHE_HOME: join(home, ".cache"),
				AER_CODING_AGENT_DIR: join(home, ".aer", "agent"),
				AER_OFFLINE: "1",
			},
			timeout: 30_000,
		});
		if (result.error) {
			throw result.error;
		}
		if (result.status !== 0) {
			throw new Error(
				`Release launcher failed with status ${result.status}:\n${result.stdout ?? ""}${result.stderr ?? ""}`,
			);
		}
		if (result.stdout.trim() !== version) {
			throw new Error(`Release launcher reported version ${result.stdout.trim()}; expected ${version}`);
		}
	} finally {
		rmSync(home, { force: true, recursive: true });
	}
}

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const installScriptPath = join(repositoryRoot, "install.sh");
if (!existsSync(installScriptPath)) {
	throw new Error("install.sh does not exist at the repository root");
}

const outputDirectory = resolve(process.argv[2] ?? ".artifacts/release");
const packages = getPublicWorkspacePackages();
const harness = packages.find((pkg) => pkg.name === "@rook1echan/aer-harness");
if (!harness) {
	throw new Error("Missing @rook1echan/aer-harness package");
}
const version = harness.version;
for (const pkg of packages) {
	if (pkg.version !== version) {
		throw new Error(`Packages are not lockstep versioned: ${pkg.name}@${pkg.version}, expected ${version}`);
	}
}
if (!existsSync(join(harness.directory, "dist", "bundle", "cli.js"))) {
	throw new Error("packages/harness/dist/bundle/cli.js does not exist. Run npm run build before packing.");
}

const workDirectory = mkdtempSync(join(tmpdir(), "aer-release-"));
const releaseDirectoryName = `aer-${version}`;
const archiveName = `${releaseDirectoryName}.tar.gz`;
const archivePath = join(outputDirectory, archiveName);

try {
	const tarballs = packReleasePackages(packages, join(workDirectory, "tarballs"));
	const installDirectory = join(workDirectory, releaseDirectoryName);
	installHarnessConsumer(installDirectory, tarballs);

	rmSync(join(installDirectory, "package-lock.json"), { force: true });
	rmSync(join(installDirectory, "node_modules", ".package-lock.json"), { force: true });
	writeFileSync(
		join(installDirectory, "package.json"),
		`${JSON.stringify(
			{
				name: "aer",
				version,
				private: true,
				description: "Terminal coding agent for Linux",
				bin: {
					aer: "bin/aer",
				},
				engines: {
					node: ">=22.19.0",
				},
			},
			null,
			"\t",
		)}\n`,
	);

	const binDirectory = join(installDirectory, "bin");
	mkdirSync(binDirectory, { recursive: true });
	const launcherPath = join(binDirectory, "aer");
	writeFileSync(launcherPath, launcherScript);
	chmodSync(launcherPath, 0o755);

	smokeTestHarnessConsumer(installDirectory);
	smokeTestLauncher(launcherPath, version);

	mkdirSync(outputDirectory, { recursive: true });
	run("tar", ["-czf", archivePath, "-C", workDirectory, releaseDirectoryName]);
	const checksum = createHash("sha256").update(readFileSync(archivePath)).digest("hex");
	writeFileSync(join(outputDirectory, "SHA256SUMS"), `${checksum}  ${archiveName}\n`);
	const installScriptTarget = join(outputDirectory, "install.sh");
	copyFileSync(installScriptPath, installScriptTarget);
	chmodSync(installScriptTarget, 0o755);

	console.log(`\nRelease artifacts created in ${outputDirectory}:`);
	console.log(`  ${archiveName}`);
	console.log("  SHA256SUMS");
	console.log("  install.sh");
} finally {
	rmSync(workDirectory, { force: true, recursive: true });
}
