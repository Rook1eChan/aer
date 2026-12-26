import { valid } from "semver";
import { APP_NAME, VERSION } from "../config.ts";
import { detectInstallation, type Installation } from "./detect.ts";
import { updateManagedInstall } from "./managed.ts";
import { buildPackageManagerUpdateCommand, updateWithPackageManager } from "./package-manager.ts";
import { printUpdateLogo, UpdateProgress } from "./progress.ts";
import { compareAerVersions, getLatestAerRelease, normalizeAerVersion } from "./version.ts";

export interface ParsedUpdateArgs {
	help?: boolean;
	check?: boolean;
	force?: boolean;
	version?: string;
	diagnostics: string[];
}

export interface UpdateCliOptions {
	env?: NodeJS.ProcessEnv;
	currentVersion?: string;
	stdout?: (message: string) => void;
	stderr?: (message: string) => void;
	/** 是否使用彩色输出与行内动态进度；默认根据 process.stdout 是否为 TTY 判断。 */
	interactive?: boolean;
	/** 原始输出写入；用于行内动态进度。 */
	write?: (chunk: string) => void;
	detect?: () => Installation;
	getLatestRelease?: typeof getLatestAerRelease;
	updateManaged?: typeof updateManagedInstall;
	updatePackageManager?: typeof updateWithPackageManager;
}

export function parseUpdateArgs(args: string[]): ParsedUpdateArgs {
	const parsed: ParsedUpdateArgs = { diagnostics: [] };
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--help" || arg === "-h") {
			parsed.help = true;
		} else if (arg === "--check") {
			parsed.check = true;
		} else if (arg === "--force" || arg === "-f") {
			parsed.force = true;
		} else if (arg === "--version") {
			const value = args[i + 1];
			if (value === undefined || value.startsWith("-")) {
				parsed.diagnostics.push("--version requires a value");
			} else {
				parsed.version = value;
				i++;
			}
		} else if (arg.startsWith("--version=")) {
			const value = arg.slice("--version=".length);
			if (!value) parsed.diagnostics.push("--version requires a value");
			else parsed.version = value;
		} else if (arg.startsWith("-")) {
			parsed.diagnostics.push(`Unknown option: ${arg}`);
		} else {
			parsed.diagnostics.push(`Unexpected argument: ${arg}`);
		}
	}
	return parsed;
}

