import * as vscode from "vscode"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"

import type { McpServer } from "@njust-ai/types"

import type { McpConnection, McpHubInternal, ServerConfigSchema } from "./McpHub"
import type { z } from "zod"

import { injectVariables } from "../../utils/config"
import { sanitizeMcpName } from "../../utils/mcp-name"
import { logger } from "../../shared/logger"
import { t } from "../../i18n"

import { TransportFactory } from "./transport/TransportFactory"
import type { TransportCallbacks } from "./transport/ITransportStrategy"

export async function connectToServerWithHub(
	hub: McpHubInternal,
	name: string,
	config: z.infer<typeof ServerConfigSchema>,
	source: "global" | "project" = "global",
): Promise<void> {
	// Remove existing connection if it exists with the same source
	await hub.deleteConnection(name, source)

	// Register the sanitized name for O(1) lookup
	const sanitizedName = sanitizeMcpName(name)
	hub.sanitizedNameRegistry.set(sanitizedName, name)

	// Check if MCP is globally enabled
	const mcpEnabled = await hub.isMcpEnabled()
	if (!mcpEnabled) {
		// Still create a connection object to track the server, but don't actually connect
		const connection = hub.createPlaceholderConnection(name, config, source, "mcpDisabled")
		hub.connections.push(connection)
		return
	}

	// Skip connecting to disabled servers
	if (config.disabled) {
		// Still create a connection object to track the server, but don't actually connect
		const connection = hub.createPlaceholderConnection(name, config, source, "serverDisabled")
		hub.connections.push(connection)
		return
	}

	// Set up file watchers for enabled servers
	hub.setupFileWatcher(name, config, source)

	const server: McpServer = {
		name,
		// Keep the variables unresolved: the stored config is compared with the settings
		// file, shown in the UI and used again to restart the server.
		config: JSON.stringify(config),
		status: "connecting",
		disabled: config.disabled,
		source,
		projectPath: source === "project" ? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath : undefined,
		errorHistory: [],
	}
	// The hub drops a connection before closing it, so events of a connection that is
	// no longer listed come from a deliberate close or restart.
	const isListed = () => hub.connections.some((connection) => connection.server === server)
	// After a failed start the server stays listed; closing it must not replace the reason of the failure.
	const isOpen = () =>
		hub.connections.some((connection) => connection.type === "connected" && connection.server === server)
	let wasListed = false
	let hasConnected = false

	try {
		const client = new Client(
			{
				name: "NJUST_AI",
				version: hub.providerRef.deref()?.getExtensionPackageVersion() ?? "1.0.0",
			},
			{
				capabilities: {},
			},
		)

		// Inject variables to the config (environment, magic variables,...)
		const configInjected = (await injectVariables(config, {
			env: process.env,
			workspaceFolder: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "",
		})) as typeof config

		const factory = new TransportFactory()

		const callbacks: TransportCallbacks = {
			onError: async (error) => {
				if (!isOpen()) return
				server.status = "disconnected"
				appendErrorMessageToServer(server, error instanceof Error ? error.message : `${error}`)
				await hub.notifyWebviewOfServerChanges()
			},
			onClose: async () => {
				if (!isOpen()) return
				server.status = "disconnected"
				await hub.notifyWebviewOfServerChanges()
			},
			onReconnectExhausted: async (serverName) => {
				// A server that never connected is reported by the caller below.
				if (!isListed() || !hasConnected) return
				server.status = "disconnected"
				appendErrorMessageToServer(
					server,
					`MCP server "${serverName}" disconnected. Please check the server and restart it manually.`,
				)
				await hub.notifyWebviewOfServerChanges()
				const openSettings = t("common:notifications.mcp_open_settings")
				vscode.window
					.showErrorMessage(t("common:notifications.mcp_disconnected", { server: serverName }), openSettings)
					.then((selection) => {
						if (selection && selection === openSettings) {
							vscode.commands.executeCommand("njust-ai.mcpSettings")
						}
					})
			},
			getTimeout: () => (JSON.parse(server.config) as { timeout?: number }).timeout,
			onStderr: (data) => {
				appendErrorMessageToServer(server, data.toString())
				if (isListed() && server.status === "disconnected") {
					hub.notifyWebviewOfServerChanges().catch((err: Error) => {
						logger.error("McpHub", `Failed to notify webview of server changes:`, err)
					})
				}
			},
		}

		const transport = await factory.create(name, configInjected.type, configInjected, callbacks)
		hub.connections.push({ type: "connected", server, client, transport })
		wasListed = true

		// Connect (this will automatically start the transport)
		await client.connect(transport)
		hasConnected = true
		server.status = "connected"
		server.error = ""
		server.instructions = client.getInstructions()

		// Initial fetch of tools and resources
		server.tools = await hub.fetchToolsList(name, source)
		server.resources = await hub.fetchResourcesList(name, source)
		server.resourceTemplates = await hub.fetchResourceTemplatesList(name, source)
	} catch (error) {
		// Removed or replaced while it was connecting: leave the list and any new connection alone.
		if (wasListed ? !isListed() : hub.findConnection(name, source)) throw error

		// Keep the server in the list so that the user can see what went wrong and restart it. The entry
		// is swapped before closing, during which the server can be removed or replaced.
		server.status = "disconnected"
		appendErrorMessageToServer(server, error instanceof Error ? error.message : `${error}`)
		const failed = hub.connections.find((connection) => connection.server === server)
		hub.connections = [
			...hub.connections.filter((connection) => connection !== failed),
			{ type: "disconnected", server, client: null, transport: null },
		]
		if (failed?.type === "connected") {
			try {
				await failed.transport.close()
				await failed.client.close()
			} catch (closeError) {
				logger.error("McpHub", `Failed to close transport for ${name}:`, closeError)
			}
		}
		throw error
	}
}

export function appendErrorMessageToConnection(
	connection: McpConnection,
	error: string,
	level: "error" | "warn" | "info" = "error",
) {
	appendErrorMessageToServer(connection.server, error, level)
}

function appendErrorMessageToServer(server: McpServer, error: string, level: "error" | "warn" | "info" = "error") {
	const MAX_ERROR_LENGTH = 1000
	const truncatedError =
		error.length > MAX_ERROR_LENGTH ? `${error.substring(0, MAX_ERROR_LENGTH)}...(error message truncated)` : error

	// Add to error history
	if (!server.errorHistory) {
		server.errorHistory = []
	}

	server.errorHistory.push({
		message: truncatedError,
		timestamp: Date.now(),
		level,
	})

	// Keep only the last 100 errors
	if (server.errorHistory.length > 100) {
		server.errorHistory = server.errorHistory.slice(-100)
	}

	// Update the current error message
	server.error = truncatedError
}
