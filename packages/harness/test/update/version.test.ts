import { afterEach, describe, expect, it, vi } from "vitest";
import {
	checkForNewAerVersion,
	compareAerVersions,
	getLatestAerRelease,
	isNewerAerVersion,
	normalizeAerVersion,
} from "../../src/update/version.ts";

const originalOffline = process.env.AER_OFFLINE;
const originalSkip = process.env.AER_SKIP_VERSION_CHECK;
const originalToken = process.env.GITHUB_TOKEN;

afterEach(() => {
	vi.unstubAllGlobals();
	if (originalOffline === undefined) delete process.env.AER_OFFLINE;
	else process.env.AER_OFFLINE = originalOffline;
	if (originalSkip === undefined) delete process.env.AER_SKIP_VERSION_CHECK;
	else process.env.AER_SKIP_VERSION_CHECK = originalSkip;
	if (originalToken === undefined) delete process.env.GITHUB_TOKEN;
	else process.env.GITHUB_TOKEN = originalToken;
});

describe("version helpers", () => {
	it("normalizes and compares semver versions", () => {
		expect(normalizeAerVersion("v0.2.0")).toBe("0.2.0");
		expect(compareAerVersions("0.2.0", "0.1.9")).toBeGreaterThan(0);
		expect(compareAerVersions("0.2.0", "v0.2.0")).toBe(0);
		expect(compareAerVersions("0.1.0", "0.2.0")).toBeLessThan(0);
		expect(compareAerVersions("not-a-version", "0.1.0")).toBeUndefined();
		expect(isNewerAerVersion("0.2.0", "0.1.0")).toBe(true);
		expect(isNewerAerVersion("0.1.0", "0.1.0")).toBe(false);
	});
});

describe("getLatestAerRelease", () => {
	it("reads the tag from the GitHub releases latest redirect", async () => {
		const fetchMock = vi.fn(
			async () =>
				new Response(null, {
					status: 302,
					headers: { location: "https://github.com/Rook1eChan/aer/releases/tag/v0.2.0" },
				}),
		);
		vi.stubGlobal("fetch", fetchMock);

		const release = await getLatestAerRelease("0.1.0");
		expect(release).toEqual({
			version: "0.2.0",
			releaseUrl: "https://github.com/Rook1eChan/aer/releases/tag/v0.2.0",
		});
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock).toHaveBeenCalledWith(
			"https://github.com/Rook1eChan/aer/releases/latest",
			expect.objectContaining({ redirect: "manual" }),
		);
	});

	it("falls back to the GitHub API when the redirect has no tag", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response("not found", { status: 404 }))
			.mockResolvedValueOnce(
				Response.json({
					tag_name: "v0.3.0",
					html_url: "https://github.com/Rook1eChan/aer/releases/tag/v0.3.0",
				}),
			);
		vi.stubGlobal("fetch", fetchMock);

		await expect(getLatestAerRelease("0.1.0")).resolves.toEqual({
			version: "0.3.0",
			releaseUrl: "https://github.com/Rook1eChan/aer/releases/tag/v0.3.0",
		});
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("falls back to the npm registry when GitHub is unavailable", async () => {
		const fetchMock = vi
			.fn()
			.mockRejectedValueOnce(new Error("network down"))
			.mockResolvedValueOnce(new Response("error", { status: 503 }))
			.mockResolvedValueOnce(Response.json({ version: "0.4.0" }));
		vi.stubGlobal("fetch", fetchMock);

		await expect(getLatestAerRelease("0.1.0")).resolves.toEqual({
			version: "0.4.0",
			releaseUrl: "https://github.com/Rook1eChan/aer/releases/tag/v0.4.0",
		});
	});

	it("throws when all version sources fail", async () => {
		const fetchMock = vi.fn(async () => new Response("unavailable", { status: 503 }));
		vi.stubGlobal("fetch", fetchMock);

		await expect(getLatestAerRelease("0.1.0")).rejects.toThrow("Could not determine latest aer version");
	});
});

describe("checkForNewAerVersion", () => {
	it("returns only newer releases and suppresses network errors", async () => {
		const fetchMock = vi.fn(
			async () =>
				new Response(null, {
					status: 302,
					headers: { location: "https://github.com/Rook1eChan/aer/releases/tag/v0.2.0" },
				}),
		);
		vi.stubGlobal("fetch", fetchMock);

		await expect(checkForNewAerVersion("0.1.0")).resolves.toEqual({
			version: "0.2.0",
			releaseUrl: "https://github.com/Rook1eChan/aer/releases/tag/v0.2.0",
		});
		await expect(checkForNewAerVersion("0.2.0")).resolves.toBeUndefined();

		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new Error("offline");
			}),
		);
		await expect(checkForNewAerVersion("0.1.0")).resolves.toBeUndefined();
	});

	it("skips checks when offline or disabled", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		process.env.AER_OFFLINE = "1";
		await expect(checkForNewAerVersion("0.1.0")).resolves.toBeUndefined();
		delete process.env.AER_OFFLINE;

		process.env.AER_SKIP_VERSION_CHECK = "1";
		await expect(checkForNewAerVersion("0.1.0")).resolves.toBeUndefined();
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
