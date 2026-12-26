import type { ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, renderHook, waitFor } from "@testing-library/react"

import type { ProviderSettings } from "@njust-ai/types"

import { vscode } from "@src/utils/vscode"

import { useLmStudioModels } from "../useLmStudioModels"
import { useOllamaModels } from "../useOllamaModels"

vi.mock("@src/utils/vscode", () => ({ vscode: { postMessage: vi.fn() } }))

const requests = () => vi.mocked(vscode.postMessage).mock.calls.map(([message]) => message)

describe.each([
	["Ollama", useOllamaModels, "ollamaModels", "ollamaBaseUrl"],
	["LM Studio", useLmStudioModels, "lmStudioModels", "lmStudioBaseUrl"],
] as const)("%s models", (_name, useModels, type, urlField) => {
	const renderModels = (enabled: boolean) => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
		return renderHook(({ url }) => useModels(enabled, { [urlField]: url } as ProviderSettings), {
			initialProps: { url: "http://a" },
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={client}>{children}</QueryClientProvider>
			),
		})
	}
	const answer = (index: number, name: string) =>
		act(() => {
			const data = { type, [type]: { [name]: {} }, requestId: requests()[index]!.requestId }
			window.dispatchEvent(new MessageEvent("message", { data }))
		})

	beforeEach(() => vi.clearAllMocks())

	it("asks again when the address is edited, and ignores answers to other requests", async () => {
		const { result, rerender } = renderModels(true)
		await waitFor(() => expect(requests()).toHaveLength(1))
		answer(0, "from-a")
		await waitFor(() => expect(result.current.data).toEqual({ "from-a": {} }))

		rerender({ url: "http://b" })
		await waitFor(() => expect(requests()).toHaveLength(2))
		expect(requests()[1]).toMatchObject({ apiConfiguration: { [urlField]: "http://b" } })
		answer(0, "from-a")
		answer(1, "from-b")
		await waitFor(() => expect(result.current.data).toEqual({ "from-b": {} }))
	})

	it("asks nothing for another provider", () => {
		renderModels(false)
		expect(requests()).toEqual([])
	})
})
