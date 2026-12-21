/**
 * 扩展工具的适配层：把扩展注册的 ToolDefinition 转成 AgentSession 使用的工具定义。
 *
 * 工具执行时通过 runner 创建 ExtensionContext，保证工具与事件 handler 使用同一套会话视图。
 */

import type { AgentToolResult } from "@rook1echan/aer-agent";
import type { Tool } from "@rook1echan/aer-llm";
import type { ToolDefinition } from "../tools/definition.ts";
import type { ExtensionRunner } from "./runner.ts";
import type { RegisteredTool } from "./types.ts";

/** 包装单个扩展工具。 */
export function wrapRegisteredTool(
	registeredTool: RegisteredTool,
	runner: ExtensionRunner,
): ToolDefinition<unknown, unknown> {
	const definition = registeredTool.definition;
	return {
		name: definition.name,
		label: definition.label,
		description: definition.description,
		parameters: definition.parameters as Tool["parameters"],
		promptSnippet: definition.promptSnippet,
		promptGuidelines: definition.promptGuidelines,
		constrainedSampling: definition.constrainedSampling,
		prepareArguments: definition.prepareArguments as ((args: unknown) => Record<string, unknown>) | undefined,
		executionMode: definition.executionMode,
		execute: (toolCallId, params, signal, onUpdate) =>
			definition.execute(
				toolCallId,
				params as never,
				signal,
				onUpdate as unknown as Parameters<typeof definition.execute>[3],
				runner.createContext(),
			) as Promise<AgentToolResult<unknown>>,
	};
}

/** 包装全部扩展工具。 */
export function wrapRegisteredTools(
	registeredTools: RegisteredTool[],
	runner: ExtensionRunner,
): ToolDefinition<unknown, unknown>[] {
	return registeredTools.map((tool) => wrapRegisteredTool(tool, runner));
}
