import { describe, expect, it } from "vitest"

import {
	computeCangjieSignature,
	extractCangjieDeclarationMeta,
	findClosingAngleBracketIndex,
	parseCangjieDefinitions,
} from "../cangjieParser"

describe("computeCangjieSignature", () => {
	it("joins multi-line func signature up to opening brace", () => {
		const src = `package demo
func longName(
    a: Int64,
    b: String
): Unit {
    return
}
`
		const lines = src.split("\n")
		const defs = parseCangjieDefinitions(src)
		const fn = defs.find((d) => d.kind === "func" && d.name === "longName")
		expect(fn).toBeDefined()
		const sig = computeCangjieSignature(lines, fn!)
		expect(sig).toContain("longName")
		expect(sig).toContain("a: Int64")
		expect(sig).toContain("b: String")
		expect(sig).toContain("): Unit")
		expect(sig).not.toContain("{")
	})

	it("ends the signature of a function without a body at its own header", () => {
		const src = "interface A {\n    func one(): Int64\n    func two(): Int64\n}"
		const one = parseCangjieDefinitions(src).find((d) => d.name === "one")!
		expect(computeCangjieSignature(src.split("\n"), one)).toBe("func one(): Int64")
	})

	it.each([
		["class Child\n/*\n * e.g. Child { <: Old }\n */\n<: Base {\n}", "class Child <: Base"],
		["class Foo<T> <: Base/*note*/where T <: Bound {\n}", "class Foo<T> <: Base where T <: Bound"],
		['func f(sep: String = #"\\"#) {\n    let x = 1\n}', 'func f(sep: String = #"\\"#)'],
		[
			'func g(url: String = "a//b", run: () -> Unit = { => }): Unit {\n}',
			'func g(url: String = "a//b", run: () -> Unit = { => }): Unit',
		],
	])("takes only the header of %j", (src, signature) => {
		expect(computeCangjieSignature(src.split("\n"), parseCangjieDefinitions(src)[0]!)).toBe(signature)
	})

	it("uses single line for var", () => {
		const src = `package demo
var x: Int64 = 0
`
		const lines = src.split("\n")
		const defs = parseCangjieDefinitions(src)
		const v = defs.find((d) => d.kind === "var")
		expect(v).toBeDefined()
		const sig = computeCangjieSignature(lines, v!)
		expect(sig).toBe("var x: Int64 = 0")
	})
})

describe("extractCangjieDeclarationMeta", () => {
	it("extracts nested generics on one line", () => {
		const src = `package demo
class Foo { var m: HashMap<String, Option<Int64>> = HashMap() }
`
		const lines = src.split("\n")
		const defs = parseCangjieDefinitions(src)
		const c = defs.find((d) => d.kind === "class" && d.name === "Foo")
		expect(c).toBeDefined()
		const meta = extractCangjieDeclarationMeta(lines, c!.startLine, "Foo")
		expect(meta.typeParams).toBeUndefined()
	})

	it("ignores angle brackets inside string literals after type params on the same line", () => {
		const src = `package demo
class Foo<T> { var x = "oops<a>b" }
`
		const lines = src.split("\n")
		const defs = parseCangjieDefinitions(src)
		const c = defs.find((d) => d.kind === "class" && d.name === "Foo")
		expect(c).toBeDefined()
		const meta = extractCangjieDeclarationMeta(lines, c!.startLine, "Foo")
		expect(meta.typeParams).toBe("<T>")
	})

	it.each([
		['@When[os == "Linux"] public static func init2(): Unit {}', "init2", ["static"], undefined],
		["/* n */ @Test public func Test<T>(): Unit {}", "Test", [], "<T>"],
		["@TestCase[x in [1, 2]] public func testSum(x: Int64) {}", "testSum", [], undefined],
		["public class `type`<T> {}", "type", [], "<T>"],
	])("reads %s", (line, name, modifiers, typeParams) => {
		expect(parseCangjieDefinitions(line)).toMatchObject([{ name }])
		expect(extractCangjieDeclarationMeta([line], 0, name)).toEqual({ visibility: "public", modifiers, typeParams })
	})

	it.each([
		["public enum Color <: ToString {\n    | Red\n    case Red => 1\n}", "Color", undefined],
		["public class Box<T, (Int64) -> Unit> <: Foo {}", "Box", "<T, (Int64) -> Unit>"],
	])("does not take '<:' and arrows for brackets in %s", (source, name, typeParams) => {
		expect(extractCangjieDeclarationMeta(source.split("\n"), 0, name).typeParams).toBe(typeParams)
	})

	it("reads a declaration behind the end of a comment that starts on another line", () => {
		const lines = ["/*", " * don't wrap {T}", " * isn't { */ public class Foo<T> <: Bar {", "}"]
		const [foo] = parseCangjieDefinitions(lines.join("\n"))
		expect(extractCangjieDeclarationMeta(lines, foo!.startLine, "Foo")).toEqual({
			visibility: "public",
			modifiers: [],
			typeParams: "<T>",
		})
		expect(computeCangjieSignature(lines, foo!)).toBe("public class Foo<T> <: Bar")
	})

	it("joins multi-line type parameter lists after the name", () => {
		const src = `package demo
class Foo<
    T,
    U
> {
}
`
		const lines = src.split("\n")
		const defs = parseCangjieDefinitions(src)
		const c = defs.find((d) => d.kind === "class" && d.name === "Foo")
		expect(c).toBeDefined()
		const meta = extractCangjieDeclarationMeta(lines, c!.startLine, "Foo")
		expect(meta.typeParams?.replace(/\s+/g, " ").trim()).toBe("< T, U >")
	})
})

