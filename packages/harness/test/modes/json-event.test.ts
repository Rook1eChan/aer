import type { AssistantMessage } from "@rook1echan/aer-llm";
import { describe, expect, it } from "vitest";
import type { AgentSessionEvent } from "../../src/agent-session/events.ts";
import { toJsonEvent } from "../../src/modes/json-event.ts";
import { assistantMessage, usage } from "../compaction/fixtures.ts";

function updateEvent(
	assistantMessageEvent: Extract<AgentSessionEvent, { type: "message_update" }>["assistantMessageEvent"],
	message: AssistantMessage = assistantMessage("hi"),
): AgentSessionEvent {
	return { type: "message_update", message, assistantMessageEvent } as AgentSessionEvent;
}

describe("toJsonEvent", () => {
	it("drops the cumulative partial and keeps usage", () => {
		const partial = assistantMessage("hi");
		const event = toJsonEvent(updateEvent({ type: "text_delta", contentIndex: 0, delta: "h", partial })) as Extract<
			ReturnType<typeof toJsonEvent>,
			{ type: "message_update" }
		>;

		expect(event.usage).toEqual(partial.usage);
		expect(event.assistantMessageEvent).not.toHaveProperty("partial");
		expect(event.assistantMessageEvent).toMatchObject({ type: "text_delta", delta: "h" });
	});

	it("adds tool call id and name to toolcall_start", () => {
		const partial = assistantMessage("", {
			toolCalls: [{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "x" } }],
		});
		const event = toJsonEvent(updateEvent({ type: "toolcall_start", contentIndex: 1, partial })) as Extract<
			ReturnType<typeof toJsonEvent>,
			{ type: "message_update" }
		>;

		expect(event.assistantMessageEvent).toMatchObject({
			type: "toolcall_start",
			contentIndex: 1,
			id: "call-1",
			toolName: "read",
		});
	});

	it("rejects toolcall_start pointing at a non-tool content", () => {
		const partial = assistantMessage("text");
		expect(() => toJsonEvent(updateEvent({ type: "toolcall_start", contentIndex: 0, partial }))).toThrow(
			"is not a tool call",
		);
	});

	it("keeps non message_update events unchanged", () => {
		const event: AgentSessionEvent = { type: "agent_settled" };
		expect(toJsonEvent(event)).toEqual(event);
	});

	it("uses assistant usage in message_update", () => {
		const message = assistantMessage("x", { usage: usage(42) });
		const event = toJsonEvent(
			updateEvent({ type: "text_start", contentIndex: 0, partial: message }, message),
		) as Extract<ReturnType<typeof toJsonEvent>, { type: "message_update" }>;

		expect(event.usage.totalTokens).toBe(42);
	});
});
