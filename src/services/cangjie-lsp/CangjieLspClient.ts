import * as vscode from "vscode"
import * as path from "path"
import * as fs from "fs"
import * as os from "os"
import {
	CloseAction,
	ErrorAction,
	LanguageClient,
	State,
	LanguageClientOptions,
	Middleware,
	ServerOptions,
	TransportKind,
} from "vscode-languageclient/node"
import { Package } from "../../shared/package"
import { getErrorMessage } from "../../shared/error-utils"
import { logger } from "../../shared/logger"
import { TelemetryService } from "@njust-ai/telemetry"
import { TelemetryEventName } from "@njust-ai/types"
import { t } from "../../i18n"
import { buildCangjieToolEnv, inferCangjieHomeFromServerPath } from "./cangjieToolUtils"
import { readCjpmPackageName } from "./cangjieSourceLayout"

const CANGJIE_LANGUAGE_ID = "cangjie"
const LSP_SERVER_NAME = "Cangjie Language Server"

// ---------------------------------------------------------------------------
// Middleware helpers: debounce high-frequency LSP requests
// ---------------------------------------------------------------------------

export function debounceMiddleware<T>(delayMs: number): (next: () => vscode.ProviderResult<T>) => Thenable<T> {
	let timer: ReturnType<typeof setTimeout> | undefined
	let pending: { resolve: (v: T) => void; reject: (e: unknown) => void } | undefined

	return (next) => {
		if (timer) {
			clearTimeout(timer)
			pending?.reject(new vscode.CancellationError())
		}
		return new Promise<T>((resolve, reject) => {
			pending = { resolve, reject }
			timer = setTimeout(() => {
				timer = undefined
				pending = undefined
				Promise.resolve(next()).then((result) => {
					resolve(result as T)
				}, reject)
			}, delayMs)
		})
	}
}

function buildMiddleware(): Middleware {
	const hoverDebounce = debounceMiddleware<vscode.Hover | null | undefined>(100)
	const completionDebounce = debounceMiddleware<vscode.CompletionItem[] | vscode.CompletionList | null | undefined>(
		150,
	)

	return {
		provideHover: (document, position, token, next) => hoverDebounce(() => next(document, position, token)),
		provideCompletionItem: (document, position, context, token, next) =>
			completionDebounce(() => next(document, position, context, token)),
	}
}

// ---------------------------------------------------------------------------
// cjpm.toml package name reader & false-positive diagnostic filter
// ---------------------------------------------------------------------------

const PKG_SUPPOSED_RE = /package\s+name\s+supposed\s+to\s+be\s+'([^']+)'/i

export function filterFalsePackageDiagnostics(
	diagnostics: vscode.Diagnostic[],
	realPackageName: string | undefined,
	uri: vscode.Uri,
): vscode.Diagnostic[] {
	let documentText: string | undefined = undefined

	return diagnostics.filter((diag) => {
		const match = diag.message.match(PKG_SUPPOSED_RE)
		if (!match) return true

		const lspExpected = match[1]

		if (realPackageName && lspExpected === "default" && realPackageName !== "default") {
			return false
		}

		if (documentText === undefined) {
			const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString())
			documentText = doc ? doc.getText() : ""
		}

		if (documentText) {
			// Escape regex characters in the expected package name just in case
			const escapedExpected = lspExpected!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

			// 1. If document already correctly declares EXACTLY what LSP expects (LSP is out of sync)
			const actualPackageDecl = new RegExp(`^\\s*package\\s+${escapedExpected}\\s*(//.*)?$`, "m")
			if (actualPackageDecl.test(documentText)) {
				return false // The document already correctly declares this package. False positive!
			}

			// 2. If LSP expects 'default' but document has an explicit package declaration (LSP failed to infer package context)
			if (lspExpected === "default" && realPackageName !== "default") {
				const anyPackageDecl = /^\s*package\s+[a-zA-Z0-9_.]+\s*(?:\/\/.*)?$/m
				if (anyPackageDecl.test(documentText)) {
					return false // False positive, user explicitly named their package, ignore LSP's default fallback
				}
			}
		}

		return true
	})
}

