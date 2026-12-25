import * as childProcess from "child_process"
import * as fs from "fs/promises"
import * as path from "path"
import * as readline from "readline"

import * as vscode from "vscode"

import type { IPathValidator } from "../cloud-agent/interfaces/IPathAccessController"
import { fileExistsAtPath } from "../../utils/fs"
import { logger } from "../../shared/logger"
import { TelemetryService } from "@njust-ai/telemetry"
import { TelemetryEventName } from "@njust-ai/types"
/*
This file provides functionality to perform regex searches on files using ripgrep.
Inspired by: https://github.com/DiscreteTom/vscode-ripgrep-utils

Key components:
1. getBinPath: Locates the ripgrep binary within the VSCode installation.
2. execRipgrep: Executes the ripgrep command and returns the output.
3. regexSearchFiles: The main function that performs regex searches on files.
   - Parameters:
     * cwd: The current working directory (for relative path calculation)
     * directoryPath: The directory to search in
     * regex: The regular expression to search for (Rust regex syntax)
     * filePattern: Optional glob pattern to filter files (default: '*')
   - Returns: A formatted string containing search results with context

The search results include:
- Relative file paths
- 2 lines of context before and after each match
- Matches formatted with pipe characters for easy reading

Usage example:
const results = await regexSearchFiles('/path/to/cwd', '/path/to/search', 'TODO:', '*.ts');

rel/path/to/app.ts
│----
│function processData(data: any) {
│  // Some processing logic here
│  // TODO: Implement error handling
│  return processedData;
│}
│----

rel/path/to/helper.ts
│----
│  let result = 0;
│  for (let i = 0; i < input; i++) {
│    // TODO: Optimize this function for performance
│    result += Math.pow(i, 2);
│  }
│----
*/

const isWindows = process.platform.startsWith("win")
const binName = isWindows ? "rg.exe" : "rg"

interface SearchFileResult {
	file: string
	searchResults: SearchResult[]
}

interface SearchResult {
	lines: SearchLineResult[]
}

interface SearchLineResult {
	line: number
	text: string
	isMatch: boolean
	column?: number
}
// Constants
const MAX_RESULTS = 300
const MAX_LINE_LENGTH = 500

/**
 * Truncates a line if it exceeds the maximum length
 * @param line The line to truncate
 * @param maxLength The maximum allowed length (defaults to MAX_LINE_LENGTH)
 * @returns The truncated line, or the original line if it's shorter than maxLength
 */
export function truncateLine(line: string, maxLength: number = MAX_LINE_LENGTH): string {
	return line.length > maxLength ? line.substring(0, maxLength) + " [truncated...]" : line
}
/**
 * Get the path to the ripgrep binary within the VSCode installation
 */
export async function getBinPath(vscodeAppRoot: string): Promise<string | undefined> {
	const checkPath = async (pkgFolder: string) => {
		const fullPath = path.join(vscodeAppRoot, pkgFolder, binName)
		return (await fileExistsAtPath(fullPath)) ? fullPath : undefined
	}

	// VS Code 1.144+ ships ripgrep as `@vscode/ripgrep-universal` with a
	// `${platform}-${arch}` subdirectory instead of `@vscode/ripgrep/bin`.
	const platformArch = `${process.platform}-${process.arch}`

	// `@vscode/ripgrep` 1.18+ keeps the binary in a platform package installed beside it.
	// Package managers may link the package, so look next to its real location.
	const checkPlatformPackage = async () => {
		try {
			const packageDir = await fs.realpath(path.join(vscodeAppRoot, "node_modules/@vscode/ripgrep"))
			const fullPath = path.join(packageDir, "..", `ripgrep-${platformArch}`, "bin", binName)
			return (await fileExistsAtPath(fullPath)) ? fullPath : undefined
		} catch (error) {
			logger.debug("Ripgrep", "No @vscode/ripgrep package in the app root", error)
			return undefined
		}
	}

	const fromVscode =
		(await checkPath("node_modules/@vscode/ripgrep/bin/")) ||
		(await checkPath("node_modules.asar.unpacked/@vscode/ripgrep/bin/")) ||
		(await checkPath(`node_modules/@vscode/ripgrep-universal/bin/${platformArch}/`)) ||
		(await checkPath(`node_modules.asar.unpacked/@vscode/ripgrep-universal/bin/${platformArch}/`)) ||
		(await checkPath("node_modules/vscode-ripgrep/bin")) ||
		(await checkPath("node_modules.asar.unpacked/vscode-ripgrep/bin/")) ||
		(await checkPlatformPackage())

	if (fromVscode) {
		return fromVscode
	}

	// Fallback: search in PATH
	try {
		const output = childProcess.execSync(isWindows ? "where rg" : "which rg", { encoding: "utf8" })
		// Both `where` and `which` can return several lines with CRLF endings; take the
		// first candidate that actually exists instead of trusting line 0 verbatim.
		const candidates = output
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter(Boolean)

		for (const candidate of candidates) {
			if (await fileExistsAtPath(candidate)) {
				return candidate
			}
		}
	} catch {
		// intentionally ignored: rg not found in PATH
	}

	return undefined
}

