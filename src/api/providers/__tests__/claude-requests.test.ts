// Checks the exact bytes sent to Claude: the real SDKs run against a stubbed fetch.
import type { Anthropic } from "@anthropic-ai/sdk"
import { GoogleAuth } from "google-auth-library"

import type { ApiHandlerOptions } from "../../../shared/api"
import { insertThinkingBlocks } from "../../transform/anthropic-stream"
import type { ApiStreamChunk } from "../../transform/stream"
import { AnthropicHandler } from "../anthropic"
import { AnthropicVertexHandler } from "../anthropic-vertex"

const TOOL_LOOP_EVENTS = [
	{ type: "message_start", message: { usage: { input_tokens: 1000, output_tokens: 3 } } },
	{ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
	{ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Look " } },
	{ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "first" } },
	{ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig-1" } },
	{ type: "content_block_stop", index: 0 },
	{ type: "content_block_start", index: 1, content_block: { type: "text", text: "Reading" } },
	{ type: "content_block_stop", index: 1 },
	{ type: "content_block_start", index: 2, content_block: { type: "redacted_thinking", data: "secret" } },
	{ type: "content_block_stop", index: 2 },
	{
		type: "content_block_start",
		index: 3,
		content_block: { type: "tool_use", id: "tool-1", name: "read", input: {} },
	},
	{ type: "content_block_stop", index: 3 },
	{ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 2000 } },
	{ type: "message_stop" },
]

const sse = (events: { type: string }[]) =>
	new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	})

const refused = (message: string) =>
	Response.json({ type: "error", error: { type: "invalid_request_error", message } }, { status: 400 })

const text = (value: string) => ({ type: "text" as const, text: value })
const thinking = { type: "thinking" as const, thinking: "Look first", signature: "sig-1" }
const redacted = { type: "redacted_thinking" as const, data: "secret" }
const toolUse = { type: "tool_use" as const, id: "tool-1", name: "read", input: {} }

const toolLoop: Anthropic.Messages.MessageParam[] = [
	{ role: "user", content: "Read it" },
	{ role: "assistant", content: [thinking, text("Reading"), redacted, toolUse] },
	{ role: "user", content: [{ type: "tool_result", tool_use_id: "tool-1", content: "done" }] },
]

