import { describe, expect, it } from "vitest"

import type { ProviderSettings } from "@njust-ai/types"

import { buildApiHandler, FallbackApiHandler } from "../index"

describe("buildApiHandler fallback wiring", () => {
	it("builds a fallback handler and strips the fallback nested inside it", () => {
		const primary: ProviderSettings = { apiProvider: "ollama", ollamaModelId: "primary" }
		const fallback: ProviderSettings = {
			apiProvider: "ollama",
			ollamaModelId: "fallback",
			fallbackProvider: { apiProvider: "ollama", ollamaModelId: "deeper" },
		}

		const handler = buildApiHandler(primary, { fallbackProvider: fallback })

		expect(handler).toBeInstanceOf(FallbackApiHandler)
		expect(handler.getModel().id).toBe("primary")
	})

	it("returns the plain handler when no fallback profile is configured", () => {
		const handler = buildApiHandler({ apiProvider: "ollama", ollamaModelId: "primary" })
		expect(handler).not.toBeInstanceOf(FallbackApiHandler)
	})
})