async function execRipgrep(bin: string, args: string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		const rgProcess = childProcess.spawn(bin, args)

		// Set a 30-second timeout to prevent hanging on network filesystems
		const timeout = setTimeout(() => {
			rgProcess.kill()
			reject(new Error("ripgrep timed out after 30 seconds"))
		}, 30_000)

		const cleanup = () => clearTimeout(timeout)
		// cross-platform alternative to head, which is ripgrep author's recommendation for limiting output.
		const rl = readline.createInterface({
			input: rgProcess.stdout,
			crlfDelay: Infinity, // treat \r\n as a single line break even if it's split across chunks. This ensures consistent behavior across different operating systems.
		})

		let output = ""
		let lineCount = 0
		const maxLines = MAX_RESULTS * 5 // limiting ripgrep output with max lines since there's no other way to limit results. it's okay that we're outputting as json, since we're parsing it line by line and ignore anything that's not part of a match. This assumes each result is at most 5 lines.

		rl.on("line", (line) => {
			if (lineCount < maxLines) {
				output += line + "\n"
				lineCount++
			} else {
				rl.close()
				rgProcess.kill()
			}
		})

		let errorOutput = ""
		rgProcess.stderr.on("data", (data) => {
			errorOutput += data.toString()
		})
		rl.on("close", () => {
			cleanup()
			if (errorOutput) {
				reject(new Error(`ripgrep process error: ${errorOutput}`))
			} else {
				resolve(output)
			}
		})
		rgProcess.on("error", (error) => {
			cleanup()
			reject(new Error(`ripgrep process error: ${error.message}`))
		})
	})
}

// Maximum regex length to prevent ReDoS via extremely long patterns
const MAX_REGEX_LENGTH = 500

function isPotentiallyPathologicalRegex(pattern: string): { isSafe: boolean; reason?: string } {
	if (pattern.length > MAX_REGEX_LENGTH) {
		return {
			isSafe: false,
			reason: `Regex pattern is too long (${pattern.length} > ${MAX_REGEX_LENGTH} characters). Please simplify your search pattern.`,
		}
	}

	// Detect actual nested quantifiers — the primary cause of catastrophic backtracking.
	// Patterns like (a+)+, (a*)*, (a{n,m}){n,m} cause exponential time complexity.
	const QUANTIFIER = /[+*?]|\{\d+(?:,\d*)?\}/
	let inCharClass = false
	for (let i = 0; i < pattern.length; i++) {
		const ch = pattern[i]
		if (ch === "\\" && i + 1 < pattern.length) {
			i++
			continue
		}
		if (inCharClass) {
			if (ch === "]") {
				inCharClass = false
			}
			continue
		}
		if (ch === "[") {
			inCharClass = true
			continue
		}
		if (ch === ")") {
			// Check if followed by a quantifier → nested quantifier
			const rest = pattern.slice(i + 1)
			if (QUANTIFIER.test(rest.slice(0, 5))) {
				return {
					isSafe: false,
					reason: "Regex pattern contains nested quantifiers (e.g., (x+)+) which can cause catastrophic backtracking. Please simplify your search pattern.",
				}
			}
		}
	}

	// Detect backreferences (\1 through \9) which can cause exponential matching
	if (/\\[1-9]/.test(pattern)) {
		return {
			isSafe: false,
			reason: "Regex pattern contains backreferences (\\1, \\2, etc.) which can cause slow matching. Please simplify your search pattern.",
		}
	}

	return { isSafe: true }
}

