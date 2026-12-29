import { type Component, truncateToWidth, visibleWidth } from "@rook1echan/aer-tui";
import { theme } from "../theme/theme.ts";

/** A queued follow-up prompt rendered at the bottom of the message area with a right-aligned "queued" tag. */
export class QueuedFollowUpRow implements Component {
	private readonly text: string;

	constructor(text: string) {
		this.text = text.replace(/\s+/g, " ").trim();
	}

	invalidate(): void {
		// No cached state.
	}

	render(width: number): string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const label = theme.fg("muted", "queued");
		const labelWidth = visibleWidth(label);
		const maxTextWidth = Math.max(0, safeWidth - labelWidth - 2);
		const body = theme.fg("muted", truncateToWidth(this.text || "(empty)", maxTextWidth, "…"));
		const bodyWidth = visibleWidth(body);
		const gap = Math.max(1, safeWidth - bodyWidth - labelWidth);
		return [` ${body}${" ".repeat(gap)}${label}`];
	}
}
