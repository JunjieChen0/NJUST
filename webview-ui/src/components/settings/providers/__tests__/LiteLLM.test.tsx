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

	it("refreshes the models of the edited address and reports the result", () => {
		const refetch = vi.fn()
		render(
			<LiteLLM
				apiConfiguration={apiConfiguration}
				setApiConfigurationField={vi.fn()}
				routerModels={models}
				refetchRouterModels={refetch}
				organizationAllowList={{ allowAll: true, providers: {} }}
			/>,
		)

		fireEvent.click(screen.getByText("settings:providers.refreshModels.label"))
		expect(refetch).toHaveBeenCalledTimes(1)

		receive({ type: "routerModels", routerModels: models })
		expect(screen.getByText("settings:providers.refreshModels.success")).toBeInTheDocument()
	})
})
