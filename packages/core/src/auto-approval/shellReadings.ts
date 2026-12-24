/** How one shell family quotes, escapes and separates commands. */
interface ShellDialect {
	escape: string
	escapesInDoubleQuotes: boolean
	singleQuotes: string
	doubleQuotes: string
	/** Syntax that can move a quote boundary in ways the scanner does not model. */
	unsupported: RegExp
}

const POSIX: ShellDialect = {
	escape: "\\",
	escapesInDoubleQuotes: true,
	singleQuotes: "'",
	doubleQuotes: '"',
	// $'..' strings, command substitution, and fish's escaped quote inside '..'
	unsupported: /\$['(]|`/,
}

const CMD: ShellDialect = {
	escape: "^",
	escapesInDoubleQuotes: false,
	singleQuotes: "",
	doubleQuotes: '"',
	// %VAR% is expanded before parsing and can inject quotes.
	unsupported: /%[^%\s:|&;]+(?::(?:~|[^%]*=)[^%]*)?%/,
}

const POWERSHELL: ShellDialect = {
	escape: "`",
	escapesInDoubleQuotes: true,
	// PowerShell accepts typographic quotes as real ones.
	singleQuotes: "'\u2018\u2019\u201a\u201b",
	doubleQuotes: '"\u201c\u201d\u201e',
	// Subexpressions, here-strings, block comments and the stop-parsing token
	unsupported: /\$\(|@['"\u2018-\u201e]|<#|--%/,
}

const SEPARATOR = /[&|;()\r\n]/

/**
 * Splits a command into every segment the given shell could run on its own.
 * Returns undefined when the quoting cannot be decided with certainty.
 */
function splitForShell(command: string, shell: ShellDialect): string[] | undefined {
	if (shell.unsupported.test(command)) return undefined

	const segments: string[] = []
	let current = ""
	let closers = ""

	for (let i = 0; i < command.length; i++) {
		const char = command[i]!
		const inSingleQuotes = closers !== "" && closers === shell.singleQuotes

		if (closers !== "" && (char === "\n" || char === "\r")) return undefined
		if (inSingleQuotes && char === "\\" && command[i + 1] === "'") return undefined

		if (char === shell.escape && !inSingleQuotes && (closers === "" || shell.escapesInDoubleQuotes)) {
			current += char + (command[i + 1] ?? "")
			i++
		} else if (closers !== "") {
			current += char
			if (closers.includes(char)) closers = ""
		} else if (shell.singleQuotes.includes(char)) {
			current += char
			closers = shell.singleQuotes
		} else if (shell.doubleQuotes.includes(char)) {
			current += char
			closers = shell.doubleQuotes
		} else if (
			SEPARATOR.test(char) &&
			!(char === "&" && /^&\d/.test(command.slice(i, i + 2)) && current.endsWith(">"))
		) {
			segments.push(current)
			current = ""
		} else {
			current += char
		}
	}

	return [...segments, current].map((segment) => segment.trim()).filter(Boolean)
}

/**
 * Splits a command the way each shell that may receive it would. On Windows the
 * command can reach cmd.exe, PowerShell or Git Bash, so all three are returned.
 * An undefined entry means that shell's reading is uncertain.
 */
export function getShellReadings(command: string, platform: NodeJS.Platform): Array<string[] | undefined> {
	if (!SEPARATOR.test(command) && !command.includes("`")) return [[command.trim()]]
	const shells = platform === "win32" ? [POSIX, CMD, POWERSHELL] : [POSIX]
	return shells.map((shell) => splitForShell(command, shell))
}
