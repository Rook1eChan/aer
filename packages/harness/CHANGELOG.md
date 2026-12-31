# Changelog

## [Unreleased]

### Fixed

- 将 `minimatch` 从 `11.0.20` 升级到 `11.0.31`，修复 npm audit 报告的中危 CPU DoS / 内存保留漏洞。

## [0.2.0] - 2026-12-30

### Added

- 引入 `highlight.js`（按语言与内容按需懒加载，并做 LRU 缓存），为 Markdown 代码块与 `write`/`read` 内容提供语法高亮；单次最多高亮 200 行，超出部分与不支持的语法回退为纯色代码块。
- `aer update` 增加 AER ASCII 标志、分阶段进度说明以及 managed 安装归档下载的实时大小/总大小/速率显示；包管理器更新会显示检测结果和执行命令。
- `aer update` 下载 Release 归档时支持 GitHub 原站与镜像站测速和失败回退（默认镜像 `https://gh-proxy.com`，可用 `AER_RELEASE_MIRRORS` 覆盖），错误信息包含下载 URL 和底层网络原因。
- 低 verbosity 活动摘要行（折叠与展开态）在鼠标悬停时变亮（摘要文字由 `muted` 变 `text`），提示该行可点击展开/收起。
- 全屏模式顶部新增 banner：高度与输入框一致，显示当前会话标题（未命名时回退到首条用户消息），最左侧位置在 agent 运行时显示动画图标、空闲时显示小点。
- 队列消息可视化：`steer` 立即作为用户消息加入 transcript；`followUp` 固定显示在消息区底部，右侧带 `queued` 标记，轮到执行时进入正文。
- 展开的活动组头部滚出视口时吸顶在 banner 下方，可直接点击收起；吸顶行同样支持悬停变亮。
- 交互模式首次发送消息时并行调用当前模型生成会话标题（复用 opencode 标题提示词，最低思考档位/关闭思考），写入 `session_info`；生成期间手动重命名优先。
- Resume 会话选择器支持用 `Ctrl+R` 重命名会话（重命名当前会话即时更新标题，其他会话追加 `session_info` 条目）。
- 移植 opencode 的 33 个内置主题（按其 v1 主题的 dark 变体转换，含 `opencode-classic`、`dracula`、`nord`、`tokyonight` 等）；内置主题改为自动发现主题目录下的 JSON 文件。

### Changed

