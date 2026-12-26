/**
 * Blank out everything in Cangjie source that is not code, so line-based patterns, brace matching and
 * identifier searches cannot be misled. Every character keeps its line and column.
 *
 * Covers line comments, nested block comments, `"…"`, `'…'`, multi-line `"""…"""` and raw `#"…"#`
 * literals. The expression in a `${…}` interpolation is code and stays visible.
 * With `keepLiterals`, only the comments are blanked out.
 */
export function maskCangjieSource(content: string, { keepLiterals = false } = {}): string {
	const out = content.split("")

	const blank = (from: number, to: number): number => {
		const end = Math.min(to, content.length)
		for (let i = from; i < end; i++) {
			if (out[i] !== "\n" && out[i] !== "\r") out[i] = " "
		}
		return end
	}

	const blankLiteral = (from: number, to: number): number =>
		keepLiterals ? Math.min(to, content.length) : blank(from, to)

	const maskBlockComment = (start: number): number => {
		let depth = 0
		let i = start
		do {
			if (content.startsWith("/*", i)) {
				depth++
				i += 2
			} else if (content.startsWith("*/", i)) {
				depth--
				i += 2
			} else {
				i++
			}
		} while (depth > 0 && i < content.length)
		return blank(start, i)
	}

	const maskRawString = (start: number, quoteIndex: number): number => {
		const close = content.indexOf(content[quoteIndex]! + "#".repeat(quoteIndex - start), quoteIndex + 1)
		return blankLiteral(start, close === -1 ? content.length : close + 1 + quoteIndex - start)
	}

	const maskString = (start: number): number => {
		const quote = content[start]!
		const isMultiline = content.startsWith(quote.repeat(3), start)
		const close = isMultiline ? quote.repeat(3) : quote
		let i = blankLiteral(start, start + close.length)
		while (i < content.length) {
			if (content.startsWith(close, i)) return blankLiteral(i, i + close.length)
			// An unterminated literal ends with its line.
			if (!isMultiline && content[i] === "\n") return i
			if (content[i] === "\\") i = blankLiteral(i, content[i + 1] === "\n" ? i + 1 : i + 2)
			else if (content.startsWith("${", i)) {
				const end = maskCode(blankLiteral(i, i + 2), true)
				i = blankLiteral(end, end + 1)
			} else i = blankLiteral(i, i + 1)
		}
		return i
	}

	/** Returns the index of the `}` that ends an interpolation, or the end of the source. */
	const maskCode = (start: number, isInterpolation: boolean): number => {
		let depth = 0
		let i = start
		while (i < content.length) {
			const ch = content[i]
			if (ch === "/" && content[i + 1] === "/") {
				const lineEnd = content.indexOf("\n", i)
				i = blank(i, lineEnd === -1 ? content.length : lineEnd)
			} else if (ch === "/" && content[i + 1] === "*") {
				i = maskBlockComment(i)
			} else if (ch === '"' || ch === "'") {
				i = maskString(i)
			} else if (ch === "#") {
				let quoteIndex = i
				while (content[quoteIndex] === "#") quoteIndex++
				const isRaw = content[quoteIndex] === '"' || content[quoteIndex] === "'"
				i = isRaw ? maskRawString(i, quoteIndex) : quoteIndex
			} else {
				if (isInterpolation && ch === "}" && depth === 0) return i
				if (ch === "{") depth++
				else if (ch === "}") depth--
				i++
			}
		}
		return i
	}

	maskCode(0, false)
	return out.join("")
}
