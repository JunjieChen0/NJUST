import * as path from "path"

import { getCommandDecision } from "../../core/auto-approval"
import { detectCangjieHome } from "../cangjie-lsp/cangjieToolUtils"

const PLAIN = String.raw`\p{L}\p{N}_+\-`
// Only text that no shell changes or splits: a program, in double quotes if needed, and plain arguments.
const PLAIN_COMMAND = new RegExp(
	String.raw`^(?:"([${PLAIN}./\\: ()]+)"|([${PLAIN}./\\:]+))(?:[ \t]+[${PLAIN}./\\:=,]+)*[ \t]*$`,
	"u",
)
/** Folders and a file without empty, `.` and `..` parts, which could lead out of the SDK */
const PLAIN_RELATIVE_PATH = new RegExp(String.raw`^[${PLAIN}]+(?:[./][${PLAIN}]+)*$`, "u")

const toComparable = (text: string): string =>
	process.platform === "win32" ? text.replace(/\\/g, "/").toLowerCase() : text

/**
 * A program of the installed Cangjie SDK may run without being in the allowed commands. Its path is
 * compared as text and never resolved, as the shell that runs the command could resolve it differently.
 */
function isAllowedSdkCommand(command: string, deniedCommands: string[]): boolean {
	const cangjieHome = detectCangjieHome()
	const [, quotedProgram, plainProgram] = PLAIN_COMMAND.exec(command) ?? []
	const program = quotedProgram ?? plainProgram
	if (!cangjieHome || !program) return false
	// A POSIX shell removes backslashes: `/etc/pass\wd` is `/etc/passwd`, and `C:/a\b/c` is `C:/ab/c` in Git Bash.
	if (command.includes("\\") && (process.platform !== "win32" || program.includes("/"))) return false

	const programPath = toComparable(program)
	const home = `${toComparable(path.resolve(cangjieHome))}/`
	const relativePath = programPath.slice(home.length)
	if (!programPath.startsWith(home) || !PLAIN_RELATIVE_PATH.test(relativePath)) return false

	// Whoever denied one use of a program decides about all of them in the allowed commands.
	const name = path.posix.basename(relativePath).split(".")[0]!.toLowerCase()
	return !deniedCommands
		.map((entry) => toComparable(entry.replace(/["']/g, "").trim()).toLowerCase())
		.filter(Boolean)
		.some(
			(entry) =>
				entry === "*" ||
				entry.split(/[^\p{L}\p{N}_+-]+/u).includes(name) ||
				name.startsWith(entry) ||
				programPath.toLowerCase().startsWith(entry),
		)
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
