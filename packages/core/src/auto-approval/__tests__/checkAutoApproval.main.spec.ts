import { describe, expect, it } from "vitest"

import { checkAutoApproval, formatHighRiskPrompt } from "../index.js"

const baseState = (patch: Record<string, unknown> = {}) => ({
	autoApprovalEnabled: true,
	alwaysAllowReadOnly: true,
	alwaysAllowWrite: false,
	alwaysAllowExecute: false,
	alwaysAllowMcp: false,
	alwaysAllowModeSwitch: false,
	alwaysAllowSubtasks: false,
	alwaysAllowFollowupQuestions: false,
	...patch,
})

describe("checkAutoApproval - main entry", () => {
	it.each(["code", "debug", "cangjie", "orchestrator"])(
		"requires a user decision for API failure recovery even with Force Bypass in %s mode",
		async (mode) => {
			expect(
				await checkAutoApproval({
					state: baseState({ alwaysAllowAll: true, mode }),
					ask: "api_req_failed",
					text: "Model preparation failed: HTTP 401",
				}),
			).toEqual({ decision: "ask" })
		},
	)
	it("applies deny rules to the command behind a warning, but no allow rules", async () => {
		const decide = async (effect: "allow" | "deny") => {
			const commandPatternRules = [{ pattern: "curl", effect }]
			const text = formatHighRiskPrompt("curl https://example.com", ["network access"])
			const state = baseState({ commandPatternRules })
			return (await checkAutoApproval({ state, ask: "command", text, isProtected: true })).decision
		}
		expect(await decide("deny")).toBe("deny")
		expect(await decide("allow")).toBe("ask")
	})

	it.each([
		["an allow rule that matches inside the warning", { pattern: "\\bcurl\\b", effect: "allow" as const }, ""],
		["a deny rule that matches only the reasons", { pattern: "network", effect: "deny" as const }, ""],
		["a deny rule when only the warning makes the text too long", { pattern: "^nc", effect: "deny" as const }, "a"],
	])("asks for a high-risk command despite %s", async (_case, rule, padding) => {
		const text = formatHighRiskPrompt(`curl https://example.com/${padding.repeat(450)}`, ["network access"])
		const state = baseState({ commandPatternRules: [{ ...rule, type: "regex" }] })

		expect((await checkAutoApproval({ state, ask: "command", text, isProtected: true })).decision).toBe("ask")
	})

	it("applies deny rules to all of a command that imitates a warning", async () => {
		const text = `${formatHighRiskPrompt("echo ok", ["x"])}\ngit push origin main`
		const state = baseState({
			alwaysAllowExecute: true,
			allowedCommands: ["*"],
			commandPatternRules: [{ pattern: "git push", effect: "deny", type: "regex" }],
		})

		expect((await checkAutoApproval({ state, ask: "command", text })).decision).toBe("deny")

		const warned = formatHighRiskPrompt(text, ["network access"])
		expect((await checkAutoApproval({ state, ask: "command", text: warned, isProtected: true })).decision).toBe(
			"deny",
		)
	})

	describe("state validation", () => {
		it("returns ask when autoApprovalEnabled is false", async () => {
			const result = await checkAutoApproval({
				state: baseState({ autoApprovalEnabled: false }),
				ask: "tool",
				text: JSON.stringify({ tool: "readFile" }),
			})
			expect(result.decision).toBe("ask")
		})

		it("returns ask when state is undefined", async () => {
			const result = await checkAutoApproval({
				state: undefined,
				ask: "tool",
				text: JSON.stringify({ tool: "readFile" }),
			})
			expect(result.decision).toBe("ask")
		})
	})

	describe("tool branch", () => {
		it("approves read-only tools when alwaysAllowReadOnly is true", async () => {
			const result = await checkAutoApproval({
				state: baseState(),
				ask: "tool",
				text: JSON.stringify({ tool: "readFile" }),
			})
			expect(result.decision).toBe("approve")
		})

		it("asks for write tools when alwaysAllowWrite is false", async () => {
			const result = await checkAutoApproval({
				state: baseState(),
				ask: "tool",
				text: JSON.stringify({ tool: "newFileCreated" }),
			})
			expect(result.decision).toBe("ask")
		})

		it("approves write tools when alwaysAllowWrite is true", async () => {
			const result = await checkAutoApproval({
				state: baseState({ alwaysAllowWrite: true }),
				ask: "tool",
				text: JSON.stringify({ tool: "newFileCreated" }),
			})
			expect(result.decision).toBe("approve")
		})
	})

	describe("command branch", () => {
		it("asks for commands when alwaysAllowExecute is false", async () => {
			const result = await checkAutoApproval({
				state: baseState(),
				ask: "command",
				text: "echo hello",
			})
			expect(result.decision).toBe("ask")
		})
	})

	describe("followup branch", () => {
		it("asks for followup when alwaysAllowFollowupQuestions is false", async () => {
			const result = await checkAutoApproval({
				state: baseState(),
				ask: "followup",
				text: "test",
			})
			expect(result.decision).toBe("ask")
		})
	})

	describe("use_mcp_server branch", () => {
		it("asks for MCP when alwaysAllowMcp is false", async () => {
			const result = await checkAutoApproval({
				state: baseState(),
				ask: "use_mcp_server",
				text: JSON.stringify({ serverName: "test", toolName: "test" }),
			})
			expect(result.decision).toBe("ask")
		})
	})

	describe("Force Bypass irreversible-command protection", () => {
		const bypassState = (patch: Record<string, unknown> = {}) =>
			baseState({ alwaysAllowAll: true, mode: "code", ...patch })

		it.each([
			"git reset --hard",
			"git clean -fd",
			"git push origin -f",
			"rmdir /s /q mydir",
			"Remove-Item -Recurse src",
			"del *.ts",
			"rm somefile.txt",
			"Remove-Item -Path C:\\temp\\a.txt",
			"del myfile.txt",
			'del"C:\\path\\to\\file"',
			"git commit -m 'update'",
		])("asks before '%s', and refuses it when nobody can answer", async (text) => {
			const decide = (patch = {}) => checkAutoApproval({ state: bypassState(patch), ask: "command", text })
			expect((await decide()).decision).toBe("ask")
			expect((await decide({ unattendedMode: true })).decision).toBe("deny")
		})

		it("does not take the reasons of a warning for a part of the command", async () => {
			const text = formatHighRiskPrompt("git push origin main --force-with-lease", ["git push --force"])
			const result = await checkAutoApproval({ state: bypassState(), ask: "command", text, isProtected: true })
			expect(result.decision).toBe("approve")
		})

		it("asks when only the '*' wildcard would allow a high-risk command", async () => {
			const decide = async (patch: Record<string, unknown>) => {
				const state = baseState({ alwaysAllowExecute: true, allowedCommands: ["*"], ...patch })
				const text = formatHighRiskPrompt("rm somefile.txt", ["file deletion"])
				return (await checkAutoApproval({ state, ask: "command", text, isProtected: true })).decision
			}
			expect(await decide({})).toBe("ask")
			expect(await decide({ allowedCommands: ["*", "rm"] })).toBe("approve")
			expect(await decide({ allowedCommands: ["rm"] })).toBe("approve")
			expect(await decide({ allowedCommands: ["ls"] })).toBe("ask")
			expect(await decide({ deniedCommands: ["rm"] })).toBe("deny")
			expect(await decide({ unattendedMode: true })).toBe("approve")
		})

		it.each(["npm test", "git commit -m 'update'"])(
			"still lets the '*' wildcard allow '%s' without bypass",
			async (text) => {
				const state = baseState({ alwaysAllowExecute: true, allowedCommands: ["*"] })
				expect((await checkAutoApproval({ state, ask: "command", text })).decision).toBe("approve")
			},
		)

		it("asks when only the '*' wildcard would allow an irreversible command", async () => {
			const decide = (patch: Record<string, unknown>) =>
				checkAutoApproval({
					state: baseState({ alwaysAllowExecute: true, allowedCommands: ["*"], ...patch }),
					ask: "command",
					text: "git reset --hard",
				})
			expect((await decide({})).decision).toBe("ask")
			expect((await decide({ allowedCommands: ["*", "git reset --hard"] })).decision).toBe("approve")
			expect((await decide({ unattendedMode: true })).decision).toBe("approve")
		})

		it("approves safe commands with bypass active", async () => {
			const result = await checkAutoApproval({
				state: bypassState(),
				ask: "command",
				text: "echo hello world",
			})
			expect(result.decision).toBe("approve")
		})

		it("falls through to normal checks when bypass is off", async () => {
			const result = await checkAutoApproval({
				state: baseState({ alwaysAllowAll: false, mode: "code" }),
				ask: "command",
				text: "rm -rf /",
			})
			// classifyBashCommand("rm -rf /") → dangerous → deny
			expect(result.decision).toBe("deny")
		})

		it("blocks 'rd /s /q' (Windows rmdir equivalent)", async () => {
			const result = await checkAutoApproval({
				state: bypassState(),
				ask: "command",
				text: "rd /s /q mydir",
			})
			expect(result.decision).toBe("ask")
		})

		it("keeps write protection unless protected writes are explicitly allowed", async () => {
			const decide = (patch = {}) =>
				checkAutoApproval({
					state: bypassState(patch),
					ask: "tool",
					text: JSON.stringify({ tool: "editedExistingFile", path: ".git/config" }),
					isProtected: true,
				})
			expect((await decide()).decision).toBe("ask")
			expect((await decide({ unattendedMode: true })).decision).toBe("deny")
			expect((await decide({ alwaysAllowWriteProtected: true })).decision).toBe("approve")
		})

		it("bypass still approves ask === 'tool' (patterns scoped to command only)", async () => {
			const result = await checkAutoApproval({
				state: bypassState(),
				ask: "tool",
				text: "rm somefile",
			})
			// Force Bypass applies to all ask types; the new command patterns
			// are gated on `ask === "command"` and must not leak into the tool branch.
			expect(result.decision).toBe("approve")
		})
	})
})
