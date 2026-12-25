import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"

import type { WebviewMessage } from "@njust-ai/types"

import { asMock } from "../../../../__tests__/helpers/asMock"
import { openFile } from "../../../../integrations/misc/open-file"
import { registerChatHandlers } from "../../handlers/chatMessageHandler"
import { MessageRouter, type MessageHandlerContext } from "../../handlers/MessageRouter"

vi.mock("vscode", () => ({
	window: { showErrorMessage: vi.fn() },
	workspace: { workspaceFolders: [] },
}))
vi.mock("../../../../integrations/misc/open-file", () => ({ openFile: vi.fn() }))
vi.mock("../../../../utils/storage", () => ({ getStorageBasePath: async (defaultPath: string) => defaultPath }))

describe("opening files outside the workspace", () => {
	let storage: string
	const open = async (filePath: string, values?: WebviewMessage["values"]) => {
		const router = new MessageRouter()
		registerChatHandlers(router)
		const context = asMock<MessageHandlerContext>({
			provider: { context: { globalStorageUri: { fsPath: storage } } },
			getCurrentCwd: () => storage,
		})
		await router.route(context, { type: "openFile", text: filePath, values })
	}

	beforeEach(async () => {
		vi.clearAllMocks()
		storage = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "open-file-")))
		await fs.mkdir(path.join(storage, "tasks", "t1", "verification-logs"), { recursive: true })
		await fs.mkdir(path.join(storage, "outside"))
	})
	afterEach(() => fs.rm(storage, { recursive: true, force: true }))

	it("opens a verification log, but never creates it", async () => {
		const log = path.join(storage, "tasks", "t1", "verification-logs", "a.log")
		await open(log, { create: true, content: "x" })
		expect(openFile).toHaveBeenCalledWith(log, expect.objectContaining({ create: false }))
	})

	it("refuses folders with the same name elsewhere and links that lead out", async () => {
		await open(path.join(storage, "verification-logs", "a.log"))
		await open(path.join(storage, "tasks", "t1", "ui_messages.json"))
		const link = path.join(storage, "tasks", "t1", "delivery-diffs")
		await fs.symlink(path.join(storage, "outside"), link, "junction")
		await open(path.join(link, "a.diff"))
		expect(openFile).not.toHaveBeenCalled()
	})
})
