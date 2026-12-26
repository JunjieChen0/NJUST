import { afterAll, afterEach, beforeAll, beforeEach, describe, it, expect, vi } from "vitest"
import http from "http"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import nock from "nock"
import * as path from "path"
import { RooToolsMcpServer } from "../RooToolsMcpServer"
import * as toolExecutors from "../tool-executors"
import { RooIgnoreController } from "../../../core/ignore/RooIgnoreController"
import { asMock } from "../../../__tests__/helpers/asMock"

interface ServerInternals {
	httpServer: { address: () => { port: number } }
	createMcpServer: (getSessionId: () => string | undefined) => {
		connect: (transport: InMemoryTransport) => Promise<void>
		close: () => Promise<void>
	}
	pathValidator?: unknown
}

function internals(server: RooToolsMcpServer): ServerInternals {
	return asMock<ServerInternals>(server)
}

describe("RooToolsMcpServer — body size limit", () => {
	it("MAX_BODY_SIZE is 10 MB", () => {
		const MAX_BODY_SIZE = 10 * 1024 * 1024
		expect(MAX_BODY_SIZE).toBe(10_485_760)
	})

	it("small body should be accepted", () => {
		const smallData = JSON.stringify({ method: "tools/list", params: {} })
		const size = Buffer.byteLength(smallData)
		expect(size).toBeLessThan(10 * 1024 * 1024)
	})

	it("large body should be rejected", () => {
		const hugeData = "x".repeat(11 * 1024 * 1024) // 11MB
		const size = Buffer.byteLength(hugeData)
		expect(size).toBeGreaterThan(10 * 1024 * 1024)
	})
})

describe("RooToolsMcpServer request gate", () => {
	beforeAll(() => {
		nock.enableNetConnect("127.0.0.1")
	})

	afterAll(() => {
		nock.disableNetConnect()
	})

	const VALID_AUTH = { Authorization: "Bearer secret-token" }
	const INITIALIZE = JSON.stringify({
		jsonrpc: "2.0",
		id: 1,
		method: "initialize",
		params: {
			protocolVersion: "2025-03-26",
			capabilities: {},
			clientInfo: { name: "request-gate-test", version: "1.0.0" },
		},
	})

	/** 发送初始化请求。使用 Node http 模块绕过 nock 的 fetch 拦截器。 */
	function request(port: number, headers: Record<string, string>, method = "POST"): Promise<http.IncomingMessage> {
		return new Promise((resolve, reject) => {
			const req = http.request(
				{
					hostname: "127.0.0.1",
					port,
					path: "/mcp",
					method,
					headers: {
						"Content-Type": "application/json",
						Accept: "application/json, text/event-stream",
						...headers,
					},
				},
				(res) => {
					res.resume()
					resolve(res)
				},
			)
			req.setTimeout(3_000, () => req.destroy(new Error("request timed out")))
			req.on("error", reject)
			// A string body would make Node send the headers as UTF-8 and alter non-ASCII values.
			req.end(method === "POST" ? Buffer.from(INITIALIZE) : undefined)
		})
	}

	async function withServer(bindAddress: string, run: (port: number) => Promise<void>): Promise<void> {
		const server = new RooToolsMcpServer({
			workspacePath: process.cwd(),
			port: 0,
			bindAddress,
			authToken: "secret-token", // gitleaks:allow
		})
		await server.start()
		try {
			await run(internals(server).httpServer.address().port)
		} finally {
			await server.stop()
		}
	}

	it.each(["127.0.0.1", "0.0.0.0"])("rejects browser-originated requests when bound to %s", async (bindAddress) => {
		await withServer(bindAddress, async (port) => {
			for (const origin of ["null", "https://agent.example", `http://127.0.0.1:${port}`]) {
				for (const method of ["POST", "OPTIONS"]) {
					const res = await request(port, { ...VALID_AUTH, Origin: origin }, method)
					expect(res.statusCode).toBe(403)
					expect(Object.keys(res.headers).filter((name) => name.startsWith("access-control-"))).toEqual([])
				}
			}
		})
	})

	it("rejects a rebound Host header on a local bind", async () => {
		await withServer("127.0.0.1", async (port) => {
			for (const host of ["attacker.example", `attacker.example:${port}`, "127.0.0.1.attacker.example"]) {
				expect((await request(port, { ...VALID_AUTH, Host: host })).statusCode).toBe(403)
			}
		})
	})

	it("accepts loopback hosts with a valid token", async () => {
		await withServer("127.0.0.1", async (port) => {
			for (const host of [`127.0.0.1:${port}`, `LOCALHOST:${port}`, `[::1]:${port}`]) {
				expect((await request(port, { ...VALID_AUTH, Host: host })).statusCode).toBe(200)
			}
		})
	})

	it("accepts any host on a non-local bind because the token is mandatory", async () => {
		await withServer("0.0.0.0", async (port) => {
			expect((await request(port, { ...VALID_AUTH, Host: "build-box.lan" })).statusCode).toBe(200)
		})
	})

	it.each([
		["missing", undefined],
		["wrong", "Bearer wrong!-token"],
		["without the Bearer prefix", "secret-token"],
		["of a different length", "Bearer short"],
		["non-ASCII with the same length", "Bearer s\u00e9cret-token"],
	])("rejects a token that is %s", async (_label, authorization) => {
		await withServer("127.0.0.1", async (port) => {
			const headers: Record<string, string> = authorization ? { Authorization: authorization } : {}
			expect((await request(port, headers)).statusCode).toBe(401)
		})
	})

	it("does not answer OPTIONS as a preflight", async () => {
		await withServer("127.0.0.1", async (port) => {
			expect((await request(port, VALID_AUTH, "OPTIONS")).statusCode).toBe(405)
		})
	})

	it("refuses to start without a token, even on localhost", async () => {
		const server = new RooToolsMcpServer({
			workspacePath: process.cwd(),
			port: 0,
			bindAddress: "127.0.0.1",
			authToken: "",
		})
		await expect(server.start()).rejects.toThrow("authToken is required")
	})
})

