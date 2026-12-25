import { describe, expect, it } from "vitest"

import { maskCangjieSource } from "../cangjieSourceScanner"

describe("maskCangjieSource", () => {
	it.each([
		["let a = 1 // note", "let a = 1        "],
		['f("x", y)', "f(   , y)"],
		["let c = r'{' + d", "let c = r    + d"],
		['f("\\"{", y)', "f(     , y)"],
		["a /* b /* c */ d */ e", "a                   e"],
		['#"a " b"# + c', "          + c"],
		['"" + x', "   + x"],
	])("masks %j", (source, expected) => {
		expect(maskCangjieSource(source)).toBe(expected)
	})

	it("keeps the code of interpolations, also with strings and braces inside", () => {
		const source = '"a ${user.name} b ${map["k"].map({ it => it })} c" + tail'
		const masked = maskCangjieSource(source)
		expect(masked).toHaveLength(source.length)
		expect(masked.indexOf("user.name")).toBe(source.indexOf("user.name"))
		expect(masked.replace(/\s+/g, " ").trim()).toBe("user.name map[ ].map({ it => it }) + tail")
	})

	it("keeps lines and columns in multi-line literals", () => {
		const source = 'let a = """\nclass X {\r\n"""\nlet b = 1'
		expect(maskCangjieSource(source)).toBe("let a =    \n         \r\n   \nlet b = 1")
	})

	it("ends an unfinished literal with its line", () => {
		expect(maskCangjieSource('let a = "abc\nlet b = 1')).toBe("let a =     \nlet b = 1")
	})

	it("survives an unfinished comment, raw string or interpolation at the end", () => {
		for (const source of ["a /* b", 'a #"b', 'a "${b', 'a "b\\']) {
			expect(maskCangjieSource(source)).toHaveLength(source.length)
		}
	})
})
