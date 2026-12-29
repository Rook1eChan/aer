import { type Component, type TUI, truncateToWidth, visibleWidth } from "@rook1echan/aer-tui";
import { theme } from "../theme/theme.ts";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_INTERVAL_MS = 80;
const IDLE_ICON = "•";
const PLACEHOLDER_TITLE = "Untitled";

export interface BannerComponentOptions {
	/** Returns the current session title (may be undefined when the session is unnamed). */
	getTitle: () => string | undefined;
	/** Initial running state (agent actively streaming or compacting). */
	running?: boolean;
}

/**
 * Top banner for fullscreen mode: mirrors the input box height and shows the session title with
 * a leading status spot (animated spinner while the agent runs, a small dot once it settles).
 */
export class BannerComponent implements Component {
	private readonly ui: TUI;
	private readonly getTitle: () => string | undefined;
	private running: boolean;
	private frameIndex = 0;
	private timer: NodeJS.Timeout | undefined;

	constructor(ui: TUI, options: BannerComponentOptions) {
		this.ui = ui;
		this.getTitle = options.getTitle;
		this.running = options.running ?? false;
		if (this.running) this.startAnimation();
	}

	setRunning(running: boolean): void {
		if (this.running === running) return;
		this.running = running;
		if (running) {
			this.frameIndex = 0;
			this.startAnimation();
		} else {
			this.stopAnimation();
		}
		this.ui.requestRender();
	}

	dispose(): void {
		this.stopAnimation();
	}

	invalidate(): void {
		// No cached state.
	}

	render(width: number): string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const innerWidth = Math.max(0, safeWidth - 2);
		const border = (text: string) => theme.fg("borderMuted", text);
		const icon = this.running
			? theme.fg("accent", SPINNER_FRAMES[this.frameIndex % SPINNER_FRAMES.length] ?? "⠋")
			: theme.fg("muted", IDLE_ICON);
		const title = this.getTitle()?.trim();
		const content = title ? ` ${icon} ${theme.fg("text", title)}` : ` ${icon} ${theme.fg("dim", PLACEHOLDER_TITLE)}`;
		const truncated = truncateToWidth(content, innerWidth, "");
		const padded = truncated + " ".repeat(Math.max(0, innerWidth - visibleWidth(truncated)));
		return [
			truncateToWidth(border(`╭${"─".repeat(innerWidth)}╮`), safeWidth, ""),
			truncateToWidth(`${border("│")}${padded}${border("│")}`, safeWidth, ""),
			truncateToWidth(border(`╰${"─".repeat(innerWidth)}╯`), safeWidth, ""),
		];
	}

	private startAnimation(): void {
		if (this.timer) return;
		this.timer = setInterval(() => {
			this.frameIndex = (this.frameIndex + 1) % SPINNER_FRAMES.length;
			this.ui.requestRender();
		}, SPINNER_INTERVAL_MS);
	}

	private stopAnimation(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
	}
}
