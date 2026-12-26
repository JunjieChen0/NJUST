import { describe, it, expect, vi, beforeEach } from "vitest"

const { mockParseCangjieDefinitions } = vi.hoisted(() => ({
	mockParseCangjieDefinitions: vi.fn(),
}))

vi.mock("../../tree-sitter/cangjieParser", () => ({
	parseCangjieDefinitions: mockParseCangjieDefinitions,
}))

vi.mock("vscode", () => ({
	InlayHintKind: { Type: 1, Parameter: 2 },
	Position: class {
		constructor(
			public line: number,
			public character: number,
		) {}
	},
	Range: class {
		constructor(
			public start: unknown,
			public end: unknown,
		) {}
	},
}))

import { CangjieInlayHintsProvider } from "../CangjieInlayHintsProvider"

function createMockDocument(lines: string[]) {
	return {
		getText: () => lines.join("\n"),
		lineCount: lines.length,
		lineAt: (i: number) => ({ text: lines[i] ?? "" }),
	} as any
}

describe("CangjieInlayHintsProvider", () => {
	let provider: CangjieInlayHintsProvider

	beforeEach(() => {
		vi.clearAllMocks()
		provider = new CangjieInlayHintsProvider()
		mockParseCangjieDefinitions.mockReturnValue([])
	})

	it("returns empty hints for empty document", async () => {
		const doc = createMockDocument([])
		const result = await provider.provideInlayHints(doc, {} as any, { isCancellationRequested: false } as any)
		expect(result).toEqual([])
	})

	it("returns empty hints on cancellation", async () => {
		const doc = createMockDocument(["let x: Int = 1"])
		const result = await provider.provideInlayHints(doc, {} as any, { isCancellationRequested: true } as any)
		expect(result).toEqual([])
	})

	it("returns empty hints for document without var/let definitions", async () => {
		mockParseCangjieDefinitions.mockReturnValue([
			{ kind: "func", name: "main", startLine: 0, endLine: 2, signature: "func main() {}" },
		])
		const doc = createMockDocument(["func main() {}"])
		const result = await provider.provideInlayHints(doc, {} as any, { isCancellationRequested: false } as any)
		expect(result).toEqual([])
	})

	async function hintsFor(lines: string[]) {
		mockParseCangjieDefinitions.mockReturnValue(
			lines.map((line, i) => {
				const [, kind, name] = line.match(/(let|var) `?(\w+)/)!
				return { kind, name, startLine: i, endLine: i }
			}),
		)
		const hints = await provider.provideInlayHints(
			createMockDocument(lines),
			{} as any,
			{ isCancellationRequested: false } as any,
		)
		return hints.map((hint) => `${hint.position.line}:${hint.position.character}${String(hint.label)}`)
	}

	it("shows the type a literal gives to a declaration without one", async () => {
		expect(
			await hintsFor([
				"var count = 42",
				'let t = "hi"',
				"let ratio = 1.5 // note",
				"private var on = true",
				'let url = "https://a.b"',
				"let `type` = 1",
			]),
		).toEqual(["0:9: Int64", "1:5: String", "2:9: Float64", "3:14: Bool", "4:7: String", "5:10: Int64"])
	})

	it("does not repeat a written type or guess that of an expression", async () => {
		expect(
			await hintsFor([
				"let x: Int64 = 42",
				"let y = make(a: 1)",
				"let z = 1 + 2",
				'let s = "a" + b("c")',
				"var w: Bool",
			]),
		).toEqual([])
	})
})
