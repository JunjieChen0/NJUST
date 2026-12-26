import type { ProviderSettings, RouterModels } from "@njust-ai/types"

import { act, fireEvent, render, screen } from "@/utils/test-utils"

import { LiteLLM } from "../LiteLLM"

vi.mock("@src/i18n/TranslationContext", () => ({ useAppTranslation: () => ({ t: (key: string) => key }) }))
vi.mock("../../ModelPicker", () => ({
	ModelPicker: ({ models }: { models: object }) => <div data-testid="models">{Object.keys(models).join()}</div>,
}))

const apiConfiguration: ProviderSettings = { litellmApiKey: "fake", litellmBaseUrl: "http://a" }
const models = {
	litellm: { "model-a": { contextWindow: 1, supportsPromptCache: false } },
} as Partial<RouterModels> as RouterModels

const receive = (data: object) => act(() => void window.dispatchEvent(new MessageEvent("message", { data })))

describe("LiteLLM", () => {
	it("keeps the models of its own address when an empty list for another request arrives", () => {
		render(
			<LiteLLM
				apiConfiguration={apiConfiguration}
				setApiConfigurationField={vi.fn()}
				routerModels={models}
				refetchRouterModels={vi.fn()}
				organizationAllowList={{ allowAll: true, providers: {} }}
			/>,
		)

		receive({ type: "routerModels", routerModels: { litellm: {} } })

		expect(screen.getByTestId("models")).toHaveTextContent("model-a")
	})

	const refresh = async (isError: boolean, refreshError?: string) => {
		const refetch = vi.fn(async () => ({ isError, data: { refreshError } }))
		render(
			<LiteLLM
				apiConfiguration={apiConfiguration}
				setApiConfigurationField={vi.fn()}
				routerModels={models}
				refetchRouterModels={refetch}
				routerModelsError={refreshError}
				organizationAllowList={{ allowAll: true, providers: {} }}
			/>,
		)
		await act(async () => void fireEvent.click(screen.getByText("settings:providers.refreshModels.label")))
		expect(refetch).toHaveBeenCalledTimes(1)
	}

	it("refreshes the models of the edited address", async () => {
		await refresh(false)
		expect(screen.getByText("settings:providers.refreshModels.success")).toBeInTheDocument()
	})

	it("reports a refresh that got no answer", async () => {
		await refresh(true)
		expect(screen.getByText("settings:providers.refreshModels.error")).toBeInTheDocument()
	})

	it("shows why the server refused, even though the last known models came back", async () => {
		await refresh(false, "401 Unauthorized")
		expect(screen.getByText("401 Unauthorized")).toBeInTheDocument()
		expect(screen.queryByText("settings:providers.refreshModels.success")).not.toBeInTheDocument()
	})

	it("shows a later error, and forgets the last refresh when the address changes", async () => {
		const page = (props: object) => (
			<LiteLLM
				apiConfiguration={apiConfiguration}
				setApiConfigurationField={vi.fn()}
				routerModels={models}
				refetchRouterModels={vi.fn(async () => ({ isError: false, data: {} }))}
				organizationAllowList={{ allowAll: true, providers: {} }}
				{...props}
			/>
		)
		const { rerender } = render(page({}))
		await act(async () => void fireEvent.click(screen.getByText("settings:providers.refreshModels.label")))

		rerender(page({ routerModelsError: "401 Unauthorized" }))
		expect(screen.getByText("401 Unauthorized")).toBeInTheDocument()
		expect(screen.queryByText("settings:providers.refreshModels.success")).not.toBeInTheDocument()

		rerender(page({ apiConfiguration: { ...apiConfiguration, litellmBaseUrl: "http://b" } }))
		expect(screen.queryByText("settings:providers.refreshModels.success")).not.toBeInTheDocument()
	})

	it("ignores an error of a request for another address", async () => {
		await refresh(false)
		receive({
			type: "singleRouterModelFetchResponse",
			success: false,
			error: "401 Unauthorized",
			values: { provider: "litellm" },
		})
		expect(screen.queryByText("401 Unauthorized")).not.toBeInTheDocument()
	})
})
