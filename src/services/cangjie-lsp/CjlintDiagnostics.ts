import * as vscode from "vscode"
import * as path from "path"
import * as fs from "fs"
import * as os from "os"
import { randomUUID } from "crypto"
import { execFile } from "child_process"
import { promisify } from "util"
import { resolveCangjieToolPath, buildCangjieToolEnv } from "./cangjieToolUtils"
import type { CangjieLintConfig } from "./CangjieLintConfig"
import { arePathsEqual } from "../../utils/path"
import { getErrorMessage } from "../../shared/error-utils"
import { safeUnlink } from "./safeUnlink"
import { TelemetryService } from "@njust-ai/telemetry"
import { TelemetryEventName } from "@njust-ai/types"

const execFileAsync = promisify(execFile)

const DEBOUNCE_MS = 1500

interface CjlintEntry {
	defect_id?: string
	rule_id?: string
	file?: string
	path?: string
	line?: string | number
	colum?: string | number
	column?: string | number
	severity?: string
	level?: string
	message?: string
	description?: string
	/** Written by cjlint 1.x: `MANDATORY` or `SUGGESTIONS`. */
	defectLevel?: string
	/** Written by cjlint 1.x, such as `G_NAM_04_function_naming_information`. */
	defectType?: string
}

/** The name in the Cangjie coding rules: `G_NAM_04_function_naming_information` → `G.NAM.04`, `P_01_…` → `P.01`. */
function getRuleIdFromDefectType(defectType?: string): string {
	return defectType?.match(/^(?:[A-Z]+_)+\d+/)?.[0].replaceAll("_", ".") ?? ""
}

export class CjlintDiagnostics implements vscode.Disposable {
	private diagnosticCollection: vscode.DiagnosticCollection
	private disposables: vscode.Disposable[] = []
	private running = false
	/** Files saved or opened since the last run, or while one was in progress. */
	private pendingUris = new Map<string, vscode.Uri>()
	private debounceTimer: ReturnType<typeof setTimeout> | undefined

	constructor(
		private readonly outputChannel: vscode.OutputChannel,
		private readonly lintConfig?: CangjieLintConfig,
	) {
		this.diagnosticCollection = vscode.languages.createDiagnosticCollection("cjlint")
		this.disposables.push(this.diagnosticCollection)

		this.disposables.push(
			vscode.workspace.onDidSaveTextDocument((doc) => {
				if (doc.languageId === "cangjie") {
					this.debouncedLint(doc.uri)
				}
			}),
		)

		this.disposables.push(
			vscode.workspace.onDidOpenTextDocument((doc) => {
				if (doc.languageId === "cangjie") {
					this.debouncedLint(doc.uri)
				}
			}),
		)
	}

	private debouncedLint(changedUri?: vscode.Uri): void {
		if (this.debounceTimer) {
			clearTimeout(this.debounceTimer)
		}
		if (changedUri) this.pendingUris.set(changedUri.fsPath, changedUri)
		this.debounceTimer = setTimeout(() => {
			this.debounceTimer = undefined
			if (changedUri) {
				void this.lintPendingFiles()
			} else {
				void this.lintWorkspace()
			}
		}, DEBOUNCE_MS)
	}

	private async lintPendingFiles(): Promise<void> {
		// The run in progress picks up whatever is added meanwhile.
		if (this.running) return
		const next = this.takePending()
		if (next) await this.lintSingleFile(next)
	}

	private finishRun(): void {
		this.running = false
		void this.lintPendingFiles()
	}

	private takePending(): vscode.Uri | undefined {
		const [key, uri] = this.pendingUris.entries().next().value ?? []
		if (key !== undefined) this.pendingUris.delete(key)
		return uri
	}

