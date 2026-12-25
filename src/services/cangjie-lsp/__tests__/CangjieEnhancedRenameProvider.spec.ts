import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("vscode", () => ({
	Range: class {
		public args: unknown[]
		constructor(...args: unknown[]) {
			this.args = args
		}
	},
	Position: class {
		constructor(
			public line: number,
			public character: number,
		) {}
	},
	Uri: { file: (p: string) => ({ fsPath: p }) },
	WorkspaceEdit: class {
		replace = vi.fn()
		insert() {}
		delete() {}
	},
	window: {
		showInformationMessage: vi.fn(),
		showWarningMessage: vi.fn(),
	},
	commands: {
		executeCommand: vi.fn(),
	},
	workspace: { textDocuments: [] },
}))

vi.mock("fs", async () => {
	const actual = await vi.importActual<typeof import("fs")>("fs")
	return {
		...actual,
		default: { ...actual, promises: { ...actual.promises, readdir: vi.fn().mockResolvedValue([]) } },
	}
})

vi.mock("../../../i18n", () => ({
	t: (key: string) => key,
}))

import * as vscode from "vscode"
import { CangjieEnhancedRenameProvider } from "../CangjieEnhancedRenameProvider"

describe("CangjieEnhancedRenameProvider", () => {
	let provider: CangjieEnhancedRenameProvider
	let mockIndex: any

	beforeEach(() => {
		vi.clearAllMocks()
		mockIndex = {
			findDefinitions: vi.fn().mockReturnValue([]),
			findReferences: vi.fn().mockReturnValue([]),
		}
		provider = new CangjieEnhancedRenameProvider(mockIndex)
	})

	describe("prepareRename", () => {
		it("returns undefined when no word at position", () => {
			const doc = { getWordRangeAtPosition: () => undefined, getText: () => "" } as any
			const result = provider.prepareRename(doc, { line: 0, character: 0 } as any, {} as any)
			expect(result).toBeUndefined()
		})

		it("returns undefined for single char word", () => {
			const doc = {
				getWordRangeAtPosition: () => ({ start: { character: 0 }, end: { character: 1 } }),
				getText: () => "x",
			} as any
			const result = provider.prepareRename(doc, { line: 0, character: 0 } as any, {} as any)
			expect(result).toBeUndefined()
		})

		it("returns undefined when no definitions found", () => {
			mockIndex.findDefinitions.mockReturnValue([])
			const doc = {
				getWordRangeAtPosition: () => ({ start: { character: 0 }, end: { character: 5 } }),
				getText: () => "myVar",
			} as any
			const result = provider.prepareRename(doc, { line: 0, character: 2 } as any, {} as any)
			expect(result).toBeUndefined()
		})

		it("returns word range when definitions found", () => {
			mockIndex.findDefinitions.mockReturnValue([
				{ filePath: "/ws/test.cj", startLine: 0, signature: "func foo" },
			])
			const wordRange = { start: { character: 0 }, end: { character: 3 } }
			const doc = { getWordRangeAtPosition: () => wordRange, getText: () => "foo" } as any
			const result = provider.prepareRename(doc, { line: 0, character: 1 } as any, {} as any)
			expect(result).toBe(wordRange)
		})
	})

	it("renames uses in string interpolations, but not in text or comments", async () => {
		const lines = ['println("name is ${name}") // name', "let other = name", "let names = 1"]
		const doc = {
			fileName: "/ws/test.cj",
			uri: { fsPath: "/ws/test.cj" },
			getWordRangeAtPosition: () => ({}),
			getText: (range?: unknown) => (range ? "name" : lines.join("\n")),
		} as any
		;(vscode.workspace as any).textDocuments = [doc]
		mockIndex.findReferences.mockReturnValue(
			lines.flatMap((text, line) =>
				[...text.matchAll(/name/g)].map(({ index }) => ({ filePath: "/ws/test.cj", line, column: index })),
			),
		)
		const edit: any = await provider.provideRenameEdits(doc, {} as any, "title", {} as any)
		expect(edit.replace.mock.calls.map(([, range]: any[]) => range.args)).toEqual([
			[0, 19, 0, 23],
			[1, 12, 1, 16],
		])
	})
})
