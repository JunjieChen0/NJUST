import fs from "fs"
import path from "path"
import { createHighlighter, type BundledLanguage } from "shiki"

const grammar = JSON.parse(
	fs.readFileSync(path.resolve(__dirname, "../../../../src/syntaxes/cangjie.tmLanguage.json"), "utf8"),
)

async function scopesOf(code: string): Promise<Record<string, string[]>> {
	const highlighter = await createHighlighter({ themes: ["github-dark"], langs: [{ ...grammar, name: "cangjie" }] })
	const { tokens } = highlighter.codeToTokens(code, {
		lang: "cangjie" as BundledLanguage, // registered above, so not in the bundled list
		theme: "github-dark",
		includeExplanation: "scopeName",
	})
	highlighter.dispose()
	return Object.fromEntries(
		tokens
			.flat()
			.flatMap((token) => token.explanation ?? [])
			.map(({ content, scopes }) => [content.trim(), scopes.map((scope) => scope.scopeName)]),
	)
}

describe("Cangjie syntax highlighting", () => {
	it("marks the names in declarations", async () => {
		const scopes = await scopesOf("class Shape {}\nfunc area() {}\nmacro twice() {}")

		expect(scopes["Shape"]).toContain("entity.name.type.class.cangjie")
		expect(scopes["area"]).toContain("entity.name.function.cangjie")
		expect(scopes["twice"]).toContain("entity.name.function.macro.cangjie")
		expect(scopes["func"]).toContain("storage.type.cangjie")
	})

	it.each([`#'C:\\'#`, `#"C:\\"#`, `##"a"#b"##`])(
		"ends the raw string %s where the language does",
		async (literal) => {
			const scopes = await scopesOf(`let a = ${literal}\nvar b = 1`)

			expect(scopes["var"]).toContain("storage.type.variable.cangjie")
			expect(scopes["1"]).toContain("constant.numeric.decimal.cangjie")
		},
	)
})
