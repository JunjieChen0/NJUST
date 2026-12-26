import * as path from "path"

import { beforeEach, describe, expect, it, vi } from "vitest"

import { detectCangjieHome } from "../../cangjie-lsp/cangjieToolUtils"
import { getCommandPolicyError } from "../commandPolicy"

vi.mock("../../cangjie-lsp/cangjieToolUtils", () => ({ detectCangjieHome: vi.fn() }))

const home = path.resolve("/sdk/cangjie")
const cjpm = path.join(home, "bin", "cjpm")

describe("getCommandPolicyError", () => {
	beforeEach(() => vi.mocked(detectCangjieHome).mockReturnValue(home))

	it("has nothing to check without any list", () => {
		expect(getCommandPolicyError("npm test")).toBeUndefined()
	})

	it("allows only allowed commands", () => {
		expect(getCommandPolicyError("git log -1", ["git log"])).toBeUndefined()
		expect(getCommandPolicyError("npm test", ["git log"])).toContain("njust-ai.allowedCommands")
		expect(getCommandPolicyError("git log -1", ["git log"], ["git"])).toBeUndefined()
		expect(getCommandPolicyError("git push", ["git log"], ["git"])).toContain("denied by policy")
	})

	it("allows a single program of the Cangjie SDK, also with quotes", () => {
		expect(getCommandPolicyError(`${cjpm} build`, ["git log"])).toBeUndefined()
		expect(getCommandPolicyError(`"${cjpm}" build`, ["git log"])).toBeUndefined()
	})

	it.skipIf(process.platform === "win32")("does not take arguments that the shell changes", () => {
		expect(getCommandPolicyError(`${cjpm} build /etc/passwd`, ["git log"])).toBeUndefined()
		expect(getCommandPolicyError(`${cjpm} build /etc/pass\\wd`, ["git log"])).toBeDefined()
	})

	it.runIf(process.platform === "win32")("does not take a quoted path with both kinds of separators", () => {
		vi.mocked(detectCangjieHome).mockReturnValue("\\\\server\\sdk\\cangjie")
		expect(getCommandPolicyError('"\\\\server\\sdk\\cangjie\\bin\\cjpm" build', ["git log"])).toBeUndefined()
		expect(getCommandPolicyError('"\\\\server/sdk/cangjie/bin/cjpm" build', ["git log"])).toBeDefined()
	})

	it("still allows other SDK programs when one is denied", () => {
		expect(
			getCommandPolicyError(
				`${path.join(home, "bin", "cjc")} a.cj`,
				["git log"],
				["cjpm", "sdk", "cjcov", "gjie"],
			),
		).toBeUndefined()
	})

	it("finds the SDK when its folder is configured with a separator at the end", () => {
		vi.mocked(detectCangjieHome).mockReturnValue(home + path.sep)
		expect(getCommandPolicyError(`${cjpm} build --target-dir=out/a`, ["git log"])).toBeUndefined()
	})

	it("allows an SDK in a folder with spaces, brackets and other letters", () => {
		vi.mocked(detectCangjieHome).mockReturnValue(path.resolve("/Program Files (x86)/仓颉"))
		const program = path.resolve("/Program Files (x86)/仓颉/bin/cjpm")
		expect(getCommandPolicyError(`"${program}" build`, ["git log"])).toBeUndefined()
		expect(getCommandPolicyError(`"${program}" build`, ["git log"], [program])).toBeDefined()
	})

	it.each([
		[`${cjpm} build`, cjpm],
		[`"${cjpm}"  build`, `${cjpm} build`],
		[`${cjpm}.exe build`, cjpm],
		[`${cjpm} build`, "cjpm build"],
		[`"${cjpm}" build --target-dir=out/../build`, "cjpm"],
		[`"${cjpm}" build --target-dir=out/../build`, cjpm],
		[`${cjpm} build`, "cjpm.exe"],
		[`${cjpm} build`, `"${cjpm}.exe" build`],
		[`"${cjpm}" build`, home],
		[`"${cjpm}" build`, "*"],
		[`${path.join(home, "bin", "CJPM")} build`, "cjpm"],
	])("does not run %s when %s is denied", (command, denied) => {
		expect(getCommandPolicyError(command, ["git log"], [denied])).toBeDefined()
	})

	it.each([
		`${cjpm} build;whoami`,
		`${cjpm} build && whoami`,
		`${cjpm} (whoami)`,
		`${cjpm} @(whoami)`,
		`${cjpm} "a" $HOME`,
		`${cjpm} %PATH%`,
		`${cjpm}\nwhoami`,
		`"${home}/bin"/../../../usr/bin/python3`,
		`${home}/".."/".."/usr/bin/python3`,
		`${home}/$_x/../../usr/bin/python3`,
		`${home}/^.^./^.^./python3`,
		`${home}/\\../\\../usr/bin/python3`,
		`${home}/.\\./python3`,
		`${home}2/bin/cjpm build`,
		`${path.join(home, "bin")},x${path.sep}cjpm build`,
		`${home}${path.sep}.${path.sep}bin${path.sep}cjpm build`,
		`${home}${path.sep}${path.sep}bin${path.sep}cjpm build`,
		`${home}\\\\.\\.\\\\Windows\\System32\\whoami.exe`,
		`${home}\\_evil\\\\payload.exe`,
		// Without a drive, Windows looks on the drive of the workspace.
		...(process.platform === "win32" ? ["\\sdk\\cangjie\\bin\\cjpm build", "/sdk/cangjie/bin/cjpm build"] : []),
		"cjpm build",
		"python3 -c 1",
	])("does not take %s for a plain SDK command", (command) => {
		expect(getCommandPolicyError(command, ["git log"])).toBeDefined()
	})
})
