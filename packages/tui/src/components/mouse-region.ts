import {
	type Component,
	dispatchMouseEvent,
	type TuiMouseDispatchResult,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "../tui.ts";

export type MouseRegionHandler = (event: TuiMouseEvent) => TuiMouseEventResult | undefined;

/** Adds mouse handling to an existing component without changing its rendering. */
export class MouseRegion implements Component {
	private readonly child: Component;
	private readonly onMouse: MouseRegionHandler;
	private readonly onHover?: (hovered: boolean) => boolean;

	constructor(child: Component, onMouse: MouseRegionHandler, onHover?: (hovered: boolean) => boolean) {
		this.child = child;
		this.onMouse = onMouse;
		this.onHover = onHover;
	}

	/** 供 TuiAltScreen 悬停追踪调用；返回是否需要重绘。 */
	setHovered(hovered: boolean): boolean {
		return this.onHover?.(hovered) ?? false;
	}

	render(width: number): string[] {
		return this.child.render(width);
	}

	handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | TuiMouseEventResult | undefined {
		const childResult = dispatchMouseEvent(this.child, event);
		return childResult ?? this.onMouse(event);
	}

	invalidate(): void {
		this.child.invalidate();
	}
}
