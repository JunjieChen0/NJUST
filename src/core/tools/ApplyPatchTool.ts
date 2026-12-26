import fs from "fs/promises"
import path from "path"
import { z } from "zod"

import { type ClineSayTool, DEFAULT_WRITE_DELAY_MS } from "@njust-ai/types"

import { arePathsEqual, getReadablePath } from "../../utils/path"
import { ignoreAbortError } from "../../utils/errorHandling"
import { isPathOutsideWorkspace } from "../../utils/pathUtils"
import { allowRooIgnorePathAccess } from "../ignore/RooIgnoreController"
import { Task } from "../task/Task"
import { formatResponse } from "../prompts/responses"
import { RecordSource } from "../context-tracking/FileContextTrackerTypes"
import { fileExistsAtPath } from "../../utils/fs"
import { saveOpenDocument } from "../../integrations/editor/saveOpenDocument"
import { EXPERIMENT_IDS, experiments } from "../../shared/experiments"
import { sanitizeUnifiedDiff, computeDiffStats } from "../diff/stats"
import { BaseTool, ToolCallbacks } from "./BaseTool"
import type { ToolUse } from "../../shared/tools"
import { parsePatch, ParseError, processAllHunks } from "./apply-patch"
import type { ApplyPatchFileChange, Hunk } from "./apply-patch"
import {
	cangjiePreflightCheck,
	buildSearchGateWarning,
	CRITICAL_SIGNATURE_MODULES,
	resolvePreflightProject,
} from "./cangjiePreflightCheck"
import { getErrorMessage, wrapAsError } from "../../shared/error-utils"
import { t } from "../../i18n"

const CHANGE_TYPES = { AddFile: "add", DeleteFile: "delete", UpdateFile: "update" } as const

interface ApplyPatchParams {
	patch: string
}

/** Whether both paths name one file on a file system that ignores letter case, as on Windows and macOS. */
async function isSameFileInOtherCase(a: string, b: string): Promise<boolean> {
	if (arePathsEqual(a, b)) return true
	if (a.toLowerCase() !== b.toLowerCase()) return false
	const [statA, statB] = await Promise.all([fs.stat(a), fs.stat(b)])
	return statA.dev === statB.dev && statA.ino === statB.ino
}

export class ApplyPatchTool extends BaseTool<"apply_patch"> {
	readonly name = "apply_patch" as const
	override readonly requiresCheckpoint = true

	override isConcurrencySafe(_params?: ApplyPatchParams): boolean {
		return true
	}

	private isBuildAffectingPath(relPath: string): boolean {
		const lowerPath = relPath.toLowerCase()
		return lowerPath.endsWith(".cj") || lowerPath.endsWith(".toml")
	}

	private async isCangjieSourceWrite(absolutePath: string, task: Task): Promise<boolean> {
		return (
			absolutePath.toLowerCase().endsWith(".cj") &&
			(task.taskMode === "cangjie" || (await task.cangjieRuntimePolicy.hasCjpmProject()))
		)
	}

	private async isCangjieBuildAffectingWrite(absolutePath: string, task: Task): Promise<boolean> {
		const lowerPath = absolutePath.toLowerCase()
		return (
			(lowerPath.endsWith(".cj") || lowerPath.endsWith(".toml")) &&
			(task.taskMode === "cangjie" || (await task.cangjieRuntimePolicy.hasCjpmProject()))
		)
	}

	override interruptBehavior(): "cancel" | "block" {
		return "block"
	}

	override userFacingName(): string {
		return "Apply Patch"
	}

	protected override get inputSchema() {
		return z.object({
			patch: z.string().min(1, "patch is required"),
		})
	}

	private static readonly FILE_HEADER_MARKERS = ["*** Add File: ", "*** Delete File: ", "*** Update File: "] as const

	private extractFirstPathFromPatch(patch: string | undefined): string | undefined {
		if (!patch) {
			return undefined
		}

		const lines = patch.split("\n")
		const hasTrailingNewline = patch.endsWith("\n")
		const completeLines = hasTrailingNewline ? lines : lines.slice(0, -1)

		for (const rawLine of completeLines) {
			const line = rawLine.trim()

			for (const marker of ApplyPatchTool.FILE_HEADER_MARKERS) {
				if (!line.startsWith(marker)) {
					continue
				}

				const candidatePath = line.substring(marker.length).trim()
				if (candidatePath.length > 0) {
					return candidatePath
				}
			}
		}

		return undefined
	}