describe("findClosingAngleBracketIndex", () => {
	it("returns -1 when angle brackets are only inside a string", () => {
		const s = `x = "a<b>c"`
		const open = s.indexOf("<")
		expect(findClosingAngleBracketIndex(s, open)).toBe(-1)
	})
})

describe("computeCangjieSignature string safety", () => {
	it("ignores brace inside string literal when finding opening brace", () => {
		const src = `package demo
func foo(x: String = "{not-a-brace}"): Unit {
    return
}
`
		const lines = src.split("\n")
		const defs = parseCangjieDefinitions(src)
		const fn = defs.find((d) => d.kind === "func" && d.name === "foo")
		expect(fn).toBeDefined()
		const sig = computeCangjieSignature(lines, fn!)
		// Signature includes the string literal with its braces — that's correct
		expect(sig).toContain('"{not-a-brace}"')
		expect(sig).toContain("): Unit")
		// But must NOT include the return statement (body correctly excluded)
		expect(sig).not.toContain("return")
	})

	it("handles brace inside char literal", () => {
		const src = `package demo
func bar(x: Rune = '{'): Bool {
    return false
}
`
		const lines = src.split("\n")
		const defs = parseCangjieDefinitions(src)
		const fn = defs.find((d) => d.kind === "func" && d.name === "bar")
		expect(fn).toBeDefined()
		const sig = computeCangjieSignature(lines, fn!)
		expect(sig).toContain("'{'")
		expect(sig).toContain("): Bool")
		// Body correctly excluded — should not contain "false"
		expect(sig).not.toContain("false")
	})
})

describe("parseCangjieDefinitions comment handling", () => {
	it("does not detect definitions inside multi-line block comments", () => {
		const src = `package demo
/*
class FakeClass {
    func fakeMethod() {}
}
*/
func realFunc(): Unit {
    return
}
`
		const defs = parseCangjieDefinitions(src)
		// Should NOT find FakeClass or fakeMethod
		const fakeClass = defs.find((d) => d.kind === "class" && d.name === "FakeClass")
		expect(fakeClass).toBeUndefined()
		const fakeMethod = defs.find((d) => d.kind === "func" && d.name === "fakeMethod")
		expect(fakeMethod).toBeUndefined()
		// Should find realFunc
		const realFunc = defs.find((d) => d.kind === "func" && d.name === "realFunc")
		expect(realFunc).toBeDefined()
	})

	it("does not detect definitions inside block comment that starts/ends mid-file", () => {
		const src = `package demo
func a(): Unit { return }
/* class CommentedClass { func inner() {} } */
func b(): Unit { return }
`
		const defs = parseCangjieDefinitions(src)
		const commented = defs.find((d) => d.name === "CommentedClass")
		expect(commented).toBeUndefined()
		expect(defs.find((d) => d.name === "a")).toBeDefined()
		expect(defs.find((d) => d.name === "b")).toBeDefined()
	})

	it("finds the function after an unfinished string that ends with a backslash", () => {
		const src = 'let p = "C:\\\nfunc helper(): Unit {\n}'
		expect(parseCangjieDefinitions(src).map(({ name }) => name)).toEqual(["p", "helper"])
	})

	it("ignores keywords after // on the same line as real declarations", () => {
		const src = `package demo
func foo(): Unit { // class Bar
    return
}
`
		const defs = parseCangjieDefinitions(src)
		const bar = defs.find((d) => d.kind === "class" && d.name === "Bar")
		expect(bar).toBeUndefined()
		const foo = defs.find((d) => d.kind === "func" && d.name === "foo")
		expect(foo).toBeDefined()
	})

	it("handles multiple block comments in sequence", () => {
		const src = `package demo
/* first block */
/* second block
   class Ghost {}
*/
func visible(): Unit { return }
`
		const defs = parseCangjieDefinitions(src)
		const ghost = defs.find((d) => d.name === "Ghost")
		expect(ghost).toBeUndefined()
		expect(defs.find((d) => d.name === "visible")).toBeDefined()
	})
})
