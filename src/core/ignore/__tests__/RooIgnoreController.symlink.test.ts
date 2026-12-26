import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"

vi.mock("vscode", () => ({
	workspace: {
		createFileSystemWatcher: () => ({
			onDidChange: () => ({ dispose: vi.fn() }),
			onDidCreate: () => ({ dispose: vi.fn() }),
			onDidDelete: () => ({ dispose: vi.fn() }),
			dispose: vi.fn(),
		}),
	},
	RelativePattern: class {},
}))

import { RooIgnoreController } from "../RooIgnoreController"

describe("RooIgnoreController in a workspace opened through a link", () => {
	let tempDir: string
	let linkedWorkspace: string

	beforeEach(async () => {
		tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rooignore-link-"))
		const realWorkspace = path.join(tempDir, "real")
		linkedWorkspace = path.join(tempDir, "link")
		await fs.mkdir(path.join(realWorkspace, "secrets"), { recursive: true })
		await fs.writeFile(path.join(realWorkspace, ".rooignore"), "secrets/\n")
		await fs.writeFile(path.join(realWorkspace, "secrets", "key.txt"), "x")
		await fs.writeFile(path.join(realWorkspace, "open.txt"), "x")
		await fs.symlink(realWorkspace, linkedWorkspace, "junction")
	})

	afterEach(async () => {
		await fs.rm(tempDir, { recursive: true, force: true })
	})

	it("still blocks ignored files", async () => {
		const controller = new RooIgnoreController(linkedWorkspace)
		await controller.initialize()

		expect(controller.validateAccess("secrets/key.txt")).toBe(false)
		expect(controller.validateAccess(path.join(linkedWorkspace, "secrets", "key.txt"))).toBe(false)
		expect(controller.validateAccess(path.join(tempDir, "real", "secrets", "key.txt"))).toBe(false)
		expect(controller.validateAccess("open.txt")).toBe(true)
		expect(controller.validateAccess(".")).toBe(true)
		expect(controller.validateCommand("grep -r foo .")).toBeUndefined()
		controller.dispose()
	})

	it("blocks an ignored name that links out of the workspace", async () => {
		const outside = path.join(tempDir, "outside")
		await fs.mkdir(outside)
		await fs.writeFile(path.join(outside, "key.txt"), "x")
		await fs.writeFile(path.join(tempDir, "real", ".rooignore"), "secrets/\nvault/\n")
		await fs.symlink(outside, path.join(tempDir, "real", "vault"), "junction")
		const controller = new RooIgnoreController(path.join(tempDir, "real"))
		await controller.initialize()

		expect(controller.validateAccess("vault/key.txt")).toBe(false)
		controller.dispose()
	})
})
