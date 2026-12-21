import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createEventBus } from "../../src/extensions/event-bus.ts";
import { readPiManifest } from "../../src/resources/pi-manifest.ts";
import { parseGitUrl } from "../../src/utils/git.ts";

describe("event bus", () => {
	it("delivers to subscribers and supports unsubscribe", () => {
		const bus = createEventBus();
		const seen: unknown[] = [];
		const unsubscribe = bus.on("channel", (data) => {
			seen.push(data);
		});

		bus.emit("channel", 1);
		unsubscribe();
		bus.emit("channel", 2);

		expect(seen).toEqual([1]);
	});

	it("logs handler errors without breaking other subscribers", async () => {
		const bus = createEventBus();
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const seen: unknown[] = [];
		bus.on("channel", () => {
			throw new Error("boom");
		});
		bus.on("channel", (data) => {
			seen.push(data);
		});

		bus.emit("channel", "value");
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(seen).toEqual(["value"]);
		expect(error).toHaveBeenCalled();
		error.mockRestore();
	});
});

describe("pi manifest", () => {
	it("reads aer resource fields and ignores invalid ones", async () => {
		const dir = await mkdtemp(join(tmpdir(), "aer-manifest-"));
		const path = join(dir, "package.json");
		await writeFile(
			path,
			JSON.stringify({ aer: { extensions: ["extension.ts"], skills: "nope", prompts: ["p.md"] } }),
		);

		expect(readPiManifest(path)).toEqual({ extensions: ["extension.ts"], prompts: ["p.md"] });
		await rm(dir, { recursive: true, force: true });
	});

	it("returns null for missing or malformed manifests", async () => {
		const dir = await mkdtemp(join(tmpdir(), "aer-manifest-"));
		const path = join(dir, "package.json");
		await writeFile(path, "{}");
		expect(readPiManifest(path)).toBeNull();
		expect(readPiManifest(join(dir, "missing.json"))).toBeNull();
		await rm(dir, { recursive: true, force: true });
	});
});

describe("git source parsing", () => {
	it("parses explicit URLs with refs", () => {
		expect(parseGitUrl("https://github.com/user/repo@v1")).toMatchObject({
			host: "github.com",
			path: "user/repo",
			ref: "v1",
			pinned: true,
		});
		expect(parseGitUrl("git:github.com/user/repo")).toMatchObject({
			repo: "https://github.com/user/repo",
			host: "github.com",
			path: "user/repo",
		});
	});

	it("rejects local paths and unsafe paths", () => {
		expect(parseGitUrl("../core/local/path")).toBeNull();
		expect(parseGitUrl("https://github.com/user/../evil")).toBeNull();
	});
});
