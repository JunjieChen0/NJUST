import { describe, expect, it, vi } from "vitest"

import { ModelFallbackManager } from "@njust-ai/core/task"
import type { ModelInfo, ProviderSettings } from "@njust-ai/types"

import { FallbackApiHandler, withoutNestedFallback } from "../fallbackApiHandler"
import type { ApiStream, ApiStreamChunk } from "../transform/stream"
import type { ApiHandler } from "../types"

const MODEL_INFO: ModelInfo = { maxTokens: 100, contextWindow: 1_000, supportsPromptCache: false }

function makeHandler(modelId: string, factory: () => ApiStream) {
	const createMessage = vi.fn(() => factory())
	return {
		createMessage,
		getModel: () => ({ id: modelId, info: MODEL_INFO }),
		countTokens: async () => 0,
	} satisfies ApiHandler
}

async function* textStream(text: string): ApiStream {
	yield { type: "text", text }
}

async function* failingStream(message: string): ApiStream {
	yield* [] as ApiStreamChunk[]
	throw new Error(message)
}

async function* failingAfterFirstChunk(message: string): ApiStream {
	yield { type: "text", text: "partial" }
	throw new Error(message)
}

async function collect(stream: ApiStream): Promise<ApiStreamChunk[]> {
	const chunks: ApiStreamChunk[] = []
	for await (const chunk of stream) {
		chunks.push(chunk)
	}
	return chunks
}

function makeFallback(
	primary: ReturnType<typeof makeHandler>,
	fallback: ReturnType<typeof makeHandler>,
	config: ConstructorParameters<typeof ModelFallbackManager>[1],
	onFallbackEvent = vi.fn(),
) {
	const manager = new ModelFallbackManager("primary", {
		fallbackModels: ["fallback"],
		notifyUser: true,
		...(config ?? {}),
	})
	const handler = new FallbackApiHandler(primary, fallback, manager, { onFallbackEvent })
	return { manager, handler, onFallbackEvent }
}

