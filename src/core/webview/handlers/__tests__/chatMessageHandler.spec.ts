import { describe, it, expect, vi, beforeEach } from "vitest"

// Mock system boundaries
vi.mock("vscode", () => ({
	workspace: {
		workspaceFolders: [{ uri: { fsPath: "/workspace" } }],
	},
	window: {
		showErrorMessage: vi.fn(),
	},
	Uri: { file: (fsPath: string) => ({ fsPath }) },
}))

vi.mock("os", async (importOriginal) => ({
	...(await importOriginal<typeof import("os")>()),
}))

vi.mock("fs/promises", () => ({
	readFile: vi.fn(),
}))

vi.mock("../../../../utils/export", () => ({
	resolveDefaultSaveUri: vi.fn(),
	saveLastExportPath: vi.fn(),
}))

const mockOpenFile = vi.fn()
vi.mock("../../../../integrations/misc/open-file", () => ({
	openFile: (...args: any[]) => mockOpenFile(...args),
}))

vi.mock("../../../../integrations/misc/image-handler", () => ({
	openImage: vi.fn(),
	saveImage: vi.fn(),
}))

vi.mock("../../../../integrations/misc/process-images", () => ({
	selectImages: vi.fn(),
}))

vi.mock("../../../../integrations/misc/select-context-files", () => ({
	selectContextFiles: vi.fn(),
}))

vi.mock("../../../../services/search/file-search", () => ({
	searchWorkspaceFiles: vi.fn(),
}))

vi.mock("../../../../utils/tts", () => ({
	playTts: vi.fn(),
	setTtsEnabled: vi.fn(),
	setTtsSpeed: vi.fn(),
	stopTts: vi.fn(),
}))

vi.mock("../../../../utils/git", () => ({
	searchCommits: vi.fn(),
}))

vi.mock("../../../../mentions", () => ({
	openMention: vi.fn(),
}))

vi.mock("../../../../ignore/RooIgnoreController", () => ({
	RooIgnoreController: vi.fn(),
}))

vi.mock("../../../../utils/storage", () => ({
	getStorageBasePath: (defaultPath: string) => Promise.resolve(defaultPath),
}))

vi.mock("../../../../utils/pathUtils", () => ({
	isPathOutsideWorkspace: vi.fn(),
}))

vi.mock("../../../generateSystemPrompt", () => ({
	generateSystemPrompt: vi.fn(),
}))

vi.mock("../../../../utils/openai-audio-transcription", () => ({
	getWhisperCredentialsFromProviderSettings: vi.fn(),
	transcribeWithOpenAiWhisper: vi.fn(),
}))

vi.mock("../../../messageEnhancer", () => ({
	MessageEnhancer: vi.fn(),
}))

vi.mock("../../../diagnosticsHandler", () => ({
	generateErrorDiagnostics: vi.fn(),
}))

vi.mock("../../../../i18n", () => ({
	t: vi.fn((key: string) => key),
}))

vi.mock("./shared-utils", () => ({
	resolveIncomingImages: vi.fn(),
}))

import { MessageRouter } from "../MessageRouter"
import { registerChatHandlers } from "../chatMessageHandler"
import * as fs from "fs/promises"
import * as path from "path"
import { saveImage } from "../../../../integrations/misc/image-handler"
import { isPathOutsideWorkspace } from "../../../../utils/pathUtils"

const mockedIsPathOutsideWorkspace = vi.mocked(isPathOutsideWorkspace)

function createMockContext() {
	return {
		provider: {
			postMessageToWebview: vi.fn(),
			say: vi.fn(),
			contextProxy: {} as any,
			context: { globalStorageUri: { fsPath: path.resolve("/storage") } },
		} as any,
		getGlobalState: vi.fn(),
		updateGlobalState: vi.fn(),
		getCurrentCwd: () => "/workspace",
		getCurrentMode: vi.fn().mockResolvedValue("code"),
	}
}

describe("handleOpenFile security", () => {
	let router: MessageRouter

	beforeEach(() => {
		vi.clearAllMocks()
		router = new MessageRouter()
		registerChatHandlers(router)
	})

	it("rejects an encoded path that leaves the workspace once decoded", async () => {
		mockedIsPathOutsideWorkspace.mockImplementation((filePath) => filePath.includes(".."))

		await router.route(createMockContext(), { type: "openFile", text: "./..%2F..%2Fsecret.txt" })

		expect(mockOpenFile).not.toHaveBeenCalled()
	})

	it("rejects paths outside workspace", async () => {
		mockedIsPathOutsideWorkspace.mockReturnValue(true)

		const context = createMockContext()
		const message = { type: "openFile" as const, text: "/etc/passwd" }

		await router.route(context, message)

		expect(mockOpenFile).not.toHaveBeenCalled()
	})

	it.each(["verification-logs/run.log", "delivery-diffs/claim.patch"])("opens %s of a task", async (file) => {
		mockedIsPathOutsideWorkspace.mockReturnValue(true)
		const text = path.resolve("/storage/tasks/task-1", file)

		await router.route(createMockContext(), { type: "openFile", text })

		expect(mockOpenFile).toHaveBeenCalledWith(text, { create: false })
	})

	it.each([
		"/storage/tasks/task-1/api_conversation_history.json",
		"/storage/tasks/task-1/verification-logs/../../../settings/secret.json",
		"/storage/tasks/task-1/verification-logs/..%2F..%2F..%2Fsettings%2Fsecret.json",
		"/storage/settings/verification-logs/run.log",
	])("still rejects %s", async (file) => {
		mockedIsPathOutsideWorkspace.mockReturnValue(true)

		await router.route(createMockContext(), { type: "openFile", text: file })

		expect(mockOpenFile).not.toHaveBeenCalled()
	})

	it("allows paths inside workspace", async () => {
		mockedIsPathOutsideWorkspace.mockReturnValue(false)

		const context = createMockContext()
		const message = { type: "openFile" as const, text: "/workspace/src/file.ts" }

		await router.route(context, message)

		expect(mockOpenFile).toHaveBeenCalledWith("/workspace/src/file.ts", undefined)
	})

	it("resolves relative paths before checking", async () => {
		mockedIsPathOutsideWorkspace.mockReturnValue(true)

		const context = createMockContext()
		const message = { type: "openFile" as const, text: "../../etc/passwd" }

		await router.route(context, message)

		expect(mockOpenFile).not.toHaveBeenCalled()
	})
})

describe("saveImage", () => {
	const webviewUri = "https://file+.vscode-resource.vscode-cdn.net/workspace/a.png?t=1"
	let router: MessageRouter

	beforeEach(() => {
		vi.clearAllMocks()
		router = new MessageRouter()
		registerChatHandlers(router)
		vi.mocked(fs.readFile).mockResolvedValue(Buffer.from("png"))
	})

	it("reads a generated image from its file", async () => {
		mockedIsPathOutsideWorkspace.mockReturnValue(false)

		await router.route(createMockContext(), { type: "saveImage", dataUri: webviewUri, text: "/workspace/a.png" })

		expect(vi.mocked(saveImage).mock.calls[0]?.[0]).toBe("data:image/png;base64,cG5n")
	})

	it("does not read a file outside the workspace", async () => {
		mockedIsPathOutsideWorkspace.mockReturnValue(true)

		await router.route(createMockContext(), { type: "saveImage", dataUri: webviewUri, text: "/etc/a.png" })

		expect(fs.readFile).not.toHaveBeenCalled()
	})
})
