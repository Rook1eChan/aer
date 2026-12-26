import { accessSync, constants, existsSync } from "node:fs";
import { dirname } from "node:path";
import { spawnProcess, waitForChildProcess } from "../utils/child-process.ts";
import type { PackageManagerName } from "./detect.ts";
import { AER_PACKAGE_NAME } from "./version.ts";

export interface PackageManagerCommand {
	command: string;
	args: string[];
	display: string;
}

export type CommandRunner = (command: string, args: string[]) => Promise<number | null>;

export function buildPackageManagerUpdateCommand(
	manager: PackageManagerName,
	version: string,
	options: { prefix?: string } = {},
): PackageManagerCommand {
	const spec = `${AER_PACKAGE_NAME}@${version}`;
	switch (manager) {
		case "npm": {
			const args = [
				...(options.prefix ? ["--prefix", options.prefix] : []),
				"install",
				"-g",
				"--ignore-scripts",
				spec,
			];
			return { command: "npm", args, display: formatCommand("npm", args) };
		}
		case "pnpm": {
			const args = ["install", "-g", "--ignore-scripts", spec];
			return { command: "pnpm", args, display: formatCommand("pnpm", args) };
		}
		case "yarn": {
			const args = ["global", "add", "--ignore-scripts", spec];
			return { command: "yarn", args, display: formatCommand("yarn", args) };
		}
		case "bun": {
			const args = ["install", "-g", "--ignore-scripts", spec];
			return { command: "bun", args, display: formatCommand("bun", args) };
		}
	}
}

function formatCommand(command: string, args: string[]): string {
	return [command, ...args].map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg)).join(" ");
}

function defaultRunCommand(command: string, args: string[]): Promise<number | null> {
	return new Promise((resolve, reject) => {
		const child = spawnProcess(command, args, { stdio: "inherit" });
		waitForChildProcess(child)
			.then((code) => resolve(code))
			.catch((error) => reject(error));
	});
}

function packageDirectoryIsWritable(packageDir: string): boolean {
	if (!existsSync(packageDir)) return true;
	try {
		accessSync(packageDir, constants.W_OK);
		accessSync(dirname(packageDir), constants.W_OK);
		return true;
	} catch {
		return false;
	}
}

export interface PackageManagerUpdateOptions {
	manager: PackageManagerName;
	packageDir: string;
	version: string;
	prefix?: string;
	runCommand?: CommandRunner;
}

export async function updateWithPackageManager(options: PackageManagerUpdateOptions): Promise<PackageManagerCommand> {
	const command = buildPackageManagerUpdateCommand(options.manager, options.version, {
		...(options.prefix ? { prefix: options.prefix } : {}),
	});
	if (!packageDirectoryIsWritable(options.packageDir)) {
		throw new Error(
			`This installation is managed by a global ${options.manager} install, but the install path is not writable. ` +
				`Update it yourself with: ${command.display}`,
		);
	}
	const run = options.runCommand ?? defaultRunCommand;
	let code: number | null;
	try {
		code = await run(command.command, command.args);
	} catch (error) {
		throw new Error(
			`Failed to run ${command.display}: ${error instanceof Error ? error.message : String(error)}. ` +
				`If this keeps failing, run it yourself: ${command.display}`,
		);
	}
	if (code !== 0) {
		throw new Error(
			`${command.display} exited with code ${code ?? "unknown"}. If this keeps failing, run it yourself.`,
		);
	}
	return command;
}
