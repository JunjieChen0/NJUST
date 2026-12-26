import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { getCommands } from "../commands"

describe("getCommands with real links", () => {
	let root: string
	beforeEach(async () => {
		root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "linked-commands-")))
	})
	afterEach(() => fs.rm(root, { recursive: true, force: true }))

	// Creating links to files needs extra rights on Windows.
	it.skipIf(process.platform === "win32")(
		"names the link in the commands folder when it points to another link",
		async () => {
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
		},
	)

	it.each([
		["is itself a link", ".njust_ai/commands"],
		["contains a linked folder", ".njust_ai/commands/team"],
	])("marks the commands of others when the commands folder %s", async (_case, link) => {
		const shared = path.join(root, "shared")
		await fs.mkdir(shared)
		await fs.writeFile(path.join(shared, "deploy.md"), "text")
		await fs.mkdir(path.dirname(path.join(root, link)), { recursive: true })
		await fs.symlink(shared, path.join(root, link), "junction")

		const command = (await getCommands(root)).find(({ source }) => source === "project")

		expect(command).toMatchObject({ name: "deploy", isInLinkedFolder: true })
	})
})
