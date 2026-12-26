import * as vscode from "vscode"
import { maskCangjieSource } from "../tree-sitter/cangjieSourceScanner"
import type { CangjieSymbolIndex, SymbolEntry } from "./CangjieSymbolIndex"
import { type CangjieDefKind } from "../../services/tree-sitter/cangjieParser"
import { logger } from "../../shared/logger"
import { arePathsEqual } from "../../utils/path"

const CALLABLE_KINDS: Set<CangjieDefKind> = new Set(["func", "main", "init", "macro", "operator"])
const CALL_RE = /\b([A-Za-z_]\w*)\s*(?:<[\w\s,.<>?]*>\s*)?\(/g

function symbolToItem(sym: SymbolEntry): vscode.CallHierarchyItem {
	return {
		kind: sym.kind === "init" ? vscode.SymbolKind.Constructor : vscode.SymbolKind.Function,
		name: sym.name,
		detail: sym.signature ?? sym.kind,
		uri: vscode.Uri.file(sym.filePath),
		range: new vscode.Range(sym.startLine, 0, sym.endLine + 1, 0),
		selectionRange: new vscode.Range(sym.startLine, 0, sym.startLine, sym.signature?.length ?? 0),
	}
}

/** Text-based call hierarchy: calls are matched by name, as the symbol index has no type information. */
export class CangjieCallHierarchyProvider implements vscode.CallHierarchyProvider {
	constructor(private readonly index: CangjieSymbolIndex) {}

	// eslint-disable-next-line @typescript-eslint/require-await
	async prepareCallHierarchy(
		document: vscode.TextDocument,
		position: vscode.Position,
		_token: vscode.CancellationToken,
	): Promise<vscode.CallHierarchyItem[]> {
		const wordRange = document.getWordRangeAtPosition(position)
		const named = wordRange ? this.findCallables(document.getText(wordRange), document.uri) : []
		const declared = named.filter(
			(def) => def.startLine === position.line && arePathsEqual(def.filePath, document.uri.fsPath),
		)
		if (named.length > 0) return (declared.length > 0 ? declared : named).map(symbolToItem)

		const enclosing = this.findEnclosingCallable(document.uri.fsPath, position.line)
		return enclosing ? [symbolToItem(enclosing)] : []
	}

	// eslint-disable-next-line @typescript-eslint/require-await
	async provideCallHierarchyIncomingCalls(
		item: vscode.CallHierarchyItem,
		_token: vscode.CancellationToken,
	): Promise<vscode.CallHierarchyIncomingCall[]> {
		const declarations = new Set(
			this.findCallables(item.name, item.uri).map((def) => `${def.filePath}:${def.startLine}`),
		)
		const byCaller = new Map<SymbolEntry, vscode.Range[]>()
		for (const ref of this.index.findReferences(item.name, item.uri)) {
			// Only the first one in its line is the declaration; a short recursive function follows with calls.
			if (declarations.delete(`${ref.filePath}:${ref.line}`)) continue
			const caller = this.findEnclosingCallable(ref.filePath, ref.line)
			if (!caller) continue
			const range = new vscode.Range(ref.line, ref.column, ref.line, ref.column + item.name.length)
			byCaller.set(caller, [...(byCaller.get(caller) ?? []), range])
		}
		return [...byCaller].map(([caller, fromRanges]) => ({ from: symbolToItem(caller), fromRanges }))
	}

	async provideCallHierarchyOutgoingCalls(
		item: vscode.CallHierarchyItem,
		token: vscode.CancellationToken,
	): Promise<vscode.CallHierarchyOutgoingCall[]> {
		if (token.isCancellationRequested) return []

		let document: vscode.TextDocument
		try {
			document = await vscode.workspace.openTextDocument(item.uri)
		} catch (error) {
			logger.debug("CangjieCallHierarchyProvider", `Cannot open ${item.uri.fsPath}`, error)
			return []
		}

		const rangesByName = new Map<string, vscode.Range[]>()
		const endLine = Math.min(item.range.end.line, document.lineCount)
		const lines = maskCangjieSource(document.getText()).split("\n")
		const startLine = item.range.start.line
		let isDeclarationSeen = false
		for (let line = startLine; line < endLine; line++) {
			// A nested function has calls of its own
			if ((this.findEnclosingCallable(item.uri.fsPath, line)?.startLine ?? startLine) !== startLine) continue
			for (const match of (lines[line] ?? "").matchAll(CALL_RE)) {
				const name = match[1]!
				if (line === startLine && name === item.name && !isDeclarationSeen) {
					isDeclarationSeen = true
					continue
				}
				const range = new vscode.Range(line, match.index, line, match.index + name.length)
				rangesByName.set(name, [...(rangesByName.get(name) ?? []), range])
			}
		}
		return [...rangesByName].flatMap(([name, fromRanges]) =>
			this.findCallables(name, item.uri).map((def) => ({ to: symbolToItem(def), fromRanges })),
		)
	}

	private findCallables(name: string, scope: vscode.Uri): SymbolEntry[] {
		return this.index.findDefinitions(name, scope).filter((def) => CALLABLE_KINDS.has(def.kind))
	}

	/** The innermost callable, skipping local variables that also span the line. */
	private findEnclosingCallable(filePath: string, line: number): SymbolEntry | undefined {
		return this.index
			.getSymbolsByFile(filePath)
			.filter((sym) => CALLABLE_KINDS.has(sym.kind) && sym.startLine <= line && line <= sym.endLine)
			.reduce<SymbolEntry | undefined>(
				(best, sym) => (!best || sym.startLine >= best.startLine ? sym : best),
				undefined,
			)
	}
}
