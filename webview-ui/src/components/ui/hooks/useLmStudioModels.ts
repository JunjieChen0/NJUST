import { useState } from "react"
import { useDebounce } from "react-use"
import { useQuery } from "@tanstack/react-query"

import type { ModelRecord, ExtensionMessage, ProviderSettings } from "@njust-ai/types"

import { vscode } from "@src/utils/vscode"

const getLmStudioModels = async (apiConfiguration?: ProviderSettings) =>
	new Promise<ModelRecord>((resolve, reject) => {
		const requestId = crypto.randomUUID()
		const cleanup = () => {
			window.removeEventListener("message", handler)
		}

		const timeout = setTimeout(() => {
			cleanup()
			reject(new Error("LM Studio models request timed out"))
		}, 10000)

		const handler = (event: MessageEvent) => {
			const message: ExtensionMessage = event.data

			if (message.type === "lmStudioModels" && message.requestId === requestId) {
				clearTimeout(timeout)
				cleanup()

				if (message.lmStudioModels) {
					resolve(message.lmStudioModels)
				} else {
					reject(new Error("No LMStudio models in response"))
				}
			}
		}

		window.addEventListener("message", handler)
		vscode.postMessage({ type: "requestLmStudioModels", apiConfiguration, requestId })
	})

/** Asks the server in `apiConfiguration`, which can be one that is still being edited in the settings. */
export const useLmStudioModels = (modelId?: string, apiConfiguration?: ProviderSettings) => {
	const lmStudioBaseUrl = apiConfiguration?.lmStudioBaseUrl
	const [connection, setConnection] = useState(lmStudioBaseUrl)
	useDebounce(() => setConnection(lmStudioBaseUrl), 250, [lmStudioBaseUrl])
	return useQuery({
		queryKey: ["lmStudioModels", connection],
		queryFn: () => getLmStudioModels({ lmStudioBaseUrl: connection }),
		enabled: Boolean(modelId),
	})
}
