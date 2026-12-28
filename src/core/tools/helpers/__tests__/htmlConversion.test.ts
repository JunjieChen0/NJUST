import { describe, expect, it } from "vitest"

import { htmlToMarkdown, htmlToText } from "../htmlConversion"

const PAGE = `<html><head><title>Title</title><style>.a{}</style></head><body>
<h1>Head</h1><script>evil()</script>
<p>One <b>two</b></p><noscript>off</noscript>
<style>.b{}</style><iframe src="x">frame</iframe><!-- note --><ul><li>item</li></ul></body></html>`

describe("htmlToText", () => {
	it("returns the text of the body without scripts, styles and comments", () => {
		expect(htmlToText(PAGE)).toBe("Head One two item")
	})

	it("falls back to the title and then to the source when the body has no text", () => {
		expect(htmlToText("<title>Only title</title><script>x</script>")).toBe("Only title")
		expect(htmlToText("<script>x</script>")).toBe("<script>x</script>")
	})
})

describe("htmlToMarkdown", () => {
	it("converts the body without scripts and styles", () => {
		const markdown = htmlToMarkdown(PAGE)
		expect(markdown).toContain("# Head")
		expect(markdown).toContain("One **two**")
		expect(markdown).toMatch(/\*\s+item/)
		expect(markdown).not.toMatch(/evil|off|frame|note|Title|\.b/)
	})

	it("keeps the text of a page that is nested too deeply to convert", () => {
		const nested = (levels: number) => `${"<div>".repeat(levels)}<h1>Deep</h1>`
		expect(htmlToMarkdown(nested(50))).toBe("# Deep")
		expect(htmlToMarkdown(nested(5_000))).toBe("Deep")
	})
})

// Took quadratic time or overflowed the stack when the page was searched as a whole
describe("pages built to freeze the extension", () => {
	const SMALL_SIZE = 256 * 1024
	const GROWTH = 8
	// Linear work grows about 8 times and quadratic work about 64 times, on fast and slow machines alike
	const MAX_TIME_GROWTH = 24

	// CPU time, because other tests running at the same time stretch the elapsed time
	const measureConversion = (part: string, size: number) => {
		const page = `${part.repeat(size / part.length)}end`
		const start = process.cpuUsage()

		expect(htmlToText(page)).toMatch(/end$/)
		expect(htmlToMarkdown(page)).toMatch(/end$/)

		const { user, system } = process.cpuUsage(start)
		return user + system
	}

	it.each([
		["nested elements", "<div>"],
		["many scripts", "<i>a</i><script>1</script>"],
		["nested lists", "<ul><li>a"],
	])(
		"needs time in proportion to the size for %s",
		(_name, part) => {
			measureConversion(part, SMALL_SIZE) // The first run is slower because the code is not compiled yet
			const small = measureConversion(part, SMALL_SIZE)
			const large = measureConversion(part, SMALL_SIZE * GROWTH)

			expect(large / small).toBeLessThan(MAX_TIME_GROWTH)
		},
		120_000,
	)
})
