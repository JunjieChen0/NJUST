import { PopoverTrigger } from "@src/components/ui"
import { act, fireEvent, render, screen } from "@/utils/test-utils"

import { CodeIndexPopover } from "../CodeIndexPopover"

const state = vi.hoisted(() => ({ qdrantUrl: undefined as string | undefined }))

vi.mock("@src/utils/vscode", () => ({ vscode: { postMessage: vi.fn() } }))
vi.mock("@src/i18n/TranslationContext", () => ({ useAppTranslation: () => ({ t: (key: string) => key }) }))
vi.mock("@src/context/ExtensionStateContext", () => ({
	useExtensionState: () => ({
		// A new object each time, like every state update of the extension
		codebaseIndexConfig: state.qdrantUrl
			? { codebaseIndexQdrantUrl: state.qdrantUrl, codebaseIndexEmbedderModelId: "model" }
			: undefined,
		codebaseIndexModels: {},
		cwd: "/w",
	}),
}))
vi.mock("@src/components/ui/hooks/useOpenRouterModelProviders", () => ({
	useOpenRouterModelProviders: () => ({ data: undefined }),
	OPENROUTER_DEFAULT_PROVIDER_NAME: "[default]",
}))
vi.mock("@vscode/webview-ui-toolkit/react", async (importOriginal) => {
	const { forwardRef } = await import("react")
	return {
		...(await importOriginal<object>()),
		VSCodeTextField: forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
			({ children: _children, ...props }, ref) => <input ref={ref} {...props} onChange={props.onInput} />,
		),
	}
})

const popover = () => (
	<CodeIndexPopover
		indexingStatus={{ systemStatus: "Standby", processedItems: 0, totalItems: 0, currentItemUnit: "items" }}>
		<PopoverTrigger>open</PopoverTrigger>
	</CodeIndexPopover>
)

const receive = (data: object) => act(() => void window.dispatchEvent(new MessageEvent("message", { data })))

describe("CodeIndexPopover", () => {
	beforeEach(() => {
		state.qdrantUrl = undefined
	})

	it("shows why saving failed", () => {
		render(popover())
		fireEvent.click(screen.getByText("open"))

		receive({ type: "codeIndexSettingsSaved", success: false, error: "disk full" })

		expect(screen.getByText("disk full")).toBeInTheDocument()
	})

	it("still marks stored keys after saving failed, so that saving again does not clear them", () => {
		render(popover())
		fireEvent.click(screen.getByText("open"))
		fireEvent.click(screen.getByText("settings:codeIndex.setupConfigLabel"))

		receive({ type: "codeIndexSettingsSaved", success: false, error: "disk full" })
		receive({ type: "codeIndexSecretStatus", values: { hasQdrantApiKey: true } })

		expect(screen.getByPlaceholderText("settings:codeIndex.qdrantApiKeyPlaceholder")).not.toHaveValue("")
	})

	it("marks a key as stored once it has been saved, unless it was changed again meanwhile", () => {
		state.qdrantUrl = "http://saved:6333"
		render(popover())
		fireEvent.click(screen.getByText("open"))
		fireEvent.click(screen.getByText("settings:codeIndex.setupConfigLabel"))
		const field = screen.getByPlaceholderText("settings:codeIndex.openAiKeyPlaceholder")
		const changedField = screen.getByPlaceholderText("settings:codeIndex.qdrantApiKeyPlaceholder")
		fireEvent.change(field, { target: { value: "fake" } })
		fireEvent.change(changedField, { target: { value: "fake" } })
		fireEvent.click(screen.getByText("settings:codeIndex.saveSettings"))
		fireEvent.change(changedField, { target: { value: "newer" } })

		receive({ type: "codeIndexSettingsSaved", success: true })
		receive({ type: "codeIndexSecretStatus", values: { hasOpenAiKey: true, hasQdrantApiKey: true } })

		expect(field).toHaveValue("••••••••••••••••")
		expect(changedField).toHaveValue("newer")
		expect(screen.getByText("settings:codeIndex.saveSettings").closest("button")).toBeEnabled()
	})

	it("keeps what was changed while saving when the saved settings come back", () => {
		state.qdrantUrl = "http://saved:6333"
		const { rerender } = render(popover())
		fireEvent.click(screen.getByText("open"))
		fireEvent.click(screen.getByText("settings:codeIndex.setupConfigLabel"))
		const key = screen.getByPlaceholderText("settings:codeIndex.openAiKeyPlaceholder")
		fireEvent.change(key, { target: { value: "fake" } })
		fireEvent.change(screen.getByDisplayValue("http://saved:6333"), { target: { value: "http://new:6333" } })
		fireEvent.click(screen.getByText("settings:codeIndex.saveSettings"))
		fireEvent.change(key, { target: { value: "newer" } })

		receive({ type: "codeIndexSettingsSaved", success: true })
		state.qdrantUrl = "http://new:6333"
		rerender(popover())
		receive({ type: "codeIndexSecretStatus", values: { hasOpenAiKey: true } })

		expect(key).toHaveValue("newer")
		expect(screen.getByDisplayValue("http://new:6333")).toBeInTheDocument()
	})

	it("keeps an unsaved change when the extension sends its state again", () => {
		state.qdrantUrl = "http://saved:6333"
		const { rerender } = render(popover())
		fireEvent.click(screen.getByText("open"))
		fireEvent.click(screen.getByText("settings:codeIndex.setupConfigLabel"))
		fireEvent.change(screen.getByDisplayValue("http://saved:6333"), { target: { value: "http://edited:6333" } })

		rerender(popover())

		expect(screen.getByDisplayValue("http://edited:6333")).toBeInTheDocument()
	})
})
