import { createHash } from "node:crypto";
import {
	accessSync,
	constants,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import lockfile from "proper-lockfile";
import { VERSION } from "../config.ts";
import { spawnProcessSync } from "../utils/child-process.ts";
import { fetchWithRetry } from "../utils/management-http.ts";
import { getAerUserAgent } from "../utils/pi-user-agent.ts";
import { AER_REPOSITORY } from "./version.ts";

const RELEASE_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const DOWNLOAD_TIMEOUT_MS = 120_000;

export interface ManagedUpdateOptions {
	root: string;
	/** 当前运行的版本，清理旧版本时会保留。 */
	currentVersion: string;
	targetVersion: string;
	force?: boolean;
}

export interface ManagedUpdateResult {
	previousVersion: string;
	version: string;
	reused: boolean;
}

function readInstalledVersion(root: string, fallback: string): string {
	try {
		const version = readFileSync(join(root, "current-version"), "utf8").trim();
		return version || fallback;
	} catch {
		return fallback;
	}
}

function cleanupStaleStaging(root: string): void {
	const stagingRoot = join(root, "staging");
	let entries: string[];
	try {
		entries = readdirSync(stagingRoot);
	} catch {
		return;
	}
	for (const entry of entries) {
		if (!entry.startsWith("update-")) continue;
		try {
			rmSync(join(stagingRoot, entry), { recursive: true, force: true });
		} catch {
			// 仍被其他进程占用的临时目录留到下次清理。
		}
	}
}

async function acquireUpdateLock(root: string): Promise<() => Promise<void>> {
	try {
		return await lockfile.lock(join(root, "update"), { realpath: false, retries: 0 });
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ELOCKED") {
			throw new Error("Another aer update is already running.");
		}
		throw error;
	}
}

function smokeTestEnvironment(scratchRoot: string): { home: string; env: NodeJS.ProcessEnv } {
	mkdirSync(scratchRoot, { recursive: true });
	const home = mkdtempSync(join(scratchRoot, "smoke-"));
	const nodeBinDir = dirname(process.execPath);
	const env: NodeJS.ProcessEnv = {
		...process.env,
		PATH: [nodeBinDir, process.env.PATH].filter(Boolean).join(delimiter),
		HOME: home,
		XDG_CONFIG_HOME: join(home, ".config"),
		XDG_CACHE_HOME: join(home, ".cache"),
		AER_CODING_AGENT_DIR: join(home, ".aer", "agent"),
		AER_OFFLINE: "1",
	};
	return { home, env };
}