interface CangjieLspConfig {
	enabled: boolean
	serverPath: string
	enableLog: boolean
	logPath: string
	disableAutoImport: boolean
}

function getConfig(): CangjieLspConfig {
	const config = vscode.workspace.getConfiguration(Package.name)
	return {
		enabled: config.get<boolean>("cangjieLsp.enabled", true),
		serverPath: config.get<string>("cangjieLsp.serverPath", ""),
		enableLog: config.get<boolean>("cangjieLsp.enableLog", false),
		logPath: config.get<string>("cangjieLsp.logPath", ""),
		disableAutoImport: config.get<boolean>("cangjieLsp.disableAutoImport", false),
	}
}

/**
 * Detect CANGJIE_HOME from environment, configured path, or well-known locations.
 */
export function detectCangjieHome(serverPath?: string): string | undefined {
	if (process.env.CANGJIE_HOME && fs.existsSync(process.env.CANGJIE_HOME)) {
		return process.env.CANGJIE_HOME
	}

	if (serverPath) {
		const sdkRoot = inferCangjieHomeFromServerPath(serverPath)
		if (sdkRoot) return sdkRoot
	}

	const wellKnownPaths =
		process.platform === "win32"
			? ["D:\\cangjie", "C:\\cangjie", path.join(process.env.LOCALAPPDATA || "", "cangjie")]
			: ["/usr/local/cangjie", path.join(process.env.HOME || "", ".cangjie")]

	for (const p of wellKnownPaths) {
		if (p && fs.existsSync(path.join(p, "bin"))) {
			return p
		}
	}

	return undefined
}

/**
 * Try to locate the LSPServer executable by checking:
 * 1. User-configured path
 * 2. CANGJIE_HOME environment variable
 * 3. Well-known install locations
 * 4. System PATH
 */
function resolveServerPath(configuredPath: string, cangjieHome?: string): string | undefined {
	if (configuredPath) {
		const resolved = path.resolve(configuredPath)
		if (fs.existsSync(resolved)) {
			return resolved
		}
		return undefined
	}

	if (cangjieHome) {
		const candidates = [
			path.join(cangjieHome, "bin", "LSPServer.exe"),
			path.join(cangjieHome, "bin", "LSPServer"),
			path.join(cangjieHome, "tools", "bin", "LSPServer.exe"),
			path.join(cangjieHome, "tools", "bin", "LSPServer"),
		]
		for (const candidate of candidates) {
			if (fs.existsSync(candidate)) {
				return candidate
			}
		}
	}

	const exeName = process.platform === "win32" ? "LSPServer.exe" : "LSPServer"
	return exeName
}

function buildServerArgs(config: CangjieLspConfig): string[] {
	const args: string[] = []
	if (config.enableLog) {
		args.push("--enable-log=true")
		args.push("-V")
		args.push(`--log-path=${config.logPath || path.join(os.tmpdir(), `cangjie-lsp-${Date.now()}.log`)}`)
	} else {
		args.push("--enable-log=false")
	}
	if (config.disableAutoImport) {
		args.push("--disableAutoImport")
	}
	return args
}

export type CangjieLspState = "idle" | "starting" | "running" | "warning" | "error" | "stopped"

export type CangjieLspStateListener = (state: CangjieLspState, message?: string) => void

const MAX_AUTO_RESTARTS = 3
/** Connection errors in a row, as in the default error handler of the language client */
const MAX_CONNECTION_ERRORS = 3
const RESTART_DELAYS_MS = [2_000, 5_000, 10_000]
/** A server that ran this long before crashing gets a fresh set of restart attempts. */
const STABLE_RUN_MS = 60_000
/** Leaves time for the other cleanup before VS Code ends the extension host. */
const STOP_TIMEOUT_MS = 3_000

function normalizeCwdKey(cwd: string): string {
	return path.normalize(cwd)
}

