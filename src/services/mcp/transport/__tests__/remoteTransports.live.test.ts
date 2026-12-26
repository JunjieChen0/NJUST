// Runs both remote transports against real SDK servers, because mocked transports hid lost request headers.
import http from "http"
import type { AddressInfo } from "net"
import { randomUUID } from "crypto"

import nock from "nock"

import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"

import { SseTransportStrategy } from "../SseTransportStrategy"
import { StreamableHttpTransportStrategy } from "../StreamableHttpTransportStrategy"

const callbacks = { onError: async () => {}, onClose: async () => {}, onReconnectExhausted: async () => {} }

function createServer() {
	const server = new McpServer({ name: "live", version: "1.0.0" })
	server.registerTool("ping", { description: "Replies pong" }, async () => ({
		content: [{ type: "text", text: "pong" }],
	}))
	return server
}

async function listen(handler: http.RequestListener) {
	const server = http.createServer(handler)
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
	return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

describe("remote MCP transports against a real server", () => {
	let server: http.Server | undefined
	const client = () => new Client({ name: "test", version: "1.0.0" })

	beforeAll(() => nock.enableNetConnect("127.0.0.1"))
	afterAll(() => nock.disableNetConnect())

	afterEach(async () => {
		server?.closeAllConnections()
		await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
		server = undefined
	})

	it("keeps the session and the configured headers over streamable HTTP", async () => {
		const seen: http.IncomingHttpHeaders[] = []
		const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() })
		await createServer().connect(transport)
		const listening = await listen((req, res) => {
			seen.push(req.headers)
			void transport.handleRequest(req, res)
		})
		server = listening.server

		const mcp = client()
		await mcp.connect(
			await new StreamableHttpTransportStrategy().createTransport(
				"live",
				{ url: `${listening.origin}/mcp`, headers: { Authorization: "Bearer token" } },
				callbacks,
			),
		)

		expect((await mcp.callTool({ name: "ping" })).content).toEqual([{ type: "text", text: "pong" }])
		expect(seen.every((headers) => headers.authorization === "Bearer token")).toBe(true)
		expect(seen.at(-1)?.["mcp-session-id"]).toBe(transport.sessionId)
		await mcp.close()
	})

	it("sends the expected headers over SSE", async () => {
		const seen: http.IncomingHttpHeaders[] = []
		let transport: SSEServerTransport | undefined
		const listening = await listen((req, res) => {
			seen.push(req.headers)
			if (req.method === "GET") {
				transport = new SSEServerTransport("/messages", res)
				void createServer().connect(transport)
			} else {
				void transport?.handlePostMessage(req, res)
			}
		})
		server = listening.server

		const mcp = client()
		await mcp.connect(
			await new SseTransportStrategy().createTransport(
				"live",
				{ url: `${listening.origin}/sse`, headers: { Authorization: "Bearer token" } },
				callbacks,
			),
		)

		expect((await mcp.callTool({ name: "ping" })).content).toEqual([{ type: "text", text: "pong" }])
		expect(seen.every((headers) => headers.authorization === "Bearer token")).toBe(true)
		expect(seen[0]?.accept).toBe("text/event-stream")
		await mcp.close()
	})
})
