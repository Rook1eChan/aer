import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseUpdateArgs, runUpdateCommand } from "../../src/update/cli.ts";
import { buildPackageManagerUpdateCommand, updateWithPackageManager } from "../../src/update/package-manager.ts";

const dirs: string[] = [];

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "aer-update-cli-"));
	dirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("parseUpdateArgs", () => {
	it("parses update options", () => {
		expect(parseUpdateArgs(["--check", "--force", "--version", "v0.2.0"])).toEqual({
			check: true,
			force: true,
			version: "v0.2.0",
			diagnostics: [],
		});
		expect(parseUpdateArgs(["--version=0.2.0"]).version).toBe("0.2.0");
	});

	it("reports missing values and unknown arguments", () => {
		expect(parseUpdateArgs(["--version"]).diagnostics).toEqual(["--version requires a value"]);
		expect(parseUpdateArgs(["--bad"]).diagnostics).toEqual(["Unknown option: --bad"]);
		expect(parseUpdateArgs(["extra"]).diagnostics).toEqual(["Unexpected argument: extra"]);
	});
});

describe("runUpdateCommand", () => {
	it("prints help", async () => {
		const messages: string[] = [];
		const code = await runUpdateCommand(["--help"], { stdout: (message) => messages.push(message) });
		expect(code).toBe(0);
		expect(messages.join("\n")).toContain("aer update");
		expect(messages.join("\n")).toContain("--check");
	});

	it("reports current and latest versions with --check", async () => {
		const messages: string[] = [];
		const detect = vi.fn();
		const code = await runUpdateCommand(["--check"], {
			env: {},
			currentVersion: "0.1.0",
			stdout: (message) => messages.push(message),
			detect,
			getLatestRelease: async () => ({ version: "0.2.0" }),
		});
		expect(code).toBe(0);
		expect(messages.join("\n")).toContain("Current version: 0.1.0");
		expect(messages.join("\n")).toContain("Latest version: 0.2.0");
		expect(messages.join("\n")).toContain("Update available");
		expect(detect).not.toHaveBeenCalled();
	});

	it("exits without updating when already current", async () => {
		const messages: string[] = [];
		const detect = vi.fn();
		const code = await runUpdateCommand([], {
			env: {},
			currentVersion: "0.1.0",
			stdout: (message) => messages.push(message),
			detect,
			getLatestRelease: async () => ({ version: "0.1.0" }),
		});
		expect(code).toBe(0);
		expect(messages.join("\n")).toContain("already up to date");
		expect(detect).not.toHaveBeenCalled();
	});

	it("updates a managed installation", async () => {
		const messages: string[] = [];
		const updateManaged = vi.fn(async () => ({ previousVersion: "0.1.0", version: "0.2.0", reused: false }));
		const code = await runUpdateCommand([], {
			env: {},
			currentVersion: "0.1.0",
			stdout: (message) => messages.push(message),
			getLatestRelease: async () => ({ version: "0.2.0" }),
			detect: () => ({ type: "managed", root: "/tmp/aer", currentVersion: "0.1.0" }),
			updateManaged,
		});
		expect(code).toBe(0);
		expect(updateManaged).toHaveBeenCalledWith(
			expect.objectContaining({
				root: "/tmp/aer",
				currentVersion: "0.1.0",
				targetVersion: "0.2.0",
				force: undefined,
			}),
		);
		expect(messages.join("\n")).toContain("Updated aer from 0.1.0 to 0.2.0");
		expect(messages.join("\n")).toContain("█████╗");
	});

	it("prints download and stage progress for managed updates", async () => {
		const messages: string[] = [];
		const writes: string[] = [];
		const updateManaged = vi.fn(async ({ progress }) => {
			progress?.onDownloadStart?.("aer-0.2.0.tar.gz", 2097152);
			progress?.onDownloadProgress?.("aer-0.2.0.tar.gz", 1024, 2097152);
			progress?.onDownloadEnd?.("aer-0.2.0.tar.gz", 2097152, 2097152, 1048576);
			progress?.onStage?.({ type: "verified-checksum", version: "0.2.0" });
			progress?.onStage?.({ type: "extracted", version: "0.2.0" });
			progress?.onStage?.({ type: "verified-release", version: "0.2.0" });
			progress?.onStage?.({ type: "activated", version: "0.2.0" });
			progress?.onStage?.({ type: "cleaned", version: "0.2.0" });
			return { previousVersion: "0.1.0", version: "0.2.0", reused: false };
		});
		const code = await runUpdateCommand([], {
			env: {},
			currentVersion: "0.1.0",
			stdout: (message) => messages.push(message),
			write: (chunk) => writes.push(chunk),
			interactive: true,
			getLatestRelease: async () => ({ version: "0.2.0" }),
			detect: () => ({ type: "managed", root: "/tmp/aer", currentVersion: "0.1.0" }),
			updateManaged,
		});
		expect(code).toBe(0);
		expect(messages.join("\n")).toContain("█████╗");
		expect(messages.join("\n")).toContain("Verified SHA256 checksum");
		expect(messages.join("\n")).toContain("Activated v0.2.0");
		expect(messages.join("\n")).toContain("Cleaned old releases");
		expect(writes.join("")).toContain("2.0 MB / 2.0 MB");
		expect(writes.join("")).toContain("MB/s");
		expect(messages.join("\n")).toContain("Updated aer from 0.1.0 to 0.2.0");
	});

	it("delegates package-manager installations to the detected package manager", async () => {
		const messages: string[] = [];
		const updatePackageManager = vi.fn(async () => ({
			command: "npm",
			args: [],
			display: "npm install -g --ignore-scripts @rook1echan/aer-harness@0.2.0",
		}));
		const code = await runUpdateCommand([], {
			env: {},
			currentVersion: "0.1.0",
			stdout: (message) => messages.push(message),
			getLatestRelease: async () => ({ version: "0.2.0" }),
			detect: () => ({
				type: "package-manager",
				manager: "npm",
				packageDir: "/usr/local/lib/node_modules/@rook1echan/aer-harness",
				prefix: "/usr/local",
			}),
			updatePackageManager,
		});
		expect(code).toBe(0);
		expect(updatePackageManager).toHaveBeenCalledWith({
			manager: "npm",
			packageDir: "/usr/local/lib/node_modules/@rook1echan/aer-harness",
			version: "0.2.0",
			prefix: "/usr/local",
		});
		expect(messages.join("\n")).toContain("Updated aer from 0.1.0 to 0.2.0");
	});

	it("supports explicit versions and force reinstalls", async () => {
		const messages: string[] = [];
		const updateManaged = vi.fn(async () => ({ previousVersion: "0.1.0", version: "0.1.0", reused: false }));
		const code = await runUpdateCommand(["--force", "--version", "0.1.0"], {
			env: {},
			currentVersion: "0.1.0",
			stdout: (message) => messages.push(message),
			detect: () => ({ type: "managed", root: "/tmp/aer" }),
			updateManaged,
		});
		expect(code).toBe(0);
		expect(updateManaged).toHaveBeenCalledWith(
			expect.objectContaining({
				root: "/tmp/aer",
				currentVersion: "0.1.0",
				targetVersion: "0.1.0",
				force: true,
			}),
		);
		expect(messages.join("\n")).toContain("Reinstalling aer v0.1.0");
	});

	it("fails clearly for unknown installations and offline mode", async () => {
		const errors: string[] = [];
		const unknown = await runUpdateCommand([], {
			env: {},
			currentVersion: "0.1.0",
			stderr: (message) => errors.push(message),
			getLatestRelease: async () => ({ version: "0.2.0" }),
			detect: () => ({ type: "unknown", reason: "source checkout" }),
		});
		expect(unknown).toBe(1);
		expect(errors.join("\n")).toContain("Cannot update this aer installation automatically");

		const offlineErrors: string[] = [];
		const offline = await runUpdateCommand([], {
			env: { AER_OFFLINE: "1" },
			currentVersion: "0.1.0",
			stderr: (message) => offlineErrors.push(message),
		});
		expect(offline).toBe(1);
		expect(offlineErrors.join("\n")).toContain("AER_OFFLINE");
	});

	it("rejects invalid versions", async () => {
		const errors: string[] = [];
		const code = await runUpdateCommand(["--version", "nope"], {
			env: {},
			stderr: (message) => errors.push(message),
		});
		expect(code).toBe(1);
		expect(errors.join("\n")).toContain("Invalid version");
	});
});

