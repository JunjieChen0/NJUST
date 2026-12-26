import * as vscode from "vscode"
import * as dotenvx from "@dotenvx/dotenvx"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"

import { customToolRegistry } from "@njust-ai/core"
import { TelemetryEventName } from "@njust-ai/types"
import { TelemetryService } from "@njust-ai/telemetry"

import "./utils/path" // Necessary to have access to String.prototype.toPosix.
import { logger } from "./shared/logger"
import { t } from "./i18n"
import { initializeNetworkProxy } from "./utils/networkProxy"

import { Package } from "./shared/package"
import { formatLanguage } from "./shared/language"
import { ContextProxy } from "./core/config/ContextProxy"
import { ClineProvider } from "./core/webview/ClineProvider"
import { taskEventBus } from "./core/events/TaskEventBus"
import { DIFF_VIEW_URI_SCHEME } from "./integrations/editor/diffViewConstants"
import { TerminalRegistry } from "./integrations/terminal/TerminalRegistry"
import { McpServerManager } from "./services/mcp/McpServerManager"
import { CodeIndexManager } from "./services/code-index/manager"
import { AuditLogger } from "./services/AuditLogger"
import { ErrorReportingClient } from "./services/telemetry/ErrorReportingClient"
import { AuditSink } from "./services/AuditSink"
import { setAuditServices } from "./services/auditAccessor"
import { scanGeneratedFilesForCleanup, initTestCleanup } from "./services/cangjie-lsp/cangjieGeneratedTestCleanup"
import { migrateSettings } from "./utils/migrateSettings"
import { autoImportSettings } from "./core/config/autoImportSettings"
import { startupProfiler } from "./utils/profiler"
import { decodeDiffBase64Query } from "./utils/decodeDiffBase64Query"
import { API } from "./extension/api"
import { TokenBucketRateLimiter } from "./services/rate-limiter/TokenBucketRateLimiter"
import { setModelCacheStore } from "./api/providers/fetchers/modelCacheStore"
import { setApiEventBus } from "./api/retry/event-bus"

import {
	handleUri,
	registerCommands,
	registerCodeActions,
	registerTerminalActions,
	CodeActionProvider,
} from "./activate"
import { initializeI18n } from "./i18n"
import { ChatParticipantHandler, registerLMTools } from "./chat"
import { InlineCompletionProvider } from "./services/inline-completion/InlineCompletionProvider"
import { resolveInlineCompletionApiHandler } from "./services/inline-completion/inlineCompletionApi"
import { getErrorMessage } from "./shared/error-utils"
import { SandboxExecutionService, VSCodeSandboxConfigProvider } from "./services/sandbox"

import { initializeCloudAgent } from "./activate/cloudAgentInit"
import { initializeCangjieLanguage, wireCangjieCommands, disposeCangjieLanguage } from "./activate/cangjieLanguage"
import { setupMcpToolsServer } from "./activate/mcpToolsServer"
import { setupDevModeWatcher } from "./activate/devModeWatcher"
import { registerLatexCommands } from "./services/latex/latexCommands"
import { isKnownNodeInspectorProtocolError } from "./utils/nodeInspector"

/**
 * Built using https://github.com/microsoft/vscode-webview-ui-toolkit
 *
 * Inspired by:
 *  - https://github.com/microsoft/vscode-webview-ui-toolkit-samples/tree/main/default/weather-webview
 *  - https://github.com/microsoft/vscode-webview-ui-toolkit-samples/tree/main/frameworks/hello-world-react-cra
 */

let outputChannel: vscode.OutputChannel
let extensionContext: vscode.ExtensionContext
let auditLogger: AuditLogger | undefined
let auditSink: AuditSink | undefined
let contextProxy: ContextProxy | undefined
let provider: ClineProvider | undefined

// Captured process-level listeners so deactivate() can remove them.
// Without removal, repeated activation/deactivation (e.g. during dev reload)
// leaks listeners and inflates the process listener count indefinitely.
let unhandledRejectionListener: NodeJS.UnhandledRejectionListener | undefined
let uncaughtExceptionListener: NodeJS.UncaughtExceptionListener | undefined
let nodeInspectorWarningLogged = false

/** Remove the process-level listeners registered by activate(), if any. */
function removeProcessListeners(): void {
	if (unhandledRejectionListener) {
		process.removeListener("unhandledRejection", unhandledRejectionListener)
		unhandledRejectionListener = undefined
	}
	if (uncaughtExceptionListener) {
		process.removeListener("uncaughtException", uncaughtExceptionListener)
		uncaughtExceptionListener = undefined
	}
}

