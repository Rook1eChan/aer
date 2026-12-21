/**
 * RPC 协议类型。
 *
 * 命令从 stdin 以 JSON 行发送；响应、事件从 stdout 以 JSON 行返回。
 */

import type { AgentMessage } from "@rook1echan/aer-agent";
import type { ImageContent, Model, ModelThinkingLevel } from "@rook1echan/aer-llm";
import type { SessionStats } from "../../agent-session/session.ts";
import type { CompactionResult } from "../../compaction/types.ts";
import type { SourceInfo } from "../../resources/source-info.ts";
import type { SessionEntry, SessionTreeNode } from "../../session/types.ts";

// ============================================================================
// 命令（stdin）
// ============================================================================

export type RpcCommand =
	// 提示
	| { id?: string; type: "prompt"; message: string; images?: ImageContent[] }
	| { id?: string; type: "steer"; message: string; images?: ImageContent[] }
	| { id?: string; type: "follow_up"; message: string; images?: ImageContent[] }
	| { id?: string; type: "abort" }
	| { id?: string; type: "clear_queue" }
	| { id?: string; type: "new_session"; parentSession?: string }

	// 状态
	| { id?: string; type: "get_state" }

	// 模型
	| { id?: string; type: "set_model"; provider: string; modelId: string }
	| { id?: string; type: "get_available_models" }

	// 思考
	| { id?: string; type: "set_thinking_level"; level: ModelThinkingLevel }
	| { id?: string; type: "get_available_thinking_levels" }

	// 队列模式
	| { id?: string; type: "set_steering_mode"; mode: "all" | "single" }
	| { id?: string; type: "set_follow_up_mode"; mode: "all" | "single" }

	// 压缩
	| { id?: string; type: "compact"; customInstructions?: string }
	| { id?: string; type: "set_auto_compaction"; enabled: boolean }

	// 重试
	| { id?: string; type: "set_auto_retry"; enabled: boolean }
	| { id?: string; type: "abort_retry" }

	// 会话
	| { id?: string; type: "get_session_stats" }
	| { id?: string; type: "switch_session"; sessionPath: string }
	| { id?: string; type: "fork"; entryId: string }
	| { id?: string; type: "clone" }
	| { id?: string; type: "get_fork_messages" }
	| { id?: string; type: "get_entries"; since?: string }
	| { id?: string; type: "get_tree" }
	| { id?: string; type: "get_last_assistant_text" }
	| { id?: string; type: "set_session_name"; name: string }

	// 消息
	| { id?: string; type: "get_messages" }

	// 可经 prompt 调用的命令
	| { id?: string; type: "get_commands" };

// ============================================================================
// 状态
// ============================================================================

export interface RpcSlashCommand {
	name: string;
	description?: string;
	source: "extension" | "prompt" | "skill";
	sourceInfo: SourceInfo;
}

export interface RpcSessionState {
	model?: Model;
	thinkingLevel: ModelThinkingLevel;
	isStreaming: boolean;
	isCompacting: boolean;
	steeringMode: "all" | "single";
	followUpMode: "all" | "single";
	sessionFile?: string;
	sessionId: string;
	sessionName?: string;
	autoCompactionEnabled: boolean;
	messageCount: number;
	pendingMessageCount: number;
}

// ============================================================================
// 响应（stdout）
// ============================================================================

export type RpcResponse =
	| { id?: string; type: "response"; command: "prompt"; success: true }
	| { id?: string; type: "response"; command: "steer"; success: true }
	| { id?: string; type: "response"; command: "follow_up"; success: true }
	| { id?: string; type: "response"; command: "abort"; success: true }
	| {
			id?: string;
			type: "response";
			command: "clear_queue";
			success: true;
			data: { steering: string[]; followUp: string[] };
	  }
	| { id?: string; type: "response"; command: "new_session"; success: true; data: { cancelled: boolean } }
	| { id?: string; type: "response"; command: "get_state"; success: true; data: RpcSessionState }
	| { id?: string; type: "response"; command: "set_model"; success: true; data: Model }
	| {
			id?: string;
			type: "response";
			command: "get_available_models";
			success: true;
			data: { models: readonly Model[] };
	  }
	| { id?: string; type: "response"; command: "set_thinking_level"; success: true }
	| {
			id?: string;
			type: "response";
			command: "get_available_thinking_levels";
			success: true;
			data: { levels: ModelThinkingLevel[] };
	  }
	| { id?: string; type: "response"; command: "set_steering_mode"; success: true }
	| { id?: string; type: "response"; command: "set_follow_up_mode"; success: true }
	| { id?: string; type: "response"; command: "compact"; success: true; data: CompactionResult }
	| { id?: string; type: "response"; command: "set_auto_compaction"; success: true }
	| { id?: string; type: "response"; command: "set_auto_retry"; success: true }
	| { id?: string; type: "response"; command: "abort_retry"; success: true }
	| { id?: string; type: "response"; command: "get_session_stats"; success: true; data: SessionStats }
	| { id?: string; type: "response"; command: "switch_session"; success: true; data: { cancelled: boolean } }
	| {
			id?: string;
			type: "response";
			command: "fork";
			success: true;
			data: { text: string | undefined; cancelled: boolean };
	  }
	| { id?: string; type: "response"; command: "clone"; success: true; data: { cancelled: boolean } }
	| {
			id?: string;
			type: "response";
			command: "get_fork_messages";
			success: true;
			data: { messages: Array<{ entryId: string; text: string }> };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_entries";
			success: true;
			data: { entries: SessionEntry[]; leafId: string | null };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_tree";
			success: true;
			data: { tree: SessionTreeNode[]; leafId: string | null };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_last_assistant_text";
			success: true;
			data: { text: string | null };
	  }
	| { id?: string; type: "response"; command: "set_session_name"; success: true }
	| {
			id?: string;
			type: "response";
			command: "get_messages";
			success: true;
			data: { messages: AgentMessage[] };
	  }
	| {
			id?: string;
			type: "response";
			command: "get_commands";
			success: true;
			data: { commands: RpcSlashCommand[] };
	  }
	| { id?: string; type: "response"; command: string; success: false; error: string };

export type RpcCommandType = RpcCommand["type"];
