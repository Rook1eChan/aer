/**
 * RPC 客户端：启动一个 `--mode rpc` 子进程，并提供类型化调用。
 */

import { type ChildProcess, spawn } from "node:child_process";
import type { AgentMessage } from "@rook1echan/aer-agent";
import type { ImageContent, Model, ModelThinkingLevel } from "@rook1echan/aer-llm";
import type { SessionStats } from "../../agent-session/session.ts";
import type { CompactionResult } from "../../compaction/types.ts";
import type { SessionEntry, SessionTreeNode } from "../../session/types.ts";
import type { JsonAgentSessionEvent } from "../json-event.ts";
import { attachJsonlLineReader, serializeJsonLine } from "./jsonl.ts";
import type { RpcCommand, RpcResponse, RpcSessionState, RpcSlashCommand } from "./rpc-types.ts";

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

type RpcCommandBody = DistributiveOmit<RpcCommand, "id">;

export interface RpcClientOptions {
	/** CLI 入口路径；默认 `dist/main.js`。 */
	cliPath?: string;
	/** agent 的工作目录。 */
	cwd?: string;
	env?: Record<string, string>;
	provider?: string;
	model?: string;
	/** 附加 CLI 参数。 */
	args?: string[];
}

export type RpcEventListener = (event: JsonAgentSessionEvent) => void;

export class RpcClient {
	private process: ChildProcess | null = null;
	private stopReadingStdout: (() => void) | null = null;
	private eventListeners: RpcEventListener[] = [];
	private pendingRequests = new Map<
		string,
		{ resolve: (response: RpcResponse) => void; reject: (error: Error) => void }
	>();
	private requestId = 0;
	private stderr = "";
	private exitError: Error | null = null;
	private options: RpcClientOptions;

	constructor(options: RpcClientOptions = {}) {
		this.options = options;
	}

	/** 启动子进程。 */
	async start(): Promise<void> {
		if (this.process) throw new Error("Client already started");
		this.exitError = null;

		const cliPath = this.options.cliPath ?? "dist/main.js";
		const args = ["--mode", "rpc"];
		if (this.options.provider) args.push("--provider", this.options.provider);
		if (this.options.model) args.push("--model", this.options.model);
		if (this.options.args) args.push(...this.options.args);

		const childProcess = spawn("node", [cliPath, ...args], {
			cwd: this.options.cwd,
			env: { ...process.env, ...this.options.env },
			stdio: ["pipe", "pipe", "pipe"],
		});
		this.process = childProcess;

		childProcess.stderr?.on("data", (data) => {
			this.stderr += data.toString();
			process.stderr.write(data);
		});

		childProcess.once("exit", (code, signal) => {
			if (this.process !== childProcess) return;
			const error = this.createProcessExitError(code, signal);
			this.exitError = error;
			this.rejectPendingRequests(error);
		});
		childProcess.once("error", (error) => {
			if (this.process !== childProcess) return;
			const processError = new Error(`Agent process error: ${error.message}. Stderr: ${this.stderr}`);
			this.exitError = processError;
			this.rejectPendingRequests(processError);
		});
		childProcess.stdin?.on("error", (error) => {
			if (this.process !== childProcess) return;
			const stdinError =
				this.exitError ?? new Error(`Agent process stdin error: ${error.message}. Stderr: ${this.stderr}`);
			this.exitError = stdinError;
			this.rejectPendingRequests(stdinError);
		});

		this.stopReadingStdout = attachJsonlLineReader(childProcess.stdout!, (line) => {
			this.handleLine(line);
		});

		await new Promise((resolve) => setTimeout(resolve, 100));

		if (this.process.exitCode !== null) {
			const error = this.exitError ?? this.createProcessExitError(this.process.exitCode, this.process.signalCode);
			this.exitError = error;
			throw error;
		}
	}

	/** 停止子进程：先 SIGTERM，一秒后 SIGKILL。 */
	async stop(): Promise<void> {
		if (!this.process) return;

		this.stopReadingStdout?.();
		this.stopReadingStdout = null;
		this.process.kill("SIGTERM");

		await new Promise<void>((resolve) => {
			const timeout = setTimeout(() => {
				this.process?.kill("SIGKILL");
				resolve();
			}, 1000);
			this.process?.on("exit", () => {
				clearTimeout(timeout);
				resolve();
			});
		});

		this.process = null;
		this.pendingRequests.clear();
	}

