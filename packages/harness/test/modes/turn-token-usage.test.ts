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
		expect(text).toBe("2 steps\t2,000 tokens (71%)");
	});

	it("uses singular for one step and ignores empty usage", () => {
		expect(formatTurnTokenUsage([usage(10, 5, 0)])).toBe("1 step\t15 tokens (0%)");
		expect(formatTurnTokenUsage([usage(0, 0, 0)])).toBeUndefined();
	});

	it("keeps one decimal for near-100% cache hits", () => {
		const text = formatTurnTokenUsage([usage(708, 673, 800640)]);
		expect(text).toBe("1 step\t802,021 tokens (99.9%)");
	});
});
