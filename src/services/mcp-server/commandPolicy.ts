import * as path from "path"

import { getCommandDecision } from "../../core/auto-approval"
import { parseCommand } from "../../shared/parse-command"
import { detectCangjieHome } from "../cangjie-lsp/cangjieToolUtils"
import { SHELL_CHAINING } from "../sandbox/commandSecurity"

function extractFirstCommandToken(command: string): string {
	const trimmed = command.trim()
	if (trimmed.startsWith('"')) {
		const endQuote = trimmed.indexOf('"', 1)
		return endQuote > 0 ? trimmed.slice(1, endQuote) : trimmed
	}
	if (trimmed.startsWith("'")) {
		const endQuote = trimmed.indexOf("'", 1)
		return endQuote > 0 ? trimmed.slice(1, endQuote) : trimmed
	}
	const spaceIdx = trimmed.search(/\s/)
	return spaceIdx > 0 ? trimmed.slice(0, spaceIdx) : trimmed
}

/** A single command that runs a program of the installed Cangjie SDK by its full path */
function isCangjieSdkCommand(command: string): boolean {
	const cangjieHome = detectCangjieHome()
	if (!cangjieHome || SHELL_CHAINING.test(command.trim()) || parseCommand(command).length !== 1) return false

	const normalizedHome = path.normalize(cangjieHome) + path.sep
	const normalizedToken = path.normalize(extractFirstCommandToken(command))
	return process.platform === "win32"
		? normalizedToken.toLowerCase().startsWith(normalizedHome.toLowerCase())
		: normalizedToken.startsWith(normalizedHome)
}

/**
 * Why a command chosen by a remote party must not run, or undefined if it may.
 * It has to be in the allowed commands even if the user approves it: denied commands
 * are only compared as text, and the same command can be written in many ways.
 */
export function getCommandPolicyError(
	command: string,
	allowedCommands: string[] = [],
	deniedCommands: string[] = [],
): string | undefined {
	if (allowedCommands.length === 0 && deniedCommands.length === 0) return undefined

	const decision = getCommandDecision(command, allowedCommands, deniedCommands)
	if (decision === "auto_approve") return undefined
	if (decision === "auto_deny") return `Command denied by policy: ${command}`

	const unquoted = command.replace(/["']/g, "")
	if (isCangjieSdkCommand(command) && getCommandDecision(unquoted, ["*"], deniedCommands) === "auto_approve") {
		return undefined
	}
	return `Command requires explicit approval in the setting njust-ai.allowedCommands: ${command}`
}
