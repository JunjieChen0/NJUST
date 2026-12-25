import { PopoverTrigger } from "@src/components/ui"
import { act, fireEvent, render, screen } from "@/utils/test-utils"

import { CodeIndexPopover } from "../CodeIndexPopover"

vi.mock("@src/utils/vscode", () => ({ vscode: { postMessage: vi.fn() } }))
vi.mock("@src/i18n/TranslationContext", () => ({ useAppTranslation: () => ({ t: (key: string) => key }) }))
vi.mock("@src/context/ExtensionStateContext", () => ({
	useExtensionState: () => ({ codebaseIndexConfig: undefined, codebaseIndexModels: {}, cwd: "/w" }),
}))
vi.mock("@src/components/ui/hooks/useOpenRouterModelProviders", () => ({
	useOpenRouterModelProviders: () => ({ data: undefined }),
	OPENROUTER_DEFAULT_PROVIDER_NAME: "[default]",
}))

describe("CodeIndexPopover", () => {
	it("shows why saving failed", () => {
		render(
			<CodeIndexPopover
				indexingStatus={{
					systemStatus: "Standby",
					processedItems: 0,
					totalItems: 0,
					currentItemUnit: "items",
				}}>
				<PopoverTrigger>open</PopoverTrigger>
			</CodeIndexPopover>,
		)
		fireEvent.click(screen.getByText("open"))

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: { type: "codeIndexSettingsSaved", success: false, error: "disk full" },
				}),
			)
		})

		expect(screen.getByText("disk full")).toBeInTheDocument()
	})
})
