import { describe, expect, it } from "vitest"

import type { ProviderSettings } from "@njust-ai/types"

import { FallbackApiHandler } from "../../../api"
import { buildTaskApiHandler } from "../taskApiHandler"

function settings(overrides: Partial<ProviderSettings> = {}): ProviderSettings {
	return { apiProvider: "ollama", ollamaModelId: "primary", ...overrides }
}

describe("buildTaskApiHandler", () => {
	it("wraps the primary handler when the profile configures a fallback provider", () => {
		const handler = buildTaskApiHandler({
			configuration: settings({
				fallbackProvider: { apiProvider: "ollama", ollamaModelId: "fallback" },
				fallbackConfig: { maxFailuresBeforeFallback: 2, notifyUser: true },
			}),
		})

		expect(handler).toBeInstanceOf(FallbackApiHandler)
		expect(handler.getModel().id).toBe("primary")
	})

	it("builds a plain handler when the profile has no fallback provider", () => {
		const handler = buildTaskApiHandler({ configuration: settings() })

		expect(handler).not.toBeInstanceOf(FallbackApiHandler)
		expect(handler.getModel().id).toBe("primary")
	})

	it("starts each handler at the primary model so a rebuilt task resets the fallback state", () => {
		const configuration = settings({
			fallbackProvider: { apiProvider: "ollama", ollamaModelId: "fallback" },
		})

		const first = buildTaskApiHandler({ configuration })
		const second = buildTaskApiHandler({ configuration })

		expect(first).not.toBe(second)
		expect(first.getModel().id).toBe("primary")
		expect(second.getModel().id).toBe("primary")
	})
})
