import { describe, expect, it, vi } from "vitest"

import { asMock } from "../../../__tests__/helpers/asMock"
import { getState, type IWebviewStateHost } from "../WebviewStateBuilder"

function hostWith(values: Record<string, unknown>): IWebviewStateHost {
	return asMock<IWebviewStateHost>({
		contextProxy: { getValues: () => values, getProviderSettings: () => ({}) },
		customModesManager: { getCustomModes: vi.fn().mockResolvedValue([]) },
		taskHistory: { initialized: false },
	})
}

describe("getState", () => {
	it("exposes unattended mode so approval checks can refuse instead of waiting", async () => {
		expect((await getState(hostWith({ unattendedMode: true }))).unattendedMode).toBe(true)
		expect((await getState(hostWith({}))).unattendedMode).toBeUndefined()
	})
})