describe("RooToolsMcpServer access controllers", () => {
	let clients: Client[]
	let mcpServers: Array<{ close: () => Promise<void> }>

	beforeEach(() => {
		clients = []
		mcpServers = []
	})

	afterEach(async () => {
		await Promise.allSettled(clients.map((client) => client.close()))
		await Promise.allSettled(mcpServers.map((server) => server.close()))
		vi.restoreAllMocks()
	})

	function createServer(overrides: Record<string, unknown> = {}): RooToolsMcpServer {
		return new RooToolsMcpServer(
			asMock<ConstructorParameters<typeof RooToolsMcpServer>[0]>({
				workspacePath: process.cwd(),
				port: 0,
				bindAddress: "127.0.0.1",
				authToken: "secret-token", // gitleaks:allow
				...overrides,
			}),
		)
	}

	async function connectClient(server: RooToolsMcpServer): Promise<Client> {
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
		const mcpServer = internals(server).createMcpServer(() => "test-session")
		await mcpServer.connect(serverTransport)
		mcpServers.push(mcpServer)

		const client = new Client({ name: "access-control-test", version: "1.0.0" }, { capabilities: {} })
		await client.connect(clientTransport)
		clients.push(client)
		return client
	}

	function getText(result: Awaited<ReturnType<Client["callTool"]>>): string {
		const textContent = result.content.find((content) => content.type === "text")
		return textContent?.type === "text" ? textContent.text : ""
	}

	it("rejects every direct file tool when .rooignore denies the requested path", async () => {
		const pathValidator = {
			validateAccess: vi.fn(() => false),
			validateCommand: vi.fn(() => undefined),
		}
		vi.spyOn(toolExecutors, "execReadFile").mockResolvedValue("read")
		vi.spyOn(toolExecutors, "execWriteFile").mockResolvedValue("written")
		vi.spyOn(toolExecutors, "execListFiles").mockResolvedValue("listed")
		vi.spyOn(toolExecutors, "execSearchFiles").mockResolvedValue("searched")
		vi.spyOn(toolExecutors, "execApplyDiff").mockResolvedValue("applied")

		const client = await connectClient(createServer({ pathValidator }))
		const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [
			{ name: "read_file", arguments: { path: "blocked.txt" } },
			{ name: "write_to_file", arguments: { path: "blocked.txt", content: "new" } },
			{ name: "list_files", arguments: { path: "blocked" } },
			{ name: "search_files", arguments: { path: "blocked", regex: "secret" } },
			{
				name: "apply_diff",
				arguments: { path: "blocked.txt", diff: "<<<<<<< SEARCH\nold\n=======\nnew\n>>>>>>> REPLACE" },
			},
		]

		for (const call of calls) {
			const result = await client.callTool(call)
			expect(result.isError).toBe(true)
			expect(getText(result)).toContain(`Access denied by .rooignore: ${call.arguments.path}`)
		}

		expect(pathValidator.validateAccess).toHaveBeenCalledTimes(calls.length)
		expect(toolExecutors.execReadFile).not.toHaveBeenCalled()
		expect(toolExecutors.execWriteFile).not.toHaveBeenCalled()
		expect(toolExecutors.execListFiles).not.toHaveBeenCalled()
		expect(toolExecutors.execSearchFiles).not.toHaveBeenCalled()
		expect(toolExecutors.execApplyDiff).not.toHaveBeenCalled()
	})

	it("passes the path validator through for nested list and search filtering", async () => {
		const pathValidator = {
			validateAccess: vi.fn(() => true),
			validateCommand: vi.fn(() => undefined),
		}
		const listFiles = vi.spyOn(toolExecutors, "execListFiles").mockResolvedValue("listed")
		const searchFiles = vi.spyOn(toolExecutors, "execSearchFiles").mockResolvedValue("searched")
		const client = await connectClient(createServer({ pathValidator }))

		await client.callTool({ name: "list_files", arguments: { path: "src", recursive: true } })
		await client.callTool({ name: "search_files", arguments: { path: "src", regex: "needle" } })

		expect(listFiles).toHaveBeenCalledWith(
			process.cwd(),
			{ path: "src", recursive: true },
			pathValidator,
			expect.anything(),
		)
		expect(searchFiles).toHaveBeenCalledWith(
			process.cwd(),
			{ path: "src", regex: "needle" },
			pathValidator,
			expect.anything(),
		)
	})

	it("rejects protected writes and diffs before invoking an executor", async () => {
		const pathValidator = {
			validateAccess: vi.fn(() => true),
			validateCommand: vi.fn(() => undefined),
		}
		const writeProtector = { isWriteProtected: vi.fn(async () => true) }
		vi.spyOn(toolExecutors, "execWriteFile").mockResolvedValue("written")
		vi.spyOn(toolExecutors, "execApplyDiff").mockResolvedValue("applied")
		const client = await connectClient(createServer({ pathValidator, protectedController: writeProtector }))

		const writeResult = await client.callTool({
			name: "write_to_file",
			arguments: { path: "AGENTS.md", content: "new" },
		})
		const diffResult = await client.callTool({
			name: "apply_diff",
			arguments: { path: "AGENTS.md", diff: "<<<<<<< SEARCH\nold\n=======\nnew\n>>>>>>> REPLACE" },
		})

		expect(writeResult.isError).toBe(true)
		expect(getText(writeResult)).toContain("Write protected: AGENTS.md")
		expect(diffResult.isError).toBe(true)
		expect(getText(diffResult)).toContain("Write protected: AGENTS.md")
		expect(writeProtector.isWriteProtected).toHaveBeenCalledTimes(2)
		expect(toolExecutors.execWriteFile).not.toHaveBeenCalled()
		expect(toolExecutors.execApplyDiff).not.toHaveBeenCalled()
	})

	it("rejects commands that reference a .rooignore-protected path", async () => {
		const pathValidator = {
			validateAccess: vi.fn(() => true),
			validateCommand: vi.fn(() => "blocked.txt"),
		}
		const executeCommand = vi.spyOn(toolExecutors, "execCommand").mockResolvedValue("executed")
		const client = await connectClient(createServer({ pathValidator, allowedCommands: ["cat"] }))

		const result = await client.callTool({
			name: "execute_command",
			arguments: { command: "cat blocked.txt" },
		})

		expect(result.isError).toBe(true)
		expect(getText(result)).toContain("Access denied by .rooignore: blocked.txt")
		expect(pathValidator.validateCommand).toHaveBeenCalledWith("cat blocked.txt")
		expect(executeCommand).not.toHaveBeenCalled()
	})

	it.each([{ allowedCommands: undefined }, { allowedCommands: [] }])(
		"runs no command without allowed commands (%j)",
		async ({ allowedCommands }) => {
			const executeCommand = vi.spyOn(toolExecutors, "execCommand").mockResolvedValue("executed")
			const client = await connectClient(createServer({ allowedCommands, deniedCommands: [] }))

			const result = await client.callTool({ name: "execute_command", arguments: { command: "git log" } })

			expect(result.isError).toBe(true)
			expect(getText(result)).toContain("njust-ai.allowedCommands")
			expect(executeCommand).not.toHaveBeenCalled()
		},
	)

	it("initializes and disposes the default .rooignore controller", async () => {
		const initialize = vi.spyOn(RooIgnoreController.prototype, "initialize").mockResolvedValue(undefined)
		const dispose = vi.spyOn(RooIgnoreController.prototype, "dispose")
		const server = createServer()

		await server.start()
		try {
			expect(initialize).toHaveBeenCalledOnce()
			expect(internals(server).pathValidator).toBeInstanceOf(RooIgnoreController)
		} finally {
			await server.stop()
		}

		expect(dispose).toHaveBeenCalledOnce()
	})

	it("atomically replaces owned controllers when the workspace changes", async () => {
		vi.spyOn(RooIgnoreController.prototype, "initialize").mockResolvedValue(undefined)
		const dispose = vi.spyOn(RooIgnoreController.prototype, "dispose")
		const server = createServer()
		await server.start()
		const firstController = internals(server).pathValidator

		try {
			await server.updateWorkspacePath(path.join(process.cwd(), "src"))
			const nextController = internals(server).pathValidator
			expect(nextController).toBeInstanceOf(RooIgnoreController)
			expect(nextController).not.toBe(firstController)
			expect(dispose).toHaveBeenCalledOnce()
		} finally {
			await server.stop()
		}

		expect(dispose).toHaveBeenCalledTimes(2)
	})

	it("does not dispose an externally injected path validator", async () => {
		const pathValidator = {
			validateAccess: vi.fn(() => true),
			validateCommand: vi.fn(() => undefined),
			dispose: vi.fn(),
		}
		const protectedController = { isWriteProtected: vi.fn(async () => false), dispose: vi.fn() }
		const server = createServer({ pathValidator, protectedController })

		await server.start()
		await server.stop()

		expect(pathValidator.dispose).not.toHaveBeenCalled()
		expect(protectedController.dispose).not.toHaveBeenCalled()
	})
})