- `/settings` 的 Verbosity 改为回车打开选择子菜单后用方向键选择、回车确认、Esc 返回，不再按回车直接循环切换三档。
- 队列中的 follow-up 消息改为用户消息同款背景框，左侧显示 accent 色的 `[follow up]` 标签，位于输入框上方并与滚动消息之间留 1 行空白。
- Footer 两处分隔符由 `·` 改为 ASCII `|`，避免中点字形/不定宽在部分终端里左右间距不均。
- Footer 中的模型显示改为模型 `name`（缺失时回退 `id`）；`/model` 列表项显示为 `[provider] name (id)`（`provider` 移到最前，`default` 跟随行内），并移除列表下方的 `Model Name` 行，避免右侧固定列造成的截断。
- 交互命令改名：原 `/session`（会话信息）改为 `/status`，原 `/resume`（切换会话）改为 `/session`；命令菜单中 `/session` 排在 `/settings` 前，输入 `/se` 优先匹配 `/session`。
- 暗色主题配色改为与 opencode dark 同款：页面背景 `#080808`、文本 `#ffffff`、强调色 `#7699fe`，并同步调整语法高亮、Markdown、diff、thinking 等级、消息/工具背景等色值。
- 退出全屏模式时默认改为干净退出（不再把 transcript 打印到主屏，只保留 `aer` 命令所在的主屏）；如需保留 transcript，可在 `/settings` 将 Fullscreen exit output 设为 `transcript`。
- 滚动到底部提示文案由 `↓ Jump to latest message` 简化。
- 流式响应期间按 Enter 提交改为 `steer`（即时插队）而不是 `followUp`；`Alt+Enter` 仍为 `followUp`。
- Resume 会话列表删除改为连按两次 `Ctrl+D`：首次该行横条变红并提示再次按下删除（`Esc` 取消），允许删除当前会话，删除当前会话后回到初始界面；命名与未命名会话不再使用不同颜色。
- 滚动到底部提示简化为 `↓ Jump`（去掉快捷键提示）。
- 顶部 banner 空闲图标改为更小的 `•`，并改为与输入框一致的圆角盒边框。
- 输入框改为左右封口的圆角盒状并使用与用户消息相同的 `userMessageBg` 背景。
- Footer 合并为单行：左侧 `目录(分支) · 模型 (思考档位)`，右侧仅显示会话总 token 数 `·` 上下文占用%/上下文大小；移除目录后的会话名称；整行使用 `muted` 亮度，百分比不再按阈值变色。
- 每轮对话结束后追加 token 用量摘要行，格式为 `N steps<TAB>T tokens (缓存命中率)`，与其他文字左对齐。
- 模型目录刷新改从 `aer-models` 仓库下载精简目录（GitHub 主站优先、镜像回退，带 ETag 未更新判断），不再直接下载 models.dev 完整目录。
- 移除 `Ctrl+O` 工具/内容展开快捷键及全局一键展开；内容的展开与收起只由鼠标点击或 verbosity 决定：low verbosity 下点击 activity 行只展开/收起该组（组内工具卡片保持默认折叠状态），工具卡片（及 `!` bash 块）点击单独切换展开。
- 工具卡片不论 verbosity 均默认折叠：折叠时只保留卡片内容前 15 行（工具名/命令等头部行与结果一起计行），超出部分在末尾折叠为 `… (N more lines, click to expand)`；点击卡片任意位置可展开完整内容、再次点击重新折叠；不足 15 行的卡片无需折叠，直接显示全部内容。
- 启动 header 只保留收起状态内容（不再有展开态与 `Ctrl+O` 提示）。
- 工具卡片改为按工具定制渲染，首行左对齐加粗显示工具名：`bash`/`powershell` 显示 `$`/`PS>` 与命令及输出；`edit` 显示路径与带行号、`+`/`-` 着色的 diff；`write` 显示路径与带行号代码；`read` 显示路径:范围与内容；`grep`/`find`/`ls` 显示模式/路径与结果列表；其他工具走通用参数摘要、参数详情与输出。
- 输入框改为无边框纯背景样式（与用户消息一致），左右各 1 列内边距，顶部和底部各留 1 行背景空白，与上方内容留 1 行透明空白间距。
- 展开的活动组头部吸顶时在下方留 1 行透明空白，避免与滚动内容粘连。
- 滚动区各块（用户消息、assistant、activity 组、工具卡片、bash 块、状态/错误、token 用量等）统一在块上方留 1 行透明空白，使任意相邻两块间距相等。

### Fixed

- low verbosity 下错误响应（如余额不足）在实时流结束时立即显示红色 `Error:` 行，不再需要重新进入会话才出现。
- TurnTokenUsage 的缓存命中率在 99%~100% 时保留一位小数（与 opencode 一致），避免高命中时一律四舍五入为 `100%`。
- 流式工具调用参数会在 `message_update` 与 `tool_execution_start` 时回填到已有工具组件，修复工具卡片只显示 `{}`（残缺 JSON）的问题。
- `/quit`、`/exit`、Ctrl+C 双击与 Ctrl+D 退出统一走 `InteractiveMode.stop()` 的清理路径，不再把全屏界面（含顶部 banner 与底部输入区/footer）打印留在主屏。
- 启动 banner 的折叠状态与 verbosity 解耦，默认始终折叠；切换 verbosity 不再影响 banner。
- 发送给模型前移除进程被强杀留下的悬空 toolCall 与孤立 toolResult，避免后续请求因缺 tool 消息被 provider 拒绝。
- `isStreaming` 同时参考 agent 实际运行状态，修复流式期间按 `Alt+Enter` 偶发被当成普通提交而报“already processing”的问题。
- 打开并关闭选择器（`/model`、`/session`、`/settings` 等）后保留输入框上方的 1 行空白，修复输入框与 footer 之间多出一行空白的问题。

### Removed

- 移除内置 `light` 主题。
- 移除 `/verbosity` 交互命令和 `--verbosity` 命令行参数；verbosity 统一通过 `/settings` 的 **Verbosity** 项或 `settings.json` 的 `verbosity` 字段配置。

## [0.1.2] - 2026-12-26