	onEvent(listener: RpcEventListener): () => void {
		this.eventListeners.push(listener);
		return () => {
			const index = this.eventListeners.indexOf(listener);
			if (index !== -1) this.eventListeners.splice(index, 1);
		};
	}

	getStderr(): string {
		return this.stderr;
	}

	// =========================================================================
	// 命令
	// =========================================================================

	/** 发送提示；立即返回，用 `onEvent` 接收流式事件、`waitForIdle` 等待完成。 */
	async prompt(message: string, images?: ImageContent[]): Promise<void> {
		await this.send({ type: "prompt", message, images });
	}

	async steer(message: string, images?: ImageContent[]): Promise<void> {
		await this.send({ type: "steer", message, images });
	}

	async followUp(message: string, images?: ImageContent[]): Promise<void> {
		await this.send({ type: "follow_up", message, images });
	}

	async abort(): Promise<void> {
		await this.send({ type: "abort" });
	}

	async clearQueue(): Promise<{ steering: string[]; followUp: string[] }> {
		return this.getData(await this.send({ type: "clear_queue" }));
	}

	async newSession(parentSession?: string): Promise<{ cancelled: boolean }> {
		return this.getData(await this.send({ type: "new_session", parentSession }));
	}

	async getState(): Promise<RpcSessionState> {
		return this.getData(await this.send({ type: "get_state" }));
	}

	async setModel(provider: string, modelId: string): Promise<Model> {
		return this.getData(await this.send({ type: "set_model", provider, modelId }));
	}

	async getAvailableModels(): Promise<readonly Model[]> {
		return this.getData<{ models: readonly Model[] }>(await this.send({ type: "get_available_models" })).models;
	}

	async setThinkingLevel(level: ModelThinkingLevel): Promise<void> {
		await this.send({ type: "set_thinking_level", level });
	}

	async getAvailableThinkingLevels(): Promise<ModelThinkingLevel[]> {
		return this.getData<{ levels: ModelThinkingLevel[] }>(await this.send({ type: "get_available_thinking_levels" }))
			.levels;
	}

	async setSteeringMode(mode: "all" | "single"): Promise<void> {
		await this.send({ type: "set_steering_mode", mode });
	}

	async setFollowUpMode(mode: "all" | "single"): Promise<void> {
		await this.send({ type: "set_follow_up_mode", mode });
	}

	async compact(customInstructions?: string): Promise<CompactionResult> {
		return this.getData(await this.send({ type: "compact", customInstructions }));
	}

	async setAutoCompaction(enabled: boolean): Promise<void> {
		await this.send({ type: "set_auto_compaction", enabled });
	}

	async setAutoRetry(enabled: boolean): Promise<void> {
		await this.send({ type: "set_auto_retry", enabled });
	}

	async abortRetry(): Promise<void> {
		await this.send({ type: "abort_retry" });
	}

	async getSessionStats(): Promise<SessionStats> {
		return this.getData(await this.send({ type: "get_session_stats" }));
	}

	async switchSession(sessionPath: string): Promise<{ cancelled: boolean }> {
		return this.getData(await this.send({ type: "switch_session", sessionPath }));
	}

	async fork(entryId: string): Promise<{ text: string | undefined; cancelled: boolean }> {
		return this.getData(await this.send({ type: "fork", entryId }));
	}

	async clone(): Promise<{ cancelled: boolean }> {
		return this.getData(await this.send({ type: "clone" }));
	}

	async getForkMessages(): Promise<Array<{ entryId: string; text: string }>> {
		return this.getData<{ messages: Array<{ entryId: string; text: string }> }>(
			await this.send({ type: "get_fork_messages" }),
		).messages;
	}

	async getEntries(since?: string): Promise<{ entries: SessionEntry[]; leafId: string | null }> {
		return this.getData(await this.send({ type: "get_entries", since }));
	}

	async getTree(): Promise<{ tree: SessionTreeNode[]; leafId: string | null }> {
		return this.getData(await this.send({ type: "get_tree" }));
	}

	async getLastAssistantText(): Promise<string | null> {
		return this.getData<{ text: string | null }>(await this.send({ type: "get_last_assistant_text" })).text;
	}

	async setSessionName(name: string): Promise<void> {
		await this.send({ type: "set_session_name", name });
	}

	async getMessages(): Promise<AgentMessage[]> {
		return this.getData<{ messages: AgentMessage[] }>(await this.send({ type: "get_messages" })).messages;
	}

