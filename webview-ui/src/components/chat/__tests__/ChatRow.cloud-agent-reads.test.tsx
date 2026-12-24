import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it, vi } from "vitest"

import type { ClineMessage, ClineSayTool } from "@njust-ai/types"

import { render } from "@/utils/test-utils"
import { ExtensionStateContextProvider } from "@src/context/ExtensionStateContext"

import { ChatRowContent } from "../ChatRow"

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
	Trans: ({ i18nKey, values }: { i18nKey: string; values?: { regex?: string } }) => (
		<>{`${i18nKey} ${values?.regex ?? ""}`}</>
	),
	initReactI18next: { type: "3rdParty", init: () => {} },
}))

function renderApproval(tool: { tool: string }) {
	const message: ClineMessage = {
		type: "ask",
		ask: "tool",
		id: "approval",
		ts: 1,
		text: JSON.stringify({ ...tool, source: "cloud-agent" }),
		partial: false,
	}
	return render(
		<ExtensionStateContextProvider>
			<QueryClientProvider client={new QueryClient()}>
				<ChatRowContent
					message={message}
					isExpanded={false}
					isLast={false}
					isStreaming={false}
					onToggleExpand={vi.fn()}
					onSuggestionClick={vi.fn()}
					onBatchFileResponse={vi.fn()}
					onFollowUpUnmount={vi.fn()}
					isFollowUpAnswered={false}
				/>
			</QueryClientProvider>
		</ExtensionStateContextProvider>,
	)
}

describe("ChatRow - Cloud Agent read approvals", () => {
	it.each<[ClineSayTool, string[]]>([
		[{ tool: "readFile", path: "src/a.ts" }, ["fileOperations.wantsToRead", "src/a.ts"]],
		[{ tool: "listFilesTopLevel", path: "src" }, ["directoryOperations.wantsToViewTopLevel", "src"]],
		[{ tool: "listFilesRecursive", path: "src" }, ["directoryOperations.wantsToViewRecursive", "src"]],
		[
			{ tool: "searchFiles", path: "src", regex: "KEY", filePattern: "*.ts" },
			["directoryOperations.wantsToSearch", "KEY", "src/(*.ts)"],
		],
	])("shows what %j will access", (tool, expected) => {
		const { container } = renderApproval(tool)
		for (const text of expected) {
			expect(container.textContent).toContain(text)
		}
	})
})

describe("ChatRow - approvals without a dedicated layout", () => {
	it.each<[ClineSayTool, string[]]>([
		[{ tool: "toolPermission", toolName: "config", content: '{ "key": "fontSize" }' }, ["fontSize"]],
		[{ tool: "web_fetch", path: "https://example.com/page" }, ["https://example.com/page"]],
	])("shows the request instead of an empty prompt for %j", (tool, expected) => {
		const { container } = renderApproval(tool)
		for (const text of ["toolPermission.wantsToUse", ...expected]) {
			expect(container.textContent).toContain(text)
		}
	})
})

describe("ChatRow - progress entries in saved tasks", () => {
	it("shows nothing", () => {
		const { container } = renderApproval({ tool: "progress" })
		expect(container.textContent).toBe("")
	})
})