### Added

- 新增交互模式 transcript verbosity 三档设置（`low` / `medium` / `high`，默认 `low`）：`low` 将 thinking 和工具调用折叠为可展开的 activity 摘要行，`medium` 逐项显示步骤，`high` 默认展开工具详情；支持 `settings.json` 的 `verbosity`、`/settings`、`/verbosity` 命令和 `--verbosity` 参数。
- `install.sh` 下载前自动测速 GitHub 原站与镜像站（默认 `https://gh-proxy.com`，可用 `AER_RELEASE_MIRRORS` 覆盖）并选择更快的源，失败时自动回退；交互终端下载过程动态显示已下载/总计和速率。

### Changed

- `install.sh` 与交互模式启动头部改为显示 AER ASCII 标志，交互头部保留版本号和启动提示。
- 工具输出在未展开时最多显示前 10 行预览，按 `Ctrl+O` 或点击展开后显示完整内容。

## [0.1.1] - 2026-12-26

### Added

- 交互模式启动时后台从 models.dev 刷新 OpenAI、DeepSeek 模型目录，支持 `/model` 和 `/login` 刷新以及 4 小时本地缓存。
- 新增 `aer update` 命令：自动识别 `install.sh` 管理的 Release 副本与 npm / pnpm / yarn / bun 全局安装，支持 `--check`、`--force`、`--version`；Release 副本更新带更新锁、SHA256 校验、staging 启动验证、原子切换和旧版本清理。
- 交互模式启动时后台检查新版本，有新版本时在对话区域显示 `Update Available` 提示，引导运行 `aer update`；支持 `AER_OFFLINE` 与 `AER_SKIP_VERSION_CHECK`。
- 新增 `docs/UPDATE.md`，说明安装、更新逻辑和 `aer update` 用法。

### Changed

- `install.sh` 改为自动判断安装/更新：已有 `install.sh` 安装时比较版本，有新版本自动更新，已是最新跳过，默认不降级；显式指定版本时允许切换版本，`--force` 强制重装；更新前在 staging 完成 SHA256 与版本验证，成功后清理旧版本并保留更新前版本。
- 移除 pi.dev 远程模型目录依赖；模型目录改为仓库静态快照加启动时 models.dev 刷新。
- 刷新失败或超时时输出错误并保留本地缓存或静态模型，继续使用旧数据。

### Fixed

- `grep` / `find` 工具下载 ripgrep / fd 时改用 GitHub `releases/latest` 重定向获取版本，避免匿名 GitHub API 限流导致下载失败。

## [0.1.0] - 2026-12-21

### Breaking Changes

- bash 注入的环境变量从 `PI_*` 改名为 `AER_*`：`AER_SESSION_ID`、`AER_SESSION_FILE`、`AER_PROVIDER`、`AER_MODEL`、`AER_REASONING_LEVEL`；二进制下载的离线开关改为 `AER_OFFLINE`。
- 扩展清单字段从 `pi.extensions` 改为 `aer.extensions`。
- 资源作用域 `user` 改名为 `agent`，`ResourceEntries` 的 `user` 字段同步改为 `agent`。

### Added

