// npx vitest src/core/condense/__tests__/condense.spec.ts

import { describe, it, expect, beforeEach } from "vitest"

import { Anthropic } from "@anthropic-ai/sdk"
import type { ModelInfo } from "@njust-ai/types"
import { TelemetryService } from "@njust-ai/telemetry"

import { BaseProvider } from "../../../api/providers/base-provider"
import { ApiMessage } from "../../task-persistence/apiMessages"
import {
	summarizeConversation,
	getMessagesSinceLastSummary,
	getEffectiveApiHistory,
	extractCommandBlocks,
	toolUseToText,
	toolResultToText,
	convertToolBlocksToText,
	transformMessagesForCondensing,
	injectSyntheticToolResults,
	cleanupAfterTruncation,
} from "../index"

// Create a mock ApiHandler for testing
class MockApiHandler extends BaseProvider {
	createMessage(): any {
		// Mock implementation for testing - returns an async iterable stream
		const mockStream = {
			async *[Symbol.asyncIterator]() {
				yield { type: "text", text: "Mock summary of the conversation" }
				yield { type: "usage", inputTokens: 100, outputTokens: 50, totalCost: 0.01 }
			},
		}
		return mockStream
	}

	getModel(): { id: string; info: ModelInfo } {
		return {
			id: "test-model",
			info: {
				contextWindow: 100000,
				maxTokens: 50000,
				supportsPromptCache: true,
				supportsImages: false,
				inputPrice: 0,
				outputPrice: 0,
				description: "Test model",
			},
		}
	}

	override async countTokens(content: Array<Anthropic.Messages.ContentBlockParam>): Promise<number> {
		// Simple token counting for testing
		let tokens = 0
		for (const block of content) {
			if (block.type === "text") {
				tokens += Math.ceil(block.text.length / 4) // Rough approximation
			}
		}
		return tokens
	}
}

const mockApiHandler = new MockApiHandler()
const taskId = "test-task-id"

