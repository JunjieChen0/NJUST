import fs from "fs"
import os from "os"
import path from "path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { getLearnedFixesJsonPath, loadLearnedFixes, saveLearnedFixes } from "../learnedFixesStorage"

describe("learnedFixesStorage", () => {
	let cwd: string
	const write = (content: string) => {
		fs.mkdirSync(path.dirname(getLearnedFixesJsonPath(cwd)), { recursive: true })
		fs.writeFileSync(getLearnedFixesJsonPath(cwd), content)
	}

	beforeEach(() => {
		cwd = fs.mkdtempSync(path.join(os.tmpdir(), "learned-fixes-"))
	})
	afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }))

	it("skips entries without a usable pattern and fix", () => {
		const valid = { errorPattern: "mismatched types", fix: "convert" }
		write(
			JSON.stringify({
				patterns: [null, { fix: "x" }, { errorPattern: " ", fix: "x" }, { ...valid, diagnosticCode: 1 }, valid],
			}),
		)

		expect(loadLearnedFixes(cwd).patterns).toEqual([valid])
	})

	it("does not replace a file with a syntax error", () => {
		write('{ "patterns": [ { "errorPattern": "a", } ] }')

		expect(() => saveLearnedFixes(cwd, loadLearnedFixes(cwd))).toThrow()
		expect(fs.readFileSync(getLearnedFixesJsonPath(cwd), "utf-8")).toContain('"errorPattern": "a", }')
	})
})
