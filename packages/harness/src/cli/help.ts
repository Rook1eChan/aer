/** CLI 元命令的纯格式化函数；便于测试且不依赖运行时。 */

import type { Model } from "@rook1echan/aer-llm";
import { APP_NAME, VERSION } from "../config.ts";

export function formatVersion(): string {
	return VERSION;
}

export function formatHelp(): string {
	return `${APP_NAME} - terminal coding agent

Usage:
  ${APP_NAME} [options] [--] [@files...] [messages...]
  ${APP_NAME} update [--check] [--force] [--version <x.y.z>]

Options:
  --provider <name>              Provider to search for --model
  --model <pattern>              Model pattern or ID (provider/id, optional :thinking)
  --api-key <key>                API key (defaults to provider env vars)
  --system-prompt <text>         Override the system prompt
  --append-system-prompt <text>  Append text or file contents to the system prompt
  --mode <text|json|rpc>         Non-interactive output mode
  --print, -p                    Process prompt and exit
  --continue, -c                 Continue the most recent session
  --resume, -r                   Pick a session to resume
  --session <path|id>            Open a session by file path or ID
  --session-id <id>              Use or create a session with this ID
  --fork <path|id>               Fork a session into the current directory
  --session-dir <dir>            Session storage directory
  --no-session                   Do not save the session
  --name, -n <name>              Set session display name
  --models <patterns>            Comma-separated models for cycling
  --thinking <level>             off, minimal, low, medium, high, xhigh, max
  --tools, -t <tools>            Comma-separated tool allowlist
  --exclude-tools, -xt <tools>   Comma-separated tool denylist
  --no-tools, -nt                Disable all tools
  --no-builtin-tools, -nbt       Disable built-in tools
  --extension, -e <path>         Load an extension
  --no-extensions, -ne           Disable extension discovery
  --skill <path>                 Load a skill
  --no-skills, -ns               Disable skill discovery
  --prompt-template <path>       Load a prompt template
  --no-prompt-templates, -np     Disable prompt template discovery
  --no-context-files, -nc        Disable AGENTS.md discovery
  --tui-mode <mode>              fullscreen (default) or regular
  --verbosity <level>            Interactive transcript detail: low, medium, high
  --approve, -a                  Trust project-local files for this run
  --no-approve, -na              Ignore project-local files for this run
  --offline                      Disable startup network operations
  --list-models [search]         List available models
  --version, -v                  Show version
  --help, -h                     Show this help

Commands:
  update                         Update ${APP_NAME} itself
  /model /thinking /session /tree /compact /new /reload /name /export /quit

Examples:
  ${APP_NAME}
  ${APP_NAME} "Explain this repository"
  ${APP_NAME} update
  ${APP_NAME} update --check
  ${APP_NAME} -p @README.md "Summarize this file"
  ${APP_NAME} --model openai/gpt-4o-mini "Refactor src/index.ts"
`;
}

/** 过滤并排序模型列表；search 同时匹配 provider、id 与展示名。 */
export function formatModels(models: readonly Model[], search?: string): string {
	const query = search?.trim().toLowerCase();
	const filtered = models
		.filter((model) => {
			if (!query) return true;
			return [model.provider, model.id, model.name ?? ""].some((value) => value.toLowerCase().includes(query));
		})
		.slice()
		.sort((a, b) => `${a.provider}/${a.id}`.localeCompare(`${b.provider}/${b.id}`));

	if (filtered.length === 0) return "No models found.";
	return filtered.map((model) => `${model.provider}/${model.id}${model.name ? `  ${model.name}` : ""}`).join("\n");
}
