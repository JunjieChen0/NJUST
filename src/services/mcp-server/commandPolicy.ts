import * as path from "path"

import { getCommandDecision } from "../../core/auto-approval"
import { detectCangjieHome } from "../cangjie-lsp/cangjieToolUtils"

// Only text that no shell changes or splits: a program, in double quotes if needed, and plain arguments.
const PLAIN_PATH = String.raw`[\p{L}\p{N}_./\\:+-]`
const PLAIN_COMMAND = new RegExp(
	String.raw`^(?:"((?:${PLAIN_PATH}|[ ()])+)"|(${PLAIN_PATH}+))((?:[ \t]+(?:${PLAIN_PATH}|[=,])+)*)$`,
	"u",
)

/** The same text for all ways to write a path or the space between arguments */
const toComparable = (command: string): string =>
	path.normalize(command.replace(/"/g, "").replace(/\s+/g, " ").trim()).toLowerCase()

/**
 * A program of the installed Cangjie SDK, started by its full path, may run without being
 * in the allowed commands, unless the user denied it by its path or by its name.
 */
function isAllowedSdkCommand(command: string, deniedCommands: string[]): boolean {
	const cangjieHome = detectCangjieHome()
	const [, quotedProgram, plainProgram, args] = PLAIN_COMMAND.exec(command.trim()) ?? []
	const program = quotedProgram ?? plainProgram
	if (!cangjieHome || !program || program.includes("..")) return false

	// A POSIX shell, on Windows Git Bash, removes backslashes and could so build another path.
	if (process.platform !== "win32" && command.includes("\\")) return false
	if (plainProgram?.includes("\\") && plainProgram.includes("/")) return false

	const programPath = path.resolve(program)
	const relative = path.relative(path.resolve(cangjieHome), programPath)
	if (!path.isAbsolute(program) || !relative || relative.startsWith("..") || path.isAbsolute(relative)) return false

	const name = path.basename(programPath)
	const spellings = [programPath, name]
		.flatMap((text) => [text, text.replace(/\.(?:exe|cmd|bat)$/i, "")])
		.map((text) => toComparable(text + args))
	return !deniedCommands.some((entry) => {
		const denied = toComparable(entry)
		return denied === "*" || (denied !== "." && spellings.some((text) => text.startsWith(denied)))
	})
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
	if (decision === "auto_deny") return `Command denied by policy: ${command}`
	if (decision === "auto_approve" || isAllowedSdkCommand(command, deniedCommands)) return undefined
	return `Command requires explicit approval in the setting njust-ai.allowedCommands: ${command}`
}
