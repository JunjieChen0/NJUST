import * as path from "path"

import {
	execReadFile,
	execWriteFile,
	execListFiles,
	execSearchFiles,
	execCommand,
	execApplyDiff,
} from "../mcp-server/tool-executors"
import type { DeferredToolCall, DeferredToolResult } from "./types"
import { getErrorMessage } from "../../shared/error-utils"
import type { IPathValidator, IWriteProtector } from "./interfaces/IPathAccessController"
import { checkToolExecutionAuth, type AuthContext } from "./auth-context"
import { findSensitivePathInCommand, findSensitivePathReason } from "./sensitivePath"

function expectString(args: Record<string, unknown>, key: string): string {
	const val = args[key]
	if (typeof val !== "string") {
		throw new TypeError(`Expected "${key}" to be a string, got ${typeof val}`)
	}
	return val
}

function expectOptionalString(args: Record<string, unknown>, key: string): string | undefined {
	const val = args[key]
	if (val === undefined || val === null) return undefined
	if (typeof val !== "string") {
		throw new TypeError(`Expected "${key}" to be a string or undefined, got ${typeof val}`)
	}
	return val
}

function expectOptionalNumber(args: Record<string, unknown>, key: string): number | undefined {
	const val = args[key]
	if (val === undefined || val === null) return undefined
	if (typeof val !== "number" || Number.isNaN(val)) {
		throw new TypeError(`Expected "${key}" to be a number or undefined, got ${typeof val}`)
	}
	return val
}

function expectOptionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
	const val = args[key]
	if (val === undefined || val === null) return undefined
	if (typeof val !== "boolean") {
		throw new TypeError(`Expected "${key}" to be a boolean or undefined, got ${typeof val}`)
	}
	return val
}

/**
 * Execute a single deferred tool call locally and return an MCP-shaped result.
 * Unknown tools yield an is_error result rather than throwing.
 */
export interface DeferredToolExecutionOptions {
	taskId: string
	resourceScopeId?: string
	allowedCommands?: string[]
	deniedCommands?: string[]
	/** The user has just approved this call */
	isApprovedByUser?: boolean
	pathValidator?: IPathValidator
	writeProtector?: IWriteProtector
}

