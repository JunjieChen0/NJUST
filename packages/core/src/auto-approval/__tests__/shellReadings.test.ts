import { describe, expect, it } from "vitest"

import { getCommandDecision } from "../commands.js"

const ALLOWED = ["git log", "git diff", "git show", "cd", "npm test"]
const decide = (command: string, platform: NodeJS.Platform, allowed = ALLOWED, denied: string[] = []) =>
	getCommandDecision(command, allowed, denied, platform)

describe("getCommandDecision shell quoting", () => {
	it.each([
		String.raw`git log \" ; whoami ; \"`,
		`git log '"' ; whoami ; '"'`,
		"git log a#b ; whoami",
		"git log # & whoami",
		"git log $[ ; whoami ; ]",
		`git log "\ngit log " ; whoami ; "`,
		`git log $'\\'' ; whoami ; ''`,
		`git log '\\'' ; whoami ; '`,
		`git log "$(whoami)"`,
		"git log (whoami)",
	])("asks on every platform: %s", (command) => {
		expect(decide(command, "linux")).toBe("ask_user")
		expect(decide(command, "win32")).toBe("ask_user")
	})

	it.each([
		String.raw`git log \& whoami`,
		"git log 'a & whoami'",
		`git log ^" & whoami & "`,
		'git log "x%CMDCMDLINE:~30,1% & whoami & rem "',
		'git log "a \u201d ; whoami ; \u201c "',
		'git log "a`" ; whoami ; "',
		'git log <# " #> ; whoami ; <# " #>',
	])("asks on Windows: %s", (command) => {
		expect(decide(command, "win32")).toBe("ask_user")
	})

	it.each([
		"git log --oneline -20",
		"git log && git diff",
		"cd src && npm test",
		String.raw`cd src\core && npm test`,
		`git log --format="%h|%an|%s"`,
		'git log --grep="a & b"',
		"git diff stash@{0}",
		"git log 2>&1",
		"npm test 2>&1 && git log",
	])("still approves on every platform: %s", (command) => {
		expect(decide(command, "linux")).toBe("auto_approve")
		expect(decide(command, "win32")).toBe("auto_approve")
	})

	it("still approves single-quoted separators where only POSIX shells run", () => {
		expect(decide("git log --format='%h|%s'", "linux")).toBe("auto_approve")
		expect(decide("git log --format='%h|%s'", "win32")).toBe("ask_user")
	})

	it("keeps approving everything for * unless a denied command may be hidden", () => {
		const hidden = String.raw`echo \" ; rm x ; \"`
		expect(decide(hidden, "linux", ["*"])).toBe("auto_approve")
		expect(decide(hidden, "linux", ["*"], ["rm"])).toBe("ask_user")
	})
})