	/**
	 * Update the diagnostics of one file. cjlint accepts only folders, so its folder is checked and
	 * the findings for other files are dropped.
	 */
	async lintSingleFile(uri: vscode.Uri): Promise<void> {
		if (this.running) {
			this.pendingUris.set(uri.fsPath, uri)
			return
		}
		this.running = true
		// This run also covers a save that still waits for its turn.
		this.pendingUris.delete(uri.fsPath)
		const t0 = Date.now()

		try {
			const cjlintPath = resolveCangjieToolPath("cjlint", "cangjieTools.cjlintPath")
			if (!cjlintPath) return

			const filePath = uri.fsPath
			if (!fs.existsSync(filePath)) return

			const folder = vscode.workspace.getWorkspaceFolder(uri)
			const cwd = folder?.uri.fsPath || path.dirname(filePath)
			const tmpReport = path.join(os.tmpdir(), `cjlint_single_${randomUUID()}`)

			try {
				await execFileAsync(cjlintPath, ["-f", path.dirname(filePath), "-r", "json", "-o", tmpReport], {
					timeout: 30_000,
					cwd,
					env: buildCangjieToolEnv() as NodeJS.ProcessEnv,
				})
			} catch {
				// intentionally ignored: cjlint exits non-zero when issues found
			}

			const allDiagnostics = new Map<string, vscode.Diagnostic[]>()
			const reportPath = `${tmpReport}.json`

			if (fs.existsSync(reportPath)) {
				this.parseReport(reportPath, cwd, allDiagnostics)
				safeUnlink(reportPath)
			} else if (fs.existsSync(tmpReport)) {
				this.parseReport(tmpReport, cwd, allDiagnostics)
			}
			safeUnlink(tmpReport)

			const normalized = path.resolve(filePath)
			if (this.lintConfig?.isFileExcluded(normalized)) {
				this.diagnosticCollection.delete(uri)
				return
			}
			const fileDiags = [...allDiagnostics].flatMap(([reported, found]) =>
				arePathsEqual(reported, normalized) ? found : [],
			)
			let deduplicated = this.deduplicateWithLsp(uri, fileDiags)
			if (this.lintConfig) {
				deduplicated = this.lintConfig.filterDiagnostics(deduplicated)
			}
			this.diagnosticCollection.set(uri, deduplicated)

			this.outputChannel.appendLine(
				`[Perf] cjlint single-file scan completed in ${Date.now() - t0}ms (${path.basename(filePath)})`,
			)
		} catch (error) {
			const message = getErrorMessage(error)
			this.outputChannel.appendLine(`[CjLint] Error (single file): ${message}`)
			TelemetryService.reportError(error, TelemetryEventName.CANGJIE_LSP_ERROR)
		} finally {
			this.finishRun()
		}
	}

	/** Clear all cjlint-reported diagnostics (e.g. when leaving Cangjie Dev mode). */
	clearAll(): void {
		this.diagnosticCollection.clear()
	}

	async lintWorkspace(): Promise<void> {
		if (this.running) return
		this.running = true
		const t0 = Date.now()

		try {
			const cjlintPath = resolveCangjieToolPath("cjlint", "cangjieTools.cjlintPath")
			if (!cjlintPath) {
				return
			}

			const workspaceFolders = vscode.workspace.workspaceFolders
			if (!workspaceFolders || workspaceFolders.length === 0) return

			this.diagnosticCollection.clear()
			const allDiagnostics = new Map<string, vscode.Diagnostic[]>()

			for (const folder of workspaceFolders) {
				const srcDir = path.join(folder.uri.fsPath, "src")
				const targetDir = fs.existsSync(srcDir) ? srcDir : folder.uri.fsPath

				if (!fs.existsSync(targetDir)) continue

				const tmpReport = path.join(os.tmpdir(), `cjlint_report_${randomUUID()}`)

				try {
					await execFileAsync(cjlintPath, ["-f", targetDir, "-r", "json", "-o", tmpReport], {
						timeout: 60_000,
						cwd: folder.uri.fsPath,
						env: buildCangjieToolEnv() as NodeJS.ProcessEnv,
					})
				} catch {
					// intentionally ignored: cjlint exits non-zero when issues found
				}

				const reportPath = `${tmpReport}.json`
				if (!fs.existsSync(reportPath)) {
					if (fs.existsSync(tmpReport)) {
						this.parseReport(tmpReport, folder.uri.fsPath, allDiagnostics)
						safeUnlink(tmpReport)
					}
					continue
				}

				this.parseReport(reportPath, folder.uri.fsPath, allDiagnostics)

				safeUnlink(reportPath)
				safeUnlink(tmpReport)
			}

			for (const [filePath, diagnostics] of allDiagnostics) {
				if (this.lintConfig?.isFileExcluded(filePath)) continue
				const uri = vscode.Uri.file(filePath)
				let deduplicated = this.deduplicateWithLsp(uri, diagnostics)
				if (this.lintConfig) {
					deduplicated = this.lintConfig.filterDiagnostics(deduplicated)
				}
				this.diagnosticCollection.set(uri, deduplicated)
			}

			this.outputChannel.appendLine(
				`[Perf] cjlint workspace scan completed in ${Date.now() - t0}ms (${allDiagnostics.size} files)`,
			)
		} catch (error) {
			const message = getErrorMessage(error)
			this.outputChannel.appendLine(`[CjLint] Error: ${message}`)
			TelemetryService.reportError(error, TelemetryEventName.CANGJIE_LSP_ERROR)
		} finally {
			this.finishRun()
		}
	}

