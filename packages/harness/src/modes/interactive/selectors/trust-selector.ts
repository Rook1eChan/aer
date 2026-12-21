import { Container, getKeybindings, Spacer, Text } from "@rook1echan/aer-tui";
import {
	getProjectTrustOptions,
	type ProjectTrustOption,
	type ProjectTrustStoreEntry,
} from "../../../settings/trust.ts";
import { theme } from "../theme/theme.ts";
import { keyHint, rawKeyHint, SelectorBorder } from "./index.ts";

export type TrustSelection = Pick<ProjectTrustOption, "trusted" | "updates">;

export interface TrustSelectorOptions {
	cwd: string;
	savedDecision: ProjectTrustStoreEntry | null;
	projectTrusted: boolean;
	onSelect: (selection: TrustSelection) => void;
	onCancel: () => void;
}

function formatDecision(trustPath: string | undefined, decision: ProjectTrustStoreEntry | null): string {
	if (decision === null) return "none";
	const label = decision.decision ? "trusted" : "untrusted";
	if (trustPath !== undefined && decision.path !== trustPath) {
		return `${label} (inherited from ${decision.path})`;
	}
	return `${label} (${decision.path})`;
}

/** Project trust selector. */
export class TrustSelectorComponent extends Container {
	private selectedIndex: number;
	private readonly listContainer = new Container();
	private readonly trustOptions: ProjectTrustOption[];
	private readonly savedDecision: ProjectTrustStoreEntry | null;
	private readonly onSelectCallback: (selection: TrustSelection) => void;
	private readonly onCancelCallback: () => void;

	constructor(options: TrustSelectorOptions) {
		super();

		this.trustOptions = getProjectTrustOptions(options.cwd, { includeSessionOnly: true });
		this.savedDecision = options.savedDecision;
		this.selectedIndex = Math.max(
			0,
			this.trustOptions.findIndex((option) => this.isSavedOption(option, options.savedDecision)),
		);
		this.onSelectCallback = options.onSelect;
		this.onCancelCallback = options.onCancel;

		this.addChild(new SelectorBorder());
		this.addChild(new Spacer(1));
		this.addChild(new Text(theme.fg("accent", theme.bold("Project trust")), 1, 0));
		this.addChild(new Text(theme.fg("muted", options.cwd), 1, 0));
		this.addChild(new Spacer(1));
		this.addChild(
			new Text(
				theme.fg(
					"muted",
					`Saved decision: ${formatDecision(this.trustOptions[0]?.savedPath, options.savedDecision)}`,
				),
				1,
				0,
			),
		);
		this.addChild(
			new Text(theme.fg("muted", `Current session: ${options.projectTrusted ? "trusted" : "untrusted"}`), 1, 0),
		);
		this.addChild(new Spacer(1));
		this.addChild(this.listContainer);
		this.addChild(new Spacer(1));
		this.addChild(
			new Text(`${rawKeyHint("↑↓", "navigate")}  ${keyHint("enter", "save")}  ${keyHint("escape", "cancel")}`, 1, 0),
		);
		this.addChild(new Spacer(1));
		this.addChild(new SelectorBorder());

		this.updateList();
	}

	private isSavedOption(option: ProjectTrustOption, decision: ProjectTrustStoreEntry | null): boolean {
		return (
			option.savedPath !== undefined && decision?.decision === option.trusted && decision.path === option.savedPath
		);
	}

	private updateList(): void {
		this.listContainer.clear();
		for (let index = 0; index < this.trustOptions.length; index++) {
			const option = this.trustOptions[index];
			if (!option) continue;

			const isSelected = index === this.selectedIndex;
			const currentMarker = this.isSavedOption(option, this.savedDecision) ? theme.fg("accent", "✓ ") : "  ";
			const prefix = isSelected ? theme.fg("accent", "→ ") : "  ";
			const label = isSelected ? theme.fg("accent", option.label) : theme.fg("text", option.label);
			this.listContainer.addChild(new Text(`${prefix}${currentMarker}${label}`, 1, 0));
		}
	}

	handleInput(keyData: string): void {
		const kb = getKeybindings();
		if (kb.matches(keyData, "tui.select.up") || keyData === "k") {
			this.selectedIndex = Math.max(0, this.selectedIndex - 1);
			this.updateList();
		} else if (kb.matches(keyData, "tui.select.down") || keyData === "j") {
			this.selectedIndex = Math.min(this.trustOptions.length - 1, this.selectedIndex + 1);
			this.updateList();
		} else if (kb.matches(keyData, "tui.select.confirm") || keyData === "\n") {
			const selected = this.trustOptions[this.selectedIndex];
			if (selected) this.onSelectCallback({ trusted: selected.trusted, updates: selected.updates });
		} else if (kb.matches(keyData, "tui.select.cancel")) {
			this.onCancelCallback();
		}
	}
}