- 交互模式启动时在 transcript 顶部显示 `aer` 版本、快捷键提示和已加载资源（Context/Extensions/Skills/Prompts）；`Ctrl+O` 展开完整帮助。
- 终端标题设置为 `aer - <cwd>` 或 `aer - <名称> - <cwd>`，随会话切换和 `/name` 更新。
- fullscreen 向上滚动时显示 `Jump to latest message` 指示，按 End 回到最新消息。
- 交互模式新增斜杠命令：`/settings`、`/scoped-models`、`/import`、`/fork`、`/clone`、`/trust`、`/login`、`/logout`；`/session` 改为展示会话信息与统计。
- 斜杠补全支持 `/model`、`/thinking`、`/login` 的参数补全，并注册启用的 skill 命令（`/skill:<name>`）；prompt template 与 skill 命令可直接执行。
- 交互模式接线编辑器快捷键：Escape 中止、Ctrl+C 清空/双击退出、Ctrl+D 退出、模型与思考循环、工具展开、思考块切换、外部编辑器、消息复制、文本粘贴、follow-up 排队与恢复。
- 新增剪贴板文本工具与外部编辑器辅助模块。
- 新增 esbuild bundle：`dist/bundle/cli.js` 与 `dist/bundle/rpc-entry.js`。
- 新增 `rpc-entry.ts` 与 bundle/资源复制/ shrinkwrap 脚本。
- `@rook1echan/aer-harness` 增加发布字段、`files`、`prepublishOnly` 与 `npm-shrinkwrap.json`；`llm`、`tui`、`agent` 同步补齐发布元数据。
- 四个公开包补齐 `license: MIT`、`engines.node` 与 `keywords` 发布元数据，仓库新增 MIT `LICENSE`。
- 初始化 `@rook1echan/aer-harness` 包骨架，声明对 `@rook1echan/aer-llm`、`@rook1echan/aer-agent`、`@rook1echan/aer-tui` 的依赖。
- 新增工具输出截断：`truncateKeepHead`、`truncateKeepTail`、`truncateLine`，行数与字节数双上限，按 UTF-8 边界裁剪。
- 新增 `OutputAccumulator`：流式累积输出、只保留尾部、超限时把完整内容写入临时文件。
- 新增 `read` 工具：文本分段读取、截断与续读提示、图片读取；配套路径解析与 `ToolDefinition` 包装。
- 新增图像管线：MIME 识别、EXIF 方向修正、按尺寸与体积压缩（photon WASM）。
- 新增 `write`：整文件写入、父目录创建、同文件写入队列。
- 新增 `edit`：精确与空白模糊匹配、BOM/CRLF 保留、diff 与 unified patch、旧参数兼容。
- 新增 `ls`：目录列举、排序、条目与字节上限。
- 新增 `bash` / `powershell`：进程树中止、超时、流式输出与进度事件、`PI_*` 环境变量。
- 新增 `grep` / `find`：ripgrep / fd 调用、结果与长行限制、缺失时下载二进制。
- 新增工具注册表：`createCodingTools`、`createReadOnlyTools`、`createAllTools`、`createTool`。
- 新增会话存储 `SessionManager`：JSONL 追加写入、延迟落盘、条目树与会话恢复。
- 新增会话上下文重建：路径上溯、压缩裁剪、模型与思考级别重放，以及 `convertToLlm` 消息转换。
- 新增会话分支：`branch`、`resetLeaf`、`createBranchedSession`。
- 新增会话发现与恢复：`findMostRecentSession`、`listSessions`、`openMostRecentSession`。
- 新增 `exportSessionToJsonl`：把当前分支导出成独立会话文件。
- 新增会话名称解析：写入时清洗换行与首尾空白，读取取最后一条 `session_info`，空名称视为清除。
- 新增系统提示拼装 `buildSystemPrompt`：工具列表、指南、追加片段、项目规则与技能索引。
- 新增 `utils/paths.ts`：`resolvePath`、`canonicalizePath`、`isUnderPath`，支持 `~` 与 Unicode 空格。
- 新增 `ResourceSettings` 契约，以及 `SourceInfo` / `PathMetadata` 与完整诊断类型。
- 新增 `ResourceResolver`：解析 settings 条目与默认目录，展开目录、应用 ignore 与启用模式，按 project > user > package 排序去重。
- 新增项目规则加载 `loadProjectContextFiles`：候选优先级、向上继承、去重、BOM 处理与 worktree 遮盖。
- 新增技能加载 `loadSkills`：`SKILL.md`、根目录 `.md`、名称回退父目录名、warning 后继续加载、同名冲突诊断。
- 新增命令模板 `loadPromptTemplates`、`parseCommandArgs`、`substituteArgs`、`expandPromptTemplate`。
- 新增 `ResourceLoader`：构造为空、`reload()` 装载、`extendResources()` 增量追加，含 `loadExtensions` 接缝、override、来源标记与 `SYSTEM.md` / `APPEND_SYSTEM.md` 发现。
- 新增 `minimatch@11.0.9`，用于资源启用模式匹配。

- 新增 `compaction` 模块：token 估算、切点、结构化摘要、split turn 与文件清单。
- 新增分支摘要：收集被放弃的路径、按预算裁剪、生成 `branch_summary`。
- 会话层新增 `BranchSummaryEntry`、`branchWithSummary`、`getLatestCompactionEntry`；`appendCompaction` 支持 `details`、`fromHook`、`usage`。


