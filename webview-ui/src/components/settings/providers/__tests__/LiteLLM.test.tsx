import type { ProviderSettings, RouterModels } from "@njust-ai/types"

import { fireEvent, render, screen } from "@/utils/test-utils"

import { LiteLLM } from "../LiteLLM"

vi.mock("@src/i18n/TranslationContext", () => ({ useAppTranslation: () => ({ t: (key: string) => key }) }))
vi.mock("../../ModelPicker", () => ({
	ModelPicker: ({ models }: { models: object }) => <div data-testid="models">{Object.keys(models).join()}</div>,
}))

const apiConfiguration: ProviderSettings = { litellmApiKey: "fake", litellmBaseUrl: "http://a" }
const models = {
	litellm: { "model-a": { contextWindow: 1, supportsPromptCache: false } },
} as Partial<RouterModels> as RouterModels

const refetch = vi.fn(async () => undefined)
const page = (props: Partial<React.ComponentProps<typeof LiteLLM>> = {}) => (
	<LiteLLM
		apiConfiguration={apiConfiguration}
		setApiConfigurationField={vi.fn()}
		routerModels={models}
		refetchRouterModels={refetch}
		isLoadingRouterModels={false}
		hasRouterModelsFailed={false}
		organizationAllowList={{ allowAll: true, providers: {} }}
		{...props}
	/>
)
const success = "settings:providers.refreshModels.success"
const failure = "settings:providers.refreshModels.error"
const clickRefresh = () => fireEvent.click(screen.getByText("settings:providers.refreshModels.label"))

describe("LiteLLM", () => {
	beforeEach(() => vi.clearAllMocks())

	it("shows the models of its address, and no result before a refresh", () => {
		render(page())
		expect(screen.getByTestId("models")).toHaveTextContent("model-a")
		expect(screen.queryByText(success)).not.toBeInTheDocument()
	})

	it("refreshes the models and reports it once they are loaded", () => {
		const { rerender } = render(page())
		clickRefresh()
		expect(refetch).toHaveBeenCalledTimes(1)

		rerender(page({ isLoadingRouterModels: true }))
		expect(screen.getByText("settings:providers.refreshModels.loading")).toBeInTheDocument()
		expect(screen.queryByText(success)).not.toBeInTheDocument()

		rerender(page())
		expect(screen.getByText(success)).toBeInTheDocument()
	})

	it("reports a request that got no answer until another one succeeds", () => {
		const { rerender } = render(page({ hasRouterModelsFailed: true }))
		expect(screen.getByText(failure)).toBeInTheDocument()

		rerender(page())
		expect(screen.queryByText(failure)).not.toBeInTheDocument()
	})

	it("shows why the server refused, even though the last known models came back", () => {
		const { rerender } = render(page())
		clickRefresh()
		rerender(page({ routerModelsError: "401 Unauthorized" }))
		expect(screen.getByText("401 Unauthorized")).toBeInTheDocument()
		expect(screen.queryByText(success)).not.toBeInTheDocument()
	})

	it("forgets the last refresh when the address changes", () => {
		const { rerender } = render(page())
		clickRefresh()
		rerender(page({ apiConfiguration: { ...apiConfiguration, litellmBaseUrl: "http://b" } }))
		expect(screen.queryByText(success)).not.toBeInTheDocument()
	})
})