	async execute(params: ApplyPatchParams, task: Task, callbacks: ToolCallbacks): Promise<void> {
		const { patch } = params
		const { handleError, pushToolResult } = callbacks

		try {
			// Parse the patch
			let parsedPatch
			try {
				parsedPatch = parsePatch(patch)
			} catch (error) {
				task.consecutiveMistakeCount++
				task.recordToolError("apply_patch")
				// Agent-facing: format hint is embedded in tool_result sent to the AI,
				// intentionally kept in Chinese.
				const formatHint = task.consecutiveMistakeCount >= 2 ? t("tools.apply_patch_format_hint") : ""
				const errorMessage =
					error instanceof ParseError
						? `Invalid patch format: ${error.message}${formatHint}`
						: `Failed to parse patch: ${getErrorMessage(error)}${formatHint}`
				pushToolResult(formatResponse.toolError(errorMessage))
				return
			}

			if (parsedPatch.hunks.length === 0) {
				pushToolResult("No file operations found in patch.")
				return
			}

			// Process each hunk
			const readFile = async (filePath: string): Promise<string> => {
				const absolutePath = path.resolve(task.cwd, filePath)
				await saveOpenDocument(absolutePath)
				return await fs.readFile(absolutePath, "utf8")
			}

			// Files that applyChange refuses must not be read either: an error would tell what is in them.
			const isRefused = (hunk: Hunk) =>
				isPathOutsideWorkspace(path.resolve(task.cwd, hunk.path)) ||
				!allowRooIgnorePathAccess(task.rooIgnoreController, hunk.path)
			const refusedHunks = parsedPatch.hunks.filter(isRefused)
			const refusedChanges = refusedHunks.map(({ type, path }): ApplyPatchFileChange => ({
				type: CHANGE_TYPES[type],
				path,
			}))

			let changes: ApplyPatchFileChange[]
			try {
				const allowedHunks = parsedPatch.hunks.filter((hunk) => !refusedHunks.includes(hunk))
				changes = [...refusedChanges, ...(await processAllHunks(allowedHunks, readFile))]
			} catch (error) {
				task.consecutiveMistakeCount++
				task.recordToolError("apply_patch")
				const formatHint = task.consecutiveMistakeCount >= 2 ? t("tools.apply_patch_format_hint") : ""
				const errorMessage = `Failed to process patch: ${getErrorMessage(error)}${formatHint}`
				pushToolResult(formatResponse.toolError(errorMessage))
				return
			}

			await this.applyChanges(changes, task, callbacks)
		} catch (error) {
			await handleError("apply patch", wrapAsError(error))
			await task.diffViewProvider.reset()
		}
	}

	/**
	 * Applies the changes one file at a time. A tool call has room for a single result, so the
	 * results of all files are reported together.
	 */
	private async applyChanges(changes: ApplyPatchFileChange[], task: Task, callbacks: ToolCallbacks): Promise<void> {
		const mistakesBefore = task.consecutiveMistakeCount
		const results: string[] = []
		// A denial or an error already fills the result of this call.
		let isResultTaken = false
		const fileCallbacks: ToolCallbacks = {
			...callbacks,
			pushToolResult: (content) => {
				results.push(typeof content === "string" ? content : JSON.stringify(content))
			},
			askApproval: async (...args) => {
				const isApproved = await callbacks.askApproval(...args)
				isResultTaken ||= !isApproved
				return isApproved
			},
		}

		try {
			for (const [index, change] of changes.entries()) {
				await this.applyChange(change, task, fileCallbacks)
				if (isResultTaken) {
					// The denial applies to the whole call; go no further, even if the other files are auto-approved.
					const skipped = changes.slice(index + 1).map(({ path }) => path)
					if (skipped.length > 0) results.push(`Not applied because of the rejection: ${skipped.join(", ")}`)
					break
				}
			}
			if (task.consecutiveMistakeCount === mistakesBefore) {
				task.consecutiveMistakeCount = 0
			}
			task.recordToolUsage("apply_patch")
		} catch (error) {
			isResultTaken = true
			await callbacks.handleError("apply patch", wrapAsError(error))
			await task.diffViewProvider.reset()
		}

		if (!isResultTaken) {
			callbacks.pushToolResult(results.join("\n\n"))
		} else if (changes.length > 1 && results.length > 0) {
			task.userMessageContent.push({
				type: "text",
				text: `Results of the files in this patch:\n${results.join("\n\n")}`,
			})
		}
	}

