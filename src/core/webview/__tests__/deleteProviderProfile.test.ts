import { beforeEach, describe, expect, it, vi } from "vitest"

import { asMock } from "../../../__tests__/helpers/asMock"
import type { ClineProvider } from "../ClineProvider"
import { deleteProviderProfileWithProvider } from "../ClineProviderModeSync"

describe("deleteProviderProfileWithProvider", () => {
	const work = { id: "1", name: "work" }
	const home = { id: "2", name: "home" }
	let entries: (typeof work)[]
	let current: string | undefined
	const deleteConfig = vi.fn()
	const setValue = vi.fn()
	const activateProviderProfile = vi.fn()
	const postStateToWebview = vi.fn()

	const provider = asMock<ClineProvider>({
		contextProxy: {
			getValues: () => ({ listApiConfigMeta: entries }),
			getValue: () => current,
			setValue,
		},
		providerSettingsManager: { deleteConfig, listConfig: async () => [work] },
		activateProviderProfile,
		postStateToWebview,
	})

	beforeEach(() => {
		vi.clearAllMocks()
		entries = [work, home]
		current = "work"
	})

	it("removes the saved profile and activates another one if it was active", async () => {
		await deleteProviderProfileWithProvider(provider, work)

		expect(deleteConfig).toHaveBeenCalledWith("work")
		expect(activateProviderProfile).toHaveBeenCalledWith({ name: "home" })
	})

	it("activates another one when the default profile is removed before any switch", async () => {
		const first = { id: "0", name: "default" }
		entries = [first, work]
		current = undefined

		await deleteProviderProfileWithProvider(provider, first)

		expect(activateProviderProfile).toHaveBeenCalledWith({ name: "work" })
	})

	it("keeps the active profile when another one is removed", async () => {
		await deleteProviderProfileWithProvider(provider, home)

		expect(deleteConfig).toHaveBeenCalledWith("home")
		expect(activateProviderProfile).not.toHaveBeenCalled()
		expect(setValue).toHaveBeenCalledWith("listApiConfigMeta", [work])
		expect(postStateToWebview).toHaveBeenCalled()
	})

	it("refuses to remove the last profile", async () => {
		entries = [work]

		await expect(deleteProviderProfileWithProvider(provider, work)).rejects.toThrow("last profile")
		expect(deleteConfig).not.toHaveBeenCalled()
	})
})
