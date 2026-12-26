import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectInstallation } from "../../src/update/detect.ts";

const dirs: string[] = [];

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "aer-update-detect-"));
	dirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writePackageEntry(packageDir: string): string {
	const entry = join(packageDir, "dist", "bundle", "cli.js");
	mkdirSync(dirname(entry), { recursive: true });
	writeFileSync(join(packageDir, "package.json"), JSON.stringify({ name: "@rook1echan/aer-harness" }));
	writeFileSync(entry, "// cli entry\n");
	return entry;
}

const noCommands = () => undefined;

describe("detectInstallation", () => {
	it("detects an install.sh managed root from the release entry path", () => {
		const root = tempDir();
		const entry = writePackageEntry(join(root, "releases", "0.2.0", "node_modules", "@rook1echan", "aer-harness"));
		writeFileSync(join(root, "current-version"), "0.2.0\n");

		expect(detectInstallation({ entryPath: entry, env: {}, runCommand: noCommands })).toEqual({
			type: "managed",
			root,
			currentVersion: "0.2.0",
		});
	});

	it("uses AER_INSTALL_ROOT when the launcher exported it", () => {
		const root = tempDir();
		const entry = writePackageEntry(join(root, "releases", "0.2.0", "node_modules", "@rook1echan", "aer-harness"));
		writeFileSync(join(root, "current-version"), "0.2.0\n");

		expect(
			detectInstallation({ entryPath: entry, env: { AER_INSTALL_ROOT: root }, runCommand: noCommands }),
		).toMatchObject({ type: "managed", root, currentVersion: "0.2.0" });
	});

	it("detects npm global installs from lib/node_modules paths", () => {
		const prefix = tempDir();
		const packageDir = join(prefix, "lib", "node_modules", "@rook1echan", "aer-harness");
		const entry = writePackageEntry(packageDir);

		expect(detectInstallation({ entryPath: entry, env: {}, runCommand: noCommands })).toEqual({
			type: "package-manager",
			manager: "npm",
			packageDir,
			globalRoot: join(prefix, "lib", "node_modules"),
			prefix,
		});
	});

	it("detects pnpm, yarn and bun global installs by path shape", () => {
		const base = tempDir();
		const pnpmEntry = writePackageEntry(
			join(
				base,
				"pnpm",
				"global",
				"5",
				"node_modules",
				".pnpm",
				"@rook1echan+aer-harness",
				"node_modules",
				"@rook1echan",
				"aer-harness",
			),
		);
		expect(detectInstallation({ entryPath: pnpmEntry, env: {}, runCommand: noCommands })).toMatchObject({
			type: "package-manager",
			manager: "pnpm",
		});

		const yarnEntry = writePackageEntry(
			join(base, "config", "yarn", "global", "node_modules", "@rook1echan", "aer-harness"),
		);
		expect(detectInstallation({ entryPath: yarnEntry, env: {}, runCommand: noCommands })).toMatchObject({
			type: "package-manager",
			manager: "yarn",
		});

		const bunEntry = writePackageEntry(
			join(base, ".bun", "install", "global", "node_modules", "@rook1echan", "aer-harness"),
		);
		expect(detectInstallation({ entryPath: bunEntry, env: {}, runCommand: noCommands })).toMatchObject({
			type: "package-manager",
			manager: "bun",
		});
	});

	it("treats local project installs and source checkouts as unknown", () => {
		const base = tempDir();
		const localEntry = writePackageEntry(join(base, "project", "node_modules", "@rook1echan", "aer-harness"));

		expect(detectInstallation({ entryPath: localEntry, env: {}, runCommand: noCommands })).toMatchObject({
			type: "unknown",
		});
	});
});
