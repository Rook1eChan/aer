import type { AgentMessage } from "@rook1echan/aer-agent";
import type { ImageContent, Message, TextContent, ToolCall } from "@rook1echan/aer-llm";

export const COMPACTION_SUMMARY_PREFIX = `The conversation history before this point was compacted into the following summary:

<summary>
`;

export const COMPACTION_SUMMARY_SUFFIX = `
</summary>`;

export const BRANCH_SUMMARY_PREFIX = `The following is a summary of a branch that this conversation came back from:

<summary>
`;

export const BRANCH_SUMMARY_SUFFIX = `</summary>`;

/** 扩展注入的消息：参与上下文，展示方式由 display 决定。 */
export interface CustomMessage<T = unknown> {
	role: "custom";
	customType: string;
	content: string | (TextContent | ImageContent)[];
	display: boolean;
	details?: T;
	timestamp: number;
}

/** 分支摘要消息：把被放弃路径的经历带入当前上下文。 */
export interface BranchSummaryMessage {
	role: "branchSummary";
	summary: string;
	fromId: string | null;
	timestamp: number;
}

/** 压缩摘要消息：替代被裁剪的历史。 */
export interface CompactionSummaryMessage {
	role: "compactionSummary";
	summary: string;
	tokensBefore: number;
	timestamp: number;
}

declare module "@rook1echan/aer-agent" {
	interface CustomAgentMessages {
		custom: CustomMessage;
		branchSummary: BranchSummaryMessage;
		compactionSummary: CompactionSummaryMessage;
	}
}

export function createCustomMessage(
	customType: string,
	content: string | (TextContent | ImageContent)[],
	display: boolean,
	details: unknown | undefined,
	timestamp: string,
): CustomMessage {
	return { role: "custom", customType, content, display, details, timestamp: new Date(timestamp).getTime() };
}

export function createBranchSummaryMessage(
	summary: string,
	fromId: string | null,
	timestamp: string,
): BranchSummaryMessage {
	return {
		role: "branchSummary",
		summary,
		fromId,
		timestamp: new Date(timestamp).getTime(),
	};
}

export function createCompactionSummaryMessage(
	summary: string,
	tokensBefore: number,
	timestamp: string,
): CompactionSummaryMessage {
	return { role: "compactionSummary", summary, tokensBefore, timestamp: new Date(timestamp).getTime() };
}

/** 移除进程被强杀留下的悬空 toolCall 与孤立 toolResult，避免 provider 拒绝请求。 */
function settleDanglingToolCalls(messages: AgentMessage[]): AgentMessage[] {
	// 收集被“紧跟的 toolResult”覆盖的 tool_call_id
	const settled = new Set<string>();
	for (let index = 0; index < messages.length; index++) {
		const message = messages[index];
		if (message.role !== "assistant") continue;
		const toolCalls = message.content.filter((block): block is ToolCall => block.type === "toolCall");
		if (toolCalls.length === 0) continue;
		const covered = new Set<string>();
		for (let next = index + 1; next < messages.length; next++) {
			const nextMessage = messages[next];
			if (nextMessage.role !== "toolResult") break;
			covered.add(nextMessage.toolCallId);
		}
		for (const toolCall of toolCalls) {
			if (covered.has(toolCall.id)) settled.add(toolCall.id);
		}
	}

	// 悬空的 toolCall 从 assistant 内容里移除；孤立的 toolResult 直接丢弃
	const result: AgentMessage[] = [];
	for (const message of messages) {
		if (message.role === "assistant") {
			const content = message.content.filter((block) => block.type !== "toolCall" || settled.has(block.id));
			result.push(content.length === message.content.length ? message : { ...message, content });
		} else if (message.role === "toolResult") {
			if (settled.has(message.toolCallId)) result.push(message);
		} else {
			result.push(message);
		}
	}
	return result;
}

/** 把内部消息（含自定义角色）转成 LLM 能接收的消息。 */
export function convertToLlm(messages: AgentMessage[]): Message[] {
	const result: Message[] = [];
	for (const message of settleDanglingToolCalls(messages)) {
		switch (message.role) {
			case "custom": {
				const content =
					typeof message.content === "string"
						? [{ type: "text" as const, text: message.content }]
						: message.content;
				result.push({ role: "user", content, timestamp: message.timestamp });
				break;
			}
			case "branchSummary":
				result.push({
					role: "user",
					content: [
						{
							type: "text",
							text: BRANCH_SUMMARY_PREFIX + message.summary + BRANCH_SUMMARY_SUFFIX,
						},
					],
					timestamp: message.timestamp,
				});
				break;
			case "compactionSummary":
				result.push({
					role: "user",
					content: [
						{
							type: "text",
							text: COMPACTION_SUMMARY_PREFIX + message.summary + COMPACTION_SUMMARY_SUFFIX,
						},
					],
					timestamp: message.timestamp,
				});
				break;
			case "user":
			case "assistant":
			case "toolResult":
				result.push(message);
				break;
		}
	}
	return result;
}
