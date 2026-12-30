import { type Component, Text } from "@rook1echan/aer-tui";
import { theme } from "../theme/theme.ts";

/** A queued follow-up prompt rendered in a user-message-style box with a left "[follow up]" tag. */
export class QueuedFollowUpRow implements Component {
	private readonly content: string;
	private readonly paddingX: number;

	constructor(text: string, paddingX = 1) {
		this.paddingX = paddingX;
		const label = theme.fg("accent", "[follow up]");
		const body = theme.fg("userMessageText", text.replace(/\s+/g, " ").trim() || "(empty)");
		this.content = `${label} ${body}`;
	}

	invalidate(): void {
		// No cached state.
	}

	render(width: number): string[] {
		const text = new Text(this.content, this.paddingX, 1, (line) => theme.bg("userMessageBg", line));
		return text.render(Math.max(1, Math.floor(width)));
	}
}