export function formatUpdateHelp(): string {
	return `${APP_NAME} update - update ${APP_NAME} itself

Usage:
  ${APP_NAME} update [options]

Options:
  --check              Show the installed and latest versions without updating
  --force, -f          Reinstall the target version
  --version <version>  Update or reinstall a specific version
  -h, --help           Show this help

Environment:
  AER_OFFLINE           ${APP_NAME} update requires network access and fails while set
  AER_SKIP_VERSION_CHECK  Disable the interactive startup update notice
  GITHUB_TOKEN          Optional token for the GitHub API fallback
`;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export async function runUpdateCommand(argv: string[], options: UpdateCliOptions = {}): Promise<number> {
	const parsed = parseUpdateArgs(argv);
	const out = options.stdout ?? ((message: string) => console.log(message));
	const err = options.stderr ?? ((message: string) => console.error(message));

	if (parsed.diagnostics.length > 0) {
		for (const diagnostic of parsed.diagnostics) err(`Error: ${diagnostic}`);
		err(`Run \`${APP_NAME} update --help\` for usage.`);
		return 1;
	}
	if (parsed.help) {
		out(formatUpdateHelp());
		return 0;
	}

	const env = options.env ?? process.env;
	const interactive = options.interactive ?? Boolean(process.stdout.isTTY && process.env.TERM !== "dumb");
	const write = options.write ?? ((chunk: string) => process.stdout.write(chunk));
	const progress = new UpdateProgress({ out, write, interactive });
	printUpdateLogo(out, interactive);

	if (env.AER_OFFLINE !== undefined) {
		err(`Error: ${APP_NAME} update requires network access, but AER_OFFLINE is set.`);
		return 1;
	}

	const currentVersion = normalizeAerVersion(options.currentVersion ?? VERSION);
	let targetVersion: string;
	if (parsed.version !== undefined) {
		targetVersion = normalizeAerVersion(parsed.version);
		if (!valid(targetVersion)) {
			err(`Error: Invalid version: ${parsed.version}`);
			return 1;
		}
	} else {
		try {
			const release = await (options.getLatestRelease ?? getLatestAerRelease)(currentVersion, { retry: true });
			targetVersion = release.version;
		} catch (error) {
			err(`Error: ${errorMessage(error)}`);
			return 1;
		}
	}

	const comparison = compareAerVersions(targetVersion, currentVersion);
	if (parsed.check) {
		out(`Current version: ${currentVersion}`);
		out(`Latest version: ${targetVersion}`);
		if (comparison !== undefined && comparison > 0) {
			out(`Update available. Run \`${APP_NAME} update\` to install v${targetVersion}.`);
		} else if (comparison === 0) {
			out(`${APP_NAME} is already up to date (v${currentVersion}).`);
		} else {
			out(`Installed version is ahead of ${targetVersion}; nothing to update.`);
		}
		return 0;
	}

	if (!parsed.force) {
		if (comparison === 0) {
			out(
				parsed.version !== undefined
					? `${APP_NAME} is already at v${currentVersion}.`
					: `${APP_NAME} is already up to date (v${currentVersion})`,
			);
			return 0;
		}
		if (parsed.version === undefined && comparison !== undefined && comparison < 0) {
			out(`${APP_NAME} is already up to date (v${currentVersion})`);
			return 0;
		}
	}

	let installation: Installation;
	try {
		installation = (options.detect ?? (() => detectInstallation()))();
	} catch (error) {
		err(`Error: Failed to detect ${APP_NAME} installation: ${errorMessage(error)}`);
		return 1;
	}

	if (installation.type === "unknown") {
		err(`Error: Cannot update this ${APP_NAME} installation automatically.`);
		err(installation.reason);
		if (installation.entryPath) err(`Executable: ${installation.entryPath}`);
		err(`Update it with the package manager, build, or wrapper that provides it.`);
		return 1;
	}

	if (installation.type === "managed") {
		const reinstalling = targetVersion === currentVersion;
		progress.line(
			reinstalling
				? `Reinstalling ${APP_NAME} v${targetVersion}...`
				: `Updating ${APP_NAME} ${currentVersion} -> ${targetVersion}...`,
		);
		try {
			const result = await (options.updateManaged ?? updateManagedInstall)({
				root: installation.root,
				currentVersion,
				targetVersion,
				force: parsed.force,
				progress,
			});
			if (result.previousVersion === result.version) {
				progress.line(`Reinstalled ${APP_NAME} v${result.version}.`);
			} else {
				progress.line(`Updated ${APP_NAME} from ${result.previousVersion} to ${result.version}.`);
			}
			return 0;
		} catch (error) {
			progress.clearProgressLine();
			err(`Error: ${errorMessage(error)}`);
			return 1;
		}
	}

	const reinstalling = targetVersion === currentVersion;
	progress.line(
		reinstalling
			? `Reinstalling ${APP_NAME} v${targetVersion} with ${installation.manager}...`
			: `Updating ${APP_NAME} with ${installation.manager}...`,
	);
	progress.line(`  ✓ Detected ${installation.manager} global installation`);
	const command = buildPackageManagerUpdateCommand(installation.manager, targetVersion, {
		...(installation.prefix ? { prefix: installation.prefix } : {}),
	});
	progress.line(`  → Running ${command.display}`);
	try {
		await (options.updatePackageManager ?? updateWithPackageManager)({
			manager: installation.manager,
			packageDir: installation.packageDir,
			version: targetVersion,
			...(installation.prefix ? { prefix: installation.prefix } : {}),
		});
		if (reinstalling) {
			progress.line(`Reinstalled ${APP_NAME} v${targetVersion}.`);
		} else {
			progress.line(`Updated ${APP_NAME} from ${currentVersion} to ${targetVersion}.`);
		}
		return 0;
	} catch (error) {
		progress.clearProgressLine();
		err(`Error: ${errorMessage(error)}`);
		return 1;
	}
}
