import * as pkg from "@aer/eval";
import { describe, expect, it } from "vitest";

describe("@aer/eval", () => {
	it("loads the package entry", () => {
		expect(pkg).toBeDefined();
	});
});
