import { fireEvent, render, screen } from "@/utils/test-utils"

import { QueuedMessages } from "../QueuedMessages"

vi.mock("../Mention", () => ({ Mention: ({ text }: { text: string }) => <span>{text}</span> }))

describe("QueuedMessages", () => {
	it("leaves the cursor where the user is typing", () => {
		render(
			<QueuedMessages
				queue={[{ id: "1", timestamp: 1, text: "hello world" }]}
				onRemove={vi.fn()}
				onUpdate={vi.fn()}
			/>,
		)
		fireEvent.click(screen.getByText("hello world"))
		const textarea = screen.getByRole<HTMLTextAreaElement>("textbox")
		expect(textarea.selectionStart).toBe("hello world".length)

		fireEvent.change(textarea, { target: { value: "hello, world", selectionStart: 6, selectionEnd: 6 } })

		expect(textarea.selectionStart).toBe(6)
	})
})