describe("Claude requests", () => {
	const fetchMock = vi.fn()

	beforeEach(() => {
		fetchMock.mockReset()
		fetchMock.mockImplementation(async () => sse(TOOL_LOOP_EVENTS))
		vi.stubGlobal("fetch", fetchMock)
		vi.spyOn(GoogleAuth.prototype, "getClient").mockResolvedValue({
			projectId: "p",
			getRequestHeaders: async () => new Headers(),
		} as never)
	})

	afterEach(() => {
		vi.unstubAllGlobals()
		vi.restoreAllMocks()
	})

	const anthropic = (options: ApiHandlerOptions) => new AnthropicHandler({ apiKey: "test", ...options })
	const vertex = (options: ApiHandlerOptions) => new AnthropicVertexHandler({ vertexProjectId: "p", ...options })
	const body = (call = 0) => JSON.parse(fetchMock.mock.calls[call]![1].body)

	async function run(handler: AnthropicHandler | AnthropicVertexHandler, messages = toolLoop, signal?: AbortSignal) {
		const chunks: ApiStreamChunk[] = []
		for await (const chunk of handler.createMessage("system", messages, { taskId: "t", signal })) {
			chunks.push(chunk)
		}
		return chunks
	}

	it("counts and prices all output tokens once", async () => {
		const usage = (await run(anthropic({ apiModelId: "claude-sonnet-4-5" }))).filter(({ type }) => type === "usage")

		expect(usage.reduce((sum, chunk) => sum + (chunk.type === "usage" ? chunk.outputTokens : 0), 0)).toBe(2000)
		// 1000 input tokens at $3 and 2000 output tokens at $15 per million.
		expect(usage.at(-1)).toMatchObject({ totalCost: expect.closeTo(0.033, 6) })
	})

	describe.each([
		["Anthropic", anthropic],
		["Vertex", vertex],
	])("%s", (_name, create) => {
		it.each(["claude-opus-4-7", "claude-opus-5-6"])("sends no temperature or budget to %s", async (apiModelId) => {
			const handler = create({ apiModelId, enableReasoningEffort: true, modelTemperature: 0.5 })

			await run(handler)

			expect(body()).not.toHaveProperty("temperature")
			expect(body().thinking?.type).not.toBe("enabled")
		})

		it("asks Claude Opus 4.7 for adaptive thinking", async () => {
			await run(create({ apiModelId: "claude-opus-4-7", enableReasoningEffort: true }))

			expect(body().thinking).toEqual({ type: "adaptive", display: "summarized" })
		})

		it("returns signed thinking where it was produced and sends it back unchanged", async () => {
			const handler = create({ apiModelId: "claude-opus-4-6", enableReasoningEffort: true })

			await run(handler)

			expect(insertThinkingBlocks([text("Reading"), toolUse], handler.getThinkingBlocks())).toEqual(
				toolLoop[1]!.content,
			)
			expect(body().messages[1].content).toEqual(toolLoop[1]!.content)
		})

		it.each([
			["thinking is off", { apiModelId: "claude-opus-4-6" }],
			["the model checks the whole conversation", { apiModelId: "claude-opus-5-6", enableReasoningEffort: true }],
		])("leaves thinking out when %s", async (_case, options) => {
			const handler = create(options)

			await run(handler)

			expect(handler.getThinkingBlocks()).toEqual([])
			expect(body().messages[1].content).toEqual([text("Reading"), toolUse])
		})

		it("retries without thinking when another endpoint signed it", async () => {
			fetchMock.mockImplementationOnce(async () => refused("Invalid `signature` in `thinking` block"))

			await run(create({ apiModelId: "claude-opus-4-6", enableReasoningEffort: true }))

			expect(fetchMock).toHaveBeenCalledTimes(2)
			expect(body(1).messages[1].content).toEqual([text("Reading"), toolUse])
		})

		it("retries without a thinking budget while tool results are sent", async () => {
			fetchMock.mockImplementationOnce(async () => refused("Expected `thinking`, but found `tool_use`"))
			const withoutThinking = toolLoop.map((message) =>
				message.role === "assistant" ? { ...message, content: [text("Reading"), toolUse] } : message,
			)

			await run(create({ enableReasoningEffort: true }), withoutThinking)

			expect(body(0).thinking).toMatchObject({ type: "enabled" })
			expect(body(1)).not.toHaveProperty("thinking")
		})

		it("does not repeat requests refused for another reason", async () => {
			fetchMock.mockImplementation(async () => refused("max_tokens is too large"))

			await expect(run(create({ apiModelId: "claude-opus-4-6", enableReasoningEffort: true }))).rejects.toThrow(
				"max_tokens is too large",
			)
			expect(fetchMock).toHaveBeenCalledTimes(1)
		})

		it("cancels the request with the task", async () => {
			const controller = new AbortController()
			fetchMock.mockImplementation(
				(_url, init: RequestInit) =>
					new Promise((_resolve, reject) => {
						init.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))
						controller.abort()
					}),
			)

			await expect(run(create({ apiModelId: "claude-opus-4-6" }), toolLoop, controller.signal)).rejects.toThrow(
				/abort/i,
			)
		})
	})

	it("reads the answer after the thinking on Vertex", async () => {
		fetchMock.mockImplementation(async () => Response.json({ content: [thinking, text("answer")] }))

		const handler = vertex({ apiModelId: "claude-opus-4-6", enableReasoningEffort: true })

		await expect(handler.completePrompt("question")).resolves.toBe("answer")
	})
})
