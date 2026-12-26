import { describe, expect, it, vi } from "vitest"
import { AskDispatcher } from "../ask-dispatcher.js"
import type { AskDispatcherOptions } from "../ask-dispatcher.js"
import { asMock } from "../../../../../src/__tests__/helpers/asMock.js"

describe("API retry confirmation", () => {
	it("declines manual retries in non-interactive mode instead of claiming a retry", async () => {
		const output = vi.fn()
		const sendMessage = vi.fn()
		const dispatcher = new AskDispatcher(
			asMock<AskDispatcherOptions>({
				outputManager: { output, markDisplayed: vi.fn() },
				promptManager: {},
				sendMessage,
				nonInteractive: true,
				exitOnError: false,
			}),
		)
		const result = await dispatcher.handleAsk({
			id: "failure",
			ts: 1,
			type: "ask",
			ask: "api_req_failed",
			text: "Unauthorized",
			partial: false,
		})
		expect(result.response).toBe("noButtonClicked")
		expect(sendMessage).toHaveBeenCalledWith({ type: "askResponse", askResponse: "noButtonClicked" })
		expect(output.mock.calls.flat().join(" ")).not.toContain("[retrying api request]")
	})
})

describe("mistake limit", () => {
	it("does not go on by itself in non-interactive mode", async () => {
		const output = vi.fn()
		const sendMessage = vi.fn()
		const dispatcher = new AskDispatcher(
			asMock<AskDispatcherOptions>({
				outputManager: { output, markDisplayed: vi.fn() },
				promptManager: {},
				sendMessage,
				nonInteractive: true,
			}),
		)
		const result = await dispatcher.handleAsk({
			id: "limit",
			ts: 1,
			type: "ask",
			ask: "mistake_limit_reached",
			text: "Try another way",
			partial: false,
		})
		expect(result.handled).toBe(true)
		expect(sendMessage).not.toHaveBeenCalled()
		expect(output.mock.calls.flat().join(" ")).toContain("Try another way")
	})
})

describe("protected configuration files in non-interactive mode", () => {
	function createDispatcher(overrides: Partial<AskDispatcherOptions> = {}) {
		const output = vi.fn()
		const sendMessage = vi.fn()
		const dispatcher = new AskDispatcher(
			asMock<AskDispatcherOptions>({
				outputManager: { output, markDisplayed: vi.fn() },
				promptManager: {},
				sendMessage,
				nonInteractive: true,
				...overrides,
			}),
		)
		return { dispatcher, output, sendMessage }
	}

	function protectedToolMessage(text: string = JSON.stringify({ tool: "write_to_file", isProtected: true })) {
		return {
			id: "protected-write",
			ts: 1,
			type: "ask" as const,
			ask: "tool" as const,
			text,
			partial: false,
		}
	}

	it("denies protected tool approvals by default", async () => {
		const { dispatcher, output, sendMessage } = createDispatcher()
		const result = await dispatcher.handleAsk(protectedToolMessage())

		expect(result.response).toBe("noButtonClicked")
		expect(sendMessage).toHaveBeenCalledWith({ type: "askResponse", askResponse: "noButtonClicked" })
		expect(output.mock.calls.flat().join(" ")).toContain("--allow-protected-write")
	})

	it("auto-approves protected writes when explicitly enabled", async () => {
		const { dispatcher, sendMessage } = createDispatcher({ allowProtectedWrite: true })
		const result = await dispatcher.handleAsk(protectedToolMessage())

		expect(result).toEqual({ handled: true })
		expect(sendMessage).not.toHaveBeenCalled()
	})

	it("denies verification overrides because nobody can answer them", async () => {
		const { dispatcher, output, sendMessage } = createDispatcher()

		const result = await dispatcher.handleAsk(
			protectedToolMessage(
				JSON.stringify({
					tool: "attempt_completion",
					isProtected: false,
					isVerificationOverride: true,
					reason: "System verification could not run",
				}),
			),
		)

		expect(result.response).toBe("noButtonClicked")
		expect(sendMessage).toHaveBeenCalledWith({ type: "askResponse", askResponse: "noButtonClicked" })
		expect(output.mock.calls.flat().join(" ")).toContain("refused in non-interactive mode")
	})

	it("still auto-approves non-protected tool approvals", async () => {
		const { dispatcher, sendMessage } = createDispatcher()
		const result = await dispatcher.handleAsk(
			protectedToolMessage(JSON.stringify({ tool: "write_to_file", path: "src/a.ts" })),
		)

		expect(result).toEqual({ handled: true })
		expect(sendMessage).not.toHaveBeenCalled()
	})
})

describe("follow-up questions", () => {
	const followup = {
		id: "question",
		ts: 1,
		type: "ask" as const,
		ask: "followup" as const,
		text: JSON.stringify({ question: "How many?", suggest: [{ answer: "one" }, { answer: "two" }] }),
		partial: false,
	}

	it.each([
		["2", "two"],
		["2 retries", "2 retries"],
	])("turns the input %j into %j", async (input, expected) => {
		const sendMessage = vi.fn()
		const dispatcher = new AskDispatcher(
			asMock<AskDispatcherOptions>({
				outputManager: { output: vi.fn(), markDisplayed: vi.fn() },
				promptManager: { promptForInput: vi.fn().mockResolvedValue(input) },
				sendMessage,
			}),
		)
		await dispatcher.handleAsk(followup)
		expect(sendMessage).toHaveBeenCalledWith({
			type: "askResponse",
			askResponse: "messageResponse",
			text: expected,
		})
	})

	it("answers with the first suggestion without prompting when silent", async () => {
		const sendMessage = vi.fn()
		const dispatcher = new AskDispatcher(
			asMock<AskDispatcherOptions>({
				outputManager: { output: vi.fn(), markDisplayed: vi.fn() },
				promptManager: {},
				sendMessage,
				nonInteractive: true,
				silent: true,
			}),
		)
		await dispatcher.handleAsk(followup)
		expect(sendMessage).toHaveBeenCalledWith({ type: "askResponse", askResponse: "messageResponse", text: "one" })
	})
})

describe("follow-up questions in non-interactive mode", () => {
	it.each([
		["the default, which looks like a number", { value: "2", timedOut: false, cancelled: true }, "2"],
		["the numbered suggestion", { value: "2", timedOut: false, cancelled: false }, "4"],
	])("answers with %s", async (_case, answer, expected) => {
		const sendMessage = vi.fn()
		const dispatcher = new AskDispatcher(
			asMock<AskDispatcherOptions>({
				outputManager: { output: vi.fn(), markDisplayed: vi.fn() },
				promptManager: { promptWithTimeout: async () => answer },
				sendMessage,
				nonInteractive: true,
			}),
		)
		await dispatcher.handleAsk({
			id: "question",
			ts: 1,
			type: "ask",
			ask: "followup",
			text: JSON.stringify({ question: "How many?", suggest: [{ answer: "2" }, { answer: "4" }] }),
			partial: false,
		})
		expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ text: expected }))
	})
})
