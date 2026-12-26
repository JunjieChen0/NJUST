import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("vscode", () => ({
	SymbolKind: { Constructor: 9, Function: 12, Interface: 11, Enum: 10, Class: 4 },
	Uri: { file: (p: string) => ({ fsPath: p }) },
	Range: class {
		start: { line: number; character: number }
		end: { line: number; character: number }
		constructor(startLine: number, startCharacter: number, endLine: number, endCharacter: number) {
			this.start = { line: startLine, character: startCharacter }
			this.end = { line: endLine, character: endCharacter }
		}
	},
	workspace: { openTextDocument: vi.fn((uri: { fsPath: string }) => Promise.resolve(documentFor(uri.fsPath))) },
}))

import { CangjieCallHierarchyProvider } from "../CangjieCallHierarchyProvider"
import type { CangjieSymbolIndex, SymbolEntry } from "../CangjieSymbolIndex"
import { computeCangjieSignature, parseCangjieDefinitions } from "../../tree-sitter/cangjieParser"
import { asMock } from "../../../__tests__/helpers/asMock"

const FILES: Record<string, string[]> = {
	"/ws/a.cj": [
		"package demo",
		"func helper(): Int64 {",
		"    return 1",
		"}",
		"func first(): Int64 {",
		"    let x = helper()",
		"    return x + helper()",
		"}",
		"func second(): Int64 {",
		"    return helper() + first() // second()",
		"}",
	],
	"/ws/d.cj": ["class A {", "    init() {}", "}", "class B {", "    init() {}", "}"],
	"/ws/b.cj": ["package demo", "main(): Int64 {", "    return second()", "}"],
	"/ws/c.cj": [
		"package other",
		"func outer(): Int64 {",
		"    func inner(): Int64 {",
		"        return leaf()",
		"    }",
		"    return leaf()",
		"}",
		"func leaf(): Int64 { 1 }",
		"func fact(n: Int64): Int64 { if (n <= 1) { 1 } else { n * fact(n - 1) } }",
	],
}

function documentFor(filePath: string) {
	const lines = FILES[filePath]!
	return {
		uri: { fsPath: filePath },
		lineCount: lines.length,
		lineAt: (line: number) => ({ text: lines[line] }),
		getWordRangeAtPosition: ({ line, character }: { line: number; character: number }) => {
			const match = [...lines[line]!.matchAll(/\w+/g)].find(
				(word) => word.index <= character && character <= word.index + word[0].length,
			)
			return match && { word: match[0] }
		},
		getText: (range?: { word: string }) => range?.word ?? lines.join("\n"),
	} as any
}

/** The symbol index's queries, answered from the real parser. */
function createIndex() {
	const symbols: SymbolEntry[] = Object.entries(FILES).flatMap(([filePath, lines]) =>
		parseCangjieDefinitions(lines.join("\n")).map((def) => ({
			name: def.name,
			kind: def.kind,
			filePath,
			startLine: def.startLine,
			endLine: def.endLine,
			signature: computeCangjieSignature(lines, def),
		})),
	)
	return asMock<CangjieSymbolIndex>({
		getAllSymbols: () => symbols,
		getSymbolsByFile: (filePath: string) => symbols.filter((sym) => sym.filePath === filePath),
		findDefinitions: (name: string) => symbols.filter((sym) => sym.name === name),
		findEnclosingSymbol: (filePath: string, line: number) =>
			symbols.filter((sym) => sym.filePath === filePath && sym.startLine <= line && line <= sym.endLine).at(-1) ??
			null,
		findReferences: (name: string) =>
			Object.entries(FILES).flatMap(([filePath, lines]) =>
				lines.flatMap((text, line) =>
					[...text.matchAll(new RegExp(`\\b${name}\\b`, "g"))].map((match) => ({
						filePath,
						line,
						column: match.index,
					})),
				),
			),
	})
}

describe("CangjieCallHierarchyProvider", () => {
	const token = { isCancellationRequested: false } as any
	let provider: CangjieCallHierarchyProvider

	beforeEach(() => {
		provider = new CangjieCallHierarchyProvider(createIndex())
	})

	const prepare = async (filePath: string, line: number, character: number) =>
		await provider.prepareCallHierarchy(documentFor(filePath), { line, character } as any, token)

	it("starts from the called function under the cursor, in whichever file declares it", async () => {
		const [item, ...rest] = await prepare("/ws/b.cj", 2, 13)
		expect(rest).toEqual([])
		expect([item!.name, item!.uri.fsPath, item!.range.start.line]).toEqual(["second", "/ws/a.cj", 8])
	})

	it("starts from the declaration under the cursor, not from others with its name", async () => {
		const items = await prepare("/ws/d.cj", 4, 6)
		expect(items.map((item) => item.range.start.line)).toEqual([4])
	})

	it("falls back to the enclosing function, not a local variable", async () => {
		const [item] = await prepare("/ws/a.cj", 5, 8)
		expect(item!.name).toBe("first")
	})

	it("returns nothing outside a function", async () => {
		expect(await prepare("/ws/a.cj", 0, 0)).toEqual([])
	})

	it("groups incoming calls by calling function and leaves out the declaration", async () => {
		const [helper] = await prepare("/ws/a.cj", 1, 6)
		const calls = await provider.provideCallHierarchyIncomingCalls(helper!, token)
		expect(calls.map((call) => [call.from.name, call.fromRanges.map((range) => range.start.line)])).toEqual([
			["first", [5, 6]],
			["second", [9]],
		])
	})

	it("lists only calls made inside the function, with their columns and targets", async () => {
		const [second] = await prepare("/ws/b.cj", 2, 13)
		const calls = await provider.provideCallHierarchyOutgoingCalls(second!, token)
		expect(
			calls.map((call) => [call.to.name, call.to.range.start.line, call.fromRanges[0]!.start.character]),
		).toEqual([
			["helper", 1, 11],
			["first", 4, 22],
		])
	})

	it("leaves the declaration and the calls of a nested function to that function", async () => {
		const [outer] = await prepare("/ws/c.cj", 1, 6)
		const calls = await provider.provideCallHierarchyOutgoingCalls(outer!, token)
		expect(calls.map((call) => [call.to.name, call.fromRanges.map(({ start }) => start.line)])).toEqual([
			["leaf", [5]],
		])
	})

	it("finds the recursive call of a function that fits in one line", async () => {
		const [fact] = await prepare("/ws/c.cj", 8, 6)
		const outgoing = await provider.provideCallHierarchyOutgoingCalls(fact!, token)
		expect(outgoing.map((call) => [call.to.name, call.fromRanges[0]!.start.character])).toEqual([["fact", 58]])
		const incoming = await provider.provideCallHierarchyIncomingCalls(fact!, token)
		expect(incoming.map((call) => [call.from.name, call.fromRanges[0]!.start.character])).toEqual([["fact", 58]])
	})
})
