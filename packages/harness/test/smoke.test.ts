import * as pkg from "@rook1echan/aer-harness";
import { describe, expect, it } from "vitest";

describe("@rook1echan/aer-harness", () => {
	it("loads the package entry", () => {
		expect(pkg).toBeDefined();
	});
});
