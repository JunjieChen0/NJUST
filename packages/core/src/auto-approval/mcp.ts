import type { McpServerUse, McpServer, McpTool } from "@njust-ai/types"

export function isMcpToolAlwaysAllowed(mcpServerUse: McpServerUse, mcpServers: McpServer[] | undefined): boolean {
	if (mcpServerUse.type === "use_mcp_tool" && mcpServerUse.toolName) {
		const candidates = mcpServers?.filter((s: McpServer) => s.name === mcpServerUse.serverName)
		// A project server replaces the global server of the same name, so its settings apply.
		const server = candidates?.find((s) => s.source === "project") ?? candidates?.[0]
		const tool = server?.tools?.find((t: McpTool) => t.name === mcpServerUse.toolName)
		return tool?.alwaysAllow || false
	}

	return false
}