function isFsPathUnderRoot(filePath: string, root: string): boolean {
	const f = path.normalize(filePath)
	const r = path.normalize(root)
	const sep = path.sep
	if (process.platform === "win32") {
		const fl = f.toLowerCase()
		const rl = r.toLowerCase()
		return fl === rl || fl.startsWith(rl + sep) || fl.startsWith(rl + "/")
	}
	return f === r || f.startsWith(r + sep)
}

/** vscode-languageclient 9.x exposes client-owned diagnostics; typings may omit it. */
function getLanguageClientDiagnostics(client: LanguageClient): vscode.DiagnosticCollection | undefined {
	const c = client as LanguageClient & { diagnostics?: vscode.DiagnosticCollection }
	return c.diagnostics
}

export class CangjieLspClient {
	private client: LanguageClient | undefined
	/** Clients whose start, when it ends late, no longer matters */
	private readonly stoppedClients = new WeakSet<LanguageClient>()
	private readonly _lspOutputChannel: vscode.OutputChannel
	private configChangeDisposable: vscode.Disposable | undefined
	private lazyStartDisposable: vscode.Disposable | undefined
	/** When LSP is disabled: defer formatter/linter/compile-guard until first .cj open. */
	private lazyCangjieServicesDisposable: vscode.Disposable | undefined
	private clientStateDisposable: vscode.Disposable | undefined
	private _state: CangjieLspState = "idle"
	private stateListeners: CangjieLspStateListener[] = []
	private onCangjieActivatedCallback: (() => void) | undefined
	private autoRestartCount = 0
	private runningSinceMs: number | undefined
	private fileWatcher: vscode.FileSystemWatcher | undefined
	private restartTimer: ReturnType<typeof setTimeout> | undefined
	/** Serialize stop→start so rapid settings changes and automatic restarts do not overlap. */
	private restartChain: Promise<void> = Promise.resolve()
	private isDisposed = false
	private firstCompletionLogged = false
	private firstHoverLogged = false
	/** After cjpm build success: drop stale LSP Error diagnostics for this root (ms since epoch). */
	private lastCjpmSuccessAtMsByCwd = new Map<string, number>()

	constructor(private readonly extensionOutputChannel: vscode.OutputChannel) {
		this._lspOutputChannel = vscode.window.createOutputChannel(LSP_SERVER_NAME)
	}

	get lspOutputChannel(): vscode.OutputChannel {
		return this._lspOutputChannel
	}

	get state(): CangjieLspState {
		return this._state
	}

	onStateChange(listener: CangjieLspStateListener): vscode.Disposable {
		this.stateListeners.push(listener)
		return {
			dispose: () => {
				this.stateListeners = this.stateListeners.filter((l) => l !== listener)
			},
		}
	}

	/**
	 * Register a callback invoked once when the first .cj file is opened,
	 * allowing other Cangjie services (formatter, linter) to defer initialization.
	 */
	onCangjieActivated(callback: () => void): void {
		if (this._state === "running" || this._state === "starting") {
			callback()
		} else {
			this.onCangjieActivatedCallback = callback
		}
	}

	private fireOnCangjieActivatedOnce(): void {
		const cb = this.onCangjieActivatedCallback
		this.onCangjieActivatedCallback = undefined
		cb?.()
	}

	/**
	 * LSP is off: still trigger the one-shot activation callback when the user opens a .cj file
	 * (or immediately if one is already open) so cjfmt/cjlint/compile-guard wire up.
	 */
	private scheduleCangjieServicesWithoutLsp(): void {
		this.lazyCangjieServicesDisposable?.dispose()
		this.lazyCangjieServicesDisposable = undefined

		const hasOpenCangjieFile = vscode.workspace.textDocuments.some(
			(doc) => doc.languageId === CANGJIE_LANGUAGE_ID || doc.fileName.endsWith(".cj"),
		)

		if (hasOpenCangjieFile) {
			this.fireOnCangjieActivatedOnce()
		} else {
			this.lazyCangjieServicesDisposable = vscode.workspace.onDidOpenTextDocument((doc) => {
				if (doc.languageId === CANGJIE_LANGUAGE_ID || doc.fileName.endsWith(".cj")) {
					this.lazyCangjieServicesDisposable?.dispose()
					this.lazyCangjieServicesDisposable = undefined
					this.fireOnCangjieActivatedOnce()
				}
			})
		}
	}

