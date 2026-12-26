import * as vscode from "vscode"
import type { CangjieSymbolIndex, SymbolEntry } from "./CangjieSymbolIndex"

const TYPE_KINDS = new Set(["class", "struct", "interface", "enum", "extend", "type_alias"])

/** Remove `<...>` type arguments, which can contain `->`, but keep the `<:` that starts the list of supertypes. */
function withoutTypeArguments(text: string): string {
	let depth = 0
	let result = ""
	for (let i = 0; i < text.length; i++) {
		if (text[i] === "<" && text[i + 1] !== ":") depth++
		else if (text[i] === ">" && text[i - 1] !== "-" && depth > 0) depth--
		else if (depth === 0) result += text[i]
	}
	return result
}

/** Simple names after `<:` in a declaration header such as `class A<T> <: B & c.D<T> where T <: E`. */
function supertypeNames(signature: string): string[] {
	const [header = ""] = withoutTypeArguments(signature).split(/\bwhere\b/)
	const list = header.match(/<:\s*(.*?)(?:\{|$)/s)?.[1] ?? ""
	return list
		.split("&")
		.map((name) => name.trim().split(".").pop()!)
		.filter((name) => /^\w+$/.test(name))
}

export class CangjieTypeHierarchyProvider implements vscode.TypeHierarchyProvider {
	constructor(private readonly index: CangjieSymbolIndex) {}

	// eslint-disable-next-line @typescript-eslint/require-await
	async prepareTypeHierarchy(
		document: vscode.TextDocument,
		position: vscode.Position,
		_token: vscode.CancellationToken,
	): Promise<vscode.TypeHierarchyItem[]> {
		const wordRange = document.getWordRangeAtPosition(position)
		const named = wordRange ? this.findTypes(document.getText(wordRange), document.uri) : []
		if (named.length > 0) return named.map((sym) => this.symbolToItem(sym))

		const sym = this.index.findEnclosingSymbol(document.uri.fsPath, position.line)
		return sym && TYPE_KINDS.has(sym.kind) ? [this.symbolToItem(sym)] : []
	}

	// eslint-disable-next-line @typescript-eslint/require-await
	async provideTypeHierarchySupertypes(
		item: vscode.TypeHierarchyItem,
		_token: vscode.CancellationToken,
	): Promise<vscode.TypeHierarchyItem[]> {
		const declarations = this.index
			.getSymbolsByFile(item.uri.fsPath)
			.filter(
				(sym) => TYPE_KINDS.has(sym.kind) && sym.name === item.name && sym.startLine === item.range.start.line,
			)
		const names = new Set(declarations.flatMap((sym) => supertypeNames(sym.signature)))
		return [...names].flatMap((name) => this.findTypes(name, item.uri)).map((sym) => this.symbolToItem(sym))
	}

	// eslint-disable-next-line @typescript-eslint/require-await
	async provideTypeHierarchySubtypes(
		item: vscode.TypeHierarchyItem,
		_token: vscode.CancellationToken,
	): Promise<vscode.TypeHierarchyItem[]> {
		return this.index
			.getAllSymbols(item.uri)
			.filter((sym) => TYPE_KINDS.has(sym.kind) && supertypeNames(sym.signature).includes(item.name))
			.map((sym) => this.symbolToItem(sym))
	}

	/** An `extend` adds to a type declared elsewhere, so it does not define the name. */
	private findTypes(name: string, scope: vscode.Uri): SymbolEntry[] {
		return this.index
			.findDefinitions(name, scope)
			.filter((sym) => TYPE_KINDS.has(sym.kind) && sym.kind !== "extend")
	}

	private symbolToItem(sym: SymbolEntry): vscode.TypeHierarchyItem {
		return {
			kind:
				sym.kind === "interface"
					? vscode.SymbolKind.Interface
					: sym.kind === "enum"
						? vscode.SymbolKind.Enum
						: vscode.SymbolKind.Class,
			name: sym.name,
			detail: sym.signature ?? sym.kind,
			uri: vscode.Uri.file(sym.filePath),
			range: new vscode.Range(sym.startLine, 0, sym.endLine + 1, 0),
			selectionRange: new vscode.Range(sym.startLine, 0, sym.startLine, sym.name.length),
		}
	}
}
