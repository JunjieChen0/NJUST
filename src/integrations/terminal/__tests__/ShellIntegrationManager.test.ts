import * as fs from "fs"
import * as path from "path"

vi.mock("vscode", () => ({ env: { appRoot: "/vscode" } }))
vi.mock("@njust-ai/telemetry", () => ({ TelemetryService: { reportError: vi.fn() } }))

import { ShellIntegrationManager } from "../ShellIntegrationManager"

describe("ShellIntegrationManager.zshInitTmpDir", () => {
	const originalZdotdir = process.env.ZDOTDIR

	afterEach(() => {
		if (originalZdotdir === undefined) delete process.env.ZDOTDIR
		else process.env.ZDOTDIR = originalZdotdir
		vi.unstubAllEnvs()
	})

	it("writes .zshrc before returning, and cleans it up", () => {
		process.env.ZDOTDIR = "/home/user/zsh"
		const env: Record<string, string> = {}

		const dir = ShellIntegrationManager.zshInitTmpDir(env)!

		expect(fs.readFileSync(path.join(dir, ".zshrc"), "utf8")).toContain("ZDOTDIR=${NJUST_AI_ZDOTDIR:-$HOME}")
		expect(env.NJUST_AI_ZDOTDIR).toBe("/home/user/zsh")

		ShellIntegrationManager.terminalTmpDirs.set(1, dir)
		expect(ShellIntegrationManager.zshCleanupTmpDir(1)).toBe(true)
		expect(fs.existsSync(dir)).toBe(false)
	})

	it("returns undefined and leaves the environment alone when the directory cannot be created", () => {
		for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, path.join(__dirname, "missing-directory"))
		process.env.ZDOTDIR = "/home/user/zsh"
		const env: Record<string, string> = {}

		expect(ShellIntegrationManager.zshInitTmpDir(env)).toBeUndefined()
		expect(env).toEqual({})
	})
})
