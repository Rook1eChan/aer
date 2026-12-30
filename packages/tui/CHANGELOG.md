# Changelog

## [Unreleased]

## [0.2.0] - 2026-12-30

### Added

- `TuiAltScreen` 新增组件级鼠标悬停追踪：指针移动时通知实现 `setHovered` 的组件进入/离开，并在状态变化时触发重绘。
- `TuiAltScreen` 新增可点击的吸顶 header（`pinnedHeader` 选项），滚动时固定显示在主滚动区顶部；回调可接收当前悬停状态用于高亮，并在头部下方保留 1 行透明空白。
- `Editor` 新增 `boxed` / `background` / `backgroundEdge` 选项，支持无边框纯背景样式（顶部 1 行背景留白，底部用整行背景块留出 1 行背景）；光标反显改用 `\x1b[27m` 以保留背景色。

### Fixed

- `Editor` 的 `boxed` 模式改为无边框纯背景样式，不再渲染上下左右边框线。

## [0.1.2] - 2026-12-26

## [0.1.1] - 2026-12-26

## [0.1.0] - 2026-12-21

### Breaking Changes

### Added

- 补齐 npm 发布元数据：`license: MIT`、`engines.node` 与 `keywords`。
- 初始化 `@rook1echan/aer-tui` 包骨架。
- 新增终端文本工具：列宽、ANSI 感知的切片、截断、换行与行合成。
- 新增按键解析：传统序列、Kitty 协议、修饰键与 `matchesKey`/`parseKey`。
- 新增 `StdinBuffer`：转义序列超时、粘贴与鼠标事件切分。
- 新增 `ProcessTerminal`：raw mode、输入、resize、光标与终端能力。
- 新增 `KeybindingsManager`：默认键位、用户覆盖与冲突诊断。
- 新增 `TuiBase`、`Container` 与主屏差量渲染 `TuiMainScreen`；覆盖层、焦点与鼠标路由可用。
- 新增终端颜色响应解析与终端图像能力占位。
- 新增基础组件：`Text`、`Box`、`Spacer`、`Stack`、`VStack`、`HStack`、`TruncatedText`。
- 新增 `Loader`、`CancellableLoader`、`MouseRegion`。
- 新增 `Input`、`Editor`、`EditorComponent`，以及 `KillRing`、`UndoStack`、`WordNavigation`。
- 新增 `Markdown`、`LaTeX` 降级渲染、`Image` 组件与 `SelectList`、`SettingsList`、`ScrollView`。
- 新增 `Fuzzy` 匹配与 `CombinedAutocompleteProvider`。
- 新增 `LayoutNode` 基础类型。
- 新增备用屏 `TuiAltScreen`、布局引擎、搜索与闪烁组件。

### Changed

### Fixed

- 滚动条绘制不再对每一行做三次 ANSI/grapheme 切片；短行直接补空格，背景填充行只去掉末尾空格，滚动帧耗时从约 9ms 降到 1ms 以内。

### Removed
