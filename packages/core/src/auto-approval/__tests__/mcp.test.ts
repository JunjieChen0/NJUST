import type { McpServer } from "@njust-ai/types"

import { isMcpToolAlwaysAllowed } from "../mcp.js"

const server = (source: "global" | "project", alwaysAllow: boolean): McpServer => ({
	name: "db",
	config: "{}",
	status: "connected",
	source,
	tools: [{ name: "query", alwaysAllow }],
})

describe("isMcpToolAlwaysAllowed", () => {
	const use = { type: "use_mcp_tool", serverName: "db", toolName: "query" } as const

	it.each([true, false])("applies the settings of the project server (%s) that receives the call", (allowed) => {
		const servers = [server("global", !allowed), server("project", allowed)]
		expect(isMcpToolAlwaysAllowed(use, servers)).toBe(allowed)
	})

	it("uses the global server when there is no other", () => {
		expect(isMcpToolAlwaysAllowed(use, [server("global", true)])).toBe(true)
		expect(isMcpToolAlwaysAllowed(use, [])).toBe(false)
	})
})
