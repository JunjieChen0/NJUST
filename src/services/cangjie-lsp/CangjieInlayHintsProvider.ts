import * as vscode from "vscode"
import { parseCangjieDefinitions } from "../../services/tree-sitter/cangjieParser"
import { maskCangjieSource } from "../tree-sitter/cangjieSourceScanner"
import { findNameColumn } from "./nameColumn"

/** Types the compiler gives a declaration whose whole initializer is one literal. */
const LITERAL_TYPES: ReadonlyArray<[RegExp, string]> = [
	[/^-?\d[\d_]*/, "Int64"],
	[/^-?\d[\d_]*\.\d[\d_]*/, "Float64"],
	[/^"[^"\\]*"/, "String"],
	[/^(?:true|false)/, "Bool"],
]

function inferLiteralType(afterName: string): string | undefined {
	const initializer = afterName.match(/^\s*=\s*(.+)$/)?.[1]
	return LITERAL_TYPES.find(([literal]) => {
		const value = initializer?.match(literal)?.[0]
		// Only a comment may follow
		return value && /^\s*(?:\/\/.*)?$/.test(initializer!.slice(value.length))
	})?.[1]
}

/** Shows the type of `let`/`var` declarations that leave it out, when a literal makes it certain. */
export class CangjieInlayHintsProvider implements vscode.InlayHintsProvider {
	// eslint-disable-next-line @typescript-eslint/require-await
	async provideInlayHints(
		document: vscode.TextDocument,
		_range: vscode.Range,
		token: vscode.CancellationToken,
	): Promise<vscode.InlayHint[]> {
		if (token.isCancellationRequested) return []

		const hints: vscode.InlayHint[] = []
		const content = document.getText()
		const codeLines = maskCangjieSource(content).split("\n")
		for (const def of parseCangjieDefinitions(content)) {
			if (def.kind !== "var" && def.kind !== "let") continue
			const lineText = document.lineAt(def.startLine).text
			const column = findNameColumn(codeLines[def.startLine] ?? "", def.name)
			if (column === -1) continue
			const isQuoted = lineText[column - 1] === "`"
			const nameEnd = column + def.name.length + (isQuoted ? 1 : 0)
			const type = inferLiteralType(lineText.slice(nameEnd))
			if (!type) continue
			hints.push({
				position: new vscode.Position(def.startLine, nameEnd),
				label: `: ${type}`,
				kind: vscode.InlayHintKind.Type,
			})
		}
		return hints
	}
}
