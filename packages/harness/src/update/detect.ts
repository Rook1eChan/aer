import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { spawnProcessSync } from "../utils/child-process.ts";
import { AER_PACKAGE_NAME } from "./version.ts";

export type PackageManagerName = "npm" | "pnpm" | "yarn" | "bun";

export type Installation =
	| { type: "managed"; root: string; currentVersion?: string }
	| { type: "package-manager"; manager: PackageManagerName; packageDir: string; globalRoot?: string; prefix?: string }
	| { type: "unknown"; reason: string; entryPath?: string };

export interface DetectInstallationOptions {
	/** 当前入口脚本路径；默认 process.argv[1]。 */
	entryPath?: string;
	env?: NodeJS.ProcessEnv;
	/** 测试注入；默认同步执行命令并返回 stdout。 */
	runCommand?: (command: string, args: string[]) => string | undefined;
}

type PathReader = (path: string) => string | undefined;
type PathExists = (path: string) => boolean;
type PathRealpath = (path: string) => string | undefined;

function defaultRunCommand(command: string, args: string[]): string | undefined {
	try {
		const result = spawnProcessSync(command, args, {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 5000,
		});
		if (result.status !== 0) return undefined;
		const output = result.stdout.trim();
		return output || undefined;
	} catch {
		return undefined;
	}
}

function defaultReadFile(path: string): string | undefined {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
}

function defaultRealpath(path: string): string | undefined {
	try {
		return realpathSync(path);
	} catch {
		return undefined;
	}
}

function pathCandidates(paths: Array<string | undefined>): string[] {
	const candidates = new Set<string>();
	for (const path of paths) {
		if (!path) continue;
		const resolved = resolve(path);
		candidates.add(resolved);
		const real = defaultRealpath(resolved);
		if (real) candidates.add(real);
	}
	return [...candidates];
}

function isUnderPath(child: string, parent: string, platform: NodeJS.Platform): boolean {
	const normalize = (value: string) => (platform === "win32" ? value.toLowerCase() : value);
	const rel = relative(normalize(parent), normalize(child));
	return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep) && !/^[A-Za-z]:/.test(rel));
}

function findPackageDir(
	entries: readonly string[],
	readFile: PathReader,
	exists: PathExists,
	realpath: PathRealpath,
): string | undefined {
	for (const entry of entries) {
		let current = dirname(entry);
		for (;;) {
			const packageJsonPath = join(current, "package.json");
			if (exists(packageJsonPath)) {
				try {
					const manifest = JSON.parse(readFile(packageJsonPath) ?? "") as { name?: unknown };
					if (manifest.name === AER_PACKAGE_NAME) return current;
				} catch {
					// 继续向上查找。
				}
			}
			const real = realpath(current);
			if (real && real !== current) {
				const realPackageJson = join(real, "package.json");
				if (exists(realPackageJson)) {
					try {
						const manifest = JSON.parse(readFile(realPackageJson) ?? "") as { name?: unknown };
						if (manifest.name === AER_PACKAGE_NAME) return real;
					} catch {
						// 继续向上查找。
					}
				}
			}
			const parent = dirname(current);
			if (parent === current) break;
			current = parent;
		}
	}
	return undefined;
}

function readCurrentVersion(root: string, readFile: PathReader): string | undefined {
	const content = readFile(join(root, "current-version"));
	return content?.trim() || undefined;
}

/** 从入口路径向上查找由 install.sh 创建的安装根目录。 */
export function findManagedInstallRoot(
	entryPath: string | undefined = process.argv[1],
	env: NodeJS.ProcessEnv = process.env,
	options: { exists?: PathExists } = {},
): string | undefined {
	const exists = options.exists ?? existsSync;
	const entries = pathCandidates([entryPath]);
	if (entries.length === 0) return undefined;

	const candidates: string[] = [];
	if (env.AER_INSTALL_ROOT?.trim()) candidates.push(resolve(env.AER_INSTALL_ROOT.trim()));
	for (const entry of entries) {
		let current = dirname(entry);
		for (;;) {
			candidates.push(current);
			const parent = dirname(current);
			if (parent === current) break;
			current = parent;
		}
	}

	const seen = new Set<string>();
	for (const candidate of candidates) {
		if (seen.has(candidate)) continue;
		seen.add(candidate);
		if (!exists(join(candidate, "current-version")) || !exists(join(candidate, "releases"))) continue;
		const releasesRoot = join(candidate, "releases");
		if (!entries.some((entry) => isUnderPath(entry, releasesRoot, process.platform))) continue;
		return candidate;
	}
	return undefined;
}

function rootBeforeSuffix(candidate: string, suffix: string): string | undefined {
	const slashPath = candidate.replaceAll("\\", "/");
	const lowerPath = slashPath.toLowerCase();
	const lowerSuffix = suffix.toLowerCase();
	const end = lowerPath.indexOf(lowerSuffix);
	if (end < 0) return undefined;
	const root = slashPath.slice(0, end + suffix.length);
	return process.platform === "win32" ? root.replaceAll("/", "\\") : root;
}

