import { TelemetryService } from "@njust-ai/telemetry"
import { beforeAll, describe, expect, it, vi } from "vitest"

import type { ApiHandler } from "../../../api"
import { asMock } from "../../../__tests__/helpers/asMock"
import { getEffectiveApiHistory } from "../../condense"
import type { ApiMessage } from "../../task-persistence/apiMessages"
import { mergeConsecutiveApiMessages } from "../../task/mergeConsecutiveApiMessages"
import { manageContext } from "../contextManager"
import { preprocessMessages } from "../preprocess"
import { compactToolResultContent } from "../toolResultBudget"
import { truncateConversation } from "../truncation"

vi.mock("vscode", () => ({}))

const TASK_TEXT = "Add filters to the dashboard, never touch the API"

function toolRound(id: number, name = "write_to_file", result = "ok"): ApiMessage[] {
	return [
		{
			role: "assistant",
			content: [{ type: "tool_use", id: `tool-${id}`, name, input: { path: `src/file${id}.ts` } }],
			ts: id * 10,
		},
		{
			role: "user",
			content: [{ type: "tool_result", tool_use_id: `tool-${id}`, content: result }],
			ts: id * 10 + 1,
		},
	]
}

function conversation(rounds: number, firstId = 1): ApiMessage[] {
	return Array.from({ length: rounds }, (_, i) => toolRound(firstId + i)).flat()
}

const task: ApiMessage = { role: "user", content: [{ type: "text", text: TASK_TEXT }], ts: 1 }

function createApi(summaries: string[]) {
	const createMessage = vi.fn(async function* () {
		yield { type: "text", text: summaries.shift() ?? "" }
	})
	return {
		createMessage,
		api: asMock<ApiHandler>({
			createMessage,
			countTokens: async () => 10,
			getModel: () => ({ id: "m", info: {} }),
		}),
	}
}

function options(messages: ApiMessage[], api: ApiHandler) {
	return {
		messages,
		apiHandler: api,
		totalTokens: 90_000,
		contextWindow: 100_000,
		maxTokens: 8_000,
		autoCondenseContext: true,
		autoCondenseContextPercent: 80,
		systemPrompt: "system",
		taskId: "task",
		profileThresholds: {},
		currentProfileId: "default",
	}
}

describe("context management keeps the information of the task", () => {
	beforeAll(() => {
		if (!TelemetryService.hasInstance()) TelemetryService.createInstance([])
	})

	it("never removes messages while preparing a nearly full context", () => {
		const messages = [task, ...conversation(20)]
		const result = preprocessMessages(messages, { contextPercent: 95, enableMicroCompact: true })
		expect(result.messages.map(({ ts }) => ts)).toEqual(messages.map(({ ts }) => ts))
	})

	it("lets the model summarize a conversation that changed files", async () => {
		const { api, createMessage } = createApi(["The summary"])
		const result = await manageContext(options([task, ...conversation(5)], api))

		expect(JSON.stringify(createMessage.mock.calls)).toContain(TASK_TEXT)
		expect(JSON.stringify(getEffectiveApiHistory(result.messages))).toContain("The summary")
	})

	it("sends the first summary again after the second one", async () => {
		const { api } = createApi(["First summary", "Second summary"])
		const first = await manageContext(options([task, ...conversation(5)], api))
		const second = await manageContext(options([...first.messages, ...conversation(5, 10)], api))

		const request = mergeConsecutiveApiMessages(getEffectiveApiHistory(second.messages))
		expect(request).toHaveLength(1)
		expect(JSON.stringify(request)).toMatch(/First summary.*Second summary/)
	})

	it("truncates the messages after a summary, not the condensed ones", () => {
		const condensed = [task, ...conversation(10)].map((msg) => ({ ...msg, condenseParent: "c" }))
		const summary: ApiMessage = { role: "user", content: "Summary", ts: 150, isSummary: true, condenseId: "c" }
		const messages = [...condensed, summary, ...conversation(10, 20)]

		const { messages: truncated, messagesRemoved } = truncateConversation(messages, 0.5, "task")
		const request = getEffectiveApiHistory(truncated).filter((msg) => !msg.isTruncationMarker)

		expect(messagesRemoved).toBeGreaterThanOrEqual(10)
		expect(request).toHaveLength(21 - messagesRemoved)
		expect(request[0]).toBe(summary)
	})

	it("frees enough space when most messages mention errors", () => {
		const messages = [
			task,
			...Array.from({ length: 10 }, (_, i) => toolRound(i + 1, "read_file", "error: x")).flat(),
		]
		expect(truncateConversation(messages, 0.5, "task").messagesRemoved).toBeGreaterThanOrEqual(10)
	})

	it("reduces the context when the provider rejects it, even below the estimated limit", async () => {
		const { api } = createApi(["Summary"])
		const result = await manageContext({
			...options([task, ...conversation(5)], api),
			totalTokens: 1_000,
			cacheReadTokens: 990,
			cacheAwareTotalTokens: 1_000,
			force: true,
		})
		expect(getEffectiveApiHistory(result.messages)).toHaveLength(1)
	})

	it("keeps the answers of the user when it clears old tool results", () => {
		const messages = [
			task,
			...toolRound(1, "ask_followup_question", "Use blue"),
			...Array.from({ length: 6 }, (_, i) => toolRound(i + 2, "read_file", "text")).flat(),
		]
		const { messages: result } = preprocessMessages(messages, {
			contextPercent: 10,
			enableMicroCompact: true,
			assistantTimestamps: [new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()],
		})
		expect(JSON.stringify(result[2])).toContain("Use blue")
		expect(JSON.stringify(result[4])).toContain("[Old tool result content cleared]")
	})

	it("replaces an image in an old tool result instead of cutting its data", () => {
		const content = [
			{ type: "text" as const, text: "Screenshot" },
			{
				type: "image" as const,
				source: { type: "base64" as const, media_type: "image/png" as const, data: "A".repeat(50_000) },
			},
		]
		expect(compactToolResultContent(content, "read_file", 2_000)).toBe("Screenshot\n[image omitted]")
		expect(compactToolResultContent(content, "read_file", 100_000)).toBe(content)
	})
})
