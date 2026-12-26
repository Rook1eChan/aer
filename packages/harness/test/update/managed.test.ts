import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import lockfile from "proper-lockfile";
import { afterEach, describe, expect, it, vi } from "vitest";
import { updateManagedInstall } from "../../src/update/managed.ts";

const dirs: string[] = [];

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "aer-update-managed-"));
	dirs.push(dir);
	return dir;
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeRelease(root: string, version: string): void {
	const binDir = join(root, "releases", version, "bin");
	mkdirSync(binDir, { recursive: true });
	const launcher = join(binDir, "aer");
	writeFileSync(launcher, `#!/bin/sh\necho ${version}\n`);
	chmodSync(launcher, 0o755);
}

function setupInstall(root: string): void {
	mkdirSync(join(root, "releases"), { recursive: true });
	writeFileSync(join(root, "current-version"), "0.1.0\n");
	symlinkSync(join("releases", "0.1.0"), join(root, "current"));
	writeRelease(root, "0.1.0");
}

function makeArchive(version: string): { name: string; data: Buffer; checksum: string } {
	const work = tempDir();
	const releaseDir = join(work, `aer-${version}`);
	const binDir = join(releaseDir, "bin");
	mkdirSync(binDir, { recursive: true });
	const launcher = join(binDir, "aer");
	writeFileSync(launcher, `#!/bin/sh\necho ${version}\n`);
	chmodSync(launcher, 0o755);
	const archivePath = join(work, `aer-${version}.tar.gz`);
	const result = spawnSync("tar", ["-czf", archivePath, "-C", work, `aer-${version}`], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(result.stderr || "tar failed");
	const data = readFileSync(archivePath);
	return {
		name: `aer-${version}.tar.gz`,
		data,
		checksum: createHash("sha256").update(data).digest("hex"),
	};
}

function stubReleaseFetch(archive: { name: string; data: Buffer; checksum: string }): void {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url.endsWith(`/${archive.name}`)) {
				return new Response(new Uint8Array(archive.data), {
					headers: { "content-length": String(archive.data.length) },
				});
			}
			if (url.endsWith("/SHA256SUMS")) return new Response(`${archive.checksum}  ${archive.name}\n`);
			return new Response("not found", { status: 404 });
		}),
	);
}

