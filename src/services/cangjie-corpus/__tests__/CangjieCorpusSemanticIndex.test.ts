import fs from "fs"
import os from "os"
import path from "path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { CangjieCorpusSemanticIndex, expandCangjieSemanticQuery } from "../CangjieCorpusSemanticIndex"

describe("CangjieCorpusSemanticIndex", () => {
	let root: string

	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "corpus-index-"))
		const chunk = (id: number, relPath: string, tf: Record<string, number>) => ({
			id,
			relPath,
			heading: relPath,
			startLine: 1,
			snippet: "",
			tf,
		})
		fs.writeFileSync(
			path.join(root, "semantic-index.json"),
			JSON.stringify({
				idf: { hashmap: 2, regex: 2 },
				chunks: [chunk(0, "a.md", { hashmap: 3 }), chunk(1, "b.md", { regex: 1 })],
			}),
		)
	})
	afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

	it("ranks matching chunks first", () => {
		expect(new CangjieCorpusSemanticIndex(root).search("HashMap")[0]?.relPath).toBe("a.md")
	})

	it("handles query words that are also object properties", () => {
		const index = new CangjieCorpusSemanticIndex(root)

		expect(index.search("hashmap constructor")[0]).toMatchObject({ relPath: "a.md", score: expect.any(Number) })
		expect(index.searchBatch(["regex constructor"])[0]![0]?.relPath).toBe("b.md")
		expect(expandCangjieSemanticQuery("constructor")).toBe("constructor")
	})
})
