import type { Model, ModelThinkingLevel } from "@rook1echan/aer-llm";
import {
	Container,
	type Focusable,
	fuzzyFilter,
	getKeybindings,
	Input,
	type SelectItem,
	SelectList,
	Spacer,
	Text,
	type TUI,
} from "@rook1echan/aer-tui";
import { getSelectListTheme, theme } from "../theme/theme.ts";
import { appKeyText, getModelSearchText, keyDisplayText, matchesAppKey, SelectorBorder } from "./index.ts";

export interface ScopedModelEntry {
	model: Model;
	thinkingLevel?: ModelThinkingLevel;
}

export interface ModelSelectorOptions {
	/** Current model, highlighted with a check mark and sorted first. */
	currentModel?: Model;
	/** Models available to the session (usually `session.getAvailableModels()`). */
	models: readonly Model[];
	/** Scoped models enabled for cycling; adds the all/scoped switch. */
	scopedModels?: readonly ScopedModelEntry[];
	/** Configured default model; badged and sorted second. */
	defaultModel?: { provider: string; id: string };
	/** Initial search text. */
	initialSearch?: string;
	/** Called with the chosen model. */
	onSelect: (model: Model) => void;
	/** Called when the selector is cancelled. */
	onCancel: () => void;
	/** Optional Ctrl+S action: choose the model and persist it as default. */
	onSelectAsDefault?: (model: Model) => void;
	/** Optional catalog refresh; when provided it runs after mount. */
	refreshModels?: () => Promise<readonly Model[]>;
	/** Receives refresh failures. */
	onError?: (message: string) => void;
	/** Used to repaint after async refresh. */
	tui?: TUI;
	/** Refresh timeout in milliseconds. Defaults to 15000. */
	refreshTimeoutMs?: number;
}

type ModelScope = "all" | "scoped";

interface ModelItem {
	value: string;
	model: Model;
	label: string;
	description: string;
}

const SELECT_LIST_LAYOUT = { minPrimaryColumnWidth: 16, maxPrimaryColumnWidth: 40 };

function modelKey(model: Model): string {
	return `${model.provider}/${model.id}`;
}

/**
 * Model selector with fuzzy search, current/default ordering, and an optional
 * all/scoped scope switch.
 */
export class ModelSelectorComponent extends Container implements Focusable {
	private readonly searchInput = new Input();
	private readonly listContainer = new Container();
	private readonly scopeText: Text;
	private readonly scopeHintText: Text;
	private readonly options: ModelSelectorOptions;
	private readonly refreshAbortController = new AbortController();

	private allItems: ModelItem[] = [];
	private scopedItems: ModelItem[] = [];
	private activeItems: ModelItem[] = [];
	private filteredItems: ModelItem[] = [];
	private selectedValue: string | undefined;
	private selectedIndex = 0;
	private scope: ModelScope;
	private errorMessage: string | undefined;
	private refreshStatusMessage = "";
	private refreshStatusSuccess = false;
	private refreshTimeout: ReturnType<typeof setTimeout> | undefined;
	private closed = false;

	private _focused = false;
	get focused(): boolean {
		return this._focused;
	}
	set focused(value: boolean) {
		this._focused = value;
		this.searchInput.focused = value;
	}

	constructor(options: ModelSelectorOptions) {
		super();
		this.options = options;
		const scopedModels = options.scopedModels ?? [];
		this.scope = scopedModels.length > 0 ? "scoped" : "all";

		this.addChild(new SelectorBorder());
		this.addChild(new Spacer(1));

		this.scopeText = new Text(this.getScopeText(), 0, 0);
		this.scopeHintText = new Text(this.getScopeHintText(), 0, 0);
		if (scopedModels.length > 0) {
			this.addChild(this.scopeText);
			this.addChild(this.scopeHintText);
		} else {
			this.addChild(new Text(theme.fg("warning", "Only showing models from configured providers."), 0, 0));
		}
		this.addChild(new Spacer(1));

		if (options.initialSearch) this.searchInput.setValue(options.initialSearch);
		this.searchInput.onSubmit = () => {
			const selected = this.filteredItems[this.selectedIndex];
			if (selected) this.select(selected.model);
		};
		this.addChild(this.searchInput);
		this.addChild(new Spacer(1));
		this.addChild(this.listContainer);
		this.addChild(new Spacer(1));

		const kb = getKeybindings();
		const hintParts = [`${keyDisplayText("enter")} select`, `${keyDisplayText("escape")} cancel`];
		if (options.onSelectAsDefault) {
			hintParts.splice(1, 0, `${appKeyText(kb, "app.models.save")} set as default`);
		}
		if (scopedModels.length > 0) hintParts.unshift(`${keyDisplayText("tab")} scope`);
		this.addChild(new Text(theme.fg("dim", `  ${hintParts.join(" · ")}`), 0, 0));
		this.addChild(new SelectorBorder());

		this.loadFromOptions();
		this.applyFilter(this.searchInput.getValue());
		this.requestRender();
		void this.refreshModels();
	}