	private async applyChange(change: ApplyPatchFileChange, task: Task, callbacks: ToolCallbacks): Promise<void> {
		const relPath = change.path
		const absolutePath = path.resolve(task.cwd, relPath)

		if (!allowRooIgnorePathAccess(task.rooIgnoreController, relPath)) {
			await task.say("rooignore_error", relPath)
			callbacks.pushToolResult(formatResponse.rooIgnoreError(relPath))
			return
		}

		const isWriteProtected = (await task.rooProtectedController?.isWriteProtected(relPath)) || false

		if (change.type === "add") {
			await this.handleAddFile(change, absolutePath, relPath, task, callbacks, isWriteProtected)
		} else if (change.type === "delete") {
			await this.handleDeleteFile(absolutePath, relPath, task, callbacks, isWriteProtected)
		} else if (change.type === "update") {
			await this.handleUpdateFile(change, absolutePath, relPath, task, callbacks, isWriteProtected)
		}
	}

	/** Returns whether a file may be moved to movePath; reports the reason if not. */
	private async canMoveTo(
		movePath: string,
		absolutePath: string,
		task: Task,
		pushToolResult: ToolCallbacks["pushToolResult"],
	): Promise<boolean> {
		if (!allowRooIgnorePathAccess(task.rooIgnoreController, movePath)) {
			await task.say("rooignore_error", movePath)
			pushToolResult(formatResponse.rooIgnoreError(movePath))
			return false
		}

		const moveAbsolutePath = path.resolve(task.cwd, movePath)
		let errorMessage: string | undefined
		if (await task.rooProtectedController?.isWriteProtected(movePath)) {
			errorMessage = `Cannot move file to write-protected path: ${movePath}`
		} else if (isPathOutsideWorkspace(moveAbsolutePath)) {
			errorMessage = `Cannot move file to path outside workspace: ${movePath}`
		} else if (
			(await fileExistsAtPath(moveAbsolutePath)) &&
			!(await isSameFileInOtherCase(moveAbsolutePath, absolutePath))
		) {
			errorMessage = `Cannot move file: ${movePath} already exists`
		}
		if (!errorMessage) return true

		task.consecutiveMistakeCount++
		task.recordToolError("apply_patch")
		await task.say("error", errorMessage)
		pushToolResult(formatResponse.toolError(errorMessage))
		return false
	}

