import { describe, expect, it } from "vitest";
import { getAvailableThemes, getThemeByName } from "../../src/modes/interactive/theme/theme.ts";

describe("theme loading", () => {
	it("lists built-in JSON themes", () => {
		const themes = getAvailableThemes();
		expect(themes).toEqual(expect.arrayContaining(["dark", "dracula", "nord", "one-dark", "tokyonight"]));
		expect(themes).not.toContain("light");
	});

	it("loads every available theme", () => {
		for (const name of getAvailableThemes()) {
			const loaded = getThemeByName(name);
			expect(loaded, name).toBeDefined();
			expect(loaded?.fg("accent", "x"), name).toContain("x");
			expect(loaded?.bg("selectedBg", "x"), name).toContain("x");
		}
	});

	it("loads colors from JSON", () => {
		const dark = getThemeByName("dark");
		expect(dark).toBeDefined();
		expect(dark?.fg("accent", "x")).toContain("x");
	});

	it("returns undefined for a missing theme", () => {
		expect(getThemeByName("missing-theme")).toBeUndefined();
	});
});
