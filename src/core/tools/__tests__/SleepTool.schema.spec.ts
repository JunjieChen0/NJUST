import { describe, it, expect } from "vitest"
import { asMock } from "../../../__tests__/helpers/asMock"
import type { Task } from "../../task/Task"
import type { ToolCallbacks } from "../BaseTool"
import { sleepTool } from "../SleepTool"

describe("SleepTool schema", () => {
	it("passes with valid input", () => {
		const result = sleepTool.inputSchema.safeParse({ seconds: 5 })
		expect(result.success).toBe(true)
	})

	it("fails when required fields are missing", () => {
		const result = sleepTool.inputSchema.safeParse({})
		expect(result.success).toBe(false)
	})

	it("fails with wrong type", () => {
		const result = sleepTool.inputSchema.safeParse({ seconds: "five" })
		expect(result.success).toBe(false)
	})

	it("fails with negative number", () => {
		const result = sleepTool.inputSchema.safeParse({ seconds: -1 })
		expect(result.success).toBe(false)
	})

	it("stops waiting when the task is cancelled", async () => {
		const toolAbortController = new AbortController()
		const handleError = vi.fn()
		const running = sleepTool.execute(
			{ seconds: 300 },
			asMock<Task>({ toolAbortController }),
			asMock<ToolCallbacks>({ pushToolResult: vi.fn(), handleError }),
		)
		toolAbortController.abort()
		await running
		expect(handleError).toHaveBeenCalledWith("sleeping", expect.objectContaining({ name: "AbortError" }))
	})
})
