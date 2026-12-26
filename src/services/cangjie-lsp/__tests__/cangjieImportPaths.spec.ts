import { describe, it, expect } from "vitest"

import { extractCangjieImportPackagePrefixes, rewriteImportGroups } from "../cangjieImportPaths"

describe("extractCangjieImportPackagePrefixes", () => {
	it("extracts wildcard import (import x.y.*)", () => {
		const result = extractCangjieImportPackagePrefixes("import std.io.*\nimport std.collection.*")
		expect(result).toEqual(["std.io", "std.collection"])
	})

	it("extracts brace import (import x.y { ... })", () => {
		const result = extractCangjieImportPackagePrefixes("import std.collection { ArrayList, HashMap }")
		expect(result).toEqual(["std.collection"])
	})

	it("strips trailing dots from brace imports", () => {
		const result = extractCangjieImportPackagePrefixes("import std.collection. { ArrayList }")
		expect(result).toEqual(["std.collection"])
	})

	it("extracts from-import (from x.y import ...)", () => {
		const result = extractCangjieImportPackagePrefixes("from std.io import println\nfrom std.math import abs")
		expect(result).toEqual(["std.io", "std.math"])
	})

	it("deduplicates identical prefixes", () => {
		const result = extractCangjieImportPackagePrefixes(
			"import std.io.*\nimport std.io.*\nfrom std.io import println",
		)
		expect(result).toEqual(["std.io"])
	})

	it("returns empty array for no imports", () => {
		const result = extractCangjieImportPackagePrefixes('func main() { println("hello") }')
		expect(result).toEqual([])
	})

	it("handles mixed import styles", () => {
		const result = extractCangjieImportPackagePrefixes(
			"import std.io.*\nimport std.collection { ArrayList }\nfrom std.math import abs",
		)
		expect(result).toEqual(["std.io", "std.collection", "std.math"])
	})

	it.each([
		["import std.collection.ArrayList", ["std.collection"]],
		["import std.collection.HashMap as Map // note", ["std.collection"]],
		["public import demo.utils.*", ["demo.utils"]],
		["import std.math", ["std.math"]],
		["import demo.utils.hi", ["demo.utils.hi", "demo.utils"]],
		["import std.collection.{\n    ArrayList,\n    HashMap\n}", ["std.collection"]],
		["import {std.collection.ArrayList, demo.utils.*}", ["std.collection", "demo.utils"]],
		["import std.{collection.ArrayList as List, fs.*}", ["std.collection", "std.fs"]],
	])("extracts the packages of %j", (source, expected) => {
		expect(extractCangjieImportPackagePrefixes(source)).toEqual(expected)
	})

	it.each([
		["import demo.foo.{A, B as C}", "import demo.new.A\nimport demo.new.B as C"],
		["import demo.{\n\tfoo.A,\n\tbar.B\n}", "import demo.{new.A, bar.B}"],
		["public import {demo.foo.A, std.io.*}", "public import {demo.new.A, std.io.*}"],
		["import demo.foo.{keep, A}", "import demo.foo.{keep}\nimport demo.new.A"],
		["import demo.foo.{keep}", undefined],
		["// import demo.foo.{A}", undefined],
	])("rewrites the group %j", (source, expected) => {
		const edits = rewriteImportGroups(source, (path) => [path.replace(/^demo\.foo\.(?!keep)/, "demo.new.")])
		expect(edits).toEqual(expected ? [{ start: 0, end: source.length, text: expected }] : [])
	})

	it("keeps a comment before a rewritten group", () => {
		const source = "/* keep */ import demo.foo.{A}"
		const [edit] = rewriteImportGroups(source, () => ["demo.new.A"])
		expect(source.slice(0, edit!.start) + edit!.text).toBe("/* keep */ import demo.new.A")
	})

	it("handles empty input", () => {
		expect(extractCangjieImportPackagePrefixes("")).toEqual([])
	})

	it("ignores indented lines that don't match", () => {
		const result = extractCangjieImportPackagePrefixes("// import std.io.*\n  x = 1")
		expect(result).toEqual([])
	})
})
