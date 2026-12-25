import { PassThrough } from "stream"

import { PromptManager } from "../prompt-manager.js"
import { asMock } from "../../../../../src/__tests__/helpers/asMock.js"

function createPrompt() {
	const stdin = new PassThrough()
	const manager = new PromptManager({
		stdin: asMock<NodeJS.ReadStream>(stdin),
		stdout: asMock<NodeJS.WriteStream>(new PassThrough()),
	})
	return { stdin, manager }
}

describe("PromptManager", () => {
	it("returns a typed answer", async () => {
		const { stdin, manager } = createPrompt()
		const answer = manager.promptForInput("? ")
		stdin.write("hello\n")
		await expect(answer).resolves.toBe("hello")
	})

	it("rejects when the input ends without an answer", async () => {
		const { stdin, manager } = createPrompt()
		const answer = manager.promptForYesNo("? ")
		stdin.end()
		await expect(answer).rejects.toThrow("cancelled")
		expect(manager.isActive()).toBe(false)
	})

	it("accepts an answer and its line break in one chunk", async () => {
		const { stdin, manager } = createPrompt()
		const answer = manager.promptWithTimeout("? ", 5_000, "default")
		stdin.write("two\r\n")
		await expect(answer).resolves.toEqual({ value: "two", timedOut: false, cancelled: false })
	})
})
