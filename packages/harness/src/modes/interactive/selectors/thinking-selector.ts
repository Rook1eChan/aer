import type { ModelThinkingLevel } from "@rook1echan/aer-llm";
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
} from "@rook1echan/aer-tui";
import { getSelectListTheme, theme } from "../theme/theme.ts";
import { appKeyText, keyDisplayText, matchesAppKey, SelectorBorder } from "./index.ts";

const THINKING_SELECT_LIST_LAYOUT = {
	minPrimaryColumnWidth: 12,
	maxPrimaryColumnWidth: 32,
};

const LEVEL_DESCRIPTIONS: Record<ModelThinkingLevel, string> = {
	off: "No reasoning",
	minimal: "Very brief reasoning (~1k tokens)",
	low: "Light reasoning (~2k tokens)",
	medium: "Moderate reasoning (~8k tokens)",
	high: "Deep reasoning (~16k tokens)",
	xhigh: "Extra-high reasoning (~32k tokens)",
	max: "Maximum reasoning",
};

export interface ThinkingSelectorOptions {
	currentLevel: ModelThinkingLevel;
	availableLevels: readonly ModelThinkingLevel[];
	onSelect: (level: ModelThinkingLevel) => void;
	onCancel: () => void;
	/** Optional Ctrl+S action: choose the level and persist it as default. */
	onSelectAsDefault?: (level: ModelThinkingLevel) => void;
	defaultLevel?: ModelThinkingLevel;
}

/** Thinking level selector with fuzzy search. */
export class ThinkingSelectorComponent extends Container implements Focusable {
	private readonly searchInput = new Input();
	private readonly listContainer = new Container();
	private readonly options: ThinkingSelectorOptions;
	private readonly allItems: SelectItem[];

	private selectList: SelectList;
	private selectedValue: string;

	private _focused = false;
	get focused(): boolean {
		return this._focused;
	}
	set focused(value: boolean) {
		this._focused = value;
		this.searchInput.focused = value;
	}

	constructor(options: ThinkingSelectorOptions) {
		super();
		this.options = options;
		this.selectedValue = options.currentLevel;

		this.allItems = options.availableLevels.map((level) => ({
			value: level,
			label: `${level === options.currentLevel ? "✓ " : "  "}${level}`,
			description:
				level === options.defaultLevel ? `${LEVEL_DESCRIPTIONS[level]} · default` : LEVEL_DESCRIPTIONS[level],
		}));

		this.addChild(new SelectorBorder());
		this.addChild(new Spacer(1));
		this.addChild(new Text(theme.bold("Thinking Level"), 0, 0));
		this.addChild(new Spacer(1));
		const cycleKey = appKeyText(getKeybindings(), "app.thinking.cycle");
		this.addChild(new Text(theme.fg("muted", `${cycleKey} cycles thinking levels in-session`), 0, 0));
		this.addChild(new Spacer(1));

		this.searchInput.onSubmit = () => {
			const selected = this.selectList.getSelectedItem();
			if (selected) this.options.onSelect(selected.value as ModelThinkingLevel);
		};
		this.addChild(this.searchInput);
		this.addChild(new Spacer(1));
		this.addChild(this.listContainer);
		this.addChild(new Spacer(1));

		const saveKey = appKeyText(getKeybindings(), "app.thinking.save");
		const hint = theme.fg(
			"dim",
			`  ${keyDisplayText("enter")} to select · ${saveKey} to set as default · ${keyDisplayText("escape")} to cancel`,
		);
		this.addChild(new Text(hint, 0, 0));
		this.addChild(new SelectorBorder());

		this.selectList = this.buildSelectList(this.allItems, options.currentLevel);
		this.listContainer.addChild(this.selectList);
	}

	private buildSelectList(items: SelectItem[], preselect?: string): SelectList {
		const list = new SelectList(items, Math.max(1, items.length), getSelectListTheme(), THINKING_SELECT_LIST_LAYOUT);
		const index = items.findIndex((item) => item.value === preselect);
		if (index !== -1) list.setSelectedIndex(index);
		list.onSelect = (item) => this.options.onSelect(item.value as ModelThinkingLevel);
		list.onCancel = () => this.options.onCancel();
		list.onSelectionChange = (item) => {
			this.selectedValue = item.value;
		};
		return list;
	}

	private applyFilter(query: string): void {
		const filtered = query
			? fuzzyFilter(this.allItems, query, (item) => `${item.value} ${item.description ?? ""}`)
			: this.allItems;
		this.selectList = this.buildSelectList(filtered, this.selectedValue);
		this.listContainer.clear();
		this.listContainer.addChild(this.selectList);
	}

	handleInput(keyData: string): void {
		const kb = getKeybindings();
		if (matchesAppKey(kb, keyData, "app.thinking.save") && this.options.onSelectAsDefault) {
			const item = this.selectList.getSelectedItem();
			if (item) this.options.onSelectAsDefault(item.value as ModelThinkingLevel);
			return;
		}

		const isNavigation =
			kb.matches(keyData, "tui.select.up") ||
			kb.matches(keyData, "tui.select.down") ||
			kb.matches(keyData, "tui.select.confirm") ||
			kb.matches(keyData, "tui.select.cancel");
		if (isNavigation) {
			this.selectList.handleInput(keyData);
			return;
		}

		this.searchInput.handleInput(keyData);
		this.applyFilter(this.searchInput.getValue());
	}

	getSelectList(): SelectList {
		return this.selectList;
	}
}
