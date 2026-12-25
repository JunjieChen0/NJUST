import { describe, expect, it, vi } from "vitest"

import { asMock } from "../../../__tests__/helpers/asMock"
import { buildWebviewState, getState, type IWebviewStateHost } from "../WebviewStateBuilder"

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

describe("buildWebviewState", () => {
	it("sends the task fields even without a task, so the webview drops those of the last one", async () => {
		const host = asMock<IWebviewStateHost>({
			...hostWith({}),
			getCurrentTask: () => undefined,
			taskHistoryStore: { get: vi.fn(), getAll: () => [] },
			settingsManager: { getGlobalValue: vi.fn() },
		})

		const state = await buildWebviewState(host, await getState(host), { allowedCommands: [], deniedCommands: [] })

		expect(JSON.parse(JSON.stringify(state))).toMatchObject({ currentTaskItem: null, messageQueue: [] })
	})
})
