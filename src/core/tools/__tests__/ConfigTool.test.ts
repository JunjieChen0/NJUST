import { beforeEach, describe, expect, it, vi } from "vitest"
import * as vscode from "vscode"
import { configTool } from "../ConfigTool"
import { Package } from "../../../shared/package"
import type { Task } from "../../task/Task"
import type { ToolCallbacks } from "../BaseTool"
import { asMock } from "../../../__tests__/helpers/asMock"

vi.mock("vscode", async (importOriginal) => ({
	...(await importOriginal<typeof vscode>()),
	ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
}))

describe("ConfigTool registered settings", () => {
	const get = vi.fn()
	const inspect = vi.fn()
	const update = vi.fn()
	const rootGet = vi.fn()
	beforeEach(() => {
		vi.clearAllMocks()
		vi.spyOn(vscode.workspace, "getConfiguration").mockImplementation((section) => {
			if (section === undefined) return asMock<vscode.WorkspaceConfiguration>({ get: rootGet })
			if (section !== Package.name) throw new Error("Unregistered configuration section")
			return asMock<vscode.WorkspaceConfiguration>({ get, inspect, update })
		})
	})

	it("lists effective defaults and overrides even when inspecting the section returns undefined", async () => {
		inspect.mockReturnValue(undefined)
		const settings = { cangjieTools: { cjpmPath: "workspace-cjpm" }, debugProxy: { enabled: false } }
		rootGet.mockReturnValue(settings)
		const callbacks = {
			askApproval: vi.fn(),
			handleError: vi.fn(),
			pushToolResult: vi.fn(),
		}
		await configTool.execute({ action: "list" }, { consecutiveMistakeCount: 1 } as Task, callbacks as ToolCallbacks)
		expect(callbacks.handleError).not.toHaveBeenCalled()
		expect(callbacks.askApproval).not.toHaveBeenCalled()
		expect(callbacks.pushToolResult).toHaveBeenCalledWith(JSON.stringify(settings, null, 2))
		expect(rootGet).toHaveBeenCalledWith(Package.name, {})
	})

	it.each([{ action: "get", key: "memrl.embeddingApiKey" }, { action: "get", key: "memrl" }, { action: "list" }])(
		"does not return credentials for $action $key",
		async (params) => {
			get.mockImplementation((key: string) => (key === "memrl" ? { embeddingApiKey: "sk-secret" } : "sk-secret"))
			rootGet.mockReturnValue({ memrl: { embeddingApiKey: "sk-secret", embeddingModel: "m" } })
			const pushToolResult = vi.fn()
			await configTool.execute(
				params,
				{ consecutiveMistakeCount: 0 } as Task,
				{ pushToolResult } as Partial<ToolCallbacks> as ToolCallbacks,
			)
			expect(pushToolResult).toHaveBeenCalledOnce()
			expect(pushToolResult.mock.calls[0]![0]).toContain("[redacted]")
			expect(pushToolResult.mock.calls[0]![0]).not.toContain("sk-secret")
		},
	)

	it("shows what a set would change, without revealing credentials", async () => {
		const askApproval = vi.fn().mockResolvedValue(false)
		const request = async (key: string, value: string) => {
			await configTool.execute({ action: "set", key, value }, { consecutiveMistakeCount: 0 } as Task, {
				askApproval,
				handleError: vi.fn(),
				pushToolResult: vi.fn(),
			})
			const [type, text] = askApproval.mock.lastCall!
			expect(type).toBe("tool")
			return JSON.parse(text)
		}

		const plain = await request("cangjieTools.cjpmPath", "new-cjpm")
		expect(plain).toMatchObject({ tool: "toolPermission", toolName: "config" })
		expect(JSON.parse(plain.content)).toEqual({ action: "set", key: "cangjieTools.cjpmPath", value: "new-cjpm" })

		const secret = await request("memrl.embeddingApiKey", "plain-secret-value")
		expect(secret.content).toContain("memrl.embeddingApiKey")
		expect(secret.content).not.toContain("plain-secret-value")
	})

	it("describes the call when the permission engine asks", async () => {
		const askApproval = vi.fn().mockResolvedValue(true)
		await configTool.checkPermissions({ action: "list" }, {
			askApproval,
		} as Partial<ToolCallbacks> as ToolCallbacks)

		expect(JSON.parse(askApproval.mock.lastCall![1])).toEqual({
			tool: "toolPermission",
			toolName: "config",
			content: JSON.stringify({ action: "list" }, null, 2),
		})
	})

	it.each(["get", "list", "set"])("uses the registered section for %s", async (action) => {
		get.mockReturnValue(true)
		inspect.mockReturnValue({ defaultValue: { "cangjieTools.cjpmPath": "cjpm" } })
		update.mockResolvedValue(undefined)
		const callbacks = {
			askApproval: vi.fn().mockResolvedValue(true),
			handleError: vi.fn(),
			pushToolResult: vi.fn(),
		}
		await configTool.execute(
			{ action, key: "cangjieTools.cjpmPath", value: "new-cjpm" },
			{ consecutiveMistakeCount: 1 } as Task,
			callbacks as ToolCallbacks,
		)
		expect(callbacks.handleError).not.toHaveBeenCalled()
		expect(vscode.workspace.getConfiguration).toHaveBeenCalledWith(Package.name)
		if (action === "set")
			expect(update).toHaveBeenCalledWith(
				"cangjieTools.cjpmPath",
				"new-cjpm",
				vscode.ConfigurationTarget.Workspace,
			)
		else expect(callbacks.pushToolResult).toHaveBeenCalled()
	})
})