	private requestRender(): void {
		this.options.tui?.requestRender();
	}

	private loadFromOptions(): void {
		const runtime = this.options.models;
		const refreshedScoped = (this.options.scopedModels ?? []).map((scoped) => {
			const match = runtime.find(
				(model) => model.provider === scoped.model.provider && model.id === scoped.model.id,
			);
			return match ? { ...scoped, model: match } : scoped;
		});

		this.allItems = this.sortModels(
			runtime.map((model) => ({
				value: modelKey(model),
				model,
				label: model.id,
				description: this.describe(model),
			})),
		);
		this.scopedItems = refreshedScoped.map((scoped) => ({
			value: modelKey(scoped.model),
			model: scoped.model,
			label: scoped.model.id,
			description: this.describe(scoped.model),
		}));
		this.activeItems = this.scope === "scoped" ? this.scopedItems : this.allItems;
	}

	private describe(model: Model): string {
		const badges = [`[${model.provider}]`];
		if (this.isDefaultModel(model)) badges.push("default");
		return badges.join(" ");
	}

	private sortModels(items: ModelItem[]): ModelItem[] {
		const sorted = [...items];
		sorted.sort((a, b) => {
			const aCurrent = this.isCurrentModel(a.model);
			const bCurrent = this.isCurrentModel(b.model);
			if (aCurrent && !bCurrent) return -1;
			if (!aCurrent && bCurrent) return 1;
			const aDefault = this.isDefaultModel(a.model);
			const bDefault = this.isDefaultModel(b.model);
			if (aDefault && !bDefault) return -1;
			if (!aDefault && bDefault) return 1;
			return a.model.provider.localeCompare(b.model.provider) || a.model.id.localeCompare(b.model.id);
		});
		return sorted;
	}

	private isCurrentModel(model: Model): boolean {
		const current = this.options.currentModel;
		return current !== undefined && current.provider === model.provider && current.id === model.id;
	}

	private isDefaultModel(model: Model): boolean {
		const def = this.options.defaultModel;
		return def !== undefined && def.provider === model.provider && def.id === model.id;
	}

	private getScopeText(): string {
		const all = this.scope === "all" ? theme.fg("accent", "all") : theme.fg("muted", "all");
		const scoped = this.scope === "scoped" ? theme.fg("accent", "scoped") : theme.fg("muted", "scoped");
		return `${theme.fg("muted", "Scope: ")}${all}${theme.fg("muted", " | ")}${scoped}`;
	}

	private getScopeHintText(): string {
		return theme.fg("dim", keyDisplayText("tab")) + theme.fg("muted", " scope (all/scoped)");
	}

	private setScope(scope: ModelScope): void {
		if (this.scope === scope) return;
		this.scope = scope;
		this.activeItems = scope === "scoped" ? this.scopedItems : this.allItems;
		this.scopeText.setText(this.getScopeText());
		this.applyFilter(this.searchInput.getValue());
	}

