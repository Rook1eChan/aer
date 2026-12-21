import * as pkg from "@aer/tui";
import { describe, expect, it } from "vitest";

describe("@aer/tui", () => {
	it("loads the package entry", () => {
		expect(pkg).toBeDefined();
	});
});
