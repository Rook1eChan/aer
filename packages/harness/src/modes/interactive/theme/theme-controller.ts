import type { TUI } from "@rook1echan/aer-tui";
import type { SettingsManager } from "../../../settings/manager.ts";
import { initTheme, setTheme } from "./theme.ts";

type ThemeResult = { success: boolean; error?: string };

/** 把主题设置、预览与 UI 刷新串起来。 */
export class InteractiveThemeController {
	private readonly ui: TUI;
	private readonly getSettingsManager: () => SettingsManager;
	private readonly showError: (message: string) => void;
	private readonly onChanged: () => void;
	private currentThemeSetting: string | undefined;
	private activeThemeName: string | undefined;

	constructor(
		ui: TUI,
		options: {
			getSettingsManager: () => SettingsManager;
			showError: (message: string) => void;
			onChanged: () => void;
			initialThemeSetting?: string;
		},
	) {
		this.ui = ui;
		this.getSettingsManager = options.getSettingsManager;
		this.showError = options.showError;
		this.onChanged = options.onChanged;
		this.currentThemeSetting = options.initialThemeSetting;
		this.activeThemeName = this.currentThemeSetting ?? this.getSettingsManager().getTheme() ?? "dark";
		initTheme(this.activeThemeName);
	}

	async applyFromSettings(): Promise<void> {
		const settingsManager = this.getSettingsManager();
		const themeSetting = this.currentThemeSetting ?? settingsManager.getTheme();
		if (themeSetting !== undefined) {
			this.applyThemeName(themeSetting, true);
		}
	}

	getThemeSelection(): string | undefined {
		return this.currentThemeSetting ?? this.getSettingsManager().getTheme() ?? this.activeThemeName;
	}

	setThemeName(themeName: string, showError = false): ThemeResult {
		const result = this.applyThemeName(themeName, showError);
		if (result.success) {
			this.currentThemeSetting = themeName;
			this.getSettingsManager().setTheme(themeName);
		}
		return result;
	}

	setThemeSetting(themeSetting: string): void {
		this.currentThemeSetting = themeSetting;
		this.applyFromSettings();
	}

	preview(themeName: string): void {
		const name = themeName ?? this.activeThemeName;
		if (!name) return;
		if (setTheme(name).success) {
			this.ui.invalidate();
			this.ui.requestRender();
		}
	}

	dispose(): void {}

	getTerminalTheme(): "dark" {
		return "dark";
	}

	private applyThemeName(themeName: string, showError = false): ThemeResult {
		const result = setTheme(themeName);
		this.activeThemeName = result.success ? themeName : "dark";
		this.notifyChanged();
		if (!result.success && showError) {
			this.showError(`Failed to load theme "${themeName}": ${result.error}\nFell back to dark theme.`);
		}
		return result;
	}

	private notifyChanged(): void {
		this.ui.invalidate();
		this.onChanged();
	}
}