/**
 * Log and report from a process-level listener. Neither step may throw: an
 * exception thrown from an uncaughtException listener ends the host process.
 */
function reportFromProcessListener(message: string, error: Error): void {
	try {
		logger.error("Extension", message, error)
	} catch {
		// The logger itself failed; still try telemetry below.
	}
	try {
		TelemetryService.reportError(error, TelemetryEventName.UTILITY_ERROR)
	} catch {
		// Nothing left to report to.
	}
}

/** An Error for a rejection reason; String() itself can throw (e.g. Object.create(null)). */
function rejectionReasonToError(reason: unknown): Error {
	if (reason instanceof Error) return reason
	try {
		return new Error(String(reason))
	} catch {
		return new Error("Unhandled rejection (reason cannot be converted to a string)")
	}
}

export async function activate(context: vscode.ExtensionContext) {
	try {
		return await activateExtension(context)
	} catch (error) {
		// VS Code does not call deactivate() after a failed activation.
		removeProcessListeners()
		throw error
	}
}

async function activateExtension(context: vscode.ExtensionContext) {
	// Load environment variables from .env file
	// The extension-level .env is optional (not shipped in production builds).
	// Avoid calling dotenvx when the file doesn't exist, otherwise dotenvx emits
	// a noisy [MISSING_ENV_FILE] error to the extension host console.
	const envPath = path.join(__dirname, "..", ".env")
	if (fs.existsSync(envPath)) {
		try {
			dotenvx.config({ path: envPath })
		} catch (e) {
			// Best-effort only: never fail extension activation due to optional env loading.
			logger.warn("Extension", "Failed to load environment variables:", e)
			TelemetryService.reportError(e, TelemetryEventName.EXTENSION_INIT_ERROR)
		}
	}

	startupProfiler.start("activate")
	extensionContext = context
	nodeInspectorWarningLogged = false
	// A repeated activate() without deactivate() must not stack a second pair of listeners.
	removeProcessListeners()
	// Neither listener may throw (see reportFromProcessListener), so each body is guarded as a whole.
	unhandledRejectionListener = (reason, _promise) => {
		try {
			reportFromProcessListener("Unhandled promise rejection:", rejectionReasonToError(reason))
		} catch {
			// Never throw from a process-level listener.
		}
	}
	process.on("unhandledRejection", unhandledRejectionListener)
	uncaughtExceptionListener = (error) => {
		try {
			if (isKnownNodeInspectorProtocolError(error)) {
				if (!nodeInspectorWarningLogged) {
					nodeInspectorWarningLogged = true
					logger.debug("Extension", "Ignored known Node inspector protocol error")
				}
				return
			}

			// Report only. This listener is process-wide in the shared extension host,
			// and re-throwing from here would re-enter this same listener in a loop.
			// Whether the host process keeps running is the VS Code host's decision.
			reportFromProcessListener("Uncaught exception:", error)
		} catch {
			// Never throw from a process-level listener.
		}
	}
	process.on("uncaughtException", uncaughtExceptionListener)
	outputChannel = vscode.window.createOutputChannel(Package.outputChannel)
	context.subscriptions.push(outputChannel)
	outputChannel.appendLine(`${Package.name} extension activated - ${JSON.stringify(Package)}`)

	// Initialize telemetry with file-based logging
	if (!TelemetryService.hasInstance()) {
		TelemetryService.createInstance({ telemetryDir: context.globalStorageUri.fsPath })
	}

	// Apply persisted telemetry preference (opt-out stops collection immediately)
	const telemetrySetting = context.globalState.get<string>("telemetrySetting") ?? "unset"
	if (telemetrySetting === "disabled") {
		TelemetryService.instance.updateTelemetryState(false)
	}

	// Off-box error reporting is opt-in: it requires an explicit endpoint and a
	// telemetry state that is not opted out. Registration happens after the
	// preference above, so an opted-out user never starts reporting.
	const reportingEndpoint = vscode.workspace
		.getConfiguration(Package.name)
		.get<string>("errorReporting.endpoint", "")
		.trim()
	if (reportingEndpoint && telemetrySetting !== "disabled") {
		try {
			const client = new ErrorReportingClient(reportingEndpoint)
			const unregister = TelemetryService.instance.register(client)
			context.subscriptions.push({ dispose: unregister })
		} catch (error) {
			logger.debug("Extension", "Failed to register error reporting client", error)
		}
	}

	// Initialize audit log system (NDJSON in globalStorage/audit/)
	auditLogger = new AuditLogger(context.globalStorageUri.fsPath)
	auditSink = new AuditSink(auditLogger)
	setAuditServices(auditLogger, auditSink)

	initTestCleanup(context.workspaceState)
	void Promise.resolve()
		.then(() => {
			const scan = scanGeneratedFilesForCleanup()
			const total = scan.detached.length + scan.legacy.length
			if (total > 0) {
				outputChannel.appendLine(t("info.cangjie_test_cleanup_scan", { total }))
			}
		})
		.catch((e) => {
			outputChannel.appendLine(t("errors.cangjie_test_cleanup_failed", { error: getErrorMessage(e) }))
			TelemetryService.reportError(e, TelemetryEventName.EXTENSION_INIT_ERROR)
		})

	// Set extension path for custom tool registry to find bundled esbuild
	customToolRegistry.setExtensionPath(context.extensionPath)

	// Initialize i18n for internationalization support (follow VS Code UI language until user sets language in extension state).
	await startupProfiler.measure("i18n", async () => {
		await initializeI18n(context.globalState.get("language") ?? formatLanguage(vscode.env.language))
	})

	// Parallelize independent initialization steps for faster startup.
	// - Network proxy configuration (before any network requests)
	// - Settings migration (independent of network proxy)
	// Each step has its own error handling so one failure doesn't block the other.
	await startupProfiler.measure("parallelInit", async () => {
		await Promise.allSettled([
			initializeNetworkProxy(context, outputChannel).catch((err) => {
				outputChannel.appendLine(`[Startup] Network proxy init failed: ${getErrorMessage(err)}`)
				TelemetryService.reportError(err, TelemetryEventName.EXTENSION_INIT_ERROR)
			}),
			migrateSettings(context, outputChannel).catch((err) => {
				outputChannel.appendLine(`[Startup] Settings migration failed: ${getErrorMessage(err)}`)
				TelemetryService.reportError(err, TelemetryEventName.EXTENSION_INIT_ERROR)
			}),
		])
	})

	// Initialize terminal shell execution handlers.
	TerminalRegistry.initialize()

	// ── Initialize Sandbox Execution Service ──────────────────────────────────
	const sandboxConfigProvider = new VSCodeSandboxConfigProvider()
	const sandboxService = SandboxExecutionService.getInstance(sandboxConfigProvider)

	void sandboxService
		.initializeDocker()
		.then((status) => {
			logger.info("Extension", `Docker status: ${status}`)
		})
		.catch((e) => {
			logger.warn("Extension", "Docker initialization failed:", e)
		})

	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration(async (e) => {
			if (e.affectsConfiguration("njust-ai.sandbox")) {
				await sandboxService.refreshDockerBackend()
			}
		}),
	)

	// Get default commands from configuration.
	const defaultCommands = vscode.workspace.getConfiguration(Package.name).get<string[]>("allowedCommands") || []

	// Initialize global state if not already set.
	if (!context.globalState.get("allowedCommands")) {
		await context.globalState.update("allowedCommands", defaultCommands)
	}

	// Initialize Cloud Agent (device token + profile storage)
	await startupProfiler.measure("cloudAgent", async () => {
		await initializeCloudAgent(context, outputChannel)
	})

	let contextProxyInstance!: ContextProxy
	await startupProfiler.measure("contextProxy", async () => {
		contextProxyInstance = await ContextProxy.getInstance(context)
		contextProxy = contextProxyInstance
	})

	// Inject the model cache store so api/providers/fetchers can locate
	// the on-disk cache directory without importing ContextProxy directly.
	setModelCacheStore(contextProxyInstance)

	// Inject the task event bus so api/ retry / error handlers can emit
	// without importing src/core/events/TaskEventBus directly.
	setApiEventBus(taskEventBus)

	// Initialize code index managers for all workspace folders.
	const codeIndexManagers: CodeIndexManager[] = []

	if (vscode.workspace.workspaceFolders) {
		for (const folder of vscode.workspace.workspaceFolders) {
			const manager = CodeIndexManager.getInstance(context, folder.uri.fsPath)

			if (manager) {
				codeIndexManagers.push(manager)

				// Initialize in background; do not block extension activation
				void manager.initialize(contextProxyInstance).catch((error) => {
					const message = getErrorMessage(error)
					outputChannel.appendLine(
						`[CodeIndexManager] Error during background CodeIndexManager configuration/indexing for ${folder.uri.fsPath}: ${message}`,
					)
					TelemetryService.reportError(error, TelemetryEventName.EXTENSION_INIT_ERROR)
				})

				context.subscriptions.push(manager)
			}
		}
	}

	// Initialize Cangjie language support (LSP, debugger, providers, etc.)
	const cangjieInit = await startupProfiler.measure("cangjie", async () => {
		return initializeCangjieLanguage(context, outputChannel)
	})

	// Initialize the provider.
	const providerInstance = await startupProfiler.measure("clineProvider", async () => {
		return new ClineProvider(context, outputChannel, "sidebar", contextProxyInstance)
	})
	provider = providerInstance

	// Inject local compile capability for CloudAgentOrchestrator.
	providerInstance.compileLocal = async (cwd) => {
		const compileGuard = cangjieInit.compileGuardAccessor()
		if (!compileGuard) {
			throw new Error(t("common:errors.cangjieCompileGuard.notInitialized"))
		}
		const result = await compileGuard.compile(cwd)
		return { success: result.success, output: result.output }
	}

	context.subscriptions.push(
		vscode.window.registerWebviewViewProvider(ClineProvider.sideBarId, providerInstance, {
			webviewOptions: { retainContextWhenHidden: true },
		}),
	)

	// Auto-import configuration if specified in settings.
	try {
		await autoImportSettings(outputChannel, {
			providerSettingsManager: providerInstance.providerSettingsManager,
			contextProxy: providerInstance.contextProxy,
			customModesManager: providerInstance.customModesManager,
		})
	} catch (error) {
		outputChannel.appendLine(`[AutoImport] Error during auto-import: ${getErrorMessage(error)}`)
		TelemetryService.reportError(error, TelemetryEventName.EXTENSION_INIT_ERROR)
	}

	registerCommands({ context, outputChannel, provider: providerInstance })

	registerLatexCommands(context, outputChannel)

	const inlineCompletionProvider = new InlineCompletionProvider(context, providerInstance, outputChannel)
	// Use scheme + glob: a lone `pattern: "**/*"` often fails to match workspace/untitled documents reliably.
	context.subscriptions.push(
		vscode.languages.registerInlineCompletionItemProvider(
			[
				{ scheme: "file", pattern: "**" },
				{ scheme: "untitled", pattern: "**" },
				{ scheme: "vscode-notebook-cell", pattern: "**" },
			],
			inlineCompletionProvider,
		),
	)
	context.subscriptions.push(
		vscode.commands.registerCommand("njust-ai.triggerInlineCompletion", async () => {
			await vscode.commands.executeCommand("editor.action.inlineSuggest.trigger")
		}),
	)
	context.subscriptions.push(
		vscode.commands.registerCommand("njust-ai.inlineCompletionDiagnostics", async () => {
			const log = (m: string) => outputChannel.appendLine(m)
			const api = await resolveInlineCompletionApiHandler(providerInstance, log)
			if (api) {
				const { id } = api.getModel()
				void vscode.window.showInformationMessage(t("info.inline_completion_api_available", { id }))
			} else {
				void vscode.window.showWarningMessage(t("warnings.inline_completion_no_api"))
			}
		}),
	)

	// Register VSCode Chat Participant (@njust-ai) for the native chat panel.
	const chatParticipant = new ChatParticipantHandler(providerInstance, context, outputChannel)
	context.subscriptions.push({ dispose: () => chatParticipant.dispose() })

	// Register Njust-AI's native tools as VSCode Language Model Tools.
	registerLMTools(context, providerInstance, outputChannel)

	/**
	 * We use the text document content provider API to show the left side for diff
	 * view by creating a virtual document for the original content. This makes it
	 * readonly so users know to edit the right side if they want to keep their changes.
	 *
	 * https://code.visualstudio.com/api/extension-guides/virtual-documents
	 *
	 * Defence-in-depth: cap the size of the encoded query before decoding so an
	 * attacker (or accidental misuse) can't pin the extension host with multi-GB
	 * URI payloads. See {@link decodeDiffBase64Query}.
	 */
	const diffContentProvider = new (class implements vscode.TextDocumentContentProvider {
		provideTextDocumentContent(uri: vscode.Uri): string {
			const result = decodeDiffBase64Query(uri.query)
			if (!result.ok) {
				outputChannel.appendLine(`[DiffContentProvider] ${result.content}`)
			}
			return result.content
		}
	})()

	context.subscriptions.push(
		vscode.workspace.registerTextDocumentContentProvider(DIFF_VIEW_URI_SCHEME, diffContentProvider),
	)

	context.subscriptions.push(vscode.window.registerUriHandler({ handleUri }))

	// Register code actions provider.
	context.subscriptions.push(
		vscode.languages.registerCodeActionsProvider({ pattern: "**/*" }, new CodeActionProvider(), {
			providedCodeActionKinds: CodeActionProvider.providedCodeActionKinds,
		}),
	)

	// Wire Cangjie commands that depend on ClineProvider
	wireCangjieCommands(context, () => providerInstance.getCurrentTask()?.taskId)

	registerCodeActions(context)
	registerTerminalActions(context)

	// Start MCP Tools Server if enabled in settings.
	await startupProfiler.measure("mcpToolsServer", async () => {
		await setupMcpToolsServer({ context, outputChannel, defaultCommands })
	})

	// Allows other extensions to activate once Njust-AI is ready.
	vscode.commands.executeCommand(`${Package.name}.activationCompleted`)

	// Implements the `NJUST_AIAPI` interface.
	const rawSocketPath = process.env.NJUST_AI_IPC_SOCKET_PATH
	let socketPath: string | undefined
	if (typeof rawSocketPath === "string" && rawSocketPath.length > 0) {
		const tmpDir = os.tmpdir()
		const resolved = path.resolve(rawSocketPath)
		const relative = path.relative(tmpDir, resolved)
		const isInTmpDir = relative !== "" && relative.split(path.sep)[0] !== ".." && !path.isAbsolute(relative)
		if (!rawSocketPath.includes("\0") && isInTmpDir) {
			socketPath = rawSocketPath
		} else {
			outputChannel.appendLine(
				`[Security] NJUST_AI_IPC_SOCKET_PATH rejected: must resolve within os.tmpdir() (${tmpDir})`,
			)
		}
	}
	const enableLogging = typeof socketPath === "string"

	// Watch the core files and automatically reload the extension host (dev mode only).
	setupDevModeWatcher(context)

	startupProfiler.end("activate")
	const profile = startupProfiler.summary()
	if (profile.length) {
		outputChannel.appendLine(`[StartupProfiler] ${JSON.stringify(profile)}`)
	}

	// Report activation performance to telemetry (Task 2.1)
	if (TelemetryService.hasInstance()) {
		const activateEntry = profile.find((e) => e.name === "activate")
		const activationMs = activateEntry?.durationMs ?? 0
		TelemetryService.instance.captureEvent(TelemetryEventName.EXTENSION_ACTIVATED, {
			activationMs,
			coldStart: !context.globalState.get<boolean>("hasActivatedBefore"),
		})
		void context.globalState.update("hasActivatedBefore", true)
	}

	return new API(outputChannel, providerInstance, socketPath, enableLogging)
}

