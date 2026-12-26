import type { ClineMessage } from "@njust-ai/types"

import { act, renderHook } from "@/utils/test-utils"

import { usePromptHistory } from "../hooks/usePromptHistory"

const feedback = (ts: number, text: string): ClineMessage => ({
	id: `${ts}`,
	ts,
	type: "say",
	say: "user_feedback",
	text,
})
const reply = (ts: number, text: string): ClineMessage => ({ id: `${ts}`, ts, type: "say", say: "text", text })

const setup = (clineMessages: ClineMessage[]) =>
	renderHook(
		(props: { clineMessages: ClineMessage[] }) =>
			usePromptHistory({ ...props, taskHistory: [], cwd: "/w", inputValue: "", setInputValue: vi.fn() }),
		{ initialProps: { clineMessages } },
	)

describe("usePromptHistory", () => {
	it("keeps the position and the draft while a reply is streaming", () => {
		const { result, rerender } = setup([feedback(1, "first")])
		act(() => {
			result.current.setHistoryIndex(0)
			result.current.setTempInput("draft")
		})

		rerender({ clineMessages: [feedback(1, "first"), reply(2, "streaming")] })

		expect(result.current.historyIndex).toBe(0)
		expect(result.current.tempInput).toBe("draft")
	})

	it("starts over when the prompts change", () => {
		const { result, rerender } = setup([feedback(1, "first")])
		act(() => result.current.setHistoryIndex(0))

		rerender({ clineMessages: [feedback(1, "first"), feedback(2, "second")] })

		expect(result.current.historyIndex).toBe(-1)
		expect(result.current.promptHistory).toEqual(["second", "first"])
	})
})
