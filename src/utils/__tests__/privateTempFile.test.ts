import * as fs from "fs/promises"
import * as path from "path"

import { afterEach, describe, expect, it } from "vitest"

import { writePrivateTempFile } from "../privateTempFile"

describe("writePrivateTempFile", () => {
	const directories: string[] = []

	const write = async (name: string, content: string) => {
		const filePath = await writePrivateTempFile(name, content)
		directories.push(path.dirname(filePath))
		return filePath
	}

	afterEach(async () => {
		await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })))
	})

	it("writes the content under the given name", async () => {
		const filePath = await write("report.json", "{}")

		expect(path.basename(filePath)).toBe("report.json")
		await expect(fs.readFile(filePath, "utf8")).resolves.toBe("{}")
	})

	it("uses a new directory every time, so the path cannot be prepared in advance", async () => {
		const first = await write("report.json", "1")
		const second = await write("report.json", "2")

		expect(first).not.toBe(second)
	})

	it.skipIf(process.platform === "win32")("denies access to other users", async () => {
		const filePath = await write("report.json", "{}")

		expect((await fs.stat(filePath)).mode & 0o077).toBe(0)
		expect((await fs.stat(path.dirname(filePath))).mode & 0o077).toBe(0)
	})
})
