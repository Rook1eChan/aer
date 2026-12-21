import * as pkg from "@aer/harness";
import { describe, expect, it } from "vitest";

describe("@aer/harness", () => {
	it("loads the package entry", () => {
		expect(pkg).toBeDefined();
	});
});