	private attachCangjieLspConfigListener(): void {
		if (this.isDisposed) return
		this.configChangeDisposable?.dispose()
		this.configChangeDisposable = vscode.workspace.onDidChangeConfiguration((e) => {
			if (!e.affectsConfiguration(`${Package.name}.cangjieLsp`)) {
				return
			}
			this.extensionOutputChannel.appendLine("[CangjieLSP] Configuration changed, restarting server...")
			void this.restartInBackground()
		})
	}

	/** Restarts run one after another, so that two of them cannot leave two servers behind. */
	private queueRestart(): Promise<void> {
		const restart = this.restartChain.then(async () => {
			await this.stop()
			await this.start()
		})
		this.restartChain = restart.catch(() => {}) // The caller handles the error
		return restart
	}

	private async restartInBackground(): Promise<void> {
		try {
			await this.queueRestart()
		} catch (err) {
			this.extensionOutputChannel.appendLine(`[CangjieLSP] Restart failed: ${getErrorMessage(err)}`)
			TelemetryService.reportError(err, TelemetryEventName.CANGJIE_LSP_ERROR)
		}
	}

	private setState(state: CangjieLspState, message?: string): void {
		this._state = state
		for (const listener of this.stateListeners) {
			listener(state, message)
		}
	}

	/**
	 * Lazy start: if no .cj file is currently open, defer server startup
	 * until the user opens one. This avoids spawning the LSP process for
	 * workspaces that don't contain Cangjie code.
	 */
	async start(): Promise<void> {
		if (this.isDisposed) return
		const config = getConfig()

		if (!config.enabled) {
			this.extensionOutputChannel.appendLine("[CangjieLSP] Cangjie LSP is disabled by configuration.")
			this.setState("stopped")
			this.scheduleCangjieServicesWithoutLsp()
			this.attachCangjieLspConfigListener()
			return
		}

		// Before starting, which a change of the settings or stop() can interrupt
		this.attachCangjieLspConfigListener()

		const hasOpenCangjieFile = vscode.workspace.textDocuments.some(
			(doc) => doc.languageId === CANGJIE_LANGUAGE_ID || doc.fileName.endsWith(".cj"),
		)

		if (hasOpenCangjieFile) {
			await this.doStart(config)
		} else {
			this.extensionOutputChannel.appendLine("[CangjieLSP] No .cj files open — deferring LSP startup.")
			this.setState("idle")
			this.lazyStartDisposable = vscode.workspace.onDidOpenTextDocument(async (doc) => {
				if (doc.languageId === CANGJIE_LANGUAGE_ID || doc.fileName.endsWith(".cj")) {
					this.lazyStartDisposable?.dispose()
					this.lazyStartDisposable = undefined
					await this.doStart(getConfig())
				}
			})
		}
	}

	private findCjpmRoot(): string | undefined {
		const folders = vscode.workspace.workspaceFolders
		if (!folders) return undefined

		for (const folder of folders) {
			const tomlPath = path.join(folder.uri.fsPath, "cjpm.toml")
			if (fs.existsSync(tomlPath)) return folder.uri.fsPath
		}
		return undefined
	}