	/**
	 * Filter out cjlint diagnostics that overlap with LSP diagnostics
	 * on the same line with similar message content.
	 */
	private deduplicateWithLsp(uri: vscode.Uri, cjlintDiags: vscode.Diagnostic[]): vscode.Diagnostic[] {
		const allExisting = vscode.languages.getDiagnostics(uri)
		const lspDiags = allExisting.filter((d) => d.source !== "cjlint")

		if (lspDiags.length === 0) return cjlintDiags

		const stripRule = (m: string) => m.replace(/^\[.*?\]\s*/, "")
		const byLine = new Map<number, vscode.Diagnostic[]>()
		for (const lspd of lspDiags) {
			const line = lspd.range.start.line
			const arr = byLine.get(line) ?? []
			arr.push(lspd)
			byLine.set(line, arr)
		}

		return cjlintDiags.filter((cjd) => {
			const sameLine = byLine.get(cjd.range.start.line)
			if (!sameLine?.length) return true
			const cm = stripRule(cjd.message)
			return !sameLine.some((lspd) => {
				const lm = stripRule(lspd.message)
				return lm.includes(cm) || cm.includes(lm)
			})
		})
	}

	private parseReport(
		reportPath: string,
		workspaceRoot: string,
		allDiagnostics: Map<string, vscode.Diagnostic[]>,
	): void {
		try {
			const content = fs.readFileSync(reportPath, "utf-8")
			const data = JSON.parse(content)

			const entries: CjlintEntry[] = Array.isArray(data)
				? data
				: data.defects || data.results || data.issues || []

			for (const entry of entries) {
				const filePath = entry.file || entry.path
				if (!filePath) continue

				const absolutePath = path.isAbsolute(filePath) ? filePath : path.resolve(workspaceRoot, filePath)

				const line = Math.max(0, Number(entry.line || 1) - 1)
				const col = Math.max(0, Number(entry.colum || entry.column || 1) - 1)
				const message = entry.message || entry.description || entry.rule_id || entry.defect_id || "lint issue"
				const ruleId = entry.rule_id || entry.defect_id || getRuleIdFromDefectType(entry.defectType)

				const severity = this.mapSeverity(entry.severity || entry.level || entry.defectLevel)

				const range = new vscode.Range(line, col, line, col + 1)
				const diagnostic = new vscode.Diagnostic(range, ruleId ? `[${ruleId}] ${message}` : message, severity)
				diagnostic.source = "cjlint"

				if (!allDiagnostics.has(absolutePath)) {
					allDiagnostics.set(absolutePath, [])
				}
				allDiagnostics.get(absolutePath)!.push(diagnostic)
			}
		} catch (error) {
			const message = getErrorMessage(error)
			this.outputChannel.appendLine(`[CjLint] Failed to parse report ${reportPath}: ${message}`)
			TelemetryService.reportError(error, TelemetryEventName.CANGJIE_LSP_ERROR)
		}
	}

	private mapSeverity(severity?: string): vscode.DiagnosticSeverity {
		switch (severity?.toLowerCase()) {
			case "error":
				return vscode.DiagnosticSeverity.Error
			case "warning":
			case "warn":
				return vscode.DiagnosticSeverity.Warning
			case "info":
			case "information":
			case "suggestions":
				return vscode.DiagnosticSeverity.Information
			case "hint":
				return vscode.DiagnosticSeverity.Hint
			default:
				return vscode.DiagnosticSeverity.Warning
		}
	}

	dispose(): void {
		if (this.debounceTimer) {
			clearTimeout(this.debounceTimer)
		}
		this.pendingUris.clear()
		this.disposables.forEach((d) => d.dispose())
	}
}
