import path from "path"
import { fileExistsAtPath } from "../../utils/fs"
import { resolveRealPathFollowingLinks } from "../../utils/resolveRealPath"
import fs from "fs/promises"
import ignore, { Ignore } from "ignore"
import type * as vscode from "vscode"
import { logger } from "../../shared/logger"
import { TelemetryService } from "@njust-ai/telemetry"
import { TelemetryEventName } from "@njust-ai/types"

export const LOCK_TEXT_SYMBOL = "\u{1F512}"

function tokenizeCommand(command: string): string[] {
	const tokens: string[] = []
	let current = ""
	let quote: "'" | '"' | undefined
	let tokenStarted = false

	const pushToken = () => {
		if (tokenStarted) {
			tokens.push(current)
			current = ""
			tokenStarted = false
		}
	}

	for (let i = 0; i < command.length; i++) {
		const char = command[i]!

		if (quote) {
			if (char === quote) {
				quote = undefined
			} else if (char === "\\" && quote === '"' && command[i + 1] === '"') {
				current += '"'
				i++
			} else {
				current += char
			}
			continue
		}

		if (char === "'" || char === '"') {
			quote = char
			tokenStarted = true
		} else if (/\s/.test(char)) {
			pushToken()
		} else if (char === "\\" && command[i + 1] && /\s/.test(command[i + 1]!)) {
			current += command[++i]!
			tokenStarted = true
		} else {
			current += char
			tokenStarted = true
		}
	}

	pushToken()
	return tokens
}

function splitCommandSegments(command: string): string[] {
	const segments: string[] = []
	let current = ""
	let quote: "'" | '"' | undefined

	const pushSegment = () => {
		const segment = current.trim()
		if (segment) {
			segments.push(segment)
		}
		current = ""
	}

	for (let i = 0; i < command.length; i++) {
		const char = command[i]!

		if (quote) {
			current += char
			if (char === quote && command[i - 1] !== "\\") {
				quote = undefined
			}
			continue
		}

		if (char === "'" || char === '"') {
			quote = char
			current += char
		} else if (char === ";" || char === "\n" || char === "\r" || char === "|" || char === "&") {
			pushSegment()
			if ((char === "|" || char === "&") && command[i + 1] === char) {
				i++
			}
		} else {
			current += char
		}
	}

	pushSegment()
	return segments
}

/**
 * Controls LLM access to files by enforcing ignore patterns.
 * Designed to be instantiated once in Cline.ts and passed to file manipulation services.
 * Uses the 'ignore' library to support standard .gitignore syntax in .rooignore files.
 */
export class RooIgnoreController {
	private cwd: string
	private ignoreInstance: Ignore
	private disposables: vscode.Disposable[] = []
	rooIgnoreContent: string | undefined

	constructor(cwd: string) {
		this.cwd = cwd
		this.ignoreInstance = ignore()
		this.rooIgnoreContent = undefined
		// Set up file watcher for .rooignore
		void this.setupFileWatcher()
	}

	/**
	 * Initialize the controller by loading custom patterns
	 * Must be called after construction and before using the controller
	 */
	async initialize(): Promise<void> {
		await this.loadRooIgnore()
	}

	/**
	 * Set up the file watcher for .rooignore changes
	 */
	private async setupFileWatcher(): Promise<void> {
		const vscode = await this.getVscode()
		if (!vscode) {
			return
		}
		const rooignorePattern = new vscode.RelativePattern(this.cwd, ".rooignore")
		const fileWatcher = vscode.workspace.createFileSystemWatcher(rooignorePattern)

		// Watch for changes and updates
		this.disposables.push(
			fileWatcher.onDidChange(() => {
				void this.loadRooIgnore()
			}),
			fileWatcher.onDidCreate(() => {
				void this.loadRooIgnore()
			}),
			fileWatcher.onDidDelete(() => {
				void this.loadRooIgnore()
			}),
		)

		// Add fileWatcher itself to disposables
		this.disposables.push(fileWatcher)
	}

	private async getVscode(): Promise<typeof import("vscode") | undefined> {
		try {
			const vscode = await import("vscode")
			if (!vscode.RelativePattern || !vscode.workspace?.createFileSystemWatcher) {
				return undefined
			}
			return vscode
		} catch {
			return undefined
		}
	}

	/**
	 * Load custom patterns from .rooignore if it exists
	 */
	private async loadRooIgnore(): Promise<void> {
		try {
			// Reset ignore instance to prevent duplicate patterns
			this.ignoreInstance = ignore()
			const ignorePath = path.join(this.cwd, ".rooignore")
			if (await fileExistsAtPath(ignorePath)) {
				const content = await fs.readFile(ignorePath, "utf8")
				this.rooIgnoreContent = content
				this.ignoreInstance.add(content)
				this.ignoreInstance.add(".rooignore")
			} else {
				this.rooIgnoreContent = undefined
			}
		} catch (error) {
			// Should never happen: reading file failed even though it exists
			logger.error("RooIgnoreController", "Unexpected error loading .rooignore:", error)
			TelemetryService.reportError(error, TelemetryEventName.UTILITY_ERROR)
		}
	}

	/**
	 * Check if a file should be accessible to the LLM
	 * Automatically resolves symlinks
	 * @param filePath - Path to check (relative to cwd)
	 * @returns true if file is accessible, false if ignored
	 */
	validateAccess(filePath: string): boolean {
		// Always allow access if .rooignore does not exist
		if (!this.rooIgnoreContent) {
			return true
		}
		try {
			const absolutePath = path.resolve(this.cwd, filePath)

			// Follow symlinks to get the real path. The workspace itself may be opened
			// through a link, so resolve it too before comparing.
			let realPath: string
			let realCwd: string
			try {
				realPath = resolveRealPathFollowingLinks(absolutePath)
				realCwd = resolveRealPathFollowingLinks(this.cwd)
			} catch {
				// Fail-closed: if we can't resolve the real path, deny access
				return false
			}

			// Check the path as requested too: an ignored name may be a link that
			// leads out of the workspace, where no pattern can match its target.
			return !this.isIgnored(this.cwd, absolutePath) && !this.isIgnored(realCwd, realPath)
		} catch {
			// Fail-closed: if we can't determine access status, deny access
			return false
		}
	}