	private async doStart(config: CangjieLspConfig): Promise<void> {
		this.setState("starting")

		const cangjieHome = detectCangjieHome(config.serverPath)
		this.extensionOutputChannel.appendLine(`[CangjieLSP] Detected CANGJIE_HOME: ${cangjieHome || "(not found)"}`)

		const serverExecutable = resolveServerPath(config.serverPath, cangjieHome)
		if (!serverExecutable) {
			const msg = config.serverPath
				? `Cangjie LSP server not found at configured path: ${config.serverPath}`
				: "Cangjie LSP server not found. Set 'njust-ai.cangjieLsp.serverPath' or the CANGJIE_HOME environment variable."
			vscode.window.showWarningMessage(msg)
			this.extensionOutputChannel.appendLine(`[CangjieLSP] ${msg}`)
			this.setState("warning", msg)
			// Still wire cjfmt / cjlint / compile-guard when the language server binary is missing.
			this.fireOnCangjieActivatedOnce()
			return
		}

		this.extensionOutputChannel.appendLine(`[CangjieLSP] Starting server: ${serverExecutable}`)

		const args = buildServerArgs(config)
		const serverEnv = cangjieHome ? buildCangjieToolEnv(cangjieHome) : { ...process.env }

		if (cangjieHome) {
			this.extensionOutputChannel.appendLine(`[CangjieLSP] Server environment: CANGJIE_HOME=${cangjieHome}`)
		} else {
			this.extensionOutputChannel.appendLine(
				"[CangjieLSP] WARNING: CANGJIE_HOME not detected. The LSP server may fail to start. " +
					"Please set the CANGJIE_HOME environment variable or run envsetup.ps1 from the Cangjie SDK.",
			)
		}

		const cjpmRoot = this.findCjpmRoot()
		const lspLogDir = path.join(os.tmpdir(), "cangjie-lsp")
		fs.mkdirSync(lspLogDir, { recursive: true })

		const serverOptions: ServerOptions = {
			command: serverExecutable,
			args,
			transport: TransportKind.stdio,
			options: {
				env: serverEnv as NodeJS.ProcessEnv,
				cwd: lspLogDir,
			},
		}

		if (cjpmRoot) {
			this.extensionOutputChannel.appendLine(`[CangjieLSP] Project root (cjpm.toml): ${cjpmRoot}`)
		}

		const realPackageName = cjpmRoot ? readCjpmPackageName(cjpmRoot) : undefined
		if (realPackageName) {
			this.extensionOutputChannel.appendLine(
				`[CangjieLSP] Root package name from cjpm.toml: "${realPackageName}"`,
			)
		}

		this.fileWatcher?.dispose()
		this.fileWatcher = vscode.workspace.createFileSystemWatcher("**/*.cj")

		const baseMiddleware = buildMiddleware()
		const clientOptions: LanguageClientOptions = {
			documentSelector: [{ scheme: "file", language: CANGJIE_LANGUAGE_ID }],
			outputChannel: this._lspOutputChannel,
			workspaceFolder: cjpmRoot
				? { uri: vscode.Uri.file(cjpmRoot), name: path.basename(cjpmRoot), index: 0 }
				: undefined,
			initializationOptions: cjpmRoot ? { projectRoot: cjpmRoot } : undefined,
			synchronize: {
				fileEvents: this.fileWatcher,
			},
			// The client would otherwise restart a crashed server too, next to the one scheduleAutoRestart() starts.
			errorHandler: {
				// A connection that keeps failing is closed, which counts as a crash.
				error: (_error, _message, count) => ({
					action: count && count <= MAX_CONNECTION_ERRORS ? ErrorAction.Continue : ErrorAction.Shutdown,
				}),
				closed: () => ({ action: CloseAction.DoNotRestart, handled: true }),
			},
			middleware: {
				handleDiagnostics: (uri, diagnostics, next) => {
					diagnostics = filterFalsePackageDiagnostics(diagnostics, realPackageName, uri)
					diagnostics = this.applyLspErrorSuppressAfterCjpmSuccess(uri, diagnostics)
					next(uri, diagnostics)
				},
				provideCompletionItem: (document, position, context, token, next) => {
					const t0 = Date.now()
					const result = baseMiddleware.provideCompletionItem!(document, position, context, token, next)
					if (!this.firstCompletionLogged && result) {
						Promise.resolve(result)
							.then(() => {
								if (!this.firstCompletionLogged) {
									this.firstCompletionLogged = true
									this.extensionOutputChannel.appendLine(
										`[Perf] First completion response in ${Date.now() - t0}ms`,
									)
								}
							})
							.catch((err) => {
								logger.debug("CangjieLspClient", "completion perf logging", err)
							})
					}
					return result
				},
				provideHover: (document, position, token, next) => {
					const t0 = Date.now()
					const result = baseMiddleware.provideHover!(document, position, token, next)
					if (!this.firstHoverLogged && result) {
						Promise.resolve(result)
							.then(() => {
								if (!this.firstHoverLogged) {
									this.firstHoverLogged = true
									this.extensionOutputChannel.appendLine(
										`[Perf] First hover response in ${Date.now() - t0}ms`,
									)
								}
							})
							.catch((err) => {
								logger.debug("CangjieLspClient", "hover perf logging", err)
							})
					}
					return result
				},
			},
		}

		const client = new LanguageClient("cangjieLsp", LSP_SERVER_NAME, serverOptions, clientOptions)
		this.client = client

		// Register before start() so a crash/stop between start resolving and this listener cannot be missed.
		this.clientStateDisposable?.dispose()
		this.clientStateDisposable = this.client.onDidChangeState((e) => {
			// A failed start is reported as stopped too, but comes from "starting" and is handled below.
			const hasCrashed = e.oldState === 2 /* Running */ && e.newState === 1 /* Stopped */
			if (hasCrashed && (this._state === "running" || this._state === "starting")) {
				this.extensionOutputChannel.appendLine("[CangjieLSP] Server process stopped unexpectedly.")
				this.setState("error", "Server stopped unexpectedly")
				this.client = undefined
				this.scheduleAutoRestart()
				this.fireOnCangjieActivatedOnce()
			}
		})

		const startTime = Date.now()
		try {
			await client.start()
			// Stopped by stopClient(), or crashed right after it was initialized
			if (this.isDisposed || this.stoppedClients.has(client) || this.client !== client) return
			const elapsed = Date.now() - startTime
			this.extensionOutputChannel.appendLine(`[Perf] LSP server started in ${elapsed}ms`)
			this.extensionOutputChannel.appendLine("[CangjieLSP] Server started successfully.")
			this.runningSinceMs = Date.now()
			this.setState("running")
			this.fireOnCangjieActivatedOnce()
		} catch (error) {
			const message = getErrorMessage(error)
			this.extensionOutputChannel.appendLine(`[CangjieLSP] Failed to start server: ${message}`)
			if (this.isDisposed || this.stoppedClients.has(client) || this.client !== client) return
			TelemetryService.reportError(error, TelemetryEventName.CANGJIE_LSP_ERROR)
			this.client = undefined
			this.setState("error", message)
			if (message.includes("initialize fail") || message.includes("system api")) {
				vscode.window
					.showErrorMessage(
						t("errors.cangjie_lsp.lsp_start_failed", { message }),
						t("buttons.cangjie_lsp.open_settings"),
					)
					.then((choice) => {
						if (choice === t("buttons.cangjie_lsp.open_settings")) {
							vscode.commands.executeCommand(
								"workbench.action.openSettings",
								`${Package.name}.cangjieLsp`,
							)
						}
					})
			} else {
				vscode.window.showErrorMessage(t("common:notifications.cangjie_lsp_start_failed", { error: message }))
			}
			// Allow formatter, linter, and compile-guard to work without a running LSP.
			this.fireOnCangjieActivatedOnce()
		}
	}

