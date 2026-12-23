import { randomBytes } from "crypto"
import * as vscode from "vscode"
import { TelemetryEventName } from "@njust-ai/types"
import { TelemetryService } from "@njust-ai/telemetry"
import { Package } from "../shared/package"
import { detectCangjieHome } from "../services/cangjie-lsp/cangjieToolUtils"
import { RooToolsMcpServer } from "../services/mcp-server/RooToolsMcpServer"
import { getWorkspacePath } from "../utils/path"
import { getErrorMessage } from "../shared/error-utils"
import { t } from "../i18n"

const MCP_AUTH_TOKEN_SECRET_KEY = "njust-ai.mcpServer.authToken"
const MCP_AUTH_TOKEN_BYTES = 32

export interface McpToolsServerDeps {
	context: vscode.ExtensionContext
	outputChannel: vscode.OutputChannel
	defaultCommands: string[]
}

/**
 * A token typed into settings wins, so users can still choose their own; it is
 * moved to SecretStorage. Otherwise reuse the stored token or generate one.
 */
async function resolveMcpAuthToken(
	{ context, outputChannel }: McpToolsServerDeps,
	config: vscode.WorkspaceConfiguration,
): Promise<{ authToken: string; generated: boolean }> {
	const settingToken = config.get<string>("mcpServer.authToken", "").trim()
	if (!settingToken) {
		const storedToken = await context.secrets.get(MCP_AUTH_TOKEN_SECRET_KEY)
		if (storedToken) return { authToken: storedToken, generated: false }
	}

	const authToken = settingToken || randomBytes(MCP_AUTH_TOKEN_BYTES).toString("base64url")
	try {
		await context.secrets.store(MCP_AUTH_TOKEN_SECRET_KEY, authToken)
		if (settingToken) {
			await config.update("mcpServer.authToken", undefined, vscode.ConfigurationTarget.Global)
		}
	} catch (error) {
		outputChannel.appendLine(
			`[McpToolsServer] Failed to move the auth token to secret storage: ${getErrorMessage(error)}. ` +
				`A generated token will change after VS Code restarts until this is resolved.`,
		)
	}
	return { authToken, generated: !settingToken }
}

/**
 * Start MCP Tools Server if enabled in settings.
 * Handles auth token SecretStorage migration and workspace folder changes.
 */
export async function setupMcpToolsServer(deps: McpToolsServerDeps): Promise<void> {
	const { context, outputChannel, defaultCommands } = deps
	const mcpServerConfig = vscode.workspace.getConfiguration(Package.name)

	let activeToken = ""
	const copyToken = async () => {
		if (!activeToken) {
			void vscode.window.showWarningMessage(t("info.mcp_server_token_unavailable"))
			return
		}
		await vscode.env.clipboard.writeText(activeToken)
		void vscode.window.showInformationMessage(t("info.mcp_server_token_copied"))
	}
	context.subscriptions.push(vscode.commands.registerCommand(`${Package.name}.copyMcpServerToken`, copyToken))

	const mcpServerEnabled = mcpServerConfig.get<boolean>("mcpServer.enabled", false)
	if (!mcpServerEnabled) return

	const port = mcpServerConfig.get<number>("mcpServer.port", 3100)
	const bindAddress = mcpServerConfig.get<string>("mcpServer.bindAddress", "127.0.0.1")

	const { authToken, generated } = await resolveMcpAuthToken(deps, mcpServerConfig)
	activeToken = authToken
	if (generated) {
		// Not awaited: the notification must not hold up activation.
		const copyLabel = t("info.mcp_server_token_copy")
		void vscode.window
			.showInformationMessage(t("info.mcp_server_token_generated"), copyLabel)
			.then((choice) => (choice === copyLabel ? copyToken() : undefined))
	}

	let rooToolsMcpServer: RooToolsMcpServer | undefined

	const startMcpServer = (wsPath: string) => {
		const cangjieHome = detectCangjieHome()
		const mergedAllowed = [...defaultCommands]
		if (cangjieHome) {
			mergedAllowed.push(cangjieHome)
		}
		rooToolsMcpServer = new RooToolsMcpServer({
			workspacePath: wsPath,
			port,
			bindAddress,
			authToken,
			allowedCommands: mergedAllowed,
			deniedCommands: mcpServerConfig.get<string[]>("deniedCommands", []),
		})

		rooToolsMcpServer
			.start()
			.then(() => {
				outputChannel.appendLine(
					`[McpToolsServer] Started on http://${bindAddress}:${port}/mcp (workspace: ${wsPath})`,
				)
				if (bindAddress === "0.0.0.0") {
					outputChannel.appendLine(
						`[McpToolsServer] WARNING: Server is accessible from remote machines. Ensure authToken is set and firewall rules are configured.`,
					)
				}
			})
			.catch((error) => {
				outputChannel.appendLine(`[McpToolsServer] Failed to start: ${getErrorMessage(error)}`)
				TelemetryService.reportError(error, TelemetryEventName.EXTENSION_INIT_ERROR)
			})

		context.subscriptions.push({
			dispose: () => {
				void rooToolsMcpServer?.stop()
			},
		})
	}

	const workspacePath = getWorkspacePath()
	if (workspacePath) {
		startMcpServer(workspacePath)
	}

	context.subscriptions.push(
		vscode.workspace.onDidChangeWorkspaceFolders(() => {
			const newPath = getWorkspacePath()
			if (!newPath) {
				return
			}
			if (rooToolsMcpServer) {
				void rooToolsMcpServer.updateWorkspacePath(newPath).then(
					() => outputChannel.appendLine(`[McpToolsServer] Workspace path updated to: ${newPath}`),
					(error: unknown) =>
						outputChannel.appendLine(
							`[McpToolsServer] Failed to update workspace path: ${getErrorMessage(error)}`,
						),
				)
			} else {
				startMcpServer(newPath)
			}
		}),
	)
}
