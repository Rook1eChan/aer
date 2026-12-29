import type { Usage } from "@rook1echan/aer-llm";
import { type Component, truncateToWidth } from "@rook1echan/aer-tui";
import { theme } from "../theme/theme.ts";

interface TurnTokenStep {
	newTokens: number;
	cached: number;
	cacheHit: string | undefined;
	total: number;
}

function toStep(usage: Usage): TurnTokenStep | undefined {
	const total = usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
	if (total <= 0) return undefined;
	const cached = Math.max(0, usage.cacheRead);
	const prompt = Math.max(0, usage.input) + cached + Math.max(0, usage.cacheWrite);
	const cacheHit = prompt > 0 ? `${Math.round((cached / prompt) * 100)}%` : undefined;
	return { newTokens: Math.max(0, total - cached), cached, cacheHit, total };
}

/** 生成单行 token 用量摘要（参考 opencode 的 TurnTokenUsage）。 */
export function formatTurnTokenUsage(usages: readonly Usage[]): string | undefined {
	const steps = usages.map(toStep).filter((step): step is TurnTokenStep => step !== undefined);
	if (steps.length === 0) return undefined;
	const latest = steps[steps.length - 1]!;
	const parts = [
		`${steps.length} ${steps.length === 1 ? "step" : "steps"}`,
		`latest: ${latest.newTokens.toLocaleString("en-US")} new`,
		`${latest.cached.toLocaleString("en-US")} cached${latest.cacheHit ? ` (${latest.cacheHit})` : ""}`,
		`${latest.total.toLocaleString("en-US")} total`,
	];
	return `Tokens: ${parts.join(" · ")}`;
}

/** 每轮对话结束后追加的 token 用量摘要行。 */
export class TurnTokenUsageComponent implements Component {
	private readonly text: string | undefined;

	constructor(usages: readonly Usage[]) {
		this.text = formatTurnTokenUsage(usages);
	}

	invalidate(): void {
		// No cached state.
	}

	render(width: number): string[] {
		if (!this.text) return [];
		return [truncateToWidth(`   ${theme.fg("muted", this.text)}`, width, "…")];
	}
}
