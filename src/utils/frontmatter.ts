import matter from "gray-matter"

// gray-matter evaluates "---js" front matter, which would run code from any opened project.
const options = {
	engines: {
		javascript: {
			parse: (): object => {
				throw new Error("JavaScript front matter is not supported")
			},
			stringify: (): string => {
				throw new Error("JavaScript front matter is not supported")
			},
		},
	},
}

/** Parses front matter. Passing options also skips the gray-matter cache, whose entries callers could change. */
export function parseFrontmatter(content: string): { data: Record<string, unknown>; content: string } {
	const { data, content: body } = matter(content, options)
	return { data, content: body }
}

export function stringifyFrontmatter(body: string, data: Record<string, unknown>): string {
	return matter.stringify({ content: body }, data, options)
}