// This method is called when your extension is deactivated.
export async function deactivate() {
	try {
		await deactivateExtension()
	} finally {
		// Even if a cleanup step above failed, never leave process-level listeners behind.
		removeProcessListeners()
	}
}

async function deactivateExtension() {
	outputChannel.appendLine(`${Package.name} extension deactivated`)

	// Dispose Cangjie language resources
	await disposeCangjieLanguage()

	await McpServerManager.cleanup(extensionContext)

	// Dispose ClineProvider (releases webview, message router, services, etc.)
	// This must run before disposing ContextProxy because the provider holds
	// references to it via task state.
	try {
		if (provider) {
			await provider.dispose()
			provider = undefined
		}
	} catch (e) {
		logger.error("Extension", "Error disposing ClineProvider:", e)
	}

	TerminalRegistry.cleanup()

	// Task and MCP scopes must finish cleanup before the singleton is reset.
	try {
		const sandboxService = SandboxExecutionService.getInstance()
		await sandboxService.dispose()
		SandboxExecutionService.resetInstance()
	} catch (e) {
		logger.warn("Extension", "Error cleaning up sandbox service:", e)
	}

	// Dispose ContextProxy — clears its secretRefreshInterval timer and cache.
	try {
		if (contextProxy) {
			contextProxy.dispose()
			contextProxy = undefined
		}
	} catch (e) {
		logger.error("Extension", "Error disposing ContextProxy:", e)
	}

	// Reset the rate-limiter singleton to clear any pending refill timers
	// that would otherwise keep the Node event loop alive after deactivation.
	try {
		TokenBucketRateLimiter.resetInstance()
	} catch (e) {
		logger.error("Extension", "Error resetting TokenBucketRateLimiter:", e)
	}

	// Flush audit log before exit
	if (auditSink) {
		auditSink.dispose()
		auditSink = undefined
	}
	if (auditLogger) {
		await auditLogger.dispose()
		auditLogger = undefined
	}
	setAuditServices(undefined, undefined)

	// Flush telemetry before exit
	if (TelemetryService.hasInstance()) {
		TelemetryService.instance.shutdown()
	}

	// Dispose the output channel last so the deactivation log line above
	// is captured before the channel itself is torn down.
	try {
		outputChannel.dispose()
	} catch (e) {
		logger.error("Extension", "Error disposing output channel:", e)
	}
}