	private isIgnored(root: string, absolutePath: string): boolean {
		const relativePath = path.relative(root, absolutePath).toPosix()

		// Paths outside the root can't match any .rooignore pattern, and the
		// ignore library throws RangeError for them (consistent with
		// RooProtectedController). Windows returns an absolute path for another drive.
		// It throws for the root itself as well, which has an empty path.
		if (!relativePath || relativePath === ".." || relativePath.startsWith("../") || path.isAbsolute(relativePath)) {
			return false
		}

		return this.ignoreInstance.ignores(relativePath)
	}

	/**
	 * Check if a terminal command should be allowed to execute based on file access patterns
	 * @param command - Terminal command to validate
	 * @returns path of file that is being accessed if it is being accessed, undefined if command is allowed
	 */
	validateCommand(command: string): string | undefined {
		// Always allow if no .rooignore exists
		if (!this.rooIgnoreContent) {
			return undefined
		}

		for (const segment of splitCommandSegments(command)) {
			const blockedPath = this.validateCommandSegment(tokenizeCommand(segment))
			if (blockedPath) {
				return blockedPath
			}
		}

		return undefined
	}

	private validateCommandSegment(parts: string[]): string | undefined {
		if (parts.length === 0) {
			return undefined
		}
		const baseCommand = parts[0]!.toLowerCase()

		// Commands that read file contents directly (argument is a file path)
		const fileReadingCommands = [
			// Unix commands
			"cat",
			"less",
			"more",
			"head",
			"tail",
			"grep",
			"awk",
			"sed",
			// PowerShell commands and aliases
			"get-content",
			"gc",
			"type",
			"select-string",
			"sls",
			// Interpreters that can execute/read scripts
			"python",
			"python3",
			"node",
			"php",
			"ruby",
			"perl",
		]
		const interpreterInlineCodeFlags: Record<string, string[]> = {
			python: ["-c"],
			python3: ["-c"],
			node: ["-e", "--eval", "-p", "--print"],
			php: ["-r"],
			ruby: ["-e"],
			perl: ["-e"],
		}
		const windowsStyleFlagCommands = ["get-content", "gc", "type", "select-string", "sls"]

		if (fileReadingCommands.includes(baseCommand)) {
			for (let i = 1; i < parts.length; i++) {
				const arg = parts[i]!
				// Skip flags (single-dash or double-dash options)
				if (arg.startsWith("-")) {
					const inlineCodeFlags = interpreterInlineCodeFlags[baseCommand] ?? []
					const inlineCodeFlag = inlineCodeFlags.find(
						(flag) =>
							arg === flag ||
							arg.startsWith(`${flag}=`) ||
							(flag.length === 2 && arg.length > 2 && arg.startsWith(flag)),
					)
					if (inlineCodeFlag && arg === inlineCodeFlag) {
						i++
					}
					continue
				}
				// Skip Windows-style flags like /flag
				if (windowsStyleFlagCommands.includes(baseCommand) && /^\/[a-zA-Z][\w-]*$/.test(arg)) {
					continue
				}
				if (!this.validateAccess(arg)) {
					return arg
				}
			}
		}

		// dd: extract file path from if= argument
		if (baseCommand === "dd") {
			for (const part of parts) {
				const match = /^if=(.+)$/.exec(part)
				if (match?.[1] && !this.validateAccess(match[1])) {
					return match[1]
				}
			}
		}

		return undefined
	}

	/**
	 * Filter an array of paths, removing those that should be ignored
	 * @param paths - Array of paths to filter (relative to cwd)
	 * @returns Array of allowed paths
	 */
	filterPaths(paths: string[]): string[] {
		try {
			return paths
				.map((p) => ({
					path: p,
					allowed: this.validateAccess(p),
				}))
				.filter((x) => x.allowed)
				.map((x) => x.path)
		} catch (error) {
			logger.error("RooIgnoreController", "Error filtering paths:", error)
			TelemetryService.reportError(error, TelemetryEventName.UTILITY_ERROR)
			return [] // Fail closed for security
		}
	}

	/**
	 * Clean up resources when the controller is no longer needed
	 */
	dispose(): void {
		this.disposables.forEach((d) => d.dispose())
		this.disposables = []
	}

	/**
	 * Get formatted instructions about the .rooignore file for the LLM
	 * @returns Formatted instructions or undefined if .rooignore doesn't exist
	 */
	getInstructions(): string | undefined {
		if (!this.rooIgnoreContent) {
			return undefined
		}

		return `# .rooignore\n\n(The following is provided by a root-level .rooignore file where the user has specified files and directories that should not be accessed. When using list_files, you'll notice a ${LOCK_TEXT_SYMBOL} next to files that are blocked. Attempting to access the file's contents e.g. through read_file will result in an error.)\n\n${this.rooIgnoreContent}\n.rooignore`
	}
}

/**
 * When no controller is attached (e.g. test doubles or edge lifecycle), treat paths as allowed
 * so optional chaining does not become a false "blocked by .rooignore" (undefined is falsy).
 */
export function allowRooIgnorePathAccess(controller: RooIgnoreController | undefined, filePath: string): boolean {
	return !controller || controller.validateAccess(filePath)
}