- 新增 `SettingsManager`：agent/project 两层 settings、深合并、字段级写回与写队列，使用 `proper-lockfile@4.1.2`。
- 新增 settings getter/setter、配置诊断与 `toResourceSettings` 快照转换。
- 新增 `ProjectTrustStore`、需信任资源检测与 `resolveProjectTrusted` 信任判定。
- 新增完整 CLI `parseArgs`、`resolveStartup` 启动编排，以及 `AER_CODING_AGENT_DIR` / `AER_CODING_AGENT_SESSION_DIR` 路径覆盖。
- 新增 `AgentSession`：输入与队列、事件转发、会话落盘、模型与思考切换、工具白名单、系统提示重建、压缩、自动重试、树导航、统计与 JSONL 导出。
- 新增 `AgentSessionRuntime`：new / switch / fork / import、切换前宿主事件、按会话头 `projectDir` 重建服务、持久化模式与会话目录保留、rebind 回调。
- 新增 `createAgentSession`：模型恢复认证校验与 fallback 提示、初始 model/thinking 条目、provider retry 与队列模式注入、工具白名单与 `noTools` 模式。
- 新增 `usage-totals`：累计 token 与费用，并支持按模型聚合费用拆分。
- 新增 `AgentSessionEvent` 的 `summarization_retry_*` 与宿主生命周期事件类型。
- `SessionManager` 新增 `isPersisted()`。
- `ResourceLoader` 新增 `updateSettings()`，允许重载时替换资源设置快照。
- 新增 `ModelRuntime`：模型快照、可用性刷新、认证解析、动态目录、provider 注册与 `streamSimple`。
- 新增 `ModelJson`、`composeModelProvider`、`FileModelsStore`、`RuntimeCredentialStore` 与 `ModelRegistry`。
- 新增模型解析：精确/模糊匹配、alias、思考后缀、scoped glob、初始模型与恢复回退。
- 新增远程目录 overlay `withRemoteCatalog` 与 OpenRouter/OpenCode 请求归因头。
- 新增 `resolve-config-value`、`utils/abort`、`utils/json`、`utils/management-http`、`utils/pi-user-agent`、`telemetry`。
- `createAgentSessionServices` 默认创建真实 `ModelRuntime`，删除占位运行时。
- 新增 `output-guard`：stdout 接管、串行协议写、背压与退出前 flush。
- 新增 text/JSON 单次模式 `runPrintMode` 与 JSON 事件转换 `toJsonEvent`。
- 新增 RPC 模式：JSONL 协议、命令处理、`RpcClient`、严格分行读取。
- 新增 `runCli`：启动编排、模型/`--api-key`/scoped models 接线、会话选择与运行模式分发。
- `AgentSession.prompt` 支持 `images`、`preflightResult`、`source` 与 `streamingBehavior` 选项。
- 新增扩展系统：`Extension` 类型、jiti 装载器、`ExtensionRunner`、工具包装与共享事件总线。
- 新增扩展基础模块：`execCommand`、`pi-manifest`、`slash-commands`、子进程等待与 git source 解析。
- 新增 `DefaultPackageManager`：npm/git/local source、安装/更新/删除、settings 持久化与包内资源解析。
- `ResourceResolver` 支持包资源，并保持项目 > 用户 > 包的优先级。
- 新增扩展宿主 `createExtensionHost`：事件映射、工具前后钩子、输入改写、`before_agent_start`、上下文过滤、压缩钩子与 provider 请求钩子。
- `AgentSession` 接入扩展工具、扩展命令与 `resources_discover`；`createAgentSession` 默认创建扩展宿主。
- `runCli` 接线 `--extension`、`--skill`、`--prompt-template`、`--no-*`、`--system-prompt` 与 `--append-system-prompt`。
- 新增交互模式：fullscreen 默认、regular 可选，聊天视口、消息与工具组件、编辑器、主题、footer、选择器与扩展 UI。
- 新增应用键位、footer 数据源、dark/light 主题与主题控制器。
- 新增 `@file` 文件与图片附件处理。
- `runCli` 接入交互模式与 `--tui-mode`。
- 新增 CLI 入口 `src/cli.ts` 与 `bin.aer`。
- 新增 `--help`、`--version`、`--list-models` 元命令及格式化工具。
- print 与 JSON 模式支持 `@file` 文本与图片附件；RPC 明确拒绝 `@file`。
- 交互模式支持初始消息图片附件。

