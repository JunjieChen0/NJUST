import { parse } from "shell-quote"

import { logger } from "../../shared/logger"
import { CommandFailedError } from "./SandboxErrors"

/**
 * Command substitution operators — always blocked regardless of source.
 * These allow arbitrary nested command execution that bypasses approval.
 */
export const COMMAND_SUBSTITUTION = /\$\(|`|\$\{/

/**
 * Shell chaining operators, including line breaks — blocked only for untrusted remote sources (mcp, cloud-agent).
 * Local/user-approved commands may use &&, ||, |, ; for normal workflow.
 */
export const SHELL_CHAINING = /[;&|\r\n]/

/** Sources whose command strings were chosen by a remote party. */
export function isRemoteCommandSource(source: string | undefined): boolean {
	return source === "mcp" || source === "cloud-agent"
}

/** Detect shell I/O redirection while preserving angle brackets inside quoted arguments. */
export function containsShellIoRedirection(command: string): boolean {
	try {
		return parse(command).some(
			(token) =>
				typeof token === "object" && "op" in token && typeof token.op === "string" && /[<>]/.test(token.op),
		)
	} catch (error) {
		logger.debug("CommandSecurity", "Shell command parsing failed; applying fail-closed redirection check", error)
		return /[<>]/.test(command)
	}
}

function blockCommand(reason: string): never {
	const error = new CommandFailedError(1, reason)
	// CommandFailedError keeps the detail in `stderr`; surface it in `message`
	// too so callers that only surface `error.message` are not left with the
	// opaque "Command exited with code 1".
	error.message = error.stderr
	throw error
}

/**
 * Enforce the shared execution-security policy for a command.
 *
 * Used by both `GuardedHostRunner` and the interactive `ExecuteCommandTool` so
 * the host-execution and terminal paths apply identical rules instead of each
 * carrying its own copy. Command substitution is blocked for every source;
 * chaining and I/O redirection are blocked only for remote-selected commands.
 */
export function assertCommandSecurity(command: string, source: string | undefined, executionId?: string): void {
	const context = executionId ? { executionId, command: command.slice(0, 200) } : { command: command.slice(0, 200) }

	if (COMMAND_SUBSTITUTION.test(command)) {
		logger.error("CommandSecurity", "Command blocked: command substitution", context)
		blockCommand("Command blocked for security: contains command substitution operators ($(), ``, ${}).")
	}

	if (isRemoteCommandSource(source) && SHELL_CHAINING.test(command.trim())) {
		logger.error("CommandSecurity", "Remote command blocked: shell chaining", context)
		blockCommand(
			"Command blocked for security: remote commands cannot use shell chaining operators (;, &, |) or line breaks.",
		)
	}

	if (isRemoteCommandSource(source) && containsShellIoRedirection(command)) {
		logger.error("CommandSecurity", "Remote command blocked: shell I/O redirection", context)
		blockCommand("Command blocked for security: shell I/O redirection is not allowed for remote commands.")
	}
}
