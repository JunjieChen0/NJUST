export type CjcSeverity = "error" | "warning"

/** One part of the compiler output: a diagnostic with its location, or text without a location. */
export interface CjcOutputBlock {
	/** Undefined when the block has no `error:` / `warning:` header. */
	severity?: CjcSeverity
	location?: { file: string; line: number; col: number }
	/** Everything printed for this diagnostic, including its source excerpt and notes. */
	text: string
	/** The header message, plus the explanation printed next to the `^^^` marker. */
	message: string
}

export interface CjcErrorBlock extends CjcOutputBlock {
	location: NonNullable<CjcOutputBlock["location"]>
}

const HEADER_RE = /^\s*(error|warning|note)(?:\[[^\]]*\])?\s*:\s*(.*)$/
const LOCATION_RE = /^\s*==>\s+(.+?):(\d+):(\d+):?\s*(.*)$/
const MARKER_RE = /^\s*\|\s*\^+\s+([^\s^].*)$/
const SUMMARY_RE = /^\s*(?:\d+ (?:errors?|warnings?) generated|Error: )/

/** Strip colors and normalize line ends; cjpm on Windows prints `\r\r\n`. */
export function normalizeCjcOutput(output: string): string {
	return (
		output
			// eslint-disable-next-line no-control-regex
			.replace(/\x1b\[[0-9;]*m/g, "")
			.replace(/\r+\n/g, "\n")
	)
}

/**
 * Split cjc / cjpm output into diagnostics. The compiler prints the message first and the
 * `==> file:line:col:` line after it, and a note repeats both for the diagnostic it belongs to.
 */
export function splitCjcOutput(output: string): CjcOutputBlock[] {
	const blocks: Array<{
		severity?: CjcSeverity
		location?: CjcOutputBlock["location"]
		lines: string[]
		messages: string[]
	}> = []
	let current: (typeof blocks)[number] | undefined
	let inNote = false
	const open = (severity?: CjcSeverity) => {
		current = { severity, lines: [], messages: [] }
		blocks.push(current)
		inNote = false
		return current
	}

	for (const line of normalizeCjcOutput(output).split("\n")) {
		const header = line.match(HEADER_RE)
		const location = line.match(LOCATION_RE)
		let block = current
		if (header && (header[1] === "error" || header[1] === "warning")) {
			block = open(header[1])
			block.messages.push(header[2]!.trim())
		} else if (header) {
			inNote = true
		} else if (location && !inNote) {
			if (!block || block.location || (!block.severity && block.lines.some((l) => l.trim()))) block = open()
			block.location = { file: location[1]!, line: Number(location[2]), col: Number(location[3]) }
			if (location[4]) block.messages.push(location[4].trim())
		} else if (SUMMARY_RE.test(line) && (block?.location || block?.severity)) {
			block = open()
		}
		block ??= open()
		const marker = inNote ? null : line.match(MARKER_RE)
		if (marker) block.messages.push(marker[1]!.trim())
		block.lines.push(line)
	}

	return blocks
		.map(({ severity, location, lines, messages }) => {
			const text = lines.join("\n").trim()
			const message = messages.filter(Boolean).join(": ")
			return { severity, location, text, message: message || text.replace(/^==>[^\n]*\n?/, "").trim() }
		})
		.filter((block) => block.text)
}

/** Located errors only; warnings and notes are left out. */
export function parseCjcErrors(output: string): CjcErrorBlock[] {
	return splitCjcOutput(output).filter(
		(block): block is CjcErrorBlock => block.severity !== "warning" && block.location !== undefined,
	)
}

export function countCompilerErrors(output: string): number {
	const located = parseCjcErrors(output).length
	if (located > 0) return located
	const errorLines = getErrorLines(output).filter(
		(line) => /\berror\b|错误|鍑洪敊/i.test(line) && !/warning|note:|^\s*\d+ errors? generated/i.test(line),
	)
	return errorLines.length > 0 ? errorLines.length : output.trim() ? 1 : 0
}

function normalizeDiagnosticLine(line: string): string {
	return line.replace(/\s+/g, " ").trim().slice(0, 220)
}

/** The lines that do not belong to a warning, or all lines when there is nothing else. */
function getErrorLines(output: string): string[] {
	const blocks = splitCjcOutput(output)
	const relevant = blocks.filter(({ severity }) => severity !== "warning")
	return (relevant.length > 0 ? relevant : blocks)
		.flatMap(({ text }) => text.split("\n"))
		.map(normalizeDiagnosticLine)
		.filter(Boolean)
}

export function extractFirstCompilerError(output: string): string | undefined {
	const lines = getErrorLines(output)
	const important = lines.find(
		(line) =>
			!/^warning\b|^# note\b|^note:/i.test(line) &&
			/(?:\berror\b|cannot|failed|invalid|mismatch|undeclared|not found|expected|parse)/i.test(line),
	)
	return important ?? lines[0]
}

export function extractFirstCompilerErrorLocation(output: string): string | undefined {
	const located = parseCjcErrors(output)[0]?.location
	if (located) return `${located.file}:${located.line}:${located.col}`
	for (const line of getErrorLines(output)) {
		const plainMatch = line.match(/((?:[a-z]:)?[^:\s]+\.cj):(\d+):(\d+)/i)
		if (plainMatch) {
			return `${plainMatch[1]}:${plainMatch[2]}:${plainMatch[3]}`
		}
	}
	return undefined
}
