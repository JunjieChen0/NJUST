import { customToolRegistry } from "@njust-ai/core"

import { MessageRouter } from "../../handlers/MessageRouter"
import { registerModeHandlers } from "../../handlers/modeHandler"
import { createMockContext } from "./helpers"

vi.mock("vscode", () => ({ window: {}, workspace: { isTrusted: false } }))
vi.mock("../../../../i18n", () => ({ t: (key: string) => key }))
vi.mock("../../skillsMessageHandler", () => ({}))

describe("refreshCustomTools", () => {
	it("runs no tool file of an untrusted workspace, even while the setting is still off", async () => {
		const load = vi.spyOn(customToolRegistry, "loadFromDirectories").mockResolvedValue({ loaded: [], failed: [] })
		const context = createMockContext()
		vi.mocked(context.getGlobalState).mockReturnValue({ customTools: false } as never)
		const router = new MessageRouter()
		registerModeHandlers(router)

		await router.route(context, { type: "refreshCustomTools" })

		expect(load).not.toHaveBeenCalled()
		expect(context.provider.postMessageToWebview).toHaveBeenCalledWith(
			expect.objectContaining({ error: "common:errors.custom_tools_not_trusted" }),
		)
	})
})
