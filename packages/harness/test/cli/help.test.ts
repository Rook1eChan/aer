import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { formatHelp, formatModels, formatVersion } from "../../src/cli/help.ts";
import { model } from "../compaction/fixtures.ts";

const harnessVersion = (
	JSON.parse(readFileSync(resolve(import.meta.dirname, "../../package.json"), "utf8")) as { version: string }
).version;

describe("CLI metadata", () => {
	it("prints version and help", () => {
		expect(formatVersion()).toBe(harnessVersion);
		const help = formatHelp();
		expect(help).toContain("Usage:");
		expect(help).toContain("--list-models");
		expect(help).toContain("--tui-mode");
		expect(help).toContain("aer update");
	});

	it("filters and formats models", () => {
		const models = [model({ provider: "alpha", id: "one", name: "One" }), model({ provider: "beta", id: "two" })];
		expect(formatModels(models)).toContain("alpha/one");
		expect(formatModels(models, "beta")).toContain("beta/two");
		expect(formatModels(models, "missing")).toBe("No models found.");
	});
});
