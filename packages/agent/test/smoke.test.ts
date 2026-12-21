import * as pkg from "@aer/agent";
import { describe, expect, it } from "vitest";

describe("@aer/agent", () => {
	it("loads the package entry", () => {
		expect(pkg).toBeDefined();
	});
});
