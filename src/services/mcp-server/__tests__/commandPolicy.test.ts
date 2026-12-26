import { describe, expect, it } from "vitest"

import { getCommandPolicyError } from "../commandPolicy"

describe("getCommandPolicyError", () => {
	it("has nothing to check without any list", () => {
		expect(getCommandPolicyError("npm test")).toBeUndefined()
	})

	it("allows only allowed commands", () => {
		expect(getCommandPolicyError("git log -1", ["git log"])).toBeUndefined()
		expect(getCommandPolicyError("npm test", ["git log"])).toContain("njust-ai.allowedCommands")
		expect(getCommandPolicyError("git log -1", ["git log"], ["git"])).toBeUndefined()
		expect(getCommandPolicyError("git push", ["git log"], ["git"])).toContain("denied by policy")
	})

	it.each(["cjpm build", "/sdk/cangjie/bin/cjpm build", "D:/cangjie/bin/cjpm build"])(
		"runs the SDK command %s only when it is allowed",
		(command) => {
			expect(getCommandPolicyError(command, ["git log"])).toContain("njust-ai.allowedCommands")
			expect(getCommandPolicyError(command, [command.split(" ")[0]!])).toBeUndefined()
		},
	)
})