	private async handleAddFile(
		change: ApplyPatchFileChange,
		absolutePath: string,
		relPath: string,
		task: Task,
		callbacks: ToolCallbacks,
		isWriteProtected: boolean,
	): Promise<void> {
		const { askApproval, pushToolResult } = callbacks

		// Block writes outside workspace for safety (path traversal attack prevention)
		if (isPathOutsideWorkspace(absolutePath)) {
			task.consecutiveMistakeCount++
			task.recordToolError("apply_patch")
			pushToolResult(
				formatResponse.toolError(
					`Safety: cannot create file outside workspace: ${getReadablePath(task.cwd, relPath)}`,
				),
			)
			return
		}

		// Check if file already exists
		const fileExists = await fileExistsAtPath(absolutePath)
		if (fileExists) {
			task.consecutiveMistakeCount++
			task.recordToolError("apply_patch")
			const errorMessage = `File already exists: ${relPath}. Use Update File instead.`
			await task.say("error", errorMessage)
			pushToolResult(formatResponse.toolError(errorMessage))
			return
		}

		const newContent = change.newContent || ""
		const isCangjieSourceWrite = await this.isCangjieSourceWrite(absolutePath, task)
		const isCangjieBuildAffectingWrite = await this.isCangjieBuildAffectingWrite(absolutePath, task)
		if (isCangjieBuildAffectingWrite) {
			const stagnantRepairError = task.cangjieRuntimePolicy.getStagnantRepairWriteBlockReason(relPath)
			if (stagnantRepairError) {
				task.recordToolError("apply_patch", stagnantRepairError)
				pushToolResult(formatResponse.toolError(stagnantRepairError))
				return
			}
		}
		if (task.taskMode === "cangjie" || isCangjieSourceWrite) {
			const structureError = await task.cangjieRuntimePolicy.validateProjectStructureForWrite(relPath, newContent)
			if (structureError) {
				task.recordToolError("apply_patch", structureError)
				pushToolResult(formatResponse.toolError(structureError))
				return
			}
		}
		let cangjiePostWriteWarnings = ""
		if (isCangjieSourceWrite) {
			const initError = await task.cangjieRuntimePolicy.ensureProjectInitializedForWrite(relPath)
			if (initError) {
				task.recordToolError("apply_patch", initError)
				pushToolResult(formatResponse.toolError(initError))
				return
			}
			const project = await resolvePreflightProject(task.cwd, relPath)
			const preflight = cangjiePreflightCheck(newContent, project.path, project.cwd, project.rootPackageName)
			if (!preflight.pass) {
				const errorMsg =
					`Cangjie preflight failed; patch was not applied:\n` +
					preflight.errors.map((e) => `- ${e}`).join("\n")
				task.recordToolError("apply_patch", errorMsg)
				pushToolResult(formatResponse.toolError(errorMsg))
				return
			}
			if (preflight.warnings.length > 0) {
				cangjiePostWriteWarnings =
					`\n\n<cangjie_preflight_warnings>\n` +
					preflight.warnings.map((w) => `- ${w}`).join("\n") +
					`\n</cangjie_preflight_warnings>`
			}
			const searchGate = buildSearchGateWarning(
				newContent,
				task.cangjieSearchHistory ?? new Set(),
				CRITICAL_SIGNATURE_MODULES,
			)
			if (searchGate) {
				cangjiePostWriteWarnings += searchGate
			}
			const missingEvidence = task.cangjieRuntimePolicy.getMissingImportEvidence(undefined, newContent)
			if (missingEvidence.length > 0) {
				const errorMsg =
					`Missing bundled corpus evidence for newly introduced stdlib modules: ${missingEvidence.join(", ")}. ` +
					`Preloaded prompt snippets and built-in signature hints do not count as evidence. ` +
					`Use search_files/read_file against the bundled CangjieCorpus, or LSP hover/definition, before editing this code.`
				task.recordToolError("apply_patch", errorMsg)
				pushToolResult(formatResponse.toolError(errorMsg))
				return
			}
		}
		const isOutsideWorkspace = isPathOutsideWorkspace(absolutePath)

		// Initialize diff view for new file
		task.diffViewProvider.editType = "create"
		task.diffViewProvider.originalContent = undefined

		const diff = formatResponse.createPrettyPatch(relPath, "", newContent)

		// Check experiment settings
		const provider = task.providerRef.deref()
		const state = await provider?.getState()
		const diagnosticsEnabled = state?.diagnosticsEnabled ?? true
		const writeDelayMs = state?.writeDelayMs ?? DEFAULT_WRITE_DELAY_MS
		const isPreventFocusDisruptionEnabled = experiments.isEnabled(
			state?.experiments ?? {},
			EXPERIMENT_IDS.PREVENT_FOCUS_DISRUPTION,
		)

		const sanitizedDiff = sanitizeUnifiedDiff(diff || "")
		const diffStats = computeDiffStats(sanitizedDiff) || undefined

		const sharedMessageProps: ClineSayTool = {
			tool: "appliedDiff",
			path: getReadablePath(task.cwd, relPath),
			diff: sanitizedDiff,
			isOutsideWorkspace,
		}

		const completeMessage = JSON.stringify({
			...sharedMessageProps,
			content: sanitizedDiff,
			isProtected: isWriteProtected,
			diffStats,
		} satisfies ClineSayTool)

		// Show diff view if focus disruption prevention is disabled
		if (!isPreventFocusDisruptionEnabled) {
			await task.diffViewProvider.open(relPath)
			await task.diffViewProvider.update(newContent, true)
			task.diffViewProvider.scrollToFirstDiff()
		}

		const didApprove = await askApproval("tool", completeMessage, undefined, isWriteProtected)

		if (!didApprove) {
			if (!isPreventFocusDisruptionEnabled) {
				await task.diffViewProvider.revertChanges()
			}
			pushToolResult("Changes were rejected by the user.")
			await task.diffViewProvider.reset()
			return
		}

		// Save the changes
		if (isPreventFocusDisruptionEnabled) {
			await task.diffViewProvider.saveDirectly(relPath, newContent, true, diagnosticsEnabled, writeDelayMs)
		} else {
			await task.diffViewProvider.saveChanges(diagnosticsEnabled, writeDelayMs)
		}

		task.didEditFile = true
		task.cangjieRuntimePolicy.noteWriteApplied(relPath, undefined, newContent)
		// Record the build-affecting write before auxiliary indexing, which may time out.
		await task.fileContextTracker.trackFileContext(relPath, "njust_ai_edited" as RecordSource)

		const message = await task.diffViewProvider.pushToolWriteResult(task, task.cwd, true)
		pushToolResult(message + cangjiePostWriteWarnings)
		await task.diffViewProvider.reset()
		task.processQueuedMessages()
	}

