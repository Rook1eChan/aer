import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Usage } from "@rook1echan/aer-llm";
import { type Component, truncateToWidth, visibleWidth } from "@rook1echan/aer-tui";
import type { AgentSession } from "../../../agent-session/session.ts";
import type { ReadonlyFooterDataProvider } from "../footer-data-provider.ts";
import { theme } from "../theme/theme.ts";

interface UsageTotals {
	tokens: number;
}

function createUsageTotals(): UsageTotals {
	return { tokens: 0 };
}

function addUsage(totals: UsageTotals, usage: Usage): void {
	totals.tokens += usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

/**
 * Sanitize text for display in a single-line status.
 */
function sanitizeStatusText(text: string): string {
	return text
		.replace(/[\r\n\t]/g, " ")
		.replace(/ +/g, " ")
		.trim();
}

/**
 * Format token counts for compact footer display.
 */
export function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}

export function formatCwdForFooter(cwd: string, home: string | undefined): string {
	if (!home) return cwd;

	const resolvedCwd = resolve(cwd);
	const resolvedHome = resolve(home);
	const relativeToHome = relative(resolvedHome, resolvedCwd);
	const isInsideHome =
		relativeToHome === "" ||
		(relativeToHome !== ".." && !relativeToHome.startsWith(`..${sep}`) && !isAbsolute(relativeToHome));

	if (!isInsideHome) return cwd;
	return relativeToHome === "" ? "~" : `~${sep}${relativeToHome}`;
}

/**
 * Footer component that shows pwd/model on the left and session token/context stats on the right.
 */
export class FooterComponent implements Component {
	private session: AgentSession;
	private footerData: ReadonlyFooterDataProvider;
	private usageCache?: { revision: number; totals: UsageTotals };

	constructor(session: AgentSession, footerData: ReadonlyFooterDataProvider) {
		this.session = session;
		this.footerData = footerData;
	}

	setSession(session: AgentSession): void {
		this.session = session;
		this.usageCache = undefined;
	}

	setAutoCompactEnabled(_enabled: boolean): void {}

	/**
	 * No-op: git branch caching is handled by the provider.
	 */
	invalidate(): void {
		// No-op.
	}

	/**
	 * Clean up resources.
	 */
	dispose(): void {
		// Git watcher cleanup is handled by the provider.
	}

	render(width: number): string[] {
		const state = this.session.state;
		const revision = this.session.sessionManager.getRevision();
		let usageCache = this.usageCache;
		if (!usageCache || usageCache.revision !== revision) {
			const totals = createUsageTotals();
			for (const entry of this.session.sessionManager.getEntries()) {
				if (entry.type === "message" && entry.message.role === "assistant") {
					addUsage(totals, entry.message.usage);
				} else if (entry.type === "message" && entry.message.role === "toolResult" && entry.message.usage) {
					addUsage(totals, entry.message.usage);
				} else if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
					addUsage(totals, entry.usage);
				}
			}
			usageCache = this.usageCache = { revision, totals };
		}

		const contextUsage = this.session.getContextUsage();
		const contextWindow = contextUsage?.contextWindow ?? state.model?.contextWindow ?? 0;
		const contextPercent = contextUsage?.percent !== null ? (contextUsage?.percent ?? 0).toFixed(1) : "?";

		let pwd = formatCwdForFooter(this.session.projectDir, process.env.HOME || process.env.USERPROFILE);
		const branch = this.footerData.getGitBranch();
		if (branch) pwd = `${pwd} (${branch})`;

		const modelName = state.model?.name || state.model?.id || "no-model";
		const thinkingLevel = state.thinkingLevel || "off";
		const modelInfo = state.model?.reasoning ? `${modelName} (${thinkingLevel})` : modelName;
		const leftPlain = `${pwd} | ${modelInfo}`;

		const totalTokens = formatTokens(usageCache.totals.tokens);
		const contextDisplay = `${contextPercent}%/${formatTokens(contextWindow)}`;
		const rightPlain = `${totalTokens} | ${contextDisplay}`;
		const rightStyled = theme.fg("muted", rightPlain);

		const leftWidth = visibleWidth(leftPlain);
		const rightWidth = visibleWidth(rightPlain);
		let line: string;
		if (leftWidth + 2 + rightWidth <= width) {
			line = `${theme.fg("muted", leftPlain)}${" ".repeat(width - leftWidth - rightWidth)}${rightStyled}`;
		} else {
			const availableLeft = Math.max(0, width - rightWidth - 2);
			const truncatedLeft = truncateToWidth(leftPlain, availableLeft, "…");
			const gap = Math.max(2, width - visibleWidth(truncatedLeft) - rightWidth);
			line = `${theme.fg("muted", truncatedLeft)}${" ".repeat(gap)}${rightStyled}`;
			line = truncateToWidth(line, width, "");
		}

		const lines = [line];
		const extensionStatuses = this.footerData.getExtensionStatuses();
		if (extensionStatuses.size > 0) {
			const sortedStatuses = Array.from(extensionStatuses.entries())
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([, text]) => sanitizeStatusText(text));
			lines.push(truncateToWidth(sortedStatuses.join(" "), width, theme.fg("dim", "...")));
		}

		return lines;
	}
}
