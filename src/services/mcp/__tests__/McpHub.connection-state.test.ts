import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"

const showErrorMessage = vi.hoisted(() => vi.fn(async () => undefined))

vi.mock("vscode", () => ({
	workspace: { workspaceFolders: [], getConfiguration: () => ({ get: () => undefined }) },
	window: { showErrorMessage, showInformationMessage: vi.fn(), showWarningMessage: vi.fn() },
	commands: { executeCommand: vi.fn() },
	Disposable: { from: vi.fn() },
}))

import { McpHub } from "../McpHub"
import type { IMcpHubClient } from "../interfaces/IMcpHubClient"

// Minimal MCP server over stdio. It lists its tools on two pages and exits when asked to.
const SERVER = `
let buffer = ""
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n")
process.stdin.on("data", (data) => {
	buffer += data
	for (let i; (i = buffer.indexOf("\\n")) >= 0; buffer = buffer.slice(i + 1)) {
		const { id, method, params } = JSON.parse(buffer.slice(0, i))
		if (method === "initialize")
			send(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "s", version: "1" } })
		else if (method === "tools/list")
			send(id, params?.cursor
				? { tools: [{ name: "second", inputSchema: { type: "object" } }] }
				: { tools: [{ name: "first", inputSchema: { type: "object" } }], nextCursor: "2" })
		else if (method === "tools/call") process.exit(1)
		else if (id !== undefined) send(id, { resources: [], resourceTemplates: [] })
	}
})
`

describe("McpHub connection state", () => {
	let tempDir: string
	let settingsPath: string
	let client: IMcpHubClient
	let hub: McpHub

	const server = (extra: object = {}) => ({ command: "node", args: [path.join(tempDir, "server.cjs")], ...extra })
	const start = async (mcpServers: Record<string, unknown>) => {
		await fs.writeFile(settingsPath, JSON.stringify({ mcpServers }))
		hub = new McpHub(client)
		await hub.waitUntilReady()
	}

	beforeEach(async () => {
		showErrorMessage.mockClear()
		tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-hub-"))
		settingsPath = path.join(tempDir, "mcp_settings.json")
		await fs.writeFile(path.join(tempDir, "server.cjs"), SERVER)
		client = {
			cwd: tempDir,
			ensureSettingsDirectoryExists: async () => tempDir,
			ensureMcpServersDirectoryExists: async () => tempDir,
			getState: async () => ({ mcpEnabled: true }),
			getExtensionPackageVersion: () => "1.0.0",
			onMcpServersUpdated: vi.fn(async () => undefined),
			postMessageToWebview: vi.fn(async () => undefined),
		} as Partial<IMcpHubClient> as IMcpHubClient
	})

	afterEach(async () => {
		await hub.dispose()
		await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5 })
	})

	it("reads every page of the tool list", async () => {
		await start({ demo: server() })

		expect(hub.getAllServers()[0]!.tools?.map((tool) => tool.name)).toEqual(["first", "second"])
	})

	it("reports a server that exits unexpectedly as disconnected", async () => {
		await start({ demo: server() })
		expect(hub.getAllServers()[0]!.status).toBe("connected")

		await expect(hub.callTool("demo", "first")).rejects.toThrow()

		await vi.waitFor(() => expect(showErrorMessage).toHaveBeenCalledTimes(1), { timeout: 5_000 })
		expect(hub.getAllServers()[0]!.status).toBe("disconnected")
	})

	it("does not report a server that was removed on purpose", async () => {
		await start({ demo: server() })

		await hub.deleteConnection("demo", "global")

		expect(hub.getAllServers()).toEqual([])
		expect(showErrorMessage).not.toHaveBeenCalled()
	})

	it("keeps a server that failed to start in the list with its error", async () => {
		await start({ broken: { command: "node", args: ["-e", "process.exit(3)"] } })

		expect(hub.getAllServers()).toMatchObject([
			{ name: "broken", status: "disconnected", error: expect.stringMatching(/.+/) },
		])
		expect(showErrorMessage).not.toHaveBeenCalled()
	})

	it("does not bring back a server that is removed or replaced while it connects", async () => {
		const silent = { command: "node", args: ["-e", "process.stdin.resume()"] }
		await start({})
		const connect = () => {
			const connecting = hub.connectToServer("demo", hub["validateServerConfig"](silent, "demo"), "global")
			connecting.catch(() => {})
			return connecting
		}

		const removed = connect()
		await vi.waitFor(() => expect(hub.findConnection("demo")).toBeDefined(), { timeout: 5_000 })
		await hub.deleteConnection("demo", "global")
		await expect(removed).rejects.toThrow()
		expect(hub.connections).toEqual([])

		const replaced = connect()
		await vi.waitFor(() => expect(hub.findConnection("demo")).toBeDefined(), { timeout: 5_000 })
		await hub.updateServerConnections({ demo: server() }, "global")
		await expect(replaced).rejects.toThrow()
		expect(hub.connections.map((connection) => connection.server.status)).toEqual(["connected"])
	}, 20_000)

	it("does not bring back a server that is removed while its failed connection closes", async () => {
		await start({})
		const failing = { command: "node", args: ["-e", "process.exit(3)"] }
		const connecting = hub.connectToServer("demo", hub["validateServerConfig"](failing, "demo"), "global")
		connecting.catch(() => {})
		await vi.waitFor(() => expect(hub.findConnection("demo")?.server.status).toBe("disconnected"), {
			timeout: 5_000,
			interval: 1,
		})
		await hub.deleteConnection("demo", "global")

		await expect(connecting).rejects.toThrow()
		expect(hub.connections).toEqual([])
	}, 20_000)

	it("does not reconnect a server whose configuration did not change", async () => {
		process.env.MCP_TEST_VALUE = "value"
		const config = server({ env: { VALUE: "${env:MCP_TEST_VALUE}" } })
		await start({ demo: config })
		const before = hub.findConnection("demo")

		await hub.updateServerConnections({ demo: config }, "global")

		expect(hub.findConnection("demo")).toBe(before)
		delete process.env.MCP_TEST_VALUE
	})

	it("stays usable after the settings file is broken", async () => {
		await start({})
		await fs.writeFile(settingsPath, "{ broken")

		await hub.updateServerConnections({ demo: server() }, "global")

		expect(hub.isConnecting).toBe(false)
		expect(client.onMcpServersUpdated).toHaveBeenCalled()
	})
})