function findGlobalManager(
	packageDir: string,
	env: NodeJS.ProcessEnv,
	runCommand: (command: string, args: string[]) => string | undefined,
	platform: NodeJS.Platform,
): { manager: PackageManagerName; globalRoot?: string; prefix?: string } | undefined {
	const candidates = pathCandidates([packageDir]);
	const normalized = (value: string) => (platform === "win32" ? value.toLowerCase() : value);
	const slashCandidates = candidates.map((candidate) => normalized(candidate).replaceAll("\\", "/"));
	const matchesRoot = (root: string | undefined): boolean => {
		if (!root) return false;
		const normalizedRoot = normalized(resolve(root));
		return candidates.some((candidate) => isUnderPath(normalized(candidate), normalizedRoot, platform));
	};

	// bun 全局安装。
	const bunRoots: string[] = [
		join(homedir(), ".bun", "install", "global", "node_modules"),
		...(env.BUN_INSTALL ? [join(env.BUN_INSTALL, "install", "global", "node_modules")] : []),
	];
	const bunBin = runCommand("bun", ["pm", "bin", "-g"]);
	if (bunBin) bunRoots.push(join(dirname(bunBin), "install", "global", "node_modules"));
	const bunGlobalRoot = candidates
		.map((candidate) => rootBeforeSuffix(candidate, "/install/global/node_modules"))
		.find((root): root is string => root !== undefined);
	if (bunGlobalRoot) return { manager: "bun", globalRoot: bunGlobalRoot };
	const bunCommandRoot = bunRoots.find(matchesRoot);
	if (bunCommandRoot) return { manager: "bun", globalRoot: bunCommandRoot };

	// yarn 全局安装。
	const yarnDir = runCommand("yarn", ["global", "dir"]);
	const yarnRoots = yarnDir ? [yarnDir, join(yarnDir, "node_modules")] : [];
	const yarnPathRoot = candidates
		.map((candidate) => rootBeforeSuffix(candidate, "/yarn/global/node_modules"))
		.find((root): root is string => root !== undefined);
	if (yarnPathRoot) return { manager: "yarn", globalRoot: yarnPathRoot };
	const yarnCommandRoot = yarnRoots.find(matchesRoot);
	if (yarnCommandRoot) return { manager: "yarn", globalRoot: yarnCommandRoot };

	// pnpm 全局安装。
	const pnpmRoot = runCommand("pnpm", ["root", "-g"]);
	if (pnpmRoot && matchesRoot(pnpmRoot)) return { manager: "pnpm", globalRoot: pnpmRoot };
	if (slashCandidates.some((value) => /\/pnpm\/global\//.test(value))) return { manager: "pnpm" };

	// npm 全局安装。
	const npmRoot = runCommand("npm", ["root", "-g"]);
	if (npmRoot && matchesRoot(npmRoot)) {
		const parent = dirname(resolve(npmRoot));
		const prefix = basename(parent).toLowerCase() === "lib" ? dirname(parent) : parent;
		return { manager: "npm", globalRoot: npmRoot, prefix };
	}
	for (const candidate of candidates) {
		let current = candidate;
		for (;;) {
			if (basename(current) === "node_modules") {
				const parent = dirname(current);
				const parentName = basename(parent).toLowerCase();
				if (parentName === "lib" || parentName === "npm") {
					return {
						manager: "npm",
						globalRoot: current,
						prefix: parentName === "lib" ? dirname(parent) : parent,
					};
				}
			}
			const parent = dirname(current);
			if (parent === current) break;
			current = parent;
		}
	}

	return undefined;
}

/** 判断当前 aer 是由 install.sh、全局包管理器还是其他方式提供。 */
export function detectInstallation(options: DetectInstallationOptions = {}): Installation {
	const env = options.env ?? process.env;
	const entryPath = options.entryPath ?? process.argv[1];
	const runCommand = options.runCommand ?? defaultRunCommand;
	const entries = pathCandidates([entryPath]);
	if (entries.length === 0) {
		return { type: "unknown", reason: "Could not determine the aer executable path." };
	}

	const managedRoot = findManagedInstallRoot(entryPath, env, { exists: existsSync });
	if (managedRoot) {
		return {
			type: "managed",
			root: managedRoot,
			currentVersion: readCurrentVersion(managedRoot, defaultReadFile),
		};
	}

	const packageDir = findPackageDir(entries, defaultReadFile, existsSync, defaultRealpath);
	if (!packageDir) {
		return {
			type: "unknown",
			reason: "Could not find the aer package directory.",
			entryPath,
		};
	}

	const manager = findGlobalManager(packageDir, env, runCommand, process.platform);
	if (manager) {
		return {
			type: "package-manager",
			manager: manager.manager,
			packageDir,
			...(manager.globalRoot ? { globalRoot: manager.globalRoot } : {}),
			...(manager.prefix ? { prefix: manager.prefix } : {}),
		};
	}

	return {
		type: "unknown",
		reason: "This aer installation is not managed by install.sh or a recognized global package manager.",
		entryPath,
	};
}
