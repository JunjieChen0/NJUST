import { beforeEach, describe, expect, it, vi } from "vitest"
import * as vscode from "vscode"

const { serverOptions } = vi.hoisted(() => ({
	serverOptions: [] as Array<{ authToken?: string; allowedCommands?: string[] }>,
}))

vi.mock("../../services/mcp-server/RooToolsMcpServer", () => ({
	RooToolsMcpServer: vi.fn(function (options: { authToken?: string }) {
		serverOptions.push(options)
		return { start: vi.fn().mockResolvedValue(undefined), stop: vi.fn().mockResolvedValue(undefined) }
	}),
}))
vi.mock("../../utils/path", () => ({ getWorkspacePath: () => "/workspace" }))
vi.mock("../../i18n", () => ({ t: (key: string) => key }))
vi.mock("vscode", () => ({
	workspace: { getConfiguration: vi.fn(), onDidChangeWorkspaceFolders: vi.fn(() => ({ dispose: vi.fn() })) },
	window: { showInformationMessage: vi.fn(), showWarningMessage: vi.fn() },
	commands: { registerCommand: vi.fn(() => ({ dispose: vi.fn() })) },
	env: { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } },
	ConfigurationTarget: { Global: 1 },
}))

import { setupMcpToolsServer } from "../mcpToolsServer"
import { asMock } from "../../__tests__/helpers/asMock"

const SECRET_KEY = "njust-ai.mcpServer.authToken"

async function setup({
	enabled = true,
	settingToken = "",
	secretToken,
	storeError,
}: { enabled?: boolean; settingToken?: string; secretToken?: string; storeError?: Error } = {}) {
	const settings: Record<string, unknown> = { "mcpServer.enabled": enabled, "mcpServer.authToken": settingToken }
	const update = vi.fn().mockResolvedValue(undefined)
	vi.mocked(vscode.workspace.getConfiguration).mockReturnValue(
		asMock<vscode.WorkspaceConfiguration>({
			get: (key: string, fallback: unknown) => settings[key] ?? fallback,
			update,
		}),
	)

	const secrets = new Map<string, string>(secretToken ? [[SECRET_KEY, secretToken]] : [])
	const store = vi.fn(async (key: string, value: string) => {
		if (storeError) throw storeError
		secrets.set(key, value)
	})
	const log: string[] = []
	await setupMcpToolsServer({
		context: asMock<vscode.ExtensionContext>({
			secrets: { get: vi.fn(async (key: string) => secrets.get(key)), store },
			subscriptions: [],
		}),
		outputChannel: asMock<vscode.OutputChannel>({ appendLine: (line: string) => log.push(line) }),
		defaultCommands: [],
	})
	return { secrets, store, update, log }
}

async function runCopyCommand(): Promise<void> {
	const registration = vi
		.mocked(vscode.commands.registerCommand)
		.mock.calls.find(([id]) => id.endsWith(".copyMcpServerToken"))
	await registration![1]()
}

describe("setupMcpToolsServer auth token", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		serverOptions.length = 0
		vi.mocked(vscode.window.showInformationMessage).mockResolvedValue(undefined)
	})

	it("generates and stores a strong token when none is configured", async () => {
		const { secrets, log } = await setup()

		const token = serverOptions[0].authToken
		expect(token).toMatch(/^[\w-]{43}$/)
		expect(secrets.get(SECRET_KEY)).toBe(token)
		expect(log.join("\n")).not.toContain(token)
		expect(vscode.window.showInformationMessage).toHaveBeenCalledOnce()
	})

	it("adds nothing to the allowed commands of the user", async () => {
		await setup()

		expect(serverOptions[0].allowedCommands).toEqual([])
	})

	it("reuses the stored token without prompting", async () => {
		const { store } = await setup({ secretToken: "stored" })

		expect(serverOptions[0].authToken).toBe("stored")
		expect(store).not.toHaveBeenCalled()
		expect(vscode.window.showInformationMessage).not.toHaveBeenCalled()
	})

	it("lets a token from settings replace the stored one, then clears the setting", async () => {
		const { secrets, update } = await setup({ settingToken: " chosen ", secretToken: "stored" }) // gitleaks:allow

		expect(serverOptions[0].authToken).toBe("chosen")
		expect(secrets.get(SECRET_KEY)).toBe("chosen")
		expect(update).toHaveBeenCalledWith("mcpServer.authToken", undefined, vscode.ConfigurationTarget.Global)
	})

	it("still starts authenticated and keeps the setting when secret storage fails", async () => {
		const { update, log } = await setup({ settingToken: "chosen", storeError: new Error("keychain locked") })

		expect(serverOptions[0].authToken).toBe("chosen")
		expect(update).not.toHaveBeenCalled()
		expect(log.join("\n")).toContain("keychain locked")
		expect(log.join("\n")).not.toContain("chosen")
	})

	it("copies the active token even when it could not be stored", async () => {
		await setup({ storeError: new Error("keychain locked") })

		await runCopyCommand()

		expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith(serverOptions[0].authToken)
	})

	it("explains that the server is disabled when there is no token to copy", async () => {
		await setup({ enabled: false })

		await runCopyCommand()

		expect(serverOptions).toHaveLength(0)
		expect(vscode.env.clipboard.writeText).not.toHaveBeenCalled()
		expect(vscode.window.showWarningMessage).toHaveBeenCalledOnce()
	})
})
