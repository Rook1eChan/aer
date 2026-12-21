import * as pkg from "@aer/llm";
import { describe, expect, it } from "vitest";

describe("@aer/llm", () => {
	it("loads the package entry", () => {
		expect(pkg).toBeDefined();
	});
});
