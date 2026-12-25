import { describe, it, expect } from "vitest"

import { extractCangjieImportPackagePrefixes } from "../cangjieImportPaths"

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
	])("extracts the packages of %j", (source, expected) => {
		expect(extractCangjieImportPackagePrefixes(source)).toEqual(expected)
	})

	it("handles empty input", () => {
		expect(extractCangjieImportPackagePrefixes("")).toEqual([])
	})

	it("ignores indented lines that don't match", () => {
		const result = extractCangjieImportPackagePrefixes("// import std.io.*\n  x = 1")
		expect(result).toEqual([])
	})
})