### Changed

- `/model` 与 `/thinking` 支持带参数直接设置；无参数时仍打开选择器。
- `/export` 输出导出后的文件路径，不再只打印结果字符串。
- 交互主题改为 `dark.json` / `light.json` 加载，构建时复制到 `dist`；删除内嵌调色板 `theme-data.ts`。
- 内部模块从 `core/` 重组：扩展系统移到 `extensions/`，命令元数据移到 `commands/`，包管理与清单移到 `resources/`，通用执行移到 `utils/exec.ts`，交互键位与 footer 数据源移到 `modes/interactive/`；无行为变化。
- `AgentSession` 装配文件命名为 `factory.ts`，避免沿用原项目 `sdk.ts` 的误导性命名。
- 提示与资源加载相关选项的 `cwd` 字段改名为 `projectDir`，与 `agentDir` 对齐。
- 资源装载模块从 `prompt/` 移到 `resources/`；`prompt/` 只保留系统提示拼装。
- `ResourceLoader` 改为构造时不装载，由 `reload()` 读取磁盘；默认目录解析移到 `ResourceResolver`。
- 技能与模板按 resolver 给出的路径装载，loader 不再自己扫描默认目录。
- 项目级资源优先于用户级，重名时项目资源胜出。
- 技能索引格式化从 `prompt/system-prompt.ts` 移回 `resources/skills.ts`。
- 图像处理模块移到 `src/utils/images/`；配置根改为 `~/.aer/agent`。
- 系统提示暂不写 pi 文档路径段（D-079），等文档体系建立后补回。

### Fixed

- footer 按 session revision 缓存用量与会话名，滚动时不再每帧遍历全部会话条目。
- `/settings` 各项实时生效：图片显示与宽度、transport、硬件光标、编辑器 padding、output padding、autocomplete 上限、clear-on-shrink、fullscreen scrollbar 与 copy-on-select。
- `/settings` 默认值与原项目对齐（editor padding 0、image width 60、terminal progress false、mermaid streaming、double-escape tree），启动时读取硬件光标、scrollbar、copy-on-select、编辑器选项与工具图片选项。
- 主题切换后失效 TUI 渲染缓存，颜色立即更新。
- TUI mode 在 fullscreen 与 regular 之间立即切换，复用同一批组件、焦点与主屏渲染状态。
- 树选择器读取 `tree filter mode`；终端进度开关接到 agent 与压缩事件。
- `block images` 与 `auto-resize images` 接入 read 工具与 `@file` 附件处理。
- `/resume`、`/import`、`/fork`、`/clone`、`/reload` 切换会话后从活动分支重建 transcript，历史消息、工具调用与摘要重新显示；`/new` 清空旧 transcript 后提示新会话。
- `/new` 切换后显示 “New session started”，`/resume` 恢复后显示 “Resumed session”，避免看起来没有切换会话。
- 状态与错误提示改为写入会话记录区，连续状态合并；不再永久堆在输入框上方。
- 用户消息前补一个空行，恢复与上文消息的间距；用户与助手消息的 `outputPad` 改为读取设置。
- 构建时将主题 JSON 复制到 `dist/bundle`，修复发布包 CLI 启动时报 `Theme not found: dark`。
- `+path` / `-path` 精确匹配现在覆盖 `SKILL.md` 的父目录，与原项目一致。
- resolver 对缺失的 settings 条目改为静默跳过；只有 loader 的 `additional*` 路径会报 error。
- 系统提示与项目规则读取失败时恢复 `console.error` warning。
- 升级 `minimatch` 到 11.0.9，修复 GHSA-g3hv-75wg-m249 与 GHSA-c859-jr93-m5j4；glob 展开超过 100,000 个模式时直接报错，不再持续占用 CPU 与内存。
- 升级 `minimatch` 到 11.0.20、`semver` 到 7.8.6，修复 GHSA-3924-r96c-gp9w 与 GHSA-rfgr-cjwv-66j6。

### Removed

- 移除交互模式的 `/help` 命令；命令列表由 `/` 补全提供。