function verifyReleaseDirectory(releaseDir: string, expectedVersion: string, scratchRoot: string): void {
	const executable = join(releaseDir, "bin", "aer");
	if (!existsSync(executable)) {
		throw new Error(`Release archive is missing bin/aer`);
	}
	try {
		accessSync(executable, constants.X_OK);
	} catch {
		throw new Error(`Release executable is not executable: ${executable}`);
	}
	const { home, env } = smokeTestEnvironment(scratchRoot);
	try {
		const result = spawnProcessSync(executable, ["--version"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: 30_000,
			env,
		});
		if (result.error) throw result.error;
		if (result.status !== 0) {
			throw new Error(`Installed aer failed its smoke test: ${result.stderr || result.stdout}`);
		}
		const output = result.stdout.trim();
		if (output !== expectedVersion) {
			throw new Error(`Installed aer reported version '${output}'; expected '${expectedVersion}'`);
		}
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}

async function downloadAsset(url: string): Promise<Buffer> {
	const response = await fetchWithRetry(
		url,
		{ headers: { "User-Agent": getAerUserAgent(VERSION) } },
		{ maxRetries: 2, timeoutMs: DOWNLOAD_TIMEOUT_MS },
	);
	if (!response.ok) {
		try {
			await response.body?.cancel();
		} catch {
			// ignore
		}
		throw new Error(`Failed to download ${url}: HTTP ${response.status}`);
	}
	return Buffer.from(await response.arrayBuffer());
}

function readExpectedChecksum(sums: string, archiveName: string): string {
	for (const line of sums.split(/\r?\n/)) {
		const match = line.trim().match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
		if (!match) continue;
		const name = match[2].trim().replace(/^\.\//, "");
		if (name === archiveName) return match[1].toLowerCase();
	}
	throw new Error(`SHA256SUMS does not contain ${archiveName}`);
}

function verifyArchiveChecksum(archive: Buffer, sums: string, archiveName: string): void {
	const expected = readExpectedChecksum(sums, archiveName);
	const actual = createHash("sha256").update(archive).digest("hex");
	if (actual !== expected) {
		throw new Error(`SHA256 checksum mismatch for ${archiveName}`);
	}
}

function extractArchive(archivePath: string, destination: string): void {
	mkdirSync(destination, { recursive: true });
	const result = spawnProcessSync("tar", ["-xzf", archivePath, "-C", destination], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		timeout: 120_000,
	});
	if (result.error) throw new Error(`Failed to extract ${archivePath}: ${result.error.message}`);
	if (result.status !== 0) {
		throw new Error(`Failed to extract ${archivePath}: ${result.stderr || `exit code ${result.status}`}`);
	}
}

function updateCurrentLink(root: string, version: string): void {
	const tempLink = join(root, `.current.tmp.${process.pid}-${Date.now()}`);
	try {
		symlinkSync(join("releases", version), tempLink);
		renameSync(tempLink, join(root, "current"));
	} finally {
		rmSync(tempLink, { force: true });
	}
}

function writeCurrentVersion(root: string, version: string): void {
	const tempFile = join(root, `.current-version.tmp.${process.pid}-${Date.now()}`);
	try {
		writeFileSync(tempFile, `${version}\n`);
		renameSync(tempFile, join(root, "current-version"));
	} finally {
		rmSync(tempFile, { force: true });
	}
}

function pruneReleases(root: string, keep: ReadonlySet<string>): void {
	const releasesRoot = join(root, "releases");
	let entries: string[];
	try {
		entries = readdirSync(releasesRoot);
	} catch {
		return;
	}
	for (const entry of entries) {
		if (keep.has(entry) || !RELEASE_VERSION_RE.test(entry)) continue;
		try {
			rmSync(join(releasesRoot, entry), { recursive: true, force: true });
		} catch {
			// 正在使用的文件可能暂时无法删除，留到下次更新清理。
		}
	}
}

/**
 * 更新由 install.sh 管理的 aer：下载归档到 staging，校验 SHA256 与版本，
 * 切换 current/current-version，再清理旧版本副本。
 */
export async function updateManagedInstall(options: ManagedUpdateOptions): Promise<ManagedUpdateResult> {
	const { root, targetVersion } = options;
	if (!RELEASE_VERSION_RE.test(targetVersion)) {
		throw new Error(`Invalid aer version: ${targetVersion}`);
	}
	const previousVersion = readInstalledVersion(root, options.currentVersion);
	const releaseLock = await acquireUpdateLock(root);
	const releasesRoot = join(root, "releases");
	const stagingRoot = join(root, "staging");
	const targetDir = join(releasesRoot, targetVersion);
	let stageDir: string | undefined;
	let backupDir: string | undefined;
	let replacedTarget = false;
	try {
		cleanupStaleStaging(root);
		mkdirSync(releasesRoot, { recursive: true });
		mkdirSync(stagingRoot, { recursive: true });

		let reused = false;
		if (!options.force && existsSync(targetDir)) {
			try {
				verifyReleaseDirectory(targetDir, targetVersion, stagingRoot);
				reused = true;
			} catch {
				reused = false;
			}
		}

		if (!reused) {
			stageDir = mkdtempSync(join(stagingRoot, "update-"));
			const archiveName = `aer-${targetVersion}.tar.gz`;
			const releaseBase = `https://github.com/${AER_REPOSITORY}/releases/download/v${targetVersion}`;
			const [archive, sums] = await Promise.all([
				downloadAsset(`${releaseBase}/${archiveName}`),
				downloadAsset(`${releaseBase}/SHA256SUMS`),
			]);
			verifyArchiveChecksum(archive, sums.toString("utf8"), archiveName);

			const archivePath = join(stageDir, archiveName);
			writeFileSync(archivePath, archive);
			const extractDir = join(stageDir, "extract");
			extractArchive(archivePath, extractDir);
			const extractedDir = join(extractDir, `aer-${targetVersion}`);
			verifyReleaseDirectory(extractedDir, targetVersion, stageDir);

			if (existsSync(targetDir)) {
				backupDir = join(stageDir, "previous-release");
				renameSync(targetDir, backupDir);
				replacedTarget = true;
			}
			try {
				renameSync(extractedDir, targetDir);
			} catch (error) {
				if (backupDir && !existsSync(targetDir)) {
					try {
						renameSync(backupDir, targetDir);
					} catch {
						// 保留原始错误。
					}
				}
				replacedTarget = false;
				throw error;
			}
		}

		try {
			updateCurrentLink(root, targetVersion);
			writeCurrentVersion(root, targetVersion);
			pruneReleases(root, new Set([targetVersion, previousVersion, options.currentVersion]));
		} catch (error) {
			if (!reused) {
				try {
					rmSync(targetDir, { recursive: true, force: true });
					if (backupDir && existsSync(backupDir)) renameSync(backupDir, targetDir);
				} catch {
					// 回滚失败时保留原始错误。
				}
			}
			const previousDir = join(releasesRoot, previousVersion);
			if (previousVersion && existsSync(previousDir)) {
				try {
					updateCurrentLink(root, previousVersion);
					writeCurrentVersion(root, previousVersion);
				} catch {
					// 保留原始错误。
				}
			}
			throw error;
		}

		return { previousVersion, version: targetVersion, reused };
	} catch (error) {
		if (replacedTarget && backupDir && existsSync(backupDir) && !existsSync(targetDir)) {
			try {
				renameSync(backupDir, targetDir);
			} catch {
				// 保留原始错误。
			}
		}
		throw error;
	} finally {
		if (stageDir) rmSync(stageDir, { recursive: true, force: true });
		await releaseLock();
	}
}
