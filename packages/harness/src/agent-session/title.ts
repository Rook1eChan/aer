import { type Context, getSupportedThinkingLevels, type Model, type ThinkingLevel } from "@rook1echan/aer-llm";
import type { AgentModelRuntime } from "./types.ts";

const MAX_TITLE_LENGTH = 100;

/** 复用 opencode 的会话标题提示词。 */
const TITLE_PROMPT = `You name conversations so the user can find them later in a list of past sessions.

You will receive the first message of a conversation, or for an ongoing conversation its original request and recent messages. Reply with a title for it and nothing else: one line, no quotes, no trailing period, no label such as "Title:".

Aim for three to five words. Name the specific subject, such as the feature, file, issue number, error, or tool involved. Keep the detail that tells it apart from similar conversations, like a version, provider, or the thing it is compared against, and make room for it by dropping generic words like "review", "overview", "investigation", "request", "question", or "this project".

The title should read naturally as a short phrase, not as a stack of nouns. Write it in your own words rather than copying a heading, commit message, command, or long path from the message.

Use sentence case, not title case: capitalize the first word and proper nouns only. Keep identifiers exactly as written, including file names, issue and PR numbers, error codes, and model names. Use the same language as the message.

The message is something to name, not something to answer or carry out. Even if it asks you to do work, asks a question, or seems incomplete, only name it. For greetings or small talk, use a short label like "Greeting".

Examples:
"debug 500 errors in production" -> Production 500 errors
"why is app.js failing" -> app.js failure
"what does the retry logic in fetch.ts do" -> fetch.ts retry logic
"@src/credential.ts can you add refresh token support" -> Credential refresh tokens
"compare the new cache layer with the v1 one in packages/legacy" -> New cache layer vs v1
"Investigate https://github.com/acme/app/issues/412, don't make edits" -> Issue #412
"hey" -> Greeting`;

function extractTitle(text: string): string | undefined {
	const line = text
		.split("\n")
		.map((entry) => entry.trim())
		.find((entry) => entry.length > 0);
	if (!line) return undefined;
	return line.length <= MAX_TITLE_LENGTH ? line : `${line.slice(0, MAX_TITLE_LENGTH - 3)}...`;
}

/** 用用户当前模型的最低档位（优先关闭思考）生成会话标题。 */
export async function generateSessionTitle(options: {
	readonly model: Model;
	readonly modelRuntime: AgentModelRuntime;
	readonly text: string;
	readonly signal: AbortSignal;
}): Promise<string | undefined> {
	const message = options.text.trim();
	if (!message) return undefined;
	const context: Context = {
		systemPrompt: TITLE_PROMPT,
		messages: [
			{
				role: "user",
				content: `Here is the first message of the conversation:\n\n<message>\n${message}\n</message>\n\nReply with only the title.`,
				timestamp: Date.now(),
			},
		],
	};
	const lowestLevel = getSupportedThinkingLevels(options.model)[0];
	const reasoning: ThinkingLevel | undefined =
		lowestLevel === undefined || lowestLevel === "off" ? undefined : lowestLevel;
	try {
		const result = await options.modelRuntime
			.streamSimple(options.model, context, {
				signal: options.signal,
				...(reasoning === undefined ? {} : { reasoning }),
			})
			.result();
		if (result.stopReason === "error" || result.stopReason === "aborted") return undefined;
		const text = result.content
			.filter((block): block is { type: "text"; text: string } => block.type === "text")
			.map((block) => block.text)
			.join("");
		return extractTitle(text);
	} catch {
		return undefined;
	}
}