	private async handleDeleteFile(
		absolutePath: string,
		relPath: string,
		task: Task,
		callbacks: ToolCallbacks,
		isWriteProtected: boolean,
	): Promise<void> {
		const { askApproval, pushToolResult } = callbacks

		// Block deletes outside workspace for safety (path traversal attack prevention)
		if (isPathOutsideWorkspace(absolutePath)) {
			task.consecutiveMistakeCount++
			task.recordToolError("apply_patch")
			pushToolResult(
				formatResponse.toolError(
					`Safety: cannot delete file outside workspace: ${getReadablePath(task.cwd, relPath)}`,
				),
			)
			return
		}

		if (task.taskMode === "cangjie") {
			const deletionError = task.cangjieRuntimePolicy.getSourceDeletionBlockReason(relPath)
			if (deletionError) {
				task.recordToolError("apply_patch", deletionError)
				pushToolResult(formatResponse.toolError(deletionError))
				return
			}
		}

		// Check if file exists
		const fileExists = await fileExistsAtPath(absolutePath)
		if (!fileExists) {
			task.consecutiveMistakeCount++
			task.recordToolError("apply_patch")
			const errorMessage = `File not found: ${relPath}. Cannot delete a non-existent file.`
			await task.say("error", errorMessage)
			pushToolResult(formatResponse.toolError(errorMessage))
			return
		}

		const isOutsideWorkspace = isPathOutsideWorkspace(absolutePath)

		const sharedMessageProps: ClineSayTool = {
			tool: "appliedDiff",
			path: getReadablePath(task.cwd, relPath),
			diff: `File will be deleted: ${relPath}`,
			isOutsideWorkspace,
		}

		const completeMessage = JSON.stringify({
			...sharedMessageProps,
			content: `Delete file: ${relPath}`,
			isProtected: isWriteProtected,
		} satisfies ClineSayTool)

		const didApprove = await askApproval("tool", completeMessage, undefined, isWriteProtected)

		if (!didApprove) {
			pushToolResult("Delete operation was rejected by the user.")
			return
		}

		// Delete the file
		try {
			await fs.unlink(absolutePath)
		} catch (error) {
			const errorMessage = `Failed to delete file '${relPath}': ${getErrorMessage(error)}`
			await task.say("error", errorMessage)
			pushToolResult(formatResponse.toolError(errorMessage))
			return
		}

		task.didEditFile = true
		task.cangjieRuntimePolicy.notePathDeleted(relPath)
		pushToolResult(`Successfully deleted ${relPath}`)
		task.processQueuedMessages()
	}