export async function regexSearchFiles(
	cwd: string,
	directoryPath: string,
	regex: string,
	filePattern?: string,
	pathValidator?: IPathValidator,
): Promise<string> {
	// Security: validate regex before passing to ripgrep
	const regexCheck = isPotentiallyPathologicalRegex(regex)
	if (!regexCheck.isSafe) {
		logger.warn("Ripgrep", "Rejected potentially pathological regex:", regexCheck.reason)
		return `Search error: ${regexCheck.reason}`
	}

	const vscodeAppRoot = vscode.env.appRoot
	const rgPath = await getBinPath(vscodeAppRoot)

	if (!rgPath) {
		throw new Error("Could not find ripgrep binary")
	}

	const args = ["--json", "-e", regex]

	// Only add --glob if a specific file pattern is provided
	// Using --glob "*" overrides .gitignore behavior, so we omit it when no pattern is specified
	if (filePattern) {
		args.push("--glob", filePattern)
	}

	args.push("--context", "1", "--no-messages", "--", directoryPath)

	let output: string
	try {
		output = await execRipgrep(rgPath, args)
	} catch (error) {
		logger.error("Ripgrep", "Error executing ripgrep:", error)
		TelemetryService.reportError(error, TelemetryEventName.SEARCH_ERROR)
		return "No results found"
	}

	const results: SearchFileResult[] = []
	let currentFile: SearchFileResult | null = null

	output.split("\n").forEach((line) => {
		if (line) {
			try {
				const parsed = JSON.parse(line)
				if (parsed.type === "begin") {
					currentFile = {
						file: parsed.data.path.text.toString(),
						searchResults: [],
					}
				} else if (parsed.type === "end") {
					// Reset the current result when a new file is encountered
					results.push(currentFile as SearchFileResult)
					currentFile = null
				} else if ((parsed.type === "match" || parsed.type === "context") && currentFile) {
					const line = {
						line: parsed.data.line_number,
						text: truncateLine(parsed.data.lines.text),
						isMatch: parsed.type === "match",
						...(parsed.type === "match" && { column: parsed.data.absolute_offset }),
					}

					const lastResult = currentFile.searchResults[currentFile.searchResults.length - 1]
					if (lastResult && lastResult.lines.length > 0) {
						const lastLine = lastResult.lines[lastResult.lines.length - 1]!

						// If this line is contiguous with the last result, add to it
						if (parsed.data.line_number <= lastLine.line + 1) {
							lastResult.lines.push(line)
						} else {
							// Otherwise create a new result
							currentFile.searchResults.push({
								lines: [line],
							})
						}
					} else {
						// First line in file
						currentFile.searchResults.push({
							lines: [line],
						})
					}
				}
			} catch (error) {
				logger.error("Ripgrep", "Error parsing ripgrep output:", error)
				TelemetryService.reportError(error, TelemetryEventName.SEARCH_ERROR)
			}
		}
	})

	// Filter results using RooIgnoreController if provided
	const filteredResults = pathValidator
		? results.filter((result) => pathValidator.validateAccess(result.file))
		: results

	return formatResults(filteredResults, cwd)
}

function formatResults(fileResults: SearchFileResult[], cwd: string): string {
	const groupedResults: { [key: string]: SearchResult[] } = {}

	const totalResults = fileResults.reduce((sum, file) => sum + file.searchResults.length, 0)
	let output = ""
	if (totalResults >= MAX_RESULTS) {
		output += `Showing first ${MAX_RESULTS} of ${MAX_RESULTS}+ results. Use a more specific search if necessary.\n\n`
	} else {
		output += `Found ${totalResults === 1 ? "1 result" : `${totalResults.toLocaleString()} results`}.\n\n`
	}

	// Group results by file name
	fileResults.slice(0, MAX_RESULTS).forEach((file) => {
		const relativeFilePath = path.relative(cwd, file.file)
		if (!groupedResults[relativeFilePath]) {
			groupedResults[relativeFilePath] = []

			groupedResults[relativeFilePath].push(...file.searchResults)
		}
	})

	for (const [filePath, fileResults] of Object.entries(groupedResults)) {
		output += `# ${filePath.toPosix()}\n`

		fileResults.forEach((result) => {
			// Only show results with at least one line
			if (result.lines.length > 0) {
				// Show all lines in the result
				result.lines.forEach((line) => {
					const lineNumber = String(line.line).padStart(3, " ")
					output += `${lineNumber} | ${line.text.trimEnd()}\n`
				})
				output += "----\n"
			}
		})

		output += "\n"
	}

	return output.trim()
}