describe("updateManagedInstall", () => {
	it("downloads, verifies, activates a new release and keeps the previous copy", async () => {
		const root = tempDir();
		setupInstall(root);
		const archive = makeArchive("0.2.0");
		stubReleaseFetch(archive);

		const result = await updateManagedInstall({ root, currentVersion: "0.1.0", targetVersion: "0.2.0" });

		expect(result).toEqual({ previousVersion: "0.1.0", version: "0.2.0", reused: false });
		expect(readFileSync(join(root, "current-version"), "utf8").trim()).toBe("0.2.0");
		expect(readlinkSync(join(root, "current"))).toBe(join("releases", "0.2.0"));
		expect(readFileSync(join(root, "releases", "0.2.0", "bin", "aer"), "utf8")).toContain("0.2.0");
		expect(readFileSync(join(root, "releases", "0.1.0", "bin", "aer"), "utf8")).toContain("0.1.0");
	});

	it("falls back to a mirror when the GitHub origin fails", async () => {
		const root = tempDir();
		setupInstall(root);
		const archive = makeArchive("0.2.0");
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string | URL | Request) => {
				const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
				if (!url.includes("gh-proxy.com")) throw new Error("fetch failed");
				if (url.endsWith(`/${archive.name}`)) return new Response(new Uint8Array(archive.data));
				if (url.endsWith("/SHA256SUMS")) return new Response(`${archive.checksum}  ${archive.name}\n`);
				return new Response("not found", { status: 404 });
			}),
		);

		const result = await updateManagedInstall({ root, currentVersion: "0.1.0", targetVersion: "0.2.0" });

		expect(result).toEqual({ previousVersion: "0.1.0", version: "0.2.0", reused: false });
		expect(readFileSync(join(root, "current-version"), "utf8").trim()).toBe("0.2.0");
	});

	it("includes source URLs and fetch causes when all downloads fail", async () => {
		const root = tempDir();
		setupInstall(root);
		const cause = Object.assign(new Error("socket closed"), { code: "UND_ERR_SOCKET" });
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new Error("fetch failed", { cause });
			}),
		);

		await expect(updateManagedInstall({ root, currentVersion: "0.1.0", targetVersion: "0.2.0" })).rejects.toThrow(
			/Failed to download aer v0\.2\.0 from all release sources.*https:\/\/github\.com\/.*UND_ERR_SOCKET/,
		);
	});

	it("reports download progress and update stages", async () => {
		const root = tempDir();
		setupInstall(root);
		const archive = makeArchive("0.2.0");
		stubReleaseFetch(archive);
		const events: string[] = [];
		let downloaded = 0;

		await updateManagedInstall({
			root,
			currentVersion: "0.1.0",
			targetVersion: "0.2.0",
			progress: {
				onDownloadStart: (asset, total) => events.push(`start:${asset}:${total}`),
				onDownloadProgress: (_asset, bytes, total) => {
					downloaded = bytes;
					events.push(`progress:${bytes}:${total}`);
				},
				onDownloadEnd: (asset, bytes) => events.push(`end:${asset}:${bytes}`),
				onStage: (stage) => events.push(`stage:${stage.type}`),
			},
		});

		expect(events[0]).toBe(`start:${archive.name}:${archive.data.length}`);
		expect(events.some((event) => event.startsWith("progress:"))).toBe(true);
		expect(downloaded).toBe(archive.data.length);
		expect(events).toContain(`end:${archive.name}:${archive.data.length}`);
		expect(events).toContain("stage:verified-checksum");
		expect(events).toContain("stage:extracted");
		expect(events).toContain("stage:verified-release");
		expect(events).toContain("stage:activated");
		expect(events).toContain("stage:cleaned");
	});

	it("prunes older releases after switching and keeps the running version", async () => {
		const root = tempDir();
		setupInstall(root);
		writeRelease(root, "0.2.0");
		writeFileSync(join(root, "current-version"), "0.2.0\n");
		rmSync(join(root, "current"));
		symlinkSync(join("releases", "0.2.0"), join(root, "current"));
		const archive = makeArchive("0.3.0");
		stubReleaseFetch(archive);

		await updateManagedInstall({ root, currentVersion: "0.2.0", targetVersion: "0.3.0" });

		expect(readFileSync(join(root, "current-version"), "utf8").trim()).toBe("0.3.0");
		expect(readFileSync(join(root, "releases", "0.3.0", "bin", "aer"), "utf8")).toContain("0.3.0");
		expect(readFileSync(join(root, "releases", "0.2.0", "bin", "aer"), "utf8")).toContain("0.2.0");
		expect(() => readFileSync(join(root, "releases", "0.1.0", "bin", "aer"))).toThrow();
	});

	it("reuses an already downloaded target release without network access", async () => {
		const root = tempDir();
		setupInstall(root);
		writeRelease(root, "0.2.0");
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		const result = await updateManagedInstall({ root, currentVersion: "0.1.0", targetVersion: "0.2.0" });

		expect(result).toEqual({ previousVersion: "0.1.0", version: "0.2.0", reused: true });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(readFileSync(join(root, "current-version"), "utf8").trim()).toBe("0.2.0");
	});

	it("keeps the current installation intact when checksum verification fails", async () => {
		const root = tempDir();
		setupInstall(root);
		const archive = makeArchive("0.2.0");
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string | URL | Request) => {
				const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
				if (url.endsWith(`/${archive.name}`)) return new Response(new Uint8Array(archive.data));
				return new Response(`${"0".repeat(64)}  ${archive.name}\n`);
			}),
		);

		await expect(updateManagedInstall({ root, currentVersion: "0.1.0", targetVersion: "0.2.0" })).rejects.toThrow(
			"SHA256 checksum mismatch",
		);

		expect(readFileSync(join(root, "current-version"), "utf8").trim()).toBe("0.1.0");
		expect(readlinkSync(join(root, "current"))).toBe(join("releases", "0.1.0"));
		expect(() => readFileSync(join(root, "releases", "0.2.0", "bin", "aer"))).toThrow();
	});

	it("refuses to run when another update holds the lock", async () => {
		const root = tempDir();
		setupInstall(root);
		const releaseLock = await lockfile.lock(join(root, "update"), { realpath: false, retries: 0 });
		try {
			await expect(updateManagedInstall({ root, currentVersion: "0.1.0", targetVersion: "0.2.0" })).rejects.toThrow(
				"Another aer update is already running",
			);
		} finally {
			await releaseLock();
		}
	});
});