	private async handleUpdateFile(
		change: ApplyPatchFileChange,
		absolutePath: string,
		relPath: string,
		task: Task,
		callbacks: ToolCallbacks,
		isWriteProtected: boolean,
	): Promise<void> {
		const { askApproval, pushToolResult } = callbacks

		// Block writes outside workspace for safety (path traversal attack prevention)
		if (isPathOutsideWorkspace(absolutePath)) {
			task.consecutiveMistakeCount++
			task.recordToolError("apply_patch")
			pushToolResult(
				formatResponse.toolError(
					`Safety: cannot update file outside workspace: ${getReadablePath(task.cwd, relPath)}`,
				),
			)
			return
		}

		// Check if file exists
		const fileExists = await fileExistsAtPath(absolutePath)
		if (!fileExists) {
			task.consecutiveMistakeCount++
			task.recordToolError("apply_patch")
			const errorMessage = `File not found: ${relPath}. Cannot update a non-existent file.`
			await task.say("error", errorMessage)
			pushToolResult(formatResponse.toolError(errorMessage))
			return
		}

		if (change.movePath && !(await this.canMoveTo(change.movePath, absolutePath, task, pushToolResult))) {
			return
		}

		const originalContent = change.originalContent || ""
		const newContent = change.newContent || ""
		const targetRelPath = change.movePath ?? relPath
		const targetAbsolutePath = path.resolve(task.cwd, targetRelPath)
		const isCangjieSourceWrite = await this.isCangjieSourceWrite(targetAbsolutePath, task)
		const isCangjieBuildAffectingWrite = await this.isCangjieBuildAffectingWrite(targetAbsolutePath, task)
		if (isCangjieBuildAffectingWrite) {
			const stagnantRepairError = task.cangjieRuntimePolicy.getStagnantRepairWriteBlockReason(targetRelPath)
			if (stagnantRepairError) {
				task.recordToolError("apply_patch", stagnantRepairError)
				pushToolResult(formatResponse.toolError(stagnantRepairError))
				return
			}
		}
		if (task.taskMode === "cangjie" || isCangjieSourceWrite) {
			const structureError = await task.cangjieRuntimePolicy.validateProjectStructureForWrite(
				targetRelPath,
				newContent,
			)
			if (structureError) {
				task.recordToolError("apply_patch", structureError)
				pushToolResult(formatResponse.toolError(structureError))
				return
			}
		}
		let cangjiePostWriteWarnings = ""
		if (isCangjieSourceWrite) {
			const initError = await task.cangjieRuntimePolicy.ensureProjectInitializedForWrite(targetRelPath)
			if (initError) {
				task.recordToolError("apply_patch", initError)
				pushToolResult(formatResponse.toolError(initError))
				return
			}
			const project = await resolvePreflightProject(task.cwd, targetRelPath)
			const preflight = cangjiePreflightCheck(newContent, project.path, project.cwd, project.rootPackageName)
			if (!preflight.pass) {
				const errorMsg =
					`Cangjie preflight failed; patch was not applied:\n` +
					preflight.errors.map((e) => `- ${e}`).join("\n")
				task.recordToolError("apply_patch", errorMsg)
				pushToolResult(formatResponse.toolError(errorMsg))
				return
			}
			if (preflight.warnings.length > 0) {
				cangjiePostWriteWarnings =
					`\n\n<cangjie_preflight_warnings>\n` +
					preflight.warnings.map((w) => `- ${w}`).join("\n") +
					`\n</cangjie_preflight_warnings>`
			}
			const searchGate = buildSearchGateWarning(
				newContent,
				task.cangjieSearchHistory ?? new Set(),
				CRITICAL_SIGNATURE_MODULES,
			)
			if (searchGate) {
				cangjiePostWriteWarnings += searchGate
			}
			const missingEvidence = task.cangjieRuntimePolicy.getMissingImportEvidence(originalContent, newContent)
			if (missingEvidence.length > 0) {
				const errorMsg =
					`Missing bundled corpus evidence for newly introduced stdlib modules: ${missingEvidence.join(", ")}. ` +
					`Preloaded prompt snippets and built-in signature hints do not count as evidence. ` +
					`Use search_files/read_file against the bundled CangjieCorpus, or LSP hover/definition, before editing this code.`
				task.recordToolError("apply_patch", errorMsg)
				pushToolResult(formatResponse.toolError(errorMsg))
				return
			}
		}
		const isOutsideWorkspace = isPathOutsideWorkspace(absolutePath)

		// Initialize diff view
		task.diffViewProvider.editType = "modify"
		task.diffViewProvider.originalContent = originalContent

		// Generate and validate diff
		const diff = formatResponse.createPrettyPatch(relPath, originalContent, newContent)
		if (!diff && !change.movePath) {
			pushToolResult(`No changes needed for '${relPath}'`)
			await task.diffViewProvider.reset()
			return
		}

		// Check experiment settings
		const provider = task.providerRef.deref()
		const state = await provider?.getState()
		const diagnosticsEnabled = state?.diagnosticsEnabled ?? true
		const writeDelayMs = state?.writeDelayMs ?? DEFAULT_WRITE_DELAY_MS
		const isPreventFocusDisruptionEnabled = experiments.isEnabled(
			state?.experiments ?? {},
			EXPERIMENT_IDS.PREVENT_FOCUS_DISRUPTION,
		)

		const sanitizedDiff = sanitizeUnifiedDiff(diff)
		const diffStats = computeDiffStats(sanitizedDiff) || undefined

		const sharedMessageProps: ClineSayTool = {
			tool: "appliedDiff",
			path:
				getReadablePath(task.cwd, relPath) +
				(change.movePath ? ` → ${getReadablePath(task.cwd, change.movePath)}` : ""),
			diff: sanitizedDiff,
			originalContent,
			isOutsideWorkspace,
		}

		const completeMessage = JSON.stringify({
			...sharedMessageProps,
			content: sanitizedDiff,
			isProtected: isWriteProtected,
			diffStats,
		} satisfies ClineSayTool)

		// Show diff view if focus disruption prevention is disabled
		if (!isPreventFocusDisruptionEnabled) {
			await task.diffViewProvider.open(relPath)
			await task.diffViewProvider.update(newContent, true)
			task.diffViewProvider.scrollToFirstDiff()
		}

		const didApprove = await askApproval("tool", completeMessage, undefined, isWriteProtected)

		if (!didApprove) {
			if (!isPreventFocusDisruptionEnabled) {
				await task.diffViewProvider.revertChanges()
			}
			pushToolResult("Changes were rejected by the user.")
			await task.diffViewProvider.reset()
			return
		}

		if (isPreventFocusDisruptionEnabled) {
			await task.diffViewProvider.saveDirectly(relPath, newContent, false, diagnosticsEnabled, writeDelayMs)
		} else {
			await task.diffViewProvider.saveChanges(diagnosticsEnabled, writeDelayMs)
		}

		if (change.movePath) {
			// Renaming also works when only the letter case of the path changes; write and delete would not.
			await fs.mkdir(path.dirname(targetAbsolutePath), { recursive: true })
			await fs.rename(absolutePath, targetAbsolutePath)
		}

		task.didEditFile = true
		if (change.movePath && this.isBuildAffectingPath(relPath) && !this.isBuildAffectingPath(change.movePath)) {
			task.cangjieRuntimePolicy.notePathDeleted(relPath)
		}
		task.cangjieRuntimePolicy.noteWriteApplied(targetRelPath, originalContent, newContent)
		// Record the build-affecting write before auxiliary indexing, which may time out.
		await task.fileContextTracker.trackFileContext(targetRelPath, "njust_ai_edited" as RecordSource)

		const message = await task.diffViewProvider.pushToolWriteResult(task, task.cwd, false)
		const moveNote = change.movePath ? `\n\nMoved ${relPath} to ${change.movePath}` : ""
		pushToolResult(message + moveNote + cangjiePostWriteWarnings)
		await task.diffViewProvider.reset()
		task.processQueuedMessages()
	}

	override async handlePartial(task: Task, block: ToolUse<"apply_patch">): Promise<void> {
		const patch: string | undefined = block.params.patch
		const candidateRelPath = this.extractFirstPathFromPatch(patch)
		const fallbackDisplayPath = path.basename(task.cwd) || "workspace"
		const resolvedRelPath = candidateRelPath ?? ""
		const absolutePath = path.resolve(task.cwd, resolvedRelPath)
		const displayPath = candidateRelPath ? getReadablePath(task.cwd, candidateRelPath) : fallbackDisplayPath

		let patchPreview: string | undefined
		if (patch) {
			// Show first few lines of the patch
			const lines = patch.split("\n").slice(0, 5)
			patchPreview = lines.join("\n") + (patch.split("\n").length > 5 ? "\n..." : "")
		}

		const sharedMessageProps: ClineSayTool = {
			tool: "appliedDiff",
			path: displayPath || path.basename(task.cwd) || "workspace",
			diff: patchPreview || "Parsing patch...",
			isOutsideWorkspace: isPathOutsideWorkspace(absolutePath),
		}

		await task.ask("tool", JSON.stringify(sharedMessageProps), block.partial).catch(ignoreAbortError)
	}
}

export const applyPatchTool = new ApplyPatchTool()
