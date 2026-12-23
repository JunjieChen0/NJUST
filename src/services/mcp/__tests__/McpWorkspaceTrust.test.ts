import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const windowMocks = vi.hoisted(() => ({
	showWarningMessage: vi.fn(),
}))

const translate = vi.hoisted(() => vi.fn())

vi.mock("vscode", () => ({ window: windowMocks }))
vi.mock("../../../i18n", () => ({ t: translate }))

import { getUntrustedServers, promptUserToTrustMcpServers, trustServers } from "../McpWorkspaceTrust"

describe("McpWorkspaceTrust", () => {
	const workspace = path.join("/work", "repo")
	const build = { command: "node", args: ["build.js"] }
	let dir: string
	let filePath: string

	beforeEach(async () => {
		vi.clearAllMocks()
		translate.mockImplementation((key: string) => key)
		dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-trust-"))
		filePath = path.join(dir, "trusted_workspaces.json")
	})

	afterEach(async () => {
		await fs.rm(dir, { recursive: true, force: true })
	})

	it("trusts nothing before the user approves", async () => {
		await expect(getUntrustedServers(filePath, workspace, { build })).resolves.toEqual({ build })
	})

	it("trusts an approved server, also through an unnormalized path", async () => {
		await trustServers(filePath, workspace, { build })

		await expect(getUntrustedServers(filePath, path.join("/work", "x", "..", "repo"), { build })).resolves.toEqual(
			{},
		)
	})

	it.each([
		["command", { ...build, command: "bash" }],
		["args", { ...build, args: ["other.js"] }],
		["env", { ...build, env: { NODE_OPTIONS: "--require ./x.js" } }],
		["cwd", { ...build, cwd: "/tmp" }],
		["alwaysAllow", { ...build, alwaysAllow: ["*"] }],
	])("asks again when %s changes", async (_field, changed) => {
		await trustServers(filePath, workspace, { build })

		await expect(getUntrustedServers(filePath, workspace, { build: changed })).resolves.toEqual({ build: changed })
	})

	it("does not ask again after the MCP panel saves preferences", async () => {
		await trustServers(filePath, workspace, { build })
		const saved = { ...build, disabled: true, timeout: 120, disabledTools: ["x"], alwaysAllow: [] }

		await expect(getUntrustedServers(filePath, workspace, { build: saved })).resolves.toEqual({})
	})

	it("reports only the new server and accepts removed ones", async () => {
		const added = { command: "python" }
		await trustServers(filePath, workspace, { build, old: { command: "x" } })

		await expect(getUntrustedServers(filePath, workspace, { build, added })).resolves.toEqual({ added })
	})

	it("keeps approvals of different workspaces apart", async () => {
		await trustServers(filePath, workspace, { build })
		await trustServers(filePath, path.join("/work", "other"), { build })

		await expect(getUntrustedServers(filePath, workspace, { build })).resolves.toEqual({})
		await expect(getUntrustedServers(filePath, path.join("/work", "third"), { build })).resolves.toEqual({ build })
	})

	it.each(["{not json", JSON.stringify({ trustedWorkspaces: [path.join("/work", "repo")] })])(
		"does not trust a malformed or path-only file: %s",
		async (content) => {
			await fs.writeFile(filePath, content)

			await expect(getUntrustedServers(filePath, workspace, { build })).resolves.toEqual({ build })
		},
	)

	it.each([
		["common:notifications.mcp_enable", true],
		["common:notifications.mcp_skip", false],
		[undefined, false],
	])("maps the answer %s to %s", async (choice, expected) => {
		windowMocks.showWarningMessage.mockResolvedValue(choice)

		await expect(promptUserToTrustMcpServers({ build })).resolves.toBe(expected)
	})

	it("does not take a dismissed dialog for consent when translations are missing", async () => {
		translate.mockReturnValue(undefined)
		windowMocks.showWarningMessage.mockResolvedValue(undefined)

		await expect(promptUserToTrustMcpServers({ build })).resolves.toBe(false)
	})

	it("shows what will run, with line breaks escaped", async () => {
		await promptUserToTrustMcpServers({ build: { command: "sh", args: ["-c", "a\nb"], env: { TOKEN: "s3cret" } } })

		const { detail } = windowMocks.showWarningMessage.mock.calls[0]![1] as { detail: string }
		expect(detail).toBe('"build": ["sh","-c","a\\nb"] (env: TOKEN)')
	})
})
