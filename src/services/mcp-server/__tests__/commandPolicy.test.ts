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

	it.each([`${cjpm} build`, `"${cjpm}" build`])("does not run the denied SDK command %s", (command) => {
		expect(getCommandPolicyError(command, ["git log"], [cjpm])).toBeDefined()
	})

	it.each([";whoami", " && whoami", '\\";whoami;\\"'])("does not run an SDK program followed by %s", (rest) => {
		expect(getCommandPolicyError(`${cjpm} build${rest}`, ["git log"])).toBeDefined()
	})
})
