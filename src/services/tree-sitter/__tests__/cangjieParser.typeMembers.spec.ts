import { describe, expect, it } from "vitest"
import { extractTypeMemberSummaries } from "../cangjieParser"

describe("extractTypeMemberSummaries", () => {
	it("collects var/let/func/prop-like lines inside class body", () => {
		const src = `
package demo

class Foo {
    let x: Int64 = 0
    var y: Int64 = 1

    public func bar(): Int64 {
        return x
    }

    prop p: Int64 {
        get() { x }
    }
}
`
		const lines = src.split("\n")
		const declStart = lines.findIndex((l) => l.includes("class Foo"))
		const declEnd = lines.length - 1
		const { members, totalMatchingLines } = extractTypeMemberSummaries(lines, declStart, declEnd, 20)
		expect(members.some((m) => m.includes("let x"))).toBe(true)
		expect(members.some((m) => m.includes("var y"))).toBe(true)
		expect(members.some((m) => m.includes("func bar"))).toBe(true)
		expect(members.some((m) => m.includes("prop p"))).toBe(true)
		expect(totalMatchingLines).toBeGreaterThanOrEqual(4)
	})

	it("returns empty when no opening brace in search window", () => {
		const lines = ["struct X"]
		const r = extractTypeMemberSummaries(lines, 0, 0, 5)
		expect(r.members).toEqual([])
		expect(r.methods).toEqual([])
		expect(r.totalMatchingLines).toBe(0)
	})

	it("leaves out local variables of methods and includes constructors", () => {
		const lines = `class Foo {
    private var value = 0
    public init(start: Int64) {
        let local = start
        value = local
    }
    func next(): Int64 {
        var step = 1
        value + step
    }
}`.split("\n")
		const r = extractTypeMemberSummaries(lines, 0, 10)
		expect(r.properties).toEqual(["private var value = 0"])
		expect(r.inits).toEqual(["public init(start: Int64) {"])
		expect(r.methods).toEqual(["func next(): Int64 {"])
	})

	it("sorts members by their code, not by their comments", () => {
		const lines = ["class Foo {", "    func create(): Foo // wraps init()", "    /* n */ let n = 0", "}"]
		const r = extractTypeMemberSummaries(lines, 0, 3)
		expect(r.methods).toEqual(["func create(): Foo // wraps init()"])
		expect(r.properties).toEqual(["/* n */ let n = 0"])
		expect(r.inits).toEqual([])
	})
})
