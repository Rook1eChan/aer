import type { Component, Keybinding, KeybindingsManager } from "@rook1echan/aer-tui";
import { theme } from "../theme/theme.ts";

export { ModelSelectorComponent, type ModelSelectorOptions, type ScopedModelEntry } from "./model-selector.ts";
export {
	type ModelsCallbacks,
	type ModelsConfig,
	ScopedModelsSelectorComponent,
} from "./scoped-models-selector.ts";
export { SessionSelectorComponent, type SessionSelectorOptions, type SessionsLoader } from "./session-selector.ts";
export {
	filterAndSortSessions,
	hasSessionName,
	type MatchResult,
	matchSession,
	type NameFilter,
	type ParsedSearchQuery,
	parseSearchQuery,
	type SortMode,
} from "./session-selector-search.ts";
export { type SettingsCallbacks, type SettingsConfig, SettingsSelectorComponent } from "./settings-selector.ts";
export {
	SelectSubmenu,
	type SelectSubmenuOptions,
	SteppedSubmenu,
	type SteppedSubmenuStep,
} from "./settings-submenu.ts";
export { ThinkingSelectorComponent, type ThinkingSelectorOptions } from "./thinking-selector.ts";
export { type FilterMode, TreeSelectorComponent, type TreeSelectorOptions } from "./tree-selector.ts";
export { type TrustSelection, TrustSelectorComponent, type TrustSelectorOptions } from "./trust-selector.ts";

/** A horizontal rule that fills the available width. */
export class SelectorBorder implements Component {
	private readonly color: (text: string) => string;

	constructor(color?: (text: string) => string) {
		this.color = color ?? ((text) => theme.fg("border", text));
	}

	invalidate(): void {}

	render(width: number): string[] {
		return [this.color("─".repeat(Math.max(1, width)))];
	}
}

/** Turn a keybinding id such as `ctrl+s` into display text (`Ctrl+S`). */
export function formatKeyText(key: string): string {
	return key
		.split("/")
		.map((part) =>
			part
				.split("+")
				.map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
				.join("+"),
		)
		.join("/");
}

/** Dim key text followed by a muted description. */
export function keyHint(key: string, description: string): string {
	return theme.fg("dim", formatKeyText(key)) + theme.fg("muted", ` ${description}`);
}

/** Raw key text followed by a muted description. */
export function rawKeyHint(key: string, description: string): string {
	return theme.fg("dim", key) + theme.fg("muted", ` ${description}`);
}

/** Display text for a single key, e.g. `Enter`. */
export function keyDisplayText(key: string): string {
	return formatKeyText(key);
}

/** Searchable text for a model row. */
export function getModelSearchText(model: { id: string; provider: string; name?: string }): string {
	return `${model.id} ${model.provider} ${model.name ?? ""}`;
}

/** Match an application keybinding through the configured registry. */
export function matchesAppKey(keybindings: KeybindingsManager, keyData: string, action: Keybinding): boolean {
	return keybindings.matches(keyData, action);
}

/** Display text for the first key bound to an application action. */
export function appKeyText(keybindings: KeybindingsManager, action: Keybinding): string {
	const [key] = keybindings.getKeys(action);
	return key === undefined ? "" : formatKeyText(key);
}
