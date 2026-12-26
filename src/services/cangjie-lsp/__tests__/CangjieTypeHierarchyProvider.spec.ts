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
}))

import { CangjieTypeHierarchyProvider } from "../CangjieTypeHierarchyProvider"
import type { CangjieSymbolIndex, SymbolEntry } from "../CangjieSymbolIndex"
import { computeCangjieSignature, parseCangjieDefinitions } from "../../tree-sitter/cangjieParser"
import { asMock } from "../../../__tests__/helpers/asMock"

const FILES: Record<string, string[]> = {
	"/ws/a.cj": [
		"package demo",
		"public interface Named {}",
		"public interface Sized<T> {}",
		"public open class Base {}",
		"class Item<T> <: Base & Sized<Array<T>> & Named where T <: Other {}",
		"class Unrelated<T> where T <: Named & Base {}",
	],
	"/ws/b.cj": [
		"package demo",
		"interface Other {}",
		"struct Point <: Sized<(Int64) -> Bool> & // size {",
		"    Named { // name",
		"    let x = 1",
		"}",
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
		getText: (range: { word: string }) => range.word,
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

describe("CangjieTypeHierarchyProvider", () => {
	const token = {} as any
	let provider: CangjieTypeHierarchyProvider

	beforeEach(() => {
		provider = new CangjieTypeHierarchyProvider(createIndex())
	})

	const prepare = async (filePath: string, line: number, character: number) =>
		await provider.prepareTypeHierarchy(documentFor(filePath), { line, character } as any, token)

	it("starts from the type under the cursor", async () => {
		expect((await prepare("/ws/b.cj", 3, 6)).map((item) => item.name)).toEqual(["Named"])
	})

	it("returns nothing when the cursor is not in a type", async () => {
		expect(await prepare("/ws/a.cj", 0, 0)).toEqual([])
	})

	it("reads every supertype, but not generic constraints or type arguments", async () => {
		const [item] = await prepare("/ws/a.cj", 4, 7)
		const supertypes = await provider.provideTypeHierarchySupertypes(item!, token)
		expect(supertypes.map((type) => type.name)).toEqual(["Base", "Sized", "Named"])
	})

	it("finds subtypes in any file and leaves out other types there", async () => {
		const [item] = await prepare("/ws/a.cj", 1, 20)
		const subtypes = await provider.provideTypeHierarchySubtypes(item!, token)
		expect(subtypes.map((type) => type.name)).toEqual(["Item", "Point"])
	})
})
