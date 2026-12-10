import { describe, expect, it } from "vitest"

import type { ModelInfo } from "@njust-ai/types"

import type { ApiHandler } from "../../types"
import type { ApiStream } from "../../transform/stream"
import { BaseProvider } from "../../providers/base-provider"
import { estimatePromptTokens } from "../../../core/prompts/tokenBudget"
import { ProviderRegistry, createProviderRegistry, type ProviderFactory } from "../ProviderRegistry"

const fakeHandler = {} as ApiHandler
const fakeFactory: ProviderFactory = () => fakeHandler

class StubProvider extends BaseProvider {
	createMessage(): ApiStream {
		throw new Error("not implemented")
	}

	getModel(): { id: string; info: ModelInfo } {
		return {
			id: "stub-model",
			info: { maxTokens: 4096, contextWindow: 4096, supportsPromptCache: false },
		}
	}
}

describe("ProviderRegistry", () => {
	it("creates handlers only through registered factories", () => {
		const registry = new ProviderRegistry()
		registry.register("anthropic", fakeFactory, "native")

		const handler = registry.createHandler({ apiProvider: "anthropic" })
		expect(handler.getModel).toBe(fakeHandler.getModel)
		expect(registry.getTokenCountingStrategy("anthropic")).toBe("native")
	})

	it("injects shared dependencies into provider options", () => {
		const toolCallParser = {
			processFinishReason: () => [],
			clearRawChunkState: () => undefined,
			clearAllStreamingToolCalls: () => undefined,
		}
		const registry = new ProviderRegistry({ toolCallParser })
		let injectedParser: unknown

		registry.register("anthropic", (options) => {
			injectedParser = options.toolCallParser
			return fakeHandler
		})

		const handler = registry.createHandler({ apiProvider: "anthropic" })
		expect(handler.getModel).toBe(fakeHandler.getModel)
		expect(injectedParser).toBe(toolCallParser)
	})

	it("rejects unknown providers instead of falling back", () => {
		const registry = new ProviderRegistry()

		expect(() => registry.createHandler({ apiProvider: "anthropic" })).toThrow(
			'API provider "anthropic" is not registered',
		)
	})

	it("guards duplicate registrations unless override is explicit", () => {
		const registry = new ProviderRegistry()
		const replacement = {} as ApiHandler

		registry.register("anthropic", fakeFactory)
		expect(() => registry.register("anthropic", () => replacement)).toThrow(
			'Provider "anthropic" is already registered',
		)

		registry.register("anthropic", () => replacement, { override: true, tokenCountingStrategy: "estimated" })
		const handler = registry.createHandler({ apiProvider: "anthropic" })
		expect(handler.getModel).toBe(replacement.getModel)
		expect(registry.get("anthropic")?.tokenCountingStrategy).toBe("estimated")
		expect(registry.has("anthropic")).toBe(true)
		expect(registry.size()).toBe(1)
	})

	it("propagates the registered token counting strategy to BaseProvider handlers", async () => {
		const registry = new ProviderRegistry()
		registry.register("lmstudio", () => new StubProvider(), "estimated")

		const handler = registry.createHandler({ apiProvider: "lmstudio" })
		expect(handler).toBeInstanceOf(BaseProvider)
		if (!(handler instanceof BaseProvider)) {
			throw new Error("expected a BaseProvider handler")
		}

		const result = await handler.countTokensDetailed([{ type: "text", text: "hello world" }])

		expect(result.strategy).toBe("estimated")
		expect(result.total).toBe(estimatePromptTokens("hello world"))
	})

	it("creates isolated registries for tests and custom wiring", () => {
		const first = createProviderRegistry()
		const second = createProviderRegistry()

		first.register("anthropic", fakeFactory)

		expect(first.has("anthropic")).toBe(true)
		expect(second.has("anthropic")).toBe(false)
	})
})
