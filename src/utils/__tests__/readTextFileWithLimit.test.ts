import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"

import { FileTooLargeError, readTextFileWithLimit } from "../readTextFileWithLimit"

describe("readTextFileWithLimit", () => {
	it("reads a file up to the limit and rejects a larger one", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "read-limit-"))
		const file = path.join(dir, "a.txt")
		try {
			await fs.writeFile(file, "仓颉")

			await expect(readTextFileWithLimit(file, 6)).resolves.toBe("仓颉")
			await expect(readTextFileWithLimit(file, 5)).rejects.toThrow(FileTooLargeError)
		} finally {
			await fs.rm(dir, { recursive: true, force: true })
		}
	})
})
