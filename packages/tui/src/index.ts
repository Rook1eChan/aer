/** aer 的终端 UI 内核。
 *
 * 课程 21 提供文本渲染、按键、终端适配与主屏；组件、编辑器、主题与终端图像在后续课程补齐。
 */

export {
	getKeybindings,
	type Keybinding,
	type KeybindingConflict,
	type KeybindingDefinition,
	type KeybindingDefinitions,
	type Keybindings,
	type KeybindingsConfig,
	KeybindingsManager,
	setKeybindings,
	TUI_KEYBINDINGS,
} from "./keybindings.ts";
export {
	decodeKittyPrintable,
	isKeyRelease,
	isKeyRepeat,
	isKittyProtocolActive,
	Key,
	type KeyEventType,
	type KeyId,
	matchesKey,
	parseKey,
	setKittyProtocolActive,
} from "./keys.ts";
export { StdinBuffer, type StdinBufferEventMap, type StdinBufferOptions } from "./stdin-buffer.ts";
export { ProcessTerminal, type Terminal } from "./terminal.ts";
export {
	parseOsc11BackgroundColor,
	parseTerminalColorSchemeReport,
	type RgbColor,
	type TerminalColorScheme,
} from "./terminal-colors.ts";
export {
	type CellDimensions,
	deleteAllKittyImages,
	deleteKittyImage,
	getCapabilities,
	type ImageDimensions,
	type ImageProtocol,
	type ImageRenderOptions,
	imageFallback,
	isImageLine,
	type TerminalCapabilities,
} from "./terminal-image.ts";
export {
	type Component,
	Container,
	CURSOR_MARKER,
	type Focusable,
	isFocusable,
	type OverlayAnchor,
	type OverlayBounds,
	type OverlayHandle,
	type OverlayMargin,
	type OverlayOptions,
	type SizeValue,
	type TUI,
	TuiBase,
	type TuiInputListener,
	type TuiInputListenerResult,
	type TuiMode,
	type TuiStopOptions,
	visibleWidth,
} from "./tui.ts";
export { TuiAltScreen, type TuiAltScreenOptions } from "./tui-alt-screen.ts";
export { TuiMainScreen } from "./tui-main-screen.ts";
export {
	extractSegments,
	getOsc8LinkAtColumn,
	sliceByColumn,
	stripTerminalSequences,
	truncateToWidth,
	wrapTextWithAnsi,
} from "./utils.ts";

/** 主题占位；课程 23 提供真实主题。 */
export interface Theme {
	fg(color: string, text: string): string;
	bg(color: string, text: string): string;
	bold(text: string): string;
}

export {
	type AutocompleteItem,
	type AutocompleteProvider,
	type AutocompleteSuggestions,
	CombinedAutocompleteProvider,
	type SlashCommand,
} from "./autocomplete.ts";
export { Box } from "./components/box.ts";
export { CancellableLoader } from "./components/cancellable-loader.ts";
export { Editor, type EditorOptions, type EditorTheme, type TextChunk, wordWrapLine } from "./components/editor.ts";
export { HStack } from "./components/h-stack.ts";
export { Image, type ImageOptions, type ImageTheme } from "./components/image.ts";
export { Input, type InputOptions } from "./components/input.ts";
export { Loader, type LoaderIndicatorOptions } from "./components/loader.ts";
export {
	type DefaultTextStyle,
	Markdown,
	type MarkdownOptions,
	type MarkdownTheme,
} from "./components/markdown.ts";
export { MouseRegion, type MouseRegionHandler } from "./components/mouse-region.ts";
export {
	ScrollView,
	type ScrollViewOptions,
	type ScrollViewScrollbar,
	type ScrollViewScrollToOptions,
} from "./components/scroll-view.ts";
export {
	type SelectItem,
	SelectList,
	type SelectListLayoutOptions,
	type SelectListTheme,
	type SelectListTruncatePrimaryContext,
} from "./components/select-list.ts";
export {
	type SettingItem,
	SettingsList,
	type SettingsListOptions,
	type SettingsListTheme,
} from "./components/settings-list.ts";
export { Spacer } from "./components/spacer.ts";
export {
	allocateStackSizes,
	Stack,
	type StackChild,
	type StackEntry,
	type StackEntryOptions,
	type StackOptions,
	visibleStackEntries,
} from "./components/stack.ts";
export { Text } from "./components/text.ts";
export { TruncatedText } from "./components/truncated-text.ts";
export { VStack } from "./components/v-stack.ts";
export type { EditorComponent } from "./editor-component.ts";
export { type FuzzyMatch, fuzzyFilter, fuzzyMatch } from "./fuzzy.ts";
export { KillRing } from "./kill-ring.ts";
export { renderLatex } from "./latex.ts";
export { LAYOUT_NODE, type LayoutViewport, type StackLayoutEntry, type StackLayoutNode } from "./layout-node.ts";
export { UndoStack } from "./undo-stack.ts";
export { findWordBackward, findWordForward } from "./word-navigation.ts";
/** 主题占位；课程 22/23 提供真实主题。 */
export interface Theme {
	fg(color: string, text: string): string;
	bg(color: string, text: string): string;
	bold(text: string): string;
}
