import type { Usage } from "@rook1echan/aer-llm";
import { describe, expect, it } from "vitest";
import { formatTurnTokenUsage } from "../../src/modes/interactive/components/turn-token-usage.ts";

function usage(input: number, output: number, cacheRead: number, cacheWrite = 0): Usage {
	return {
		input,
		output,
		cacheRead,
		cacheWrite,
		totalTokens: input + output + cacheRead + cacheWrite,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

describe("turn token usage", () => {
	it("summarizes the latest step and caches hit rate", () => {
		const text = formatTurnTokenUsage([usage(1000, 500, 2000, 100), usage(500, 300, 1200, 0)]);
		expect(text).toBe("Tokens: 2 steps · latest: 800 new · 1,200 cached (71%) · 2,000 total");
	});

	it("uses singular for one step and ignores empty usage", () => {
		expect(formatTurnTokenUsage([usage(10, 5, 0)])).toBe(
			"Tokens: 1 step · latest: 15 new · 0 cached (0%) · 15 total",
		);
		expect(formatTurnTokenUsage([usage(0, 0, 0)])).toBeUndefined();
	});
});
