import { describe, expect, it } from "vitest"

import { parseCangjieDefinitions } from "../cangjieParser"

describe("parseCangjieDefinitions edge cases", () => {
	it("returns empty array for empty file", () => {
		expect(parseCangjieDefinitions("")).toEqual([])
	})

	it("returns empty array for whitespace-only file", () => {
		expect(parseCangjieDefinitions("   \n\n  \t\n")).toEqual([])
	})

	it("returns empty array for comment-only file", () => {
		const src = `// This is a comment
// Another comment
/*
Block comment
*/
`
		expect(parseCangjieDefinitions(src)).toEqual([])
	})

	it("does not detect class inside block comment spanning entire content", () => {
		const src = `/*
package demo
class Foo { func bar(): Unit { return } }
*/`
		const defs = parseCangjieDefinitions(src)
		// None of these should be detected
		expect(defs.find((d) => d.kind === "class")).toBeUndefined()
		expect(defs.find((d) => d.kind === "func")).toBeUndefined()
		expect(defs.find((d) => d.kind === "package")).toBeUndefined()
	})

	it("handles block comment mixed with code on same line", () => {
		const src = `package demo
func a(): Unit { return } /* dead code: func b(): Unit {} */
func c(): Unit { return }
`
		const defs = parseCangjieDefinitions(src)
		const b = defs.find((d) => d.name === "b")
		expect(b).toBeUndefined()
		expect(defs.find((d) => d.name === "a")).toBeDefined()
		expect(defs.find((d) => d.name === "c")).toBeDefined()
	})

	it("detects real definitions after block comment ends", () => {
		const src = `/*
    class Dead {}
    func dead() {}
*/
package demo

func alive(): Unit { return }
`
		const defs = parseCangjieDefinitions(src)
		expect(defs.find((d) => d.name === "Dead")).toBeUndefined()
		expect(defs.find((d) => d.name === "dead")).toBeUndefined()
		expect(defs.find((d) => d.name === "alive")).toBeDefined()
	})

	it("detects nested definitions correctly", () => {
		const src = `package demo
class Outer {
    func innerFunc(): Unit { return }
    class InnerClass {
        prop innerProp: Int64 {
            get() { 0 }
        }
    }
}
`
		const defs = parseCangjieDefinitions(src)
		expect(defs.find((d) => d.kind === "class" && d.name === "Outer")).toBeDefined()
		expect(defs.find((d) => d.kind === "class" && d.name === "InnerClass")).toBeDefined()
		expect(defs.find((d) => d.kind === "func" && d.name === "innerFunc")).toBeDefined()
		expect(defs.find((d) => d.kind === "prop" && d.name === "innerProp")).toBeDefined()
	})

	it("handles keywords inside string literals without false positives", () => {
		const src = `package demo
let msg = "class Foo { func bar() {} }"
func realWorld(): Unit { return }
`
		const defs = parseCangjieDefinitions(src)
		// "class Foo" inside string should NOT be treated as a definition
		const fakeClass = defs.find((d) => d.kind === "class" && d.name === "Foo")
		expect(fakeClass).toBeUndefined()
		// But real definitions outside strings should still be found
		expect(defs.find((d) => d.kind === "func" && d.name === "realWorld")).toBeDefined()
	})

	it("parses main declaration", () => {
		const src = `package demo
main(): Int64 {
    return 0
}
`
		const defs = parseCangjieDefinitions(src)
		const m = defs.find((d) => d.kind === "main")
		expect(m).toBeDefined()
	})

	it("parses enum with variants", () => {
		const src = `package demo
enum Color {
    | Red
    | Green
    | Blue
}
`
		const defs = parseCangjieDefinitions(src)
		const e = defs.find((d) => d.kind === "enum" && d.name === "Color")
		expect(e).toBeDefined()
		expect(defs.filter((d) => d.kind === "enum_case").map((d) => [d.name, d.startLine])).toEqual([
			["Red", 2],
			["Green", 3],
			["Blue", 4],
		])
	})

	it("parses operator func declarations", () => {
		const src = `package demo
class Vec2 {
    operator func +(rhs: Vec2): Vec2 {
        return this
    }
}
`
		const defs = parseCangjieDefinitions(src)
		const op = defs.find((d) => d.kind === "operator")
		expect(op).toBeDefined()
	})

	it("parses type alias declarations", () => {
		const src = `package demo
type MyInt = Int64
`
		const defs = parseCangjieDefinitions(src)
		const t = defs.find((d) => d.kind === "type_alias" && d.name === "MyInt")
		expect(t).toBeDefined()
	})

	/** `kind name startLine-endLine` of every definition. */
	const outline = (source: string) =>
		parseCangjieDefinitions(source).map((d) => `${d.kind} ${d.name} ${d.startLine}-${d.endLine}`)

	it("reads enum constructors on shared lines and stops at the first member", () => {
		expect(outline("enum Shape { Dot | Circle(Int64) | Box(Int64, Int64) }")).toEqual([
			"enum Shape 0-0",
			"enum_case Dot 0-0",
			"enum_case Circle 0-0",
			"enum_case Box 0-0",
		])
		expect(
			outline("enum E {\n    A |\n    B | ...\n    func f(): Int64 {\n        var x = 1\n        x\n    }\n}"),
		).toEqual(["enum E 0-7", "enum_case A 1-1", "enum_case B 2-2", "func f 3-6", "var x 4-4"])
	})

	it("does not give a function without a body the body of the next one", () => {
		const source = `interface Shape {
    func area(): Float64
    func scale(
        by: Float64,
        keep!: Bool = true
    ): Shape
    func name(): String {
        "shape"
    }
}`
		expect(outline(source)).toEqual(["interface Shape 0-9", "func area 1-1", "func scale 2-5", "func name 6-8"])
	})

	it("finds the body after a long header", () => {
		const params = Array.from({ length: 8 }, (_, i) => `    p${i}: Int64,`).join("\n")
		expect(outline(`func many(\n${params}\n): Unit\nwhere T <: Any\n{\n    run()\n}`)).toEqual(["func many 0-13"])
	})

	it("recognises modifiers, annotations and generic extensions", () => {
		expect(
			outline(
				[
					"macro package demo.macros",
					"public import demo.utils.*",
					"@Test class ATest {}",
					"public redef static func s(): Int64 { 2 }",
					"const func twice(a: Int64): Int64 { a * 2 }",
					"public const LIMIT = 3",
					"extend<T> Array<T> <: Named {}",
					"func `type`(): Unit {}",
					"public operator func ==(o: O): Bool { true }",
					"public operator func <(o: O): Bool { true }",
					"public operator func ()(x: Int64): Int64 { x }",
				].join("\n"),
			),
		).toEqual([
			"package demo.macros 0-0",
			"import demo.utils.* 1-1",
			"class ATest 2-2",
			"func s 3-3",
			"func twice 4-4",
			"let LIMIT 5-5",
			"extend Array 6-6",
			"func type 7-7",
			"operator == 8-8",
			"operator < 9-9",
			"operator () 10-10",
		])
	})

	it("finds the body after a default value with braces", () => {
		expect(outline("func apply(f: (Int64) -> Int64 = { x => x }): Int64 {\n    return f(1)\n}")).toEqual([
			"func apply 0-2",
		])
	})

	it("ignores declarations and braces in nested comments, multi-line and raw strings", () => {
		const source = `/* a /* b */ class Nope {} */
let json = """
class Fake {
"""
let raw = #"}{ "x" "#
func real() {
    println("\${"}" + name}") // }
}`
		expect(outline(source)).toEqual(["let json 1-1", "let raw 4-4", "func real 5-7"])
	})

	it("finds the body after a comment in the header", () => {
		const source = `class Foo <: Bar
    // explains Bar
{
    public func baz(): Unit

    where T <: Any
    {}
}
interface Shape {
    func area(): Int64

    func name(): String
}`
		expect(outline(source)).toEqual([
			"class Foo 0-7",
			"func baz 3-6",
			"interface Shape 8-12",
			"func area 9-9",
			"func name 11-11",
		])
	})
})
