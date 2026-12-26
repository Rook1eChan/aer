import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const installScript = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../install.sh");
const dirs: string[] = [];
let server: Server | undefined;

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "aer-install-script-"));
	dirs.push(dir);
	return dir;
}

afterEach(async () => {
	if (server) {
		await new Promise<void>((resolveClose) => server?.close(() => resolveClose()));
		server = undefined;
	}
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function buildRelease(workDir: string, version: string): { archive: Buffer; sums: string } {
	const source = join(workDir, `source-${version}`);
	const binDir = join(source, `aer-${version}`, "bin");
	mkdirSync(binDir, { recursive: true });
	const launcher = join(binDir, "aer");
	writeFileSync(launcher, `#!/bin/sh\necho ${version}\n`);
	chmodSync(launcher, 0o755);
	const archivePath = join(workDir, `aer-${version}.tar.gz`);
	const result = spawnSync("tar", ["-czf", archivePath, "-C", source, `aer-${version}`], { encoding: "utf8" });
	if (result.status !== 0) throw new Error(result.stderr || "tar failed");
	const archive = readFileSync(archivePath);
	const checksum = createHash("sha256").update(archive).digest("hex");
	return { archive, sums: `${checksum}  aer-${version}.tar.gz\n` };
}

function createCurlWrapper(workDir: string, realCurl: string): string {
	const binDir = join(workDir, "bin");
	mkdirSync(binDir, { recursive: true });
	const wrapperPath = join(binDir, "curl");
	const script = `#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const marker = "https://github.com/Rook1eChan/aer/releases/download/";
const failOrigin = process.env.AER_TEST_FAIL_ORIGIN === "1";
const args = process.argv.slice(2);
const rewritten = args.map((arg) => {
	if (!arg.includes(marker)) return arg;
	if (failOrigin && !arg.includes("gh-proxy.com")) {
		console.error("simulated origin failure");
		process.exit(22);
	}
	const tail = arg.slice(arg.indexOf(marker) + marker.length);
	return \`\${process.env.AER_TEST_RELEASE_BASE}/\${tail}\`;
});
const result = spawnSync(process.env.AER_TEST_REAL_CURL, rewritten, { stdio: "inherit" });
process.exit(result.status ?? 1);
`;
	writeFileSync(wrapperPath, script);
	chmodSync(wrapperPath, 0o755);
	return binDir;
}

async function startServer(
	workDir: string,
	versions: string[],
): Promise<{ baseUrl: string; setLatest: (version: string) => void }> {
	const releases = new Map<string, { archive: Buffer; sums: string }>();
	for (const version of versions) releases.set(version, buildRelease(workDir, version));
	let latest = versions[0];
	server = createServer((request, response) => {
		const url = request.url ?? "";
		if (url === "/api/repos/Rook1eChan/aer/releases/latest") {
			response.writeHead(200, { "content-type": "application/json" });
			response.end(JSON.stringify({ tag_name: `v${latest}` }));
			return;
		}
		for (const [version, release] of releases) {
			if (url === `/v${version}/aer-${version}.tar.gz`) {
				response.writeHead(200, { "content-length": String(release.archive.length) });
				response.end(release.archive);
				return;
			}
			if (url === `/v${version}/SHA256SUMS`) {
				response.writeHead(200, { "content-length": String(Buffer.byteLength(release.sums)) });
				response.end(release.sums);
				return;
			}
		}
		response.writeHead(404);
		response.end("not found");
	});
	await new Promise<void>((resolveListen) => server?.listen(0, "127.0.0.1", resolveListen));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Failed to start test server");
	return {
		baseUrl: `http://127.0.0.1:${address.port}`,
		setLatest: (version: string) => {
			latest = version;
		},
	};
}

describe.skipIf(process.platform !== "linux")("install.sh", () => {
	it("installs, skips the same version, updates newer versions and avoids downgrades", async () => {
		const workDir = tempDir();
		const homeDir = join(workDir, "home");
		mkdirSync(homeDir, { recursive: true });
		const { baseUrl, setLatest } = await startServer(workDir, ["0.2.0", "0.3.0", "0.4.0"]);
		const installDir = join(workDir, "install");
		const cleanPath = (process.env.PATH ?? "")
			.split(":")
			.filter((directory) => directory && !directory.includes("node_modules/.bin"))
			.join(":");
		const realCurl = spawnSync("sh", ["-c", "command -v curl"], { encoding: "utf8" }).stdout.trim();
		const curlWrapperBin = createCurlWrapper(workDir, realCurl);
		const testPath = `${curlWrapperBin}:${cleanPath}`;

		const runInstall = (args: string[] = [], extraEnv: Record<string, string> = {}) =>
			new Promise<{ status: number | null; stdout: string; stderr: string }>((resolveRun, rejectRun) => {
				const child = spawn("sh", [installScript, ...args], {
					env: {
						PATH: testPath,
						HOME: homeDir,
						AER_GITHUB_API: `${baseUrl}/api`,
						AER_INSTALL_DIR: installDir,
						AER_NODE_DIR: join(workDir, "node"),
						AER_BIN_DIR: join(workDir, "bin"),
						AER_TEST_RELEASE_BASE: baseUrl,
						AER_TEST_REAL_CURL: realCurl,
						...extraEnv,
					},
				});
				let stdout = "";
				let stderr = "";
				const timeout = setTimeout(() => {
					child.kill("SIGKILL");
					rejectRun(new Error(`install.sh timed out\n${stdout}\n${stderr}`));
				}, 60_000);
				child.stdout.on("data", (chunk: Buffer) => {
					stdout += chunk.toString();
				});
				child.stderr.on("data", (chunk: Buffer) => {
					stderr += chunk.toString();
				});
				child.on("error", (error) => {
					clearTimeout(timeout);
					rejectRun(error);
				});
				child.on("close", (status) => {
					clearTimeout(timeout);
					resolveRun({ status, stdout, stderr });
				});
			});

		const fresh = await runInstall();
		expect(fresh.status, fresh.stderr).toBe(0);
		expect(fresh.stdout).toContain("aer 0.2.0 installed successfully");
		expect(fresh.stdout).toContain("█████╗");
		expect(fresh.stdout).toContain("Download source:");
		expect(readFileSync(join(installDir, "current-version"), "utf8").trim()).toBe("0.2.0");

		const same = await runInstall();
		expect(same.status, same.stderr).toBe(0);
		expect(same.stdout).toContain("already installed");
		expect(same.stdout).not.toContain("Download release archive");

		setLatest("0.3.0");
		const updated = await runInstall();
		expect(updated.status, updated.stderr).toBe(0);
		expect(updated.stdout).toContain("Updating aer 0.2.0 -> 0.3.0");
		expect(updated.stdout).toContain("aer 0.3.0 updated successfully");
		expect(readFileSync(join(installDir, "current-version"), "utf8").trim()).toBe("0.3.0");
		expect(existsSync(join(installDir, "releases", "0.2.0"))).toBe(true);
		expect(existsSync(join(installDir, "releases", "0.3.0"))).toBe(true);

		setLatest("0.4.0");
		const updatedAgain = await runInstall();
		expect(updatedAgain.status, updatedAgain.stderr).toBe(0);
		expect(readFileSync(join(installDir, "current-version"), "utf8").trim()).toBe("0.4.0");
		expect(existsSync(join(installDir, "releases", "0.2.0"))).toBe(false);
		expect(existsSync(join(installDir, "releases", "0.3.0"))).toBe(true);
		expect(existsSync(join(installDir, "releases", "0.4.0"))).toBe(true);

		setLatest("0.2.0");
		const older = await runInstall();
		expect(older.status, older.stderr).toBe(0);
		expect(older.stdout).toContain("Not downgrading");
		expect(readFileSync(join(installDir, "current-version"), "utf8").trim()).toBe("0.4.0");

		const downgraded = await runInstall(["0.2.0"]);
		expect(downgraded.status, downgraded.stderr).toBe(0);
		expect(readFileSync(join(installDir, "current-version"), "utf8").trim()).toBe("0.2.0");
		expect(existsSync(join(installDir, "releases", "0.4.0"))).toBe(true);
	});

	it("falls back to the mirror when the GitHub origin fails", async () => {
		const workDir = tempDir();
		const homeDir = join(workDir, "home");
		mkdirSync(homeDir, { recursive: true });
		const { baseUrl } = await startServer(workDir, ["0.2.0"]);
		const installDir = join(workDir, "install");
		const cleanPath = (process.env.PATH ?? "")
			.split(":")
			.filter((directory) => directory && !directory.includes("node_modules/.bin"))
			.join(":");
		const realCurl = spawnSync("sh", ["-c", "command -v curl"], { encoding: "utf8" }).stdout.trim();
		const curlWrapperBin = createCurlWrapper(workDir, realCurl);
		const child = spawn("sh", [installScript], {
			env: {
				PATH: `${curlWrapperBin}:${cleanPath}`,
				HOME: homeDir,
				AER_GITHUB_API: `${baseUrl}/api`,
				AER_INSTALL_DIR: installDir,
				AER_NODE_DIR: join(workDir, "node"),
				AER_BIN_DIR: join(workDir, "bin"),
				AER_TEST_RELEASE_BASE: baseUrl,
				AER_TEST_REAL_CURL: realCurl,
				AER_TEST_FAIL_ORIGIN: "1",
			},
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString();
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString();
		});
		const status = await new Promise<number | null>((resolveClose) => child.on("close", resolveClose));
		expect(status, stderr).toBe(0);
		expect(stdout).toContain("gh-proxy.com");
		expect(stdout).toContain("aer 0.2.0 installed successfully");
		expect(readFileSync(join(installDir, "current-version"), "utf8").trim()).toBe("0.2.0");
	});
});
