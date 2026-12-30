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
	let cacheHit: string | undefined;
	if (prompt > 0) {
		const raw = (cached / prompt) * 100;
		// 与 opencode 一致：99%~100% 保留一位小数，避免高命中时一律显示 100%。
		const percent = raw >= 99 && raw < 100 ? Math.floor(raw * 10) / 10 : Math.round(raw);
		cacheHit = `${percent}%`;
	}
	return { newTokens: Math.max(0, total - cached), cached, cacheHit, total };
}

/** 生成单行 token 用量摘要。 */
export function formatTurnTokenUsage(usages: readonly Usage[]): string | undefined {
	const steps = usages.map(toStep).filter((step): step is TurnTokenStep => step !== undefined);
	if (steps.length === 0) return undefined;
	const latest = steps[steps.length - 1]!;
	const stepLabel = `${steps.length} ${steps.length === 1 ? "step" : "steps"}`;
	const tokenLabel = `${latest.total.toLocaleString("en-US")} tokens`;
	const cacheLabel = latest.cacheHit ? ` (${latest.cacheHit})` : "";
	return `${stepLabel}\t${tokenLabel}${cacheLabel}`;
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
		return [truncateToWidth(` ${theme.fg("muted", this.text)}`, width, "…")];
	}
}
