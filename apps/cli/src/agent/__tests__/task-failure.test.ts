import type { ClineMessage } from "@njust-ai/types"

import { getTaskFailure, isUnattendedRetryAsk } from "../task-failure.js"

const message = (fields: Partial<ClineMessage>): ClineMessage => ({ id: "1", ts: 1, type: "say", ...fields })
const retryDelayed = message({ say: "api_req_retry_delayed", text: "503\nRetrying in 5 seconds", partial: true })
const retryAsk = message({ type: "ask", ask: "api_req_failed", text: "401" })

describe("getTaskFailure", () => {
	it("treats an automatic retry as a failure only with exitOnError", () => {
		expect(getTaskFailure(retryDelayed, { exitOnError: true })?.message).toBe("503")
		expect(getTaskFailure(retryDelayed, { nonInteractive: true })).toBeUndefined()
	})

	it("treats a retry question as a failure when nobody answers it", () => {
		expect(getTaskFailure(retryAsk, { nonInteractive: true })?.message).toBe("401")
		expect(getTaskFailure(retryAsk, {})).toBeUndefined()
		expect(isUnattendedRetryAsk({ ...retryAsk, partial: true }, { nonInteractive: true })).toBe(false)
	})

	it("ends the run at the mistake limit when nobody can give guidance", () => {
		const limit = message({ type: "ask", ask: "mistake_limit_reached", text: "Try another way" })
		expect(getTaskFailure(limit, { isUnattended: true })?.message).toBe("Mistake limit reached: Try another way")
		expect(getTaskFailure({ ...limit, partial: true }, { isUnattended: true })).toBeUndefined()
		expect(getTaskFailure(limit, { nonInteractive: true, exitOnError: true })).toBeUndefined()
	})

	it("treats an unexpected end of the task as a failure", () => {
		const ended = message({ say: "error", text: "Task ended unexpectedly: crash" })
		expect(getTaskFailure(ended, {})?.message).toBe("Task ended unexpectedly: crash")
		expect(getTaskFailure(message({ say: "error", text: "tool failed" }), {})).toBeUndefined()
	})
})
