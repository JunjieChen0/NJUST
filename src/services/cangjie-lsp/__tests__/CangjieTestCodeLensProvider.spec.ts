import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("vscode", () => ({
	Range: class {
		constructor(
			public start: { line: number; character: number },
			public end: { line: number; character: number },
		) {}
	},
	CodeLens: class {
		constructor(
			public range: unknown,
			public command: unknown,
		) {}
	},
}))

vi.mock("../../../i18n", () => ({
	t: (key: string) => key,
}))

import { CangjieTestCodeLensProvider } from "../CangjieTestCodeLensProvider"

function makeDocument(lines: string[]) {
	return {
		lineCount: lines.length,
		lineAt: (i: number) => ({ text: lines[i] ?? "" }),
	} as any
}

describe("CangjieTestCodeLensProvider", () => {
	let provider: CangjieTestCodeLensProvider

	beforeEach(() => {
		provider = new CangjieTestCodeLensProvider()
	})

	it("returns empty for empty document", () => {
		const lenses = provider.provideCodeLenses(makeDocument([]), {} as any)
		expect(lenses).toEqual([])
	})

	it("returns empty for file without @Test annotations", () => {
		const lenses = provider.provideCodeLenses(makeDocument(["class Foo {", "  func bar() {}", "}"]), {} as any)
		expect(lenses).toEqual([])
	})

	it("generates CodeLens for @Test class", () => {
		const lenses = provider.provideCodeLenses(makeDocument(["@Test", "class MyTest {", "}"]), {} as any)
		expect(lenses.length).toBe(2) // Run + Debug
	})

	it("generates CodeLens for @TestCase func", () => {
		const lenses = provider.provideCodeLenses(makeDocument(["@TestCase", "func testFoo() {}", ""]), {} as any)
		expect(lenses.length).toBe(2) // Run + Debug
	})

	it("does not generate CodeLens for @Test without following class/func", () => {
		const lenses = provider.provideCodeLenses(makeDocument(["@Test", "// comment", ""]), {} as any)
		expect(lenses).toEqual([])
	})

	function targetNames(lines: string[]) {
		const lenses = provider.provideCodeLenses(makeDocument(lines), {} as any)
		return lenses.filter((_, i) => i % 2 === 0).map((lens) => lens.command?.arguments?.[0])
	}

	it("skips nested and multi-line macro arguments", () => {
		expect(
			targetNames([
				"@Test[size in [0, 1, 50]]",
				"func first(size: Int64) {}",
				"@Test[",
				"    size in [0, 1],",
				"    item in (-1..20)",
				"]",
				"func second(size: Int64, item: Int64) {}",
				'@Tag["]"] @Test func third() {}',
			]),
		).toEqual(["first", "second", "third"])
	})

	it("qualifies a case with its test class, as cjpm's filter requires", () => {
		expect(
			targetNames([
				"@Test",
				"class ATest {",
				"    let value = 1",
				"    @TestCase",
				"    func one() {}",
				"    @TestCase[x in 0..5]",
				"    public func two(x: Int64) {}",
				"    func helper() {}",
				"}",
				"@Test",
				"func topLevel() {}",
				"class Plain {",
				"    @TestCase",
				"    func stray() {}",
				"}",
			]),
		).toEqual(["ATest", "ATest.one", "ATest.two", "topLevel", "stray"])
	})

	it("recognises a macro on the declaration's own line", () => {
		expect(targetNames(["@Test class ATest {", "    @TestCase func one() {}", "}"])).toEqual(["ATest", "ATest.one"])
	})

	it("handles multiple @TestCase functions", () => {
		const lenses = provider.provideCodeLenses(
			makeDocument(["@TestCase", "func testA() {}", "@TestCase", "func testB() {}", ""]),
			{} as any,
		)
		expect(lenses.length).toBe(4) // 2 funcs × 2 lenses each
	})
})
