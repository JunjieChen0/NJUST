import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { getCommands } from "../commands"

// Creating links to files needs extra rights on Windows.
describe.skipIf(process.platform === "win32")("getCommands with real links", () => {
	let root: string
	beforeEach(async () => {
		root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "linked-commands-")))
	})
	afterEach(() => fs.rm(root, { recursive: true, force: true }))

	it("names the link in the commands folder when it points to another link", async () => {
		const commands = path.join(root, ".njust_ai", "commands")
		await fs.mkdir(commands, { recursive: true })
		await fs.writeFile(path.join(root, "real.md"), "text")
		await fs.symlink(path.join(root, "real.md"), path.join(root, "middle.md"))
		await fs.symlink(path.join(root, "middle.md"), path.join(commands, "first.md"))

		const command = (await getCommands(root)).find(({ source }) => source === "project")

		expect(command).toMatchObject({
			name: "first",
			filePath: path.join(root, "real.md"),
			linkPath: path.join(commands, "first.md"),
		})
	})
})
