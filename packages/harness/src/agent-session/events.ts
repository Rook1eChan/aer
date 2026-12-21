import type { AgentEvent, AgentMessage } from "@rook1echan/aer-agent";
import type { ModelThinkingLevel } from "@rook1echan/aer-llm";
import type { CompactionPreparation, CompactionResult } from "../compaction/types.ts";
import type { BranchSummaryEntry, CompactionEntry, SessionEntry } from "../session/types.ts";

/** AgentSession 对上层暴露的事件：Agent 事件 + 会话级事件。 */
export type AgentSessionEvent =
	| Exclude<AgentEvent, { type: "agent_end" }>
	| { type: "agent_end"; messages: AgentMessage[]; willRetry: boolean }
	| { type: "agent_settled" }
	| { type: "queue_update"; steering: readonly string[]; followUp: readonly string[] }
	| { type: "compaction_start"; reason: "manual" | "threshold" | "overflow" }
	| {
			type: "compaction_end";
			reason: "manual" | "threshold" | "overflow";
			result: CompactionResult | undefined;
			aborted: boolean;
			willRetry: boolean;
			errorMessage?: string;
	  }
	| { type: "entry_appended"; entry: SessionEntry }
	| { type: "session_info_changed"; name: string | undefined }
	| {
			type: "session_tree";
			newLeafId: string | null;
			oldLeafId: string | null;
			summaryEntry?: BranchSummaryEntry;
	  }
	| { type: "thinking_level_changed"; level: ModelThinkingLevel }
	| { type: "auto_retry_start"; attempt: number; maxAttempts: number; delayMs: number; errorMessage: string }
	| { type: "auto_retry_end"; success: boolean; attempt: number; finalError?: string }
	| {
			type: "summarization_retry_scheduled";
			attempt: number;
			maxAttempts: number;
			delayMs: number;
			errorMessage: string;
	  }
	| { type: "summarization_retry_attempt_start"; source: "branchSummary" }
	| {
			type: "summarization_retry_attempt_start";
			source: "compaction";
			reason: "manual" | "threshold" | "overflow";
	  }
	| { type: "summarization_retry_finished" };

export type AgentSessionEventListener = (event: AgentSessionEvent) => void | Promise<void>;

/**
 * 交给扩展宿主处理的会话生命周期事件。
 *
 * 这些事件不属于普通监听器通道，返回值可以阻止会话切换或分叉。
 */
export type AgentSessionHostEvent =
	| {
			type: "session_before_switch";
			reason: "new" | "resume";
			targetSessionFile?: string;
	  }
	| {
			type: "session_before_fork";
			entryId: string;
			position: "before" | "at";
	  }
	| {
			type: "session_shutdown";
			reason: "new" | "resume" | "fork" | "quit" | "reload";
			targetSessionFile?: string;
	  }
	| {
			type: "session_before_compact";
			preparation: CompactionPreparation;
			branchEntries: SessionEntry[];
			customInstructions?: string;
			reason: "manual" | "threshold" | "overflow";
			willRetry: boolean;
			signal: AbortSignal;
	  }
	| {
			type: "session_compact";
			compactionEntry: CompactionEntry;
			fromExtension: boolean;
			reason: "manual" | "threshold" | "overflow";
			willRetry: boolean;
	  }
	| {
			type: "session_compact_failed";
			reason: "manual" | "threshold" | "overflow";
			errorMessage?: string;
			aborted: boolean;
			willRetry: boolean;
			fromExtension: boolean;
	  };
