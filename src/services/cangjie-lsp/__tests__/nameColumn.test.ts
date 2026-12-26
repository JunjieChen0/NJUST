import { findNameColumn } from "../nameColumn"

describe("findNameColumn", () => {
	it.each([
		["let t = 1", "t", 4],
		["public let `public` = 42", "public", 12],
		["@Test func Test() {}", "Test", 11],
		["/* count */ let count = 1", "count", 16],
		["case Red | Green", "Green", 11],
		["let other = 1", "missing", -1],
	])("finds the name declared in %j", (line, name, column) => {
		expect(findNameColumn(line, name)).toBe(column)
	})
})
