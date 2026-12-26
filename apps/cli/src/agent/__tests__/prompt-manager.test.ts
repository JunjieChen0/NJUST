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

	it("does not wait for input that has already ended", async () => {
		const { stdin, manager } = createPrompt()
		const first = manager.promptForInput("? ")
		stdin.end()
		await expect(first).rejects.toThrow("cancelled")

		await expect(manager.promptForInput("? ")).rejects.toThrow("cancelled")
		await expect(manager.promptWithTimeout("? ", 5_000, "default")).resolves.toEqual({
			value: "default",
			timedOut: false,
			cancelled: true,
		})
	})

	it.each([
		["two", { value: "two", timedOut: false, cancelled: false }],
		["", { value: "default", timedOut: false, cancelled: true }],
	])("ends a timed prompt when the input ends after %j", async (typed, expected) => {
		const { stdin, manager } = createPrompt()
		const answer = manager.promptWithTimeout("? ", 60_000, "default")
		stdin.end(typed)
		await expect(answer).resolves.toEqual(expected)
	})

	it("accepts an answer and its line break in one chunk", async () => {
		const { stdin, manager } = createPrompt()
		const answer = manager.promptWithTimeout("? ", 5_000, "default")
		stdin.write("two\r\n")
		await expect(answer).resolves.toEqual({ value: "two", timedOut: false, cancelled: false })
	})
})
