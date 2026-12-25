import { render } from "@testing-library/react"

import { highlightHunks } from "../highlightDiff"

const colorOf = (line: React.ReactNode) => {
	const { container } = render(<>{line}</>)
	return container.querySelector<HTMLElement>("[style]")?.style.color
}

describe("highlightHunks", () => {
	it("highlights a line inside a multi-line comment as a comment", async () => {
		const { oldLines, newLines } = await highlightHunks("", "/*\nconst x = 1\n*/", "typescript", "dark")

		expect(oldLines).toEqual([""])
		expect(newLines).toHaveLength(3)
		expect(colorOf(newLines[1])).toBeTruthy()
		expect(colorOf(newLines[1])).toBe(colorOf(newLines[0]))
	})
})
