import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"

import { extractTextFromFile } from "../extract-text"

describe("notebook text extraction", () => {
	let directory: string

	beforeEach(async () => {
		directory = await fs.mkdtemp(path.join(os.tmpdir(), "notebook-text-"))
	})

	afterEach(async () => {
		await fs.rm(directory, { recursive: true, force: true })
	})

	it("reads cells whose source is a string or a list of lines", async () => {
		const file = path.join(directory, "a.ipynb")
		const cells = [
			{ cell_type: "markdown", source: "# Title" },
			{ cell_type: "code", source: ["x = 1\n", "y = 2"] },
		]
		await fs.writeFile(file, JSON.stringify({ cells }))

		await expect(extractTextFromFile(file)).resolves.toBe("1 | # Title\n2 | x = 1\n3 | y = 2\n")
	})
})
