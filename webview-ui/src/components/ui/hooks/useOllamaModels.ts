import { useState } from "react"
import { useDebounce } from "react-use"
import { useQuery } from "@tanstack/react-query"

import type { ModelRecord, ExtensionMessage, ProviderSettings } from "@njust-ai/types"

import { vscode } from "@src/utils/vscode"

const getOllamaModels = async (apiConfiguration?: ProviderSettings) =>
	new Promise<ModelRecord>((resolve, reject) => {
		const requestId = crypto.randomUUID()
		const cleanup = () => {
			window.removeEventListener("message", handler)
		}

		const timeout = setTimeout(() => {
			cleanup()
			reject(new Error("Ollama models request timed out"))
		}, 10000)

		const handler = (event: MessageEvent) => {
			const message: ExtensionMessage = event.data

			if (message.type === "ollamaModels" && message.requestId === requestId) {
				clearTimeout(timeout)
				cleanup()

				if (message.ollamaModels) {
					resolve(message.ollamaModels)
				} else {
					reject(new Error("No Ollama models in response"))
				}
			}
		}

		window.addEventListener("message", handler)
		vscode.postMessage({ type: "requestOllamaModels", apiConfiguration, requestId })
	})

/** Asks the server in `apiConfiguration`, which can be one that is still being edited in the settings. */
export const useOllamaModels = (modelId?: string, apiConfiguration?: ProviderSettings) => {
	const { ollamaBaseUrl, ollamaApiKey } = apiConfiguration ?? {}
	const current = JSON.stringify({ ollamaBaseUrl, ollamaApiKey })
	const [connection, setConnection] = useState(current)
	useDebounce(() => setConnection(current), 250, [current])
	return useQuery({
		queryKey: ["ollamaModels", connection],
		queryFn: () => getOllamaModels(JSON.parse(connection)),
		enabled: Boolean(modelId),
	})
}
