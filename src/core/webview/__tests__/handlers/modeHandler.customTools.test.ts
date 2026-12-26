import * as vscode from "vscode"

import { customToolRegistry } from "@njust-ai/core"

import { MessageRouter } from "../../handlers/MessageRouter"
import { registerModeHandlers } from "../../handlers/modeHandler"
import { createMockContext } from "./helpers"

vi.mock("vscode", () => ({ window: {}, workspace: { isTrusted: false } }))
vi.mock("../../../../i18n", () => ({ t: (key: string) => key }))
vi.mock("../../skillsMessageHandler", () => ({}))

describe("refreshCustomTools", () => {
	const refresh = async (experiments: Record<string, boolean> | undefined, isWorkspaceTrusted: boolean) => {
		Object.assign(vscode.workspace, { isTrusted: isWorkspaceTrusted })
		const load = vi.spyOn(customToolRegistry, "loadFromDirectories").mockResolvedValue({ loaded: [], failed: [] })
		const context = createMockContext()
		vi.mocked(context.getGlobalState).mockReturnValue(experiments as never)
		Object.assign(context.provider, { getRooDirectoriesForCwd: () => ["/ws/.njust_ai"] })
		const router = new MessageRouter()
		registerModeHandlers(router)

		await router.route(context, { type: "refreshCustomTools" })
		return { load, context }
	}

	afterEach(() => void vi.restoreAllMocks())

	it("loads the tools once custom tools are turned on in a trusted workspace", async () => {
		expect((await refresh({ customTools: true }, true)).load).toHaveBeenCalled()
	})

	it.each([
		["of an untrusted workspace, even while the setting is still off", { customTools: false }, false],
		["before custom tools are turned on", undefined, true],
		[
			"while they are off, although trusted earlier",
			{ customTools: false, customToolsWorkspaceTrusted: true },
			true,
		],
		["while the trust setting is off", { customTools: true, customToolsWorkspaceTrusted: false }, true],
	])("runs no tool file %s", async (_case, experiments, isWorkspaceTrusted) => {
		const { load, context } = await refresh(experiments, isWorkspaceTrusted)

		expect(load).not.toHaveBeenCalled()
		expect(context.provider.postMessageToWebview).toHaveBeenCalledWith(
			expect.objectContaining({ error: "common:errors.custom_tools_not_trusted" }),
		)
	})
})
