import { parseFrontmatter, stringifyFrontmatter } from "../frontmatter"

describe("frontmatter", () => {
	it.each(["js", "javascript"])("does not run code in %s front matter", (language) => {
		const target = globalThis as { wasRun?: boolean }

		expect(() => parseFrontmatter(`---${language}\n(globalThis.wasRun = true, {})\n---\nbody`)).toThrow()

		expect(target.wasRun).toBeUndefined()
	})

	it("returns new data for every call", () => {
		const text = "---\nname: a\n---\nbody"
		parseFrontmatter(text).data.name = "changed"

		expect(parseFrontmatter(text)).toEqual({ data: { name: "a" }, content: "body" })
	})

	it("quotes values that are special in YAML", () => {
		const data = { name: "a", description: "Usage: run # twice" }

		expect(parseFrontmatter(stringifyFrontmatter("---js\nbody", data)).data).toEqual(data)
	})
})
