import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"

import { OutputInterceptor } from "../OutputInterceptor"

describe("OutputInterceptor when the output cannot be saved", () => {
	let tempDir: string

	beforeEach(async () => {
		tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "interceptor-"))
	})

	afterEach(async () => {
		await fs.rm(tempDir, { recursive: true, force: true })
	})

	const createInterceptor = (storageDir: string) =>
		new OutputInterceptor({ executionId: "1", taskId: "t", command: "c", storageDir, previewSize: "small" })

	it("still returns the preview when the file cannot be opened", async () => {
		// A directory with the name of the output file makes the stream fail after it was created.
		await fs.mkdir(path.join(tempDir, "cmd-1.txt"))
		const interceptor = createInterceptor(tempDir)

		interceptor.write("start\n" + "x".repeat(100_000))
		await new Promise((resolve) => setTimeout(resolve, 50))
		interceptor.write("more\n")
		const result = await interceptor.finalize()

		expect(result.preview).toContain("start")
		expect(result).toMatchObject({ artifactPath: null, truncated: true })
	})

	it("still returns the preview when the folder cannot be created", async () => {
		const file = path.join(tempDir, "file")
		await fs.writeFile(file, "")
		const interceptor = createInterceptor(path.join(file, "output"))

		interceptor.write("start\n" + "x".repeat(100_000))
		const result = await interceptor.finalize()

		expect(result.preview).toContain("start")
		expect(result).toMatchObject({ artifactPath: null, truncated: true })
	})
})
