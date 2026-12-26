import * as fs from "fs/promises"

import { beforeEach, describe, expect, it, vi } from "vitest"

import * as vscode from "vscode"

import { asMock } from "../../../../__tests__/helpers/asMock"
import type { MessageHandlerContext } from "../MessageRouter"
import { MessageRouter } from "../MessageRouter"
import { registerModeHandlers } from "../modeHandler"

const { getCommands } = vi.hoisted(() => ({ getCommands: vi.fn() }))

vi.mock("fs/promises", () => ({ unlink: vi.fn() }))
vi.mock("../../../../services/command/commands", () => ({ getCommands }))

describe("deleteCommand", () => {
	const context = asMock<MessageHandlerContext>({ provider: { log: vi.fn() }, getCurrentCwd: () => "/project" })

	beforeEach(() => vi.clearAllMocks())

	it.each([
		["the file of a command", { filePath: "/commands/a.md" }, "/commands/a.md"],
		[
			"only the link of a linked command",
			{ filePath: "/shared/a.md", linkPath: "/commands/a.md" },
			"/commands/a.md",
		],
	])("deletes %s", async (_case, paths, deleted) => {
		getCommands.mockResolvedValue([{ name: "a", source: "project", ...paths }])
		const router = new MessageRouter()
		registerModeHandlers(router)

		await router.route(context, { type: "deleteCommand", text: "a", values: { source: "project" } })

		expect(vi.mocked(fs.unlink).mock.calls).toEqual([[deleted]])
	})

	it("does not delete a file in a linked folder", async () => {
		getCommands.mockResolvedValue([
			{
				name: "a",
				source: "project",
				filePath: "/other/a.md",
				linkPath: "/shared/a.md",
				isInLinkedFolder: true,
			},
		])
		const showErrorMessage = vi.spyOn(vscode.window, "showErrorMessage")
		const router = new MessageRouter()
		registerModeHandlers(router)

		await router.route(context, { type: "deleteCommand", text: "a", values: { source: "project" } })

		expect(fs.unlink).not.toHaveBeenCalled()
		expect(showErrorMessage).toHaveBeenCalledTimes(1)
	})
})
