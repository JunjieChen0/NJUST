import type { ClineMessage } from "@njust-ai/types"

import { act, fireEvent, render, screen } from "@/utils/test-utils"
import { vscode } from "@src/utils/vscode"

import FileChangesPanel from "../FileChangesPanel"

vi.mock("@src/utils/vscode", () => ({ vscode: { postMessage: vi.fn() } }))
vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
	initReactI18next: { type: "3rdParty", init: () => {} },
}))
vi.mock("../../common/CodeAccordion", () => ({
	default: ({
		path,
		isExpanded,
		onToggleExpand,
	}: {
		path: string
		isExpanded: boolean
		onToggleExpand: () => void
	}) => (
		<button data-testid="file-row" data-expanded={isExpanded} onClick={onToggleExpand}>
			{path}
		</button>
	),
}))

const task = (ts: number): ClineMessage => ({ id: `${ts}`, ts, type: "say", say: "text", text: "task" })
const edit = (ts: number): ClineMessage => ({
	id: `${ts}`,
	ts,
	type: "ask",
	ask: "tool",
	isAnswered: true,
	text: JSON.stringify({ tool: "appliedDiff", path: "a.ts", diff: "+x", originalContent: "old" }),
})
const reads = () =>
	vi.mocked(vscode.postMessage).mock.calls.filter(([message]) => message.type === "readFileContent").length
const lastRequestId = () =>
	vi
		.mocked(vscode.postMessage)
		.mock.calls.map(([message]) => message)
		.findLast(({ type }) => type === "readFileContent")?.requestId
const answerRead = (requestId = lastRequestId()) =>
	act(() => {
		window.dispatchEvent(
			new MessageEvent("message", {
				data: { type: "fileContent", requestId, fileContent: { path: "a.ts", content: "new" } },
			}),
		)
	})

describe("FileChangesPanel", () => {
	beforeEach(() => vi.clearAllMocks())

	it("keeps a file open during a task, reads it again after each message, and closes it with the task", () => {
		const { rerender } = render(<FileChangesPanel clineMessages={[task(1), edit(2)]} />)
		fireEvent.click(screen.getByText("chat:fileChangesInConversation.header"))
		fireEvent.click(screen.getByTestId("file-row"))
		answerRead()
		expect(reads()).toBe(1)

		rerender(<FileChangesPanel clineMessages={[task(1), edit(2), task(3)]} />)
		expect(screen.getByTestId("file-row")).toHaveAttribute("data-expanded", "true")
		// An edit is listed before the file is written; the next message comes after that
		expect(reads()).toBe(2)

		rerender(<FileChangesPanel clineMessages={[task(1), edit(2), task(3), edit(4)]} />)
		expect(screen.getByTestId("file-row")).toHaveAttribute("data-expanded", "true")
		expect(reads()).toBe(3)

		rerender(<FileChangesPanel clineMessages={[task(9), edit(10)]} />)
		expect(screen.getByTestId("file-row")).toHaveAttribute("data-expanded", "false")
	})

	it("ignores content that was read before the last edit", () => {
		const { rerender } = render(<FileChangesPanel clineMessages={[task(1), edit(2)]} />)
		fireEvent.click(screen.getByText("chat:fileChangesInConversation.header"))
		fireEvent.click(screen.getByTestId("file-row"))
		const outdated = lastRequestId()
		fireEvent.click(screen.getByTestId("file-row"))
		rerender(<FileChangesPanel clineMessages={[task(1), edit(2), edit(3)]} />)
		answerRead(outdated)

		fireEvent.click(screen.getByTestId("file-row"))

		expect(reads()).toBe(2)
	})
})
