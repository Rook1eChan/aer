import { type Component, Container } from "@rook1echan/aer-tui";
import { ActivityGroupComponent } from "./components/activity-group.ts";

export interface ActivityGroupOffset {
	/** First content row (0-based) of the activity group within the transcript. */
	top: number;
	/** Rendered height of the activity group in rows. */
	height: number;
}

/**
 * Transcript container that records each activity group's rendered vertical offset so the
 * fullscreen view can pin an expanded group's header when it scrolls out of view.
 */
export class TranscriptDocumentContainer extends Container {
	private readonly activityGroups = new Map<ActivityGroupComponent, ActivityGroupOffset>();

	override render(width: number): string[] {
		const lines: string[] = [];
		const mouseChildren: Array<{ component: Component; height: number }> = [];
		this.activityGroups.clear();
		let top = 0;
		for (const child of this.children) {
			const childLines = child.render(width);
			mouseChildren.push({ component: child, height: childLines.length });
			if (child instanceof ActivityGroupComponent) {
				this.activityGroups.set(child, { top, height: childLines.length });
			}
			for (const line of childLines) lines.push(line);
			top += childLines.length;
		}
		this.mouseLayout = { width, children: mouseChildren };
		return lines;
	}

	getActivityGroups(): ReadonlyMap<ActivityGroupComponent, ActivityGroupOffset> {
		return this.activityGroups;
	}
}