	private scheduleAutoRestart(): void {
		if (this.runningSinceMs !== undefined && Date.now() - this.runningSinceMs >= STABLE_RUN_MS) {
			this.autoRestartCount = 0
		}
		this.runningSinceMs = undefined
		if (this.autoRestartCount >= MAX_AUTO_RESTARTS) {
			this.extensionOutputChannel.appendLine(
				`[CangjieLSP] Auto-restart limit reached (${MAX_AUTO_RESTARTS}). Use "Cangjie: Restart Language Server" to retry manually.`,
			)
			vscode.window
				.showErrorMessage(
					t("errors.cangjie_lsp.lsp_crashed_repeatedly", { count: MAX_AUTO_RESTARTS }),
					t("buttons.cangjie_lsp.manual_restart"),
				)
				.then((choice) => {
					if (choice === t("buttons.cangjie_lsp.manual_restart")) {
						this.autoRestartCount = 0
						void this.restart()
					}
				})
			return
		}

		const delayMs = RESTART_DELAYS_MS[Math.min(this.autoRestartCount, RESTART_DELAYS_MS.length - 1)]!
		this.autoRestartCount++
		this.extensionOutputChannel.appendLine(
			`[CangjieLSP] Auto-restarting in ${delayMs / 1000}s (attempt ${this.autoRestartCount}/${MAX_AUTO_RESTARTS})…`,
		)

		this.restartTimer = setTimeout(() => {
			this.restartTimer = undefined
			void this.restartInBackground()
		}, delayMs)
	}

