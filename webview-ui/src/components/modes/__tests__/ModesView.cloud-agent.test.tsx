import { act, fireEvent, render, screen } from "@/utils/test-utils"
import { ExtensionStateContext } from "@src/context/ExtensionStateContext"
import { vscode } from "@src/utils/vscode"

import ModesView from "../ModesView"

vi.mock("@src/utils/vscode", () => ({ vscode: { postMessage: vi.fn() } }))

const builtIn = { id: "std", name: "Standard", protocolType: "rest", serverUrl: "", auth: {}, isBuiltIn: true }
const custom = {
	id: "mine",
	name: "Mine",
	protocolType: "rest",
	serverUrl: "https://agent.example.com",
	endpoints: { run: "/custom/run" },
	auth: { type: "bearer", bearerToken: "fake" },
	createdAt: 5,
	updatedAt: 5,
	isBuiltIn: false,
}

const renderWithActive = (activeProfileId: string) => {
	const state = { customModePrompts: {}, listApiConfigMeta: [], mode: "cloud-agent", customModes: [] }
	render(
		<ExtensionStateContext.Provider value={state as any}>
			<ModesView />
		</ExtensionStateContext.Provider>,
	)
	act(() => {
		window.dispatchEvent(
			new MessageEvent("message", {
				data: { type: "cloudAgentProfiles", profiles: [builtIn, custom], activeProfileId },
			}),
		)
	})
}

describe("ModesView cloud agent profiles", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		Element.prototype.scrollIntoView = vi.fn()
	})

	it("keeps the settings the form does not show", () => {
		renderWithActive("mine")
		expect(screen.getByDisplayValue(custom.serverUrl)).toBeDisabled()
		fireEvent.click(screen.getByText("prompts:cloudAgent.profile.edit"))
		fireEvent.change(screen.getByDisplayValue("Mine"), { target: { value: "Renamed" } })
		fireEvent.click(screen.getByText("prompts:cloudAgent.profile.save"))

		expect(vscode.postMessage).toHaveBeenCalledWith({
			type: "cloudAgentSaveProfile",
			cloudAgentSaveProfile: { ...custom, name: "Renamed", updatedAt: expect.any(Number) },
		})
	})

	it("does not offer to edit a built-in profile", () => {
		renderWithActive("std")
		expect(screen.getByText("prompts:cloudAgent.profile.edit")).toBeDisabled()
	})
})
