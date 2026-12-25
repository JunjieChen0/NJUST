import * as vscode from "vscode"
import { t } from "../../i18n"

const TEST_CLASS_RE = /^\s*@Test\b/
const TEST_CASE_RE = /^\s*@TestCase\b/
/** Macros written before a declaration on the same line, such as `@Test` or `@Test[x in 0..5]`. */
const LEADING_MACROS_RE = /^\s*(?:@\w+(?:\[[^\]]*\])?\s*)+/
const FUNC_RE = /^\s*(?:public\s+|private\s+|protected\s+|internal\s+|static\s+|override\s+)*func\s+(\w+)/
const CLASS_RE = /^\s*(?:public\s+|private\s+|protected\s+|internal\s+|open\s+|abstract\s+)*class\s+(\w+)/

interface TestTarget {
	name: string
	line: number
	kind: "class" | "func"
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

		for (let i = 0; i < document.lineCount; i++) {
			const text = document.lineAt(i).text

			if (TEST_CLASS_RE.test(text)) pendingTest = true
			if (TEST_CASE_RE.test(text)) pendingTestCase = true

			const declaration = text.replace(LEADING_MACROS_RE, "").trim()
			if (declaration === "" || declaration.startsWith("//") || declaration.startsWith("@")) continue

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
