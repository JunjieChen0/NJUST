import type { WebviewMessage } from "@njust-ai/types"
import * as vscode from "vscode"

import { openFile } from "../../../../integrations/misc/open-file"
import { getCommands } from "../../../../services/command/commands"
import { MessageRouter } from "../../handlers/MessageRouter"
import { registerModeHandlers } from "../../handlers/modeHandler"
import { createMockContext } from "./helpers"

vi.mock("vscode", () => ({ window: { showErrorMessage: vi.fn() } }))
vi.mock("../../../../integrations/misc/open-file", () => ({ openFile: vi.fn() }))
vi.mock("../../../../i18n", () => ({ t: (key: string) => key }))
vi.mock("../../../../services/command/commands", () => ({ getCommands: vi.fn() }))
vi.mock("../../skillsMessageHandler", () => ({}))

describe("openCommandFile", () => {
	const open = async (message: Partial<WebviewMessage>) => {
		const context = createMockContext()
		const findSkillByNameAndSource = vi.fn((name: string, source: string) =>
			name === "pdf" && source === "project" ? { path: "/w/.njust_ai/skills/pdf/SKILL.md" } : undefined,
		)
		Object.assign(context.provider, { getSkillsManager: () => ({ findSkillByNameAndSource }) })
		const router = new MessageRouter()
		registerModeHandlers(router)
		await router.route(context, { type: "openCommandFile", ...message })
	}

	beforeEach(() => {
		vi.clearAllMocks()
		vi.mocked(getCommands).mockResolvedValue([
			{ name: "empty", content: "", source: "global", filePath: "/home/.njust_ai/commands/empty.md" },
		])
	})

	it("opens a listed command, even an empty one", async () => {
		await open({ text: "empty", values: { source: "global" } })
		expect(openFile).toHaveBeenCalledWith("/home/.njust_ai/commands/empty.md")
	})

	it("opens a skill that is listed as a command", async () => {
		await open({ text: "pdf", values: { source: "project" } })
		expect(openFile).toHaveBeenCalledWith("/w/.njust_ai/skills/pdf/SKILL.md")
	})

	it("reports an unknown command", async () => {
		await open({ text: "missing", values: { source: "project" } })
		expect(openFile).not.toHaveBeenCalled()
		expect(vscode.window.showErrorMessage).toHaveBeenCalledWith("common:errors.command_not_found")
	})
})