	private applyFilter(query: string): void {
		let filtered = query
			? fuzzyFilter(this.activeItems, query, (item) => {
					const defaultText = this.isDefaultModel(item.model) ? " default" : "";
					return `${getModelSearchText({ id: item.model.id, provider: item.model.provider, name: item.model.name })}${defaultText}`;
				})
			: this.activeItems;

		const normalized = query.trim().toLowerCase();
		if (normalized.length > 0 && "default".startsWith(normalized)) {
			const defaults = this.activeItems.filter((item) => this.isDefaultModel(item.model));
			const defaultKeys = new Set(defaults.map((item) => item.value));
			filtered = [...defaults, ...filtered.filter((item) => !defaultKeys.has(item.value))];
		}

		this.filteredItems = filtered;
		if (query) this.selectedIndex = 0;
		else {
			this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, this.filteredItems.length - 1));
		}

		if (this.selectedValue) {
			const restored = this.filteredItems.findIndex((item) => item.value === this.selectedValue);
			if (!query && restored >= 0) this.selectedIndex = restored;
		}

		this.updateList();
	}

	private updateList(): void {
		this.listContainer.clear();
		const maxVisible = 10;
		const items: SelectItem[] = this.filteredItems.map((item) => ({
			value: item.value,
			label: `${this.isCurrentModel(item.model) ? "✓ " : "  "}${item.label}`,
			description: item.description,
		}));

		if (items.length === 0) {
			this.listContainer.addChild(new Text(theme.fg("muted", "  No matching models"), 0, 0));
		} else {
			const list = new SelectList(items, maxVisible, getSelectListTheme(), SELECT_LIST_LAYOUT);
			list.setSelectedIndex(this.selectedIndex);
			list.onSelect = (item) => {
				const selected = this.filteredItems.find((entry) => entry.value === item.value);
				if (selected) this.select(selected.model);
			};
			list.onCancel = () => this.cancel();
			list.onSelectionChange = (item) => {
				const index = this.filteredItems.findIndex((entry) => entry.value === item.value);
				if (index >= 0) this.selectedIndex = index;
				this.selectedValue = item.value;
			};
			this.listContainer.addChild(list);
			this.listContainer.addChild(new Spacer(1));
			const selected = this.filteredItems[this.selectedIndex];
			if (selected) {
				this.listContainer.addChild(new Text(theme.fg("muted", `  Model Name: ${selected.model.name}`), 0, 0));
			}
		}

		if (this.errorMessage) {
			for (const line of this.errorMessage.split("\n")) {
				this.listContainer.addChild(new Text(theme.fg("error", line), 0, 0));
			}
		} else if (this.refreshStatusMessage) {
			this.listContainer.addChild(new Spacer(1));
			this.listContainer.addChild(
				new Text(theme.fg(this.refreshStatusSuccess ? "success" : "muted", `  ${this.refreshStatusMessage}`), 0, 0),
			);
		}
	}

	private async refreshModels(): Promise<void> {
		const refresh = this.options.refreshModels;
		if (!refresh) return;

		const timeoutMs = this.options.refreshTimeoutMs ?? 15_000;
		let timedOut = false;
		this.refreshTimeout = setTimeout(() => {
			timedOut = true;
			this.refreshAbortController.abort();
		}, timeoutMs);

		try {
			const models = await refresh();
			if (this.closed) return;
			this.refreshStatusMessage = "Model catalogs refreshed.";
			this.refreshStatusSuccess = true;
			this.errorMessage = undefined;
			this.replaceModels(models);
			this.applyFilter(this.searchInput.getValue());
			this.requestRender();
		} catch (error) {
			if (this.closed) return;
			this.refreshStatusMessage = "";
			this.errorMessage = timedOut
				? "Model refresh timed out; showing cached models."
				: `Could not refresh model catalogs: ${error instanceof Error ? error.message : String(error)}`;
			this.updateList();
			this.requestRender();
		} finally {
			if (this.refreshTimeout) clearTimeout(this.refreshTimeout);
		}
	}

	private replaceModels(models: readonly Model[]): void {
		const previousScoped = this.options.scopedModels ?? [];
		this.allItems = this.sortModels(
			models.map((model) => ({
				value: modelKey(model),
				model,
				label: model.id,
				description: this.describe(model),
			})),
		);
		this.scopedItems = previousScoped.map((scoped) => {
			const refreshed =
				models.find((model) => model.provider === scoped.model.provider && model.id === scoped.model.id) ??
				scoped.model;
			return {
				value: modelKey(refreshed),
				model: refreshed,
				label: refreshed.id,
				description: this.describe(refreshed),
			};
		});
		this.activeItems = this.scope === "scoped" ? this.scopedItems : this.allItems;
	}

	dispose(): void {
		if (this.closed) return;
		this.closed = true;
		if (this.refreshTimeout) clearTimeout(this.refreshTimeout);
		this.refreshAbortController.abort();
	}

	private cancel(): void {
		this.dispose();
		this.options.onCancel();
	}

	private select(model: Model): void {
		this.dispose();
		this.options.onSelect(model);
	}

	handleInput(keyData: string): void {
		const kb = getKeybindings();
		if (kb.matches(keyData, "tui.input.tab")) {
			if (this.scopedItems.length > 0) {
				this.setScope(this.scope === "all" ? "scoped" : "all");
				this.scopeHintText.setText(this.getScopeHintText());
			}
			return;
		}
		if (kb.matches(keyData, "tui.select.up")) {
			if (this.filteredItems.length > 0) {
				this.selectedIndex = this.selectedIndex === 0 ? this.filteredItems.length - 1 : this.selectedIndex - 1;
				this.selectedValue = this.filteredItems[this.selectedIndex]?.value;
				this.updateList();
			}
			return;
		}
		if (kb.matches(keyData, "tui.select.down")) {
			if (this.filteredItems.length > 0) {
				this.selectedIndex = this.selectedIndex === this.filteredItems.length - 1 ? 0 : this.selectedIndex + 1;
				this.selectedValue = this.filteredItems[this.selectedIndex]?.value;
				this.updateList();
			}
			return;
		}
		if (kb.matches(keyData, "tui.select.confirm")) {
			const selected = this.filteredItems[this.selectedIndex];
			if (selected) this.select(selected.model);
			return;
		}
		if (kb.matches(keyData, "tui.select.cancel")) {
			this.cancel();
			return;
		}
		if (matchesAppKey(kb, keyData, "app.models.save") && this.options.onSelectAsDefault) {
			const selected = this.filteredItems[this.selectedIndex];
			if (selected) {
				this.dispose();
				this.options.onSelectAsDefault(selected.model);
			}
			return;
		}
		this.searchInput.handleInput(keyData);
		this.applyFilter(this.searchInput.getValue());
	}

	getSearchInput(): Input {
		return this.searchInput;
	}
}
