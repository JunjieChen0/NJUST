import * as vscode from "vscode"
import { t } from "../../i18n"
import { maskCangjieSource } from "../tree-sitter/cangjieSourceScanner"

const FUNC_RE = /^\s*(?:public\s+|private\s+|protected\s+|internal\s+|static\s+|override\s+)*func\s+(\w+)/
const CLASS_RE = /^\s*(?:public\s+|private\s+|protected\s+|internal\s+|open\s+|abstract\s+)*class\s+(\w+)/

interface TestTarget {
	name: string
	line: number
	kind: "class" | "func"
}

/**
 * Splits a line into the macros at its start, such as `@Test` or `@Test[x in [0, 1]]`, and the rest.
 * `depth` counts the brackets that are still open, because macro arguments can span lines.
 */
function splitMacros(line: string, depth: number): { macros: string[]; rest: string; depth: number } {
	const macros: string[] = []
	let rest = line
	while (true) {
		if (depth === 0) {
			const macro = rest.match(/^\s*@(\w+)\s*/)
			if (!macro) return { macros, rest: rest.trim(), depth }
			macros.push(macro[1]!)
			rest = rest.slice(macro[0].length)
			if (!/^[[(]/.test(rest)) continue
		}
		let end = 0
		do {
			if (/[[(]/.test(rest[end] ?? "")) depth++
			else if (/[\])]/.test(rest[end] ?? "")) depth--
			end++
		} while (depth > 0 && end < rest.length)
		rest = rest.slice(end)
		if (depth > 0) return { macros, rest: "", depth }
	}
}

export class CangjieTestCodeLensProvider implements vscode.CodeLensProvider {
	provideCodeLenses(document: vscode.TextDocument, _token: vscode.CancellationToken): vscode.CodeLens[] {
		const lenses: vscode.CodeLens[] = []
		const targets = this.findTestTargets(document)

		for (const target of targets) {
			const range = new vscode.Range(target.line, 0, target.line, 0)

			lenses.push(
				new vscode.CodeLens(range, {
					title: t("codelens.run_test"),
					command: "njust-ai.cangjieRunTest",
					arguments: [target.name, document.uri],
				}),
			)

			lenses.push(
				new vscode.CodeLens(range, {
					title: t("codelens.debug_test"),
					command: "njust-ai.cangjieDebugTest",
					arguments: [target.name, document.uri],
				}),
			)
		}

		return lenses
	}

	private findTestTargets(document: vscode.TextDocument): TestTarget[] {
		const targets: TestTarget[] = []
		let testClass: string | undefined
		let pendingTest = false
		let pendingTestCase = false

		let openBrackets = 0

		const lines = Array.from({ length: document.lineCount }, (_, i) => document.lineAt(i).text)
		for (const [i, line] of maskCangjieSource(lines.join("\n")).split("\n").entries()) {
			const { macros, rest: declaration, depth } = splitMacros(line, openBrackets)
			openBrackets = depth
			if (macros.includes("Test")) pendingTest = true
			if (macros.includes("TestCase")) pendingTestCase = true
			if (declaration === "") continue

			const className = declaration.match(CLASS_RE)?.[1]
			if (className) testClass = pendingTest ? className : undefined
			const funcName = declaration.match(FUNC_RE)?.[1]

			if (pendingTest && className) {
				targets.push({ name: className, line: i, kind: "class" })
			} else if (pendingTest && funcName) {
				targets.push({ name: funcName, line: i, kind: "func" })
			} else if (pendingTestCase && funcName) {
				// `cjpm test --filter` needs `Class.case`; a bare case name skips every test.
				targets.push({ name: testClass ? `${testClass}.${funcName}` : funcName, line: i, kind: "func" })
			}
			pendingTest = false
			pendingTestCase = false
		}

		return targets
	}
}