describe("Condense", () => {
	beforeEach(() => {
		if (!TelemetryService.hasInstance()) {
			TelemetryService.createInstance([])
		}
	})

	describe("tool block text conversion", () => {
		it("formats tool_use input objects as readable key value text", () => {
			const result = toolUseToText({
				type: "tool_use",
				id: "tool-1",
				name: "read_file",
				input: { path: "src/app.ts", options: { encoding: "utf8" } },
			})

			expect(result).toContain("[Tool Use: read_file]")
			expect(result).toContain("path: src/app.ts")
			expect(result).toContain('"encoding": "utf8"')
		})

		it("formats string and empty tool_result content", () => {
			expect(
				toolResultToText({
					type: "tool_result",
					tool_use_id: "tool-1",
					content: "done",
					is_error: true,
				}),
			).toBe("[Tool Result (Error)]\ndone")

			expect(
				toolResultToText({
					type: "tool_result",
					tool_use_id: "tool-2",
				} as Anthropic.Messages.ToolResultBlockParam),
			).toBe("[Tool Result]")
		})

		it("converts only tool blocks inside array content", () => {
			const converted = convertToolBlocksToText([
				{ type: "text", text: "before" },
				{ type: "tool_use", id: "tool-1", name: "read_file", input: { path: "a.ts" } },
				{ type: "tool_result", tool_use_id: "tool-1", content: [{ type: "text", text: "file" }] },
			])

			expect(converted).toEqual([
				{ type: "text", text: "before" },
				{ type: "text", text: "[Tool Use: read_file]\npath: a.ts" },
				{ type: "text", text: "[Tool Result]\nfile" },
			])
			expect(convertToolBlocksToText("plain text")).toBe("plain text")
		})

		it("transforms each message without mutating non-tool content", () => {
			const messages = [
				{ role: "user", content: "plain" },
				{
					role: "assistant",
					content: [{ type: "tool_use" as const, id: "tool-1", name: "list_files", input: "" }],
				},
			]

			const transformed = transformMessagesForCondensing(messages)

			expect(transformed[0]).toEqual(messages[0])
			expect(transformed[1]?.content).toEqual([{ type: "text", text: "[Tool Use: list_files]\n" }])
			expect(transformed[1]).not.toBe(messages[1])
		})
	})

	describe("injectSyntheticToolResults", () => {
		it("appends one synthetic user message for orphan assistant tool_use blocks", () => {
			const messages: ApiMessage[] = [
				{
					role: "assistant",
					ts: 10,
					content: [
						{ type: "tool_use", id: "tool-1", name: "read_file", input: { path: "a.ts" } },
						{ type: "tool_use", id: "tool-2", name: "list_files", input: {} },
					],
				},
			]

			const result = injectSyntheticToolResults(messages)

			expect(result).toHaveLength(2)
			expect(result[1]).toMatchObject({ role: "user", ts: 11 })
			expect(result[1]?.content).toEqual([
				{
					type: "tool_result",
					tool_use_id: "tool-1",
					content: "Context condensation triggered. Tool execution deferred.",
				},
				{
					type: "tool_result",
					tool_use_id: "tool-2",
					content: "Context condensation triggered. Tool execution deferred.",
				},
			])
		})

		it("returns the original array when every tool_use has a result", () => {
			const messages: ApiMessage[] = [
				{
					role: "assistant",
					content: [{ type: "tool_use", id: "tool-1", name: "read_file", input: { path: "a.ts" } }],
				},
				{
					role: "user",
					content: [{ type: "tool_result", tool_use_id: "tool-1", content: "ok" }],
				},
			]

			expect(injectSyntheticToolResults(messages)).toBe(messages)
		})
	})

	describe("cleanupAfterTruncation", () => {
		it("clears parent references whose summary or truncation marker no longer exists", () => {
			const messages: ApiMessage[] = [
				{ role: "user", content: "kept summary", isSummary: true, condenseId: "summary-1" },
				{
					role: "assistant",
					content: "still condensed",
					condenseParent: "summary-1",
					truncationParent: "missing-truncation",
				},
				{ role: "user", content: "restored", condenseParent: "missing-summary" },
			]

			const result = cleanupAfterTruncation(messages)

			expect(result[1]?.condenseParent).toBe("summary-1")
			expect(result[1]?.truncationParent).toBeUndefined()
			expect(result[2]?.condenseParent).toBeUndefined()
		})

		it("returns an empty array for empty history", () => {
			expect(cleanupAfterTruncation([])).toEqual([])
		})
	})

	describe("extractCommandBlocks", () => {
		it("should extract command blocks from string content", () => {
			const message: ApiMessage = {
				role: "user",
				content: "Some text [SLASH-COMMAND: prr]/prr #123[END SLASH-COMMAND] more text",
			}

			const result = extractCommandBlocks(message)
			expect(result).toBe("[SLASH-COMMAND: prr]/prr #123[END SLASH-COMMAND]")
		})

		it("should extract multiple command blocks", () => {
			const message: ApiMessage = {
				role: "user",
				content:
					"[SLASH-COMMAND: prr]/prr #123[END SLASH-COMMAND] text [SLASH-COMMAND: mode]/mode code[END SLASH-COMMAND]",
			}

			const result = extractCommandBlocks(message)
			expect(result).toBe(
				"[SLASH-COMMAND: prr]/prr #123[END SLASH-COMMAND]\n[SLASH-COMMAND: mode]/mode code[END SLASH-COMMAND]",
			)
		})

		it("should extract command blocks from array content", () => {
			const message: ApiMessage = {
				role: "user",
				content: [
					{ type: "text", text: "Some user text" },
					{ type: "text", text: "[SLASH-COMMAND: prr]Help content[END SLASH-COMMAND]" },
				],
			}

			const result = extractCommandBlocks(message)
			expect(result).toBe("[SLASH-COMMAND: prr]Help content[END SLASH-COMMAND]")
		})

		it("should return empty string when no command blocks found", () => {
			const message: ApiMessage = {
				role: "user",
				content: "Just regular text without commands",
			}

			const result = extractCommandBlocks(message)
			expect(result).toBe("")
		})

		it("should handle multiline command blocks", () => {
			const message: ApiMessage = {
				role: "user",
				content: `[SLASH-COMMAND: prr]
Line 1
Line 2
[END SLASH-COMMAND]`,
			}

			const result = extractCommandBlocks(message)
			expect(result).toContain("Line 1")
			expect(result).toContain("Line 2")
		})
	})

	describe("summarizeConversation", () => {
		it("should create a summary message with role user (fresh start model)", async () => {
			const messages: ApiMessage[] = [
				{ role: "user", content: "First message with /prr command content" },
				{ role: "assistant", content: "Second message" },
				{ role: "user", content: "Third message" },
				{ role: "assistant", content: "Fourth message" },
				{ role: "user", content: "Fifth message" },
				{ role: "assistant", content: "Sixth message" },
				{ role: "user", content: "Seventh message" },
				{ role: "assistant", content: "Eighth message" },
				{ role: "user", content: "Ninth message" },
			]

			const result = await summarizeConversation({
				messages,
				apiHandler: mockApiHandler,
				systemPrompt: "System prompt",
				taskId,
				isAutomaticTrigger: false,
			})

			// Verify we have a summary message with role "user" (fresh start model)
			const summaryMessage = result.messages.find((msg) => msg.isSummary)
			expect(summaryMessage).toBeTruthy()
			expect(summaryMessage!.role).toBe("user")
			expect(Array.isArray(summaryMessage!.content)).toBe(true)
			const contentArray = summaryMessage!.content as any[]
			expect(contentArray.some((b) => b.type === "text")).toBe(true)
			// Should NOT have reasoning blocks (no longer needed for user messages)
			expect(contentArray.some((b) => b.type === "reasoning")).toBe(false)

			// Fresh start model: effective history should only contain the summary
			const effectiveHistory = getEffectiveApiHistory(result.messages)
			expect(effectiveHistory.length).toBe(1)
			expect(effectiveHistory[0].isSummary).toBe(true)
			expect(effectiveHistory[0].role).toBe("user")
		})

		it("should tag ALL messages with condenseParent", async () => {
			const messages: ApiMessage[] = [
				{ role: "user", content: "First message with /prr command content" },
				{ role: "assistant", content: "Second message" },
				{ role: "user", content: "Third message" },
				{ role: "assistant", content: "Fourth message" },
				{ role: "user", content: "Fifth message" },
			]

			const result = await summarizeConversation({
				messages,
				apiHandler: mockApiHandler,
				systemPrompt: "System prompt",
				taskId,
				isAutomaticTrigger: false,
			})

			// All original messages should be tagged with condenseParent
			const taggedMessages = result.messages.filter((msg) => !msg.isSummary)
			expect(taggedMessages.length).toBe(messages.length)
			for (const msg of taggedMessages) {
				expect(msg.condenseParent).toBeDefined()
			}
		})

		it("should preserve [SLASH-COMMAND] blocks in the summary", async () => {
			const messages: ApiMessage[] = [
				{
					role: "user",
					content: [
						{ type: "text", text: "Some user text" },
						{ type: "text", text: "[SLASH-COMMAND: prr]Help content[END SLASH-COMMAND]" },
					],
				},
				{ role: "assistant", content: "Second message" },
				{ role: "user", content: "Third message" },
				{ role: "assistant", content: "Fourth message" },
				{ role: "user", content: "Fifth message" },
				{ role: "assistant", content: "Sixth message" },
				{ role: "user", content: "Seventh message" },
				{ role: "assistant", content: "Eighth message" },
				{ role: "user", content: "Ninth message" },
			]

			const result = await summarizeConversation({
				messages,
				apiHandler: mockApiHandler,
				systemPrompt: "System prompt",
				taskId,
				isAutomaticTrigger: false,
			})

			const summaryMessage = result.messages.find((msg) => msg.isSummary)
			expect(summaryMessage).toBeTruthy()

			const contentArray = summaryMessage!.content as any[]
			// Summary content is split into separate text blocks:
			// - First block: "## Conversation Summary\n..."
			// - Second block: "[SYSTEM-REMINDER]..." with command blocks
			expect(contentArray).toHaveLength(2)
			expect(contentArray[0].text).toContain("## Conversation Summary")
			expect(contentArray[1].text).toContain("[SLASH-COMMAND: prr]")
			expect(contentArray[1].text).toContain("[SYSTEM-REMINDER]")
			expect(contentArray[1].text).toContain("Active Workflows")
		})

		it("should handle complex first message content", async () => {
			const complexContent: Anthropic.Messages.ContentBlockParam[] = [
				{ type: "text", text: "/mode code" },
				{ type: "text", text: "Additional context from the user" },
			]

			const messages: ApiMessage[] = [
				{ role: "user", content: complexContent },
				{ role: "assistant", content: "Switching to code mode" },
				{ role: "user", content: "Write a function" },
				{ role: "assistant", content: "Here's the function" },
				{ role: "user", content: "Add error handling" },
				{ role: "assistant", content: "Added error handling" },
				{ role: "user", content: "Add tests" },
				{ role: "assistant", content: "Tests added" },
				{ role: "user", content: "Perfect!" },
			]

			const result = await summarizeConversation({
				messages,
				apiHandler: mockApiHandler,
				systemPrompt: "System prompt",
				taskId,
				isAutomaticTrigger: false,
			})

			// Effective history should contain only the summary (fresh start)
			const effectiveHistory = getEffectiveApiHistory(result.messages)
			expect(effectiveHistory).toHaveLength(1)
			expect(effectiveHistory[0].isSummary).toBe(true)
			expect(effectiveHistory[0].role).toBe("user")
		})

		it("sends thinking back with the tool calls it belongs to, like the main conversation", async () => {
			const thinking = { type: "thinking" as const, thinking: "Look first", signature: "sig" }
			const messages: ApiMessage[] = [
				{ role: "user", content: "Read it" },
				{ role: "assistant", content: [thinking, { type: "tool_use", id: "t", name: "read", input: {} }] },
				{ role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "done" }] },
			]
			const sentContent = async (replays: boolean) => {
				const handler = Object.assign(new MockApiHandler(), { replaysThinkingBlocks: () => replays })
				const createMessage = vi.spyOn(handler, "createMessage")
				await summarizeConversation({
					messages,
					apiHandler: handler,
					systemPrompt: "system",
					taskId,
					isAutomaticTrigger: false,
					metadata: { taskId, tools: [{ type: "function", function: { name: "read" } }] },
				})
				return JSON.stringify(createMessage.mock.calls[0])
			}

			expect(await sentContent(true)).toContain("Look first")
			expect(await sentContent(false)).not.toContain("Look first")
		})

		it("should return error when not enough messages to summarize", async () => {
			const messages: ApiMessage[] = [{ role: "user", content: "Only one message" }]

			const result = await summarizeConversation({
				messages,
				apiHandler: mockApiHandler,
				systemPrompt: "System prompt",
				taskId,
				isAutomaticTrigger: false,
			})

			// Should return an error since we have only 1 message
			expect(result.error).toBeDefined()
			expect(result.messages).toEqual(messages) // Original messages unchanged
			expect(result.summary).toBe("")
		})

		it("should not summarize messages that already contain a recent summary with no new messages", async () => {
			const messages: ApiMessage[] = [
				{ role: "user", content: "First message with /command" },
				{ role: "user", content: "Previous summary", isSummary: true },
			]

			const result = await summarizeConversation({
				messages,
				apiHandler: mockApiHandler,
				systemPrompt: "System prompt",
				taskId,
				isAutomaticTrigger: false,
			})

			// Should return an error due to recent summary with no substantial messages after
			expect(result.error).toBeDefined()
			expect(result.messages).toEqual(messages)
			expect(result.summary).toBe("")
		})

		it("should handle empty summary from API gracefully", async () => {
			// Mock handler that returns empty summary
			class EmptyMockApiHandler extends MockApiHandler {
				override createMessage(): any {
					const mockStream = {
						async *[Symbol.asyncIterator]() {
							yield { type: "text", text: "" }
							yield { type: "usage", inputTokens: 100, outputTokens: 0, totalCost: 0.01 }
						},
					}
					return mockStream
				}
			}

			const emptyHandler = new EmptyMockApiHandler()
			const messages: ApiMessage[] = [
				{ role: "user", content: "First message" },
				{ role: "assistant", content: "Second" },
				{ role: "user", content: "Third" },
				{ role: "assistant", content: "Fourth" },
				{ role: "user", content: "Fifth" },
				{ role: "assistant", content: "Sixth" },
				{ role: "user", content: "Seventh" },
			]

			const result = await summarizeConversation({
				messages,
				apiHandler: emptyHandler,
				systemPrompt: "System prompt",
				taskId,
				isAutomaticTrigger: false,
			})

			expect(result.error).toBeDefined()
			expect(result.messages).toEqual(messages)
			expect(result.cost).toBeGreaterThan(0)
		})
	})

	describe("getEffectiveApiHistory", () => {
		it("should return only summary when summary exists (fresh start)", () => {
			const condenseId = "test-condense-id"
			const messages: ApiMessage[] = [
				{ role: "user", content: "First", condenseParent: condenseId },
				{ role: "assistant", content: "Second", condenseParent: condenseId },
				{ role: "user", content: "Third", condenseParent: condenseId },
				{
					role: "user",
					content: [{ type: "text", text: "Summary content" }],
					isSummary: true,
					condenseId,
				},
			]

			const result = getEffectiveApiHistory(messages)

			expect(result).toHaveLength(1)
			expect(result[0].isSummary).toBe(true)
		})

		it("should include messages after summary in fresh start model", () => {
			const condenseId = "test-condense-id"
			const messages: ApiMessage[] = [
				{ role: "user", content: "First", condenseParent: condenseId },
				{ role: "assistant", content: "Second", condenseParent: condenseId },
				{
					role: "user",
					content: [{ type: "text", text: "Summary content" }],
					isSummary: true,
					condenseId,
				},
				{ role: "assistant", content: "New response after summary" },
				{ role: "user", content: "New user message" },
			]

			const result = getEffectiveApiHistory(messages)

			expect(result).toHaveLength(3)
			expect(result[0].isSummary).toBe(true)
			expect(result[1].content).toBe("New response after summary")
			expect(result[2].content).toBe("New user message")
		})

		it("should return all messages when no summary exists", () => {
			const messages: ApiMessage[] = [
				{ role: "user", content: "First" },
				{ role: "assistant", content: "Second" },
				{ role: "user", content: "Third" },
			]

			const result = getEffectiveApiHistory(messages)

			expect(result).toEqual(messages)
		})

		it("should restore messages when summary is deleted (rewind)", () => {
			// After rewind, summary is deleted but condenseParent tags remain as orphans
			// The cleanupAfterTruncation function would normally clear these,
			// but even without cleanup, getEffectiveApiHistory should handle orphaned tags
			const orphanedCondenseId = "deleted-summary-id"
			const messages: ApiMessage[] = [
				{ role: "user", content: "First", condenseParent: orphanedCondenseId },
				{ role: "assistant", content: "Second", condenseParent: orphanedCondenseId },
				{ role: "user", content: "Third", condenseParent: orphanedCondenseId },
				// Summary was deleted - no isSummary message exists
			]

			const result = getEffectiveApiHistory(messages)

			// With no summary, all messages should be included (orphaned condenseParent is ignored)
			expect(result).toHaveLength(3)
		})
	})

	describe("getMessagesSinceLastSummary", () => {
		it("should return all messages when no summary exists", () => {
			const messages: ApiMessage[] = [
				{ role: "user", content: "First message" },
				{ role: "assistant", content: "Second message" },
				{ role: "user", content: "Third message" },
			]

			const result = getMessagesSinceLastSummary(messages)
			expect(result).toEqual(messages)
		})

		it("should return messages since last summary including the summary", () => {
			const messages: ApiMessage[] = [
				{ role: "user", content: "First message" },
				{ role: "assistant", content: "Second message" },
				{ role: "user", content: "Summary content", isSummary: true },
				{ role: "assistant", content: "Message after summary" },
				{ role: "user", content: "Final message" },
			]

			const result = getMessagesSinceLastSummary(messages)

			expect(result[0]).toEqual(messages[2]) // The summary
			expect(result[1]).toEqual(messages[3])
			expect(result[2]).toEqual(messages[4])
		})

		it("should handle multiple summaries and return from the last one", () => {
			const messages: ApiMessage[] = [
				{ role: "user", content: "First message" },
				{ role: "user", content: "First summary", isSummary: true },
				{ role: "assistant", content: "Middle message" },
				{ role: "user", content: "Second summary", isSummary: true },
				{ role: "assistant", content: "Recent message" },
				{ role: "user", content: "Final message" },
			]

			const result = getMessagesSinceLastSummary(messages)

			expect(result[0]).toEqual(messages[3]) // Second summary
			expect(result[1]).toEqual(messages[4])
			expect(result[2]).toEqual(messages[5])
		})
	})
})
