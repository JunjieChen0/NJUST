// Runs the real ripgrep binary: whether a glob can surface a hidden secret file
// depends on ripgrep itself, which the mocked executor tests cannot show.

import * as fs from "fs/promises"
import { existsSync } from "fs"
import * as os from "os"
import * as path from "path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { appRoot } = vi.hoisted(() => ({ appRoot: `${process.cwd()}/../apps/cli` }))

vi.mock("vscode", async (importOriginal) => ({
	...(await importOriginal<typeof import("vscode")>()),
	env: { appRoot },
}))

import { createAuthContext } from "../auth-context"
import { executeDeferredToolCall } from "../executeDeferredToolCall"

const rgBinary = path.join(appRoot, "node_modules/@vscode/ripgrep/bin", process.platform === "win32" ? "rg.exe" : "rg")

describe.skipIf(!existsSync(rgBinary))("deferred search_files with real ripgrep", () => {
	let workspace: string

	beforeEach(async () => {
		workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "deferred-search-")))
		await fs.writeFile(path.join(workspace, ".env"), "API_KEY=dummy-secret\n")
		await fs.writeFile(path.join(workspace, "app.ts"), "const API_KEY = process.env.API_KEY\n")
	})

	afterEach(async () => {
		await fs.rm(workspace, { recursive: true, force: true })
	})

	const search = (filePattern: string) =>
		executeDeferredToolCall(
			workspace,
			{
				call_id: "c1",
				tool: "search_files",
				arguments: { path: ".", regex: "API_KEY", file_pattern: filePattern },
			},
			createAuthContext("test-profile", "api-key"),
			{ taskId: "t1" },
		)

	it.each([".env", ".e*", "*"])("never returns secrets for file_pattern %s", async (filePattern) => {
		const result = await search(filePattern)

		expect(result.is_error).toBe(false)
		expect(result.content).not.toContain("dummy-secret")
	})

	it("still returns matches from ordinary files", async () => {
		expect((await search("*")).content).toContain("process.env.API_KEY")
	})
})
