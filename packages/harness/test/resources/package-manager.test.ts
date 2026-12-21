import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DefaultPackageManager } from "../../src/resources/package-manager.ts";
import { SettingsManager } from "../../src/settings/manager.ts";

const dirs: string[] = [];

async function tempDir(prefix = "aer-package-"): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function createPackage(root: string, manifest: unknown): Promise<void> {
	await writeFile(join(root, "package.json"), JSON.stringify({ name: "test-package", aer: manifest }));
	await mkdir(join(root, "skills", "demo"), { recursive: true });
	await writeFile(join(root, "skills", "demo", "SKILL.md"), "# Demo\n");
	await writeFile(join(root, "prompt.md"), "# Prompt\n");
	await writeFile(join(root, "extension.ts"), "export default () => {};\n");
}

describe("package manager", () => {
	it("collects resources declared in the aer manifest", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const packageDir = await tempDir();
		await createPackage(packageDir, {
			extensions: ["extension.ts"],
			skills: ["skills"],
			prompts: ["prompt.md"],
		});
		const settingsManager = SettingsManager.create(projectDir, agentDir);
		const packageManager = new DefaultPackageManager({ cwd: projectDir, agentDir, settingsManager });

		expect(packageManager.addSourceToSettings(packageDir)).toBe(true);
		const resolved = await packageManager.resolvePackages({
			project: [],
			agent: settingsManager.getSettings().packages ?? [],
		});

		expect(resolved.extensions.map((entry) => entry.path)).toContain(join(packageDir, "extension.ts"));
		expect(resolved.skills.map((entry) => entry.path)).toContain(join(packageDir, "skills", "demo", "SKILL.md"));
		expect(resolved.prompts.map((entry) => entry.path)).toContain(join(packageDir, "prompt.md"));
		expect(resolved.extensions[0]?.metadata.origin).toBe("package");
	});

	it("falls back to convention directories without a manifest", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const packageDir = await tempDir();
		await writeFile(join(packageDir, "package.json"), JSON.stringify({ name: "plain-package" }));
		await mkdir(join(packageDir, "extensions"), { recursive: true });
		await mkdir(join(packageDir, "prompts"), { recursive: true });
		await writeFile(join(packageDir, "extensions", "main.ts"), "export default () => {};\n");
		await writeFile(join(packageDir, "prompts", "one.md"), "# One\n");
		const settingsManager = SettingsManager.create(projectDir, agentDir);
		const packageManager = new DefaultPackageManager({ cwd: projectDir, agentDir, settingsManager });

		const resolved = await packageManager.resolvePackages({ project: [], agent: [packageDir] });

		expect(resolved.extensions.map((entry) => entry.path)).toContain(join(packageDir, "extensions", "main.ts"));
		expect(resolved.prompts.map((entry) => entry.path)).toContain(join(packageDir, "prompts", "one.md"));
	});

	it("adds and removes package sources in settings", async () => {
		const projectDir = await tempDir();
		const agentDir = await tempDir();
		const packageDir = await tempDir();
		const settingsManager = SettingsManager.create(projectDir, agentDir);
		const packageManager = new DefaultPackageManager({ cwd: projectDir, agentDir, settingsManager });

		expect(packageManager.addSourceToSettings(packageDir)).toBe(true);
		expect(settingsManager.getSettings().packages).toHaveLength(1);
		expect(packageManager.getInstalledPath(packageDir, "user")).toBe(packageDir);
		expect(packageManager.removeSourceFromSettings(packageDir)).toBe(true);
		expect(settingsManager.getSettings().packages).toEqual([]);
	});
});
