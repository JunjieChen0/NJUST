import { describe, expect, it } from "vitest"

import { matchCjcErrorPattern } from "../CangjieErrorAnalyzer"
import {
	countCompilerErrors,
	extractFirstCompilerError,
	extractFirstCompilerErrorLocation,
	parseCjcErrors,
	splitCjcOutput,
} from "../cjcDiagnostics"

/** Printed by `cjpm build` 1.0.5 on Windows. */
const REAL_OUTPUT = [
	"\u001b[33mwarning\u001b[0m: unused variable:'unusedVar'",
	" ==> C:\\p q\\src\\main.cj:4:9:",
	"  | ",
	"4 |     let unusedVar = 1",
	"  |         ^^^^^^^^^ unused variable",
	"",
	"\u001b[31merror\u001b[0m: undeclared identifier 'HashMap'",
	" ==> C:\\p q\\src\\main.cj:5:13:",
	"  | ",
	"5 |     let x = HashMap<String, Int64>()",
	"  |             ^ ",
	"",
	"error\u001b[0m: mismatched types",
	" ==> C:\\p q\\src\\main.cj:6:20:",
	"  | ",
	'6 |     let y: Int64 = "a"',
	"  |                    ^^^ expected 'Int64', found 'Struct-String'",
	"",
	"error\u001b[0m: cannot assign to immutable value",
	" ==> C:\\p q\\src\\main.cj:8:5:",
	"8 |     z = 2",
	"  |     ^^^^^ ",
	"note\u001b[0m: variable 'z' is immutable",
	" ==> C:\\p q\\src\\main.cj:7:9:",
	"7 |     let z = 1",
	"",
	"3 errors generated, 3 errors printed.",
	"Error: failed to compile package `demo`, return code is 1",
].join("\r\r\n")

describe("cjcDiagnostics", () => {
	it("pairs every location with the message printed before it", () => {
		const errors = parseCjcErrors(REAL_OUTPUT)

		expect(errors.map((e) => [e.location.line, e.message])).toEqual([
			[5, "undeclared identifier 'HashMap'"],
			[6, "mismatched types: expected 'Int64', found 'Struct-String'"],
			[8, "cannot assign to immutable value"],
		])
		expect(errors[0]!.location).toEqual({ file: "C:\\p q\\src\\main.cj", line: 5, col: 13 })
	})

	it("keeps a note with its error and the closing summary apart", () => {
		const blocks = splitCjcOutput(REAL_OUTPUT)

		expect(blocks.map((b) => b.severity)).toEqual(["warning", "error", "error", "error", undefined])
		expect(blocks[3]!.text).toContain("variable 'z' is immutable")
		expect(blocks[3]!.text).not.toContain("errors generated")
		expect(blocks[4]!.text).toContain("Error: failed to compile")
	})

	it("reads messages printed on or after the location line", () => {
		expect(parseCjcErrors("==> a.cj:1:2: error: bad\n==> b.cj:3:4:\nmissing_symbol")).toMatchObject([
			{ location: { file: "a.cj", line: 1, col: 2 }, message: "error: bad" },
			{ location: { file: "b.cj", line: 3, col: 4 }, message: "missing_symbol" },
		])
	})

	it("returns nothing for output without diagnostics", () => {
		expect(splitCjcOutput("")).toEqual([])
		expect(parseCjcErrors("cjpm build success")).toEqual([])
	})

	it("does not take quoted source for a location", () => {
		const output = [
			"error: undeclared identifier 'x'",
			" ==> src/main.cj:4:40:",
			'4 |     let hint = "==> ref.cj:1:2:" + x',
			"  |                                    ^ undeclared identifier",
		].join("\n")
		expect(parseCjcErrors(output).map(({ location }) => location.file)).toEqual(["src/main.cj"])
	})

	it("reads colored errors without a location line", () => {
		const red = (text: string) => `\u001b[31m${text}\u001b[0m`
		expect(countCompilerErrors(`${red("Error")}: no package 'a'\n${red("Error")}: cjpm build failed`)).toBe(2)
		expect(extractFirstCompilerErrorLocation(`\u001b[1msrc/main.cj:12:5: parse error`)).toBe("src/main.cj:12:5")
	})

	it("does not count the summary as an error", () => {
		expect(countCompilerErrors("error: invalid option '--unknown'\n1 error generated, 1 error printed.\n")).toBe(1)
	})

	it("does not count the source line of a warning as an error", () => {
		const warning = "warning: unused variable:'error'\n ==> a.cj:4:9:\n4 |     let error = 1\n"
		expect(countCompilerErrors(`${warning}Error: can not find package 'demo'`)).toBe(1)
	})

	it("classifies a cjpm error, not the warning before it", () => {
		const warning = "warning: unused variable:'b'\n ==> src/main.cj:2:5:\n1 warning generated, 1 warning printed.\n"
		expect(matchCjcErrorPattern(warning)?.category).toBe("未使用符号")
		expect(matchCjcErrorPattern(`${warning}Error: can not find package 'demo.missing'`)?.category).not.toBe(
			"未使用符号",
		)
	})

	it("takes the first error from an error, not from the warning before it", () => {
		const warning = "warning: unused variable:'expected'\n ==> a.cj:4:9:\n4 |     let expected = 1\n"
		const located = `${warning}error: undeclared identifier 'x'\n ==> a.cj:5:13:`
		expect(extractFirstCompilerError(located)).toBe("error: undeclared identifier 'x'")

		const unlocated = `${warning}Error: can not find package 'demo'`
		expect(extractFirstCompilerError(unlocated)).toBe("Error: can not find package 'demo'")
		expect(extractFirstCompilerErrorLocation(unlocated)).toBeUndefined()
	})
})
