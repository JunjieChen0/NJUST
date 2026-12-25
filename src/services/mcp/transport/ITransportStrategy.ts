import type { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import type { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js"
import type { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"

export interface TransportCallbacks {
	onError: (error: Error | unknown) => void | Promise<void>
	onClose: () => void | Promise<void>
	onStderr?: (data: Buffer) => void // stdio only
	/**
	 * Called when the connection ended and the transport cannot reconnect on its own.
	 * The server stays disconnected until it is restarted manually.
	 */
	onReconnectExhausted?: (name: string) => void | Promise<void>
	/** The tool call timeout in seconds, which the user can change while the server is connected. */
	getTimeout?: () => number | undefined
}

export interface TransportServerConfig {
	command?: string
	args?: string[]
	env?: Record<string, string>
	cwd?: string
	url?: string
	headers?: Record<string, string>
	/** Tool call timeout in seconds */
	timeout?: number
}

export interface ITransportStrategy {
	readonly type: string
	createTransport(
		name: string,
		config: TransportServerConfig,
		callbacks: TransportCallbacks,
	): Promise<StdioClientTransport | SSEClientTransport | StreamableHTTPClientTransport>
}