export async function executeDeferredToolCall(
	cwd: string,
	call: DeferredToolCall,
	authContext: AuthContext,
	options: DeferredToolExecutionOptions,
): Promise<DeferredToolResult> {
	try {
		const authCheck = checkToolExecutionAuth(authContext)
		if (!authCheck.allowed) {
			return {
				call_id: call.call_id,
				content: authCheck.reason ?? "Tool execution denied: authentication required.",
				is_error: true,
			}
		}

		const args = call.arguments
		if (args._arguments_parse_failed === true) {
			const raw = typeof args._raw_arguments === "string" ? args._raw_arguments : ""
			return {
				call_id: call.call_id,
				content: `Invalid JSON in tool arguments (parse failed before execution). Raw: ${raw.slice(0, 2000)}`,
				is_error: true,
			}
		}

		let content: string

		// Helper to check path access (replaces allowRooIgnorePathAccess)
		const { pathValidator, writeProtector, allowedCommands, deniedCommands } = options

		const isPathAccessAllowed = (validator: IPathValidator | undefined, filePath: string): boolean => {
			return !validator || validator.validateAccess(filePath)
		}

		/**
		 * The deferred protocol lets a REMOTE server choose a local path; a
		 * compromised server must not be able to read credential files that
		 * happen to live inside the workspace. This is a hard stop applied to
		 * every read-like tool, independent of the user's approval choice.
		 */
		const assertNotSensitive = (candidate: string): void => {
			const reason = findSensitivePathReason(candidate)
			if (reason) {
				throw new Error(`Access denied by sensitive-file policy (${reason}): ${candidate}`)
			}
		}

		/**
		 * `file_pattern` can make ripgrep open hidden files such as `.env`, so the
		 * policy has to hold for every matched file, not only the searched path.
		 */
		const searchResultValidator: IPathValidator = {
			validateAccess: (filePath) =>
				!findSensitivePathReason(path.relative(cwd, path.resolve(cwd, filePath))) &&
				isPathAccessAllowed(pathValidator, filePath),
		}

		switch (call.tool) {
			case "read_file": {
				const readPath = expectString(args, "path")
				assertNotSensitive(readPath)
				const readAccessAllowed = isPathAccessAllowed(pathValidator, readPath)
				if (!readAccessAllowed) {
					return {
						call_id: call.call_id,
						content: `Access denied by .rooignore: ${readPath}`,
						is_error: true,
					}
				}
				content = await execReadFile(cwd, {
					path: readPath,
					start_line: expectOptionalNumber(args, "start_line"),
					end_line: expectOptionalNumber(args, "end_line"),
				})
				break
			}

			case "write_file": {
				const writePath = expectString(args, "path")
				const accessAllowed = isPathAccessAllowed(pathValidator, writePath)
				if (!accessAllowed) {
					return {
						call_id: call.call_id,
						content: `Access denied by .rooignore: ${writePath}`,
						is_error: true,
					}
				}
				const isWriteProtected = (await writeProtector?.isWriteProtected(writePath)) || false
				if (isWriteProtected) {
					return {
						call_id: call.call_id,
						content: `Write protected: ${writePath}`,
						is_error: true,
					}
				}
				content = await execWriteFile(
					cwd,
					{ path: writePath, content: expectString(args, "content") },
					writeProtector,
				)
				break
			}

			case "apply_diff": {
				const diffPath = expectString(args, "path")
				const accessAllowed = isPathAccessAllowed(pathValidator, diffPath)
				if (!accessAllowed) {
					return {
						call_id: call.call_id,
						content: `Access denied by .rooignore: ${diffPath}`,
						is_error: true,
					}
				}
				const isWriteProtected = (await writeProtector?.isWriteProtected(diffPath)) || false
				if (isWriteProtected) {
					return {
						call_id: call.call_id,
						content: `Write protected: ${diffPath}`,
						is_error: true,
					}
				}
				content = await execApplyDiff(cwd, { path: diffPath, diff: expectString(args, "diff") }, writeProtector)
				break
			}

			case "list_files": {
				const raw = args.path
				const listPath = typeof raw === "string" ? raw.trim() : ""
				assertNotSensitive(listPath || ".")
				const listAccessAllowed = isPathAccessAllowed(pathValidator, listPath || ".")
				if (!listAccessAllowed) {
					return {
						call_id: call.call_id,
						content: `Access denied by .rooignore: ${listPath || "."}`,
						is_error: true,
					}
				}
				content = await execListFiles(
					cwd,
					{ path: listPath || ".", recursive: expectOptionalBoolean(args, "recursive") },
					pathValidator,
				)
				break
			}

			case "search_files": {
				const searchPath = expectOptionalString(args, "path") ?? "."
				assertNotSensitive(searchPath)
				const searchAccessAllowed = isPathAccessAllowed(pathValidator, searchPath)
				if (!searchAccessAllowed) {
					return {
						call_id: call.call_id,
						content: `Access denied by .rooignore: ${searchPath}`,
						is_error: true,
					}
				}
				content = await execSearchFiles(
					cwd,
					{
						path: searchPath,
						regex: expectString(args, "regex"),
						file_pattern: expectOptionalString(args, "file_pattern"),
					},
					searchResultValidator,
				)
				break
			}

			case "execute_command": {
				const command = expectString(args, "command")
				// The server picks the command, so path arguments must clear the
				// same denylist as read_file: `cat .env` must not become a way to
				// read credential files that read_file itself would reject.
				const sensitiveHit = findSensitivePathInCommand(command)
				if (sensitiveHit) {
					return {
						call_id: call.call_id,
						content: `Access denied by sensitive-file policy (${sensitiveHit})`,
						is_error: true,
					}
				}
				const blockedPath = pathValidator?.validateCommand?.(command)
				if (blockedPath) {
					return {
						call_id: call.call_id,
						content: `Access denied by .rooignore: ${blockedPath}`,
						is_error: true,
					}
				}
				content = await execCommand(
					cwd,
					{
						command,
						cwd: expectOptionalString(args, "cwd"),
						timeout: expectOptionalNumber(args, "timeout"),
					},
					{
						source: "cloud-agent",
						taskId: options.taskId,
						resourceScopeId: options.resourceScopeId,
						isApprovedByUser: options.isApprovedByUser,
					},
					allowedCommands,
					deniedCommands,
				)
				break
			}

			default:
				return {
					call_id: call.call_id,
					content: `Unknown tool: ${call.tool}`,
					is_error: true,
				}
		}

		return { call_id: call.call_id, content, is_error: false }
	} catch (error) {
		const msg = getErrorMessage(error)
		return { call_id: call.call_id, content: msg, is_error: true }
	}
}
