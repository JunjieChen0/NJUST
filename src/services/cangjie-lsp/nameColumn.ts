import { maskCangjieSource } from "../tree-sitter/cangjieSourceScanner"

const DECLARATION_KEYWORDS = "let|var|const|func|prop|class|struct|interface|enum|type|macro|package"

/**
 * Column of the declared `name`, or -1 when absent. The name can also appear earlier in the line, as in
 * `@Test func Test()`, ``let `let` = 1`` or a comment, so the place after the keyword goes first.
 */
export function findNameColumn(lineText: string, name: string): number {
	if (!name) return -1
	const code = maskCangjieSource(lineText)
	const declaration = new RegExp(
		`(?<!\\w)(?:${DECLARATION_KEYWORDS})\\s+\`?(?=${name.replace(/\W/g, "\\$&")}(?!\\w))`,
	)
	const match = declaration.exec(code)
	if (match) return match.index + match[0].length

	for (let from = code.indexOf(name); from !== -1; from = code.indexOf(name, from + 1)) {
		const before = code[from - 1]
		const after = code[from + name.length]
		if (!(before && /\w/.test(before)) && !(after && /\w/.test(after))) return from
	}
	return -1
}