	async stop(): Promise<void> {
		if (this.restartTimer) {
			clearTimeout(this.restartTimer)
			this.restartTimer = undefined
		}
		this.configChangeDisposable?.dispose()
		this.configChangeDisposable = undefined
		this.lazyStartDisposable?.dispose()
		this.lazyStartDisposable = undefined
		this.lazyCangjieServicesDisposable?.dispose()
		this.lazyCangjieServicesDisposable = undefined
		this.clientStateDisposable?.dispose()
		this.clientStateDisposable = undefined

		if (this.client) {
			try {
				await this.stopClient(this.client)
			} catch (error) {
				const message = getErrorMessage(error)
				this.extensionOutputChannel.appendLine(`[CangjieLSP] Error stopping server: ${message}`)
				TelemetryService.reportError(error, TelemetryEventName.CANGJIE_LSP_ERROR)
			}
			this.client = undefined
		}
		this.fileWatcher?.dispose()
		this.fileWatcher = undefined
		this.setState("stopped")
	}

	/** Waits a limited time: a server that never finishes starting must not block a restart or the shutdown. */
	private async stopClient(client: LanguageClient): Promise<void> {
		this.stoppedClients.add(client)
		const stopping = (async () => {
			// A server that is still starting cannot be stopped; start() returns the attempt in progress.
			if (client.state === State.Starting) {
				await client.start().catch((error: unknown) => {
					logger.debug("CangjieLspClient", "server failed to start while being stopped", error)
				})
			}
			if (client.isRunning()) await client.stop()
		})()
		let timer: NodeJS.Timeout | undefined
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new Error("LSP stop timeout")), STOP_TIMEOUT_MS)
		})
		try {
			await Promise.race([stopping, timeout])
		} finally {
			clearTimeout(timer)
		}
	}

	async restart(): Promise<void> {
		this.autoRestartCount = 0
		await this.queueRestart()
	}

	async dispose(): Promise<void> {
		this.isDisposed = true
		if (this.restartTimer) {
			clearTimeout(this.restartTimer)
			this.restartTimer = undefined
		}
		this.configChangeDisposable?.dispose()
		this.configChangeDisposable = undefined
		this.lazyStartDisposable?.dispose()
		this.lazyStartDisposable = undefined
		this.lazyCangjieServicesDisposable?.dispose()
		this.lazyCangjieServicesDisposable = undefined
		this.clientStateDisposable?.dispose()
		this.clientStateDisposable = undefined

		if (this.client) {
			try {
				await this.stopClient(this.client)
			} catch {
				// intentionally ignored: LSP stop timeout, process cleaned up by VS Code
			}
		}
		this.client = undefined
		this.fileWatcher?.dispose()
		this.fileWatcher = undefined

		try {
			this._lspOutputChannel.dispose()
		} catch {
			// intentionally ignored: output channel already disposed
		}
	}

	isRunning(): boolean {
		return this.client?.isRunning() ?? false
	}

	/**
	 * Record a successful `cjpm build` for `cwd` so optional middleware can suppress stale LSP errors briefly.
	 */
	markCjpmBuildSuccess(cwd: string): void {
		if (!cwd) return
		this.lastCjpmSuccessAtMsByCwd.set(normalizeCwdKey(cwd), Date.now())
	}

	/**
	 * Remove LSP-published diagnostics (stale analysis after cjpm reports success).
	 * When `cwd` is set, only touches `.cj` files under that cjpm root (open buffers sync; workspace scan async).
	 */
	clearPublishedDiagnostics(opts?: { cwd?: string }): void {
		if (!this.client?.isRunning()) return
		const coll = getLanguageClientDiagnostics(this.client)
		if (!coll) return
		if (!opts?.cwd) {
			coll.clear()
			this.extensionOutputChannel.appendLine(
				"[CangjieLSP] Cleared all LSP diagnostics after cjpm success (no cwd).",
			)
			return
		}
		const root = normalizeCwdKey(opts.cwd)
		let n = 0
		for (const doc of vscode.workspace.textDocuments) {
			if (!doc.uri.fsPath.endsWith(".cj")) continue
			if (!isFsPathUnderRoot(doc.uri.fsPath, root)) continue
			coll.delete(doc.uri)
			n++
		}
		void this.deleteClosedCjFilesFromLspDiagnostics(root, coll).then((extra) => {
			if (n + extra > 0) {
				this.extensionOutputChannel.appendLine(
					`[CangjieLSP] Cleared LSP diagnostics under ${root} (${n} open + ${extra} closed .cj) after cjpm success.`,
				)
			}
		})
	}

	private async deleteClosedCjFilesFromLspDiagnostics(
		root: string,
		coll: vscode.DiagnosticCollection,
	): Promise<number> {
		let extra = 0
		try {
			const uris = await vscode.workspace.findFiles(
				new vscode.RelativePattern(root, "**/*.cj"),
				"**/target/**",
				500,
			)
			const open = new Set(vscode.workspace.textDocuments.map((d) => d.uri.toString()))
			for (const uri of uris) {
				if (!isFsPathUnderRoot(uri.fsPath, root)) continue
				if (open.has(uri.toString())) continue
				coll.delete(uri)
				extra++
			}
		} catch {
			// intentionally ignored: stale diagnostic cleanup
		}
		return extra
	}

	private findCjpmRootContainingFile(filePath: string): string | undefined {
		let dir = path.dirname(filePath)
		for (let i = 0; i < 40; i++) {
			if (fs.existsSync(path.join(dir, "cjpm.toml"))) return dir
			const parent = path.dirname(dir)
			if (parent === dir) break
			dir = parent
		}
		return undefined
	}

	private suppressLspErrorsAfterCjpmSuccessMs(): number {
		const v = vscode.workspace
			.getConfiguration(Package.name)
			.get<number>("cangjieLsp.suppressLspErrorsAfterCjpmSuccessMs", 0)
		return typeof v === "number" && v > 0 ? v : 0
	}

	private applyLspErrorSuppressAfterCjpmSuccess(
		uri: vscode.Uri,
		diagnostics: vscode.Diagnostic[],
	): vscode.Diagnostic[] {
		const windowMs = this.suppressLspErrorsAfterCjpmSuccessMs()
		if (windowMs <= 0 || diagnostics.length === 0) return diagnostics
		const proj = this.findCjpmRootContainingFile(uri.fsPath)
		if (!proj) return diagnostics
		const t0 = this.lastCjpmSuccessAtMsByCwd.get(normalizeCwdKey(proj))
		if (t0 === undefined) return diagnostics
		if (Date.now() - t0 > windowMs) return diagnostics
		const filtered = diagnostics.filter((d) => d.severity !== vscode.DiagnosticSeverity.Error)
		if (filtered.length !== diagnostics.length && getConfig().enableLog) {
			this.extensionOutputChannel.appendLine(
				`[CangjieLSP] Suppressed ${diagnostics.length - filtered.length} stale LSP error(s) (${uri.fsPath}) within ${windowMs}ms of cjpm success.`,
			)
		}
		return filtered
	}
}