describe("package manager update", () => {
	it("builds exact update commands for each package manager", () => {
		expect(buildPackageManagerUpdateCommand("npm", "0.2.0", { prefix: "/usr/local" })).toMatchObject({
			command: "npm",
			args: ["--prefix", "/usr/local", "install", "-g", "--ignore-scripts", "@rook1echan/aer-harness@0.2.0"],
		});
		expect(buildPackageManagerUpdateCommand("pnpm", "0.2.0").args).toEqual([
			"install",
			"-g",
			"--ignore-scripts",
			"@rook1echan/aer-harness@0.2.0",
		]);
		expect(buildPackageManagerUpdateCommand("yarn", "0.2.0").args).toEqual([
			"global",
			"add",
			"--ignore-scripts",
			"@rook1echan/aer-harness@0.2.0",
		]);
		expect(buildPackageManagerUpdateCommand("bun", "0.2.0").args).toEqual([
			"install",
			"-g",
			"--ignore-scripts",
			"@rook1echan/aer-harness@0.2.0",
		]);
	});

	it("runs the package manager command", async () => {
		const packageDir = tempDir();
		const runner = vi.fn(async () => 0);
		const command = await updateWithPackageManager({
			manager: "npm",
			packageDir,
			version: "0.2.0",
			prefix: "/usr/local",
			runCommand: runner,
		});
		expect(command.command).toBe("npm");
		expect(runner).toHaveBeenCalledWith("npm", [
			"--prefix",
			"/usr/local",
			"install",
			"-g",
			"--ignore-scripts",
			"@rook1echan/aer-harness@0.2.0",
		]);
	});

	it("reports a failed package manager command", async () => {
		const packageDir = tempDir();
		await expect(
			updateWithPackageManager({
				manager: "pnpm",
				packageDir,
				version: "0.2.0",
				runCommand: async () => 2,
			}),
		).rejects.toThrow("exited with code 2");
	});
});