	async getCommands(): Promise<RpcSlashCommand[]> {
		return this.getData<{ commands: RpcSlashCommand[] }>(await this.send({ type: "get_commands" })).commands;
	}

	// =========================================================================
	// 辅助
	// =========================================================================

	/** 等待 agent 空闲：收到 `agent_settled` 事件或超时。 */
	waitForIdle(timeout = 60000): Promise<void> {
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				unsubscribe();
				reject(new Error(`Timeout waiting for agent to become idle. Stderr: ${this.stderr}`));
			}, timeout);
			const unsubscribe = this.onEvent((event) => {
				if (event.type === "agent_settled") {
					clearTimeout(timer);
					unsubscribe();
					resolve();
				}
			});
		});
	}

	/** 收集事件直到 agent 空闲。 */
	collectEvents(timeout = 60000): Promise<JsonAgentSessionEvent[]> {
		return new Promise((resolve, reject) => {
			const events: JsonAgentSessionEvent[] = [];
			const timer = setTimeout(() => {
				unsubscribe();
				reject(new Error(`Timeout collecting events. Stderr: ${this.stderr}`));
			}, timeout);
			const unsubscribe = this.onEvent((event) => {
				events.push(event);
				if (event.type === "agent_settled") {
					clearTimeout(timer);
					unsubscribe();
					resolve(events);
				}
			});
		});
	}

	async promptAndWait(message: string, images?: ImageContent[], timeout = 60000): Promise<JsonAgentSessionEvent[]> {
		const eventsPromise = this.collectEvents(timeout);
		await this.prompt(message, images);
		return eventsPromise;
	}

	// =========================================================================
	// 内部
	// =========================================================================

	private handleLine(line: string): void {
		try {
			const data = JSON.parse(line);
			if (data.type === "response" && data.id && this.pendingRequests.has(data.id)) {
				const pending = this.pendingRequests.get(data.id)!;
				this.pendingRequests.delete(data.id);
				pending.resolve(data as RpcResponse);
				return;
			}
			for (const listener of this.eventListeners) listener(data as JsonAgentSessionEvent);
		} catch {
			// 非 JSON 行忽略；协议要求 stdout 只有 JSONL。
		}
	}

	private createProcessExitError(code: number | null, signal: NodeJS.Signals | null): Error {
		return new Error(`Agent process exited (code=${code} signal=${signal}). Stderr: ${this.stderr}`);
	}

	private rejectPendingRequests(error: Error): void {
		for (const pending of this.pendingRequests.values()) pending.reject(error);
		this.pendingRequests.clear();
	}

	private async send(command: RpcCommandBody): Promise<RpcResponse> {
		const childProcess = this.process;
		const stdin = childProcess?.stdin;
		if (!childProcess || !stdin) throw new Error("Client not started");
		if (this.exitError) throw this.exitError;
		if (childProcess.exitCode !== null) {
			const error = this.createProcessExitError(childProcess.exitCode, childProcess.signalCode);
			this.exitError = error;
			throw error;
		}
		if (stdin.destroyed || !stdin.writable) {
			const error = new Error(`Agent process stdin is not writable. Stderr: ${this.stderr}`);
			this.exitError = error;
			throw error;
		}

		const id = `req_${++this.requestId}`;
		const fullCommand = { ...command, id } as RpcCommand;

		return new Promise((resolve, reject) => {
			const timeout = setTimeout(() => {
				this.pendingRequests.delete(id);
				reject(new Error(`Timeout waiting for response to ${command.type}. Stderr: ${this.stderr}`));
			}, 30000);

			this.pendingRequests.set(id, {
				resolve: (response) => {
					clearTimeout(timeout);
					resolve(response);
				},
				reject: (error) => {
					clearTimeout(timeout);
					reject(error);
				},
			});

			try {
				stdin.write(serializeJsonLine(fullCommand));
			} catch (error: unknown) {
				const writeError = error instanceof Error ? error : new Error(String(error));
				const pending = this.pendingRequests.get(id);
				this.pendingRequests.delete(id);
				pending?.reject(writeError);
			}
		});
	}

	private getData<T>(response: RpcResponse): T {
		if (!response.success) {
			const errorResponse = response as Extract<RpcResponse, { success: false }>;
			throw new Error(errorResponse.error);
		}
		const successResponse = response as Extract<RpcResponse, { success: true; data: unknown }>;
		return successResponse.data as T;
	}
}