describe("FallbackApiHandler", () => {
	it("passes on the reasoning of the handler that answered", async () => {
		const blocks = [{ type: "redacted_thinking" as const, data: "x" }]
		const primary = {
			...makeHandler("primary", () => textStream("hi")),
			getThinkingBlocks: () => blocks,
			replaysThinkingBlocks: () => true,
		}
		const fallback = {
			...makeHandler("fallback", () => textStream("hi")),
			getEncryptedContent: () => ({ encrypted_content: "secret" }),
		}
		const { handler, manager } = makeFallback(primary, fallback, { maxFailuresBeforeFallback: 1 })

		await collect(handler.createMessage("", []))
		expect(handler.replaysThinkingBlocks()).toBe(true)
		expect(handler.acceptsEncryptedReasoning()).toBe(false)
		expect(handler.getThinkingBlocks()).toEqual(blocks)
		expect(handler.getEncryptedContent()).toBeUndefined()

		manager.reportFailure(new Error("down"))
		expect(handler.replaysThinkingBlocks()).toBe(false)
		expect(handler.acceptsEncryptedReasoning()).toBe(true)
		await collect(handler.createMessage("", []))
		expect(handler.getThinkingBlocks()).toEqual([])
		expect(handler.getEncryptedContent()).toEqual({ encrypted_content: "secret" })
	})

	it("switches only on the next call after the failure threshold", async () => {
		const primary = makeHandler("primary", () => failingStream("primary down"))
		const fallback = makeHandler("fallback", () => textStream("fallback ok"))
		const { manager, handler, onFallbackEvent } = makeFallback(primary, fallback, {
			maxFailuresBeforeFallback: 2,
		})

		await expect(collect(handler.createMessage("sys", []))).rejects.toThrow("primary down")
		expect(manager.getState().consecutiveFailures).toBe(1)
		expect(manager.isInFallbackMode()).toBe(false)

		await expect(collect(handler.createMessage("sys", []))).rejects.toThrow("primary down")
		expect(manager.getCurrentModel()).toBe("fallback")
		expect(manager.isInFallbackMode()).toBe(true)
		expect(onFallbackEvent).toHaveBeenCalledWith(expect.objectContaining({ nextModel: "fallback" }))

		await expect(collect(handler.createMessage("sys", []))).resolves.toEqual([
			{ type: "text", text: "fallback ok" },
		])
		expect(primary.createMessage).toHaveBeenCalledTimes(2)
		expect(fallback.createMessage).toHaveBeenCalledTimes(1)
		expect(handler.getModel().id).toBe("fallback")
	})

	it("counts one failure per createMessage call", async () => {
		const primary = makeHandler("primary", () => failingStream("down"))
		const fallback = makeHandler("fallback", () => textStream("ok"))
		const { manager, handler } = makeFallback(primary, fallback, { maxFailuresBeforeFallback: 3 })

		await expect(collect(handler.createMessage("sys", []))).rejects.toThrow("down")

		expect(manager.getState().consecutiveFailures).toBe(1)
		expect(primary.createMessage).toHaveBeenCalledTimes(1)
	})

	it("resets the failure count once a chunk arrives", async () => {
		const primaryFailures: Array<() => ApiStream> = []
		const primary = makeHandler("primary", () => primaryFailures.shift()!())
		const fallback = makeHandler("fallback", () => textStream("ok"))
		const { manager, handler } = makeFallback(primary, fallback, { maxFailuresBeforeFallback: 3 })

		primaryFailures.push(() => failingStream("first failure"))
		await expect(collect(handler.createMessage("sys", []))).rejects.toThrow("first failure")
		expect(manager.getState().consecutiveFailures).toBe(1)

		primaryFailures.push(() => textStream("healthy"))
		await expect(collect(handler.createMessage("sys", []))).resolves.toEqual([{ type: "text", text: "healthy" }])
		expect(manager.getState().consecutiveFailures).toBe(0)

		primaryFailures.push(() => failingStream("later failure"))
		await expect(collect(handler.createMessage("sys", []))).rejects.toThrow("later failure")
		expect(manager.getState().consecutiveFailures).toBe(1)
		expect(manager.isInFallbackMode()).toBe(false)
	})

	it("never switches on a mid-stream error", async () => {
		const primary = makeHandler("primary", () => failingAfterFirstChunk("mid-stream boom"))
		const fallback = makeHandler("fallback", () => textStream("ok"))
		const { manager, handler, onFallbackEvent } = makeFallback(primary, fallback, {
			maxFailuresBeforeFallback: 1,
		})

		const received: ApiStreamChunk[] = []
		const consume = async () => {
			for await (const chunk of handler.createMessage("sys", [])) {
				received.push(chunk)
			}
		}

		await expect(consume()).rejects.toThrow("mid-stream boom")
		expect(received).toEqual([{ type: "text", text: "partial" }])
		expect(manager.getState().consecutiveFailures).toBe(0)
		expect(manager.isInFallbackMode()).toBe(false)
		expect(onFallbackEvent).not.toHaveBeenCalled()
	})

	it("does not count cancellations as model failures", async () => {
		const primary = makeHandler("primary", () => failingStream("aborted"))
		const fallback = makeHandler("fallback", () => textStream("ok"))
		const { manager, handler } = makeFallback(primary, fallback, { maxFailuresBeforeFallback: 1 })
		const controller = new AbortController()
		controller.abort()

		await expect(
			collect(handler.createMessage("sys", [], { taskId: "task-1", signal: controller.signal })),
		).rejects.toThrow("aborted")

		expect(manager.getState().consecutiveFailures).toBe(0)
		expect(manager.isInFallbackMode()).toBe(false)
	})

	it("notifies once when every model is exhausted", async () => {
		const primary = makeHandler("primary", () => failingStream("primary down"))
		const fallback = makeHandler("fallback", () => failingStream("fallback down"))
		const { manager, handler, onFallbackEvent } = makeFallback(primary, fallback, {
			maxFailuresBeforeFallback: 1,
		})

		await expect(collect(handler.createMessage("sys", []))).rejects.toThrow("primary down")
		expect(onFallbackEvent).toHaveBeenLastCalledWith(expect.objectContaining({ nextModel: "fallback" }))

		await expect(collect(handler.createMessage("sys", []))).rejects.toThrow("fallback down")
		expect(onFallbackEvent).toHaveBeenLastCalledWith(
			expect.objectContaining({ nextModel: null, reason: expect.stringContaining("exhausted") }),
		)
		expect(manager.isInFallbackMode()).toBe(true)
	})

	it("delegates completePrompt to the active handler", async () => {
		const primary = Object.assign(
			makeHandler("primary", () => textStream("ok")),
			{
				completePrompt: vi.fn().mockResolvedValue("primary completion"),
			},
		)
		const fallback = makeHandler("fallback", () => textStream("ok"))
		const { handler } = makeFallback(primary, fallback, {})

		await expect(handler.completePrompt("hi")).resolves.toBe("primary completion")
		expect(primary.completePrompt).toHaveBeenCalledWith("hi")
	})

	it("throws when the active handler cannot complete prompts", async () => {
		const primary = makeHandler("primary", () => textStream("ok"))
		const fallback = makeHandler("fallback", () => textStream("ok"))
		const { handler } = makeFallback(primary, fallback, {})

		await expect(handler.completePrompt("hi")).rejects.toThrow("does not support single completions")
	})

	it("closes the delegated iterator when the consumer stops early", async () => {
		let closed = false
		async function* twoChunks(): ApiStream {
			try {
				yield { type: "text", text: "one" }
				yield { type: "text", text: "two" }
			} finally {
				closed = true
			}
		}

		const primary = makeHandler("primary", () => twoChunks())
		const fallback = makeHandler("fallback", () => textStream("ok"))
		const { handler } = makeFallback(primary, fallback, {})

		const iterator = handler.createMessage("sys", [])[Symbol.asyncIterator]()
		await iterator.next()
		await iterator.return?.(undefined)

		expect(closed).toBe(true)
	})
})

describe("withoutNestedFallback", () => {
	it("removes a fallback nested inside the fallback profile without mutating the input", () => {
		const settings = {
			apiProvider: "openai",
			openAiApiKey: "sk-test",
			fallbackProvider: { apiProvider: "anthropic", apiKey: "sk-test-2" },
			fallbackConfig: { maxFailuresBeforeFallback: 2 },
		} satisfies ProviderSettings

		const result = withoutNestedFallback(settings)

		expect(result).not.toBe(settings)
		expect("fallbackProvider" in result).toBe(false)
		expect(result.apiProvider).toBe("openai")
		expect(result.fallbackConfig).toEqual({ maxFailuresBeforeFallback: 2 })
		expect(settings.fallbackProvider.apiProvider).toBe("anthropic")
	})

	it("returns the same object when there is no nested fallback", () => {
		const settings = { apiProvider: "openai", openAiApiKey: "sk-test" } satisfies ProviderSettings
		expect(withoutNestedFallback(settings)).toBe(settings)
	})
})
