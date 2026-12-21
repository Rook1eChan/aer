/**
 * 单次运行模式：发送提示，输出结果，然后退出。
 *
 * 用于：
 * - `aer -p "prompt"`：只输出最终文本
 * - `aer --mode json "prompt"`：输出 JSON 事件流
 */

import type { AssistantMessage, ImageContent } from "@rook1echan/aer-llm";
import type { AgentSessionRuntime } from "../agent-session/runtime.ts";
import { flushRawStdout, waitForRawStdoutBackpressure, writeRawStdout } from "../output-guard.ts";
import { killTrackedDetachedChildren } from "../tools/support/shell.ts";
import { toJsonEvent } from "./json-event.ts";

export interface PrintModeOptions {
	/** text 只输出最终回答，json 输出全部事件。 */
	mode: "text" | "json";
	/** 首条消息之后继续发送的提示。 */
	messages?: string[];
	/** 首条消息，可包含图片。 */
	initialMessage?: string;
	initialImages?: ImageContent[];
}

/** 运行单次模式；返回进程退出码。 */
export async function runPrintMode(runtimeHost: AgentSessionRuntime, options: PrintModeOptions): Promise<number> {
	const { mode, messages = [], initialMessage, initialImages } = options;
	let exitCode = 0;
	let session = runtimeHost.session;
	let unsubscribe: (() => void) | undefined;
	let unsubscribeBackpressure: (() => void) | undefined;
	let disposed = false;
	const signalCleanupHandlers: Array<() => void> = [];

	const disposeRuntime = async (): Promise<void> => {
		if (disposed) return;
		disposed = true;
		unsubscribe?.();
		unsubscribeBackpressure?.();
		await runtimeHost.dispose();
	};

	const registerSignalHandlers = (): void => {
		const signals: NodeJS.Signals[] = ["SIGTERM"];
		if (process.platform !== "win32") signals.push("SIGHUP");

		for (const signal of signals) {
			const handler = () => {
				killTrackedDetachedChildren();
				void disposeRuntime().finally(() => {
					process.exit(signal === "SIGHUP" ? 129 : 143);
				});
			};
			process.on(signal, handler);
			signalCleanupHandlers.push(() => process.off(signal, handler));
		}
	};

	registerSignalHandlers();

	runtimeHost.setRebindSession(async () => {
		await rebindSession();
	});

	const rebindSession = async (): Promise<void> => {
		session = runtimeHost.session;
		await session.bindExtensions();

		unsubscribe?.();
		unsubscribeBackpressure?.();
		unsubscribe = session.subscribe((event) => {
			if (mode === "json") writeRawStdout(`${JSON.stringify(toJsonEvent(event))}\n`);
		});
		// 管道消费变慢时暂停事件处理，避免协议输出在内存里堆积。
		unsubscribeBackpressure =
			mode === "json"
				? session.agent.subscribe(async () => {
						await waitForRawStdoutBackpressure();
					})
				: undefined;
	};

	try {
		if (mode === "json") {
			const header = session.sessionManager.getHeader();
			if (header) writeRawStdout(`${JSON.stringify(header)}\n`);
		}

		await rebindSession();

		if (initialMessage) {
			await session.prompt(initialMessage, { images: initialImages });
		}

		for (const message of messages) {
			await session.prompt(message);
		}

		if (mode === "text") {
			const state = session.state;
			const lastMessage = state.messages[state.messages.length - 1];

			if (lastMessage?.role === "assistant") {
				const assistantMsg = lastMessage as AssistantMessage;
				if (assistantMsg.stopReason === "error" || assistantMsg.stopReason === "aborted") {
					console.error(assistantMsg.errorMessage || `Request ${assistantMsg.stopReason}`);
					exitCode = 1;
				} else {
					for (const content of assistantMsg.content) {
						if (content.type === "text") writeRawStdout(`${content.text}\n`);
					}
				}
			}
		}

		return exitCode;
	} catch (error: unknown) {
		console.error(error instanceof Error ? error.message : String(error));
		return 1;
	} finally {
		for (const cleanup of signalCleanupHandlers) cleanup();
		await disposeRuntime();
		await flushRawStdout();
	}
}
