import { useQuery } from "@tanstack/react-query"

import type { ModelRecord, ExtensionMessage, ProviderSettings } from "@njust-ai/types"

import { vscode } from "@src/utils/vscode"

const getOllamaModels = async (apiConfiguration?: ProviderSettings) =>
	new Promise<ModelRecord>((resolve, reject) => {
		const cleanup = () => {
			window.removeEventListener("message", handler)
		}

		const timeout = setTimeout(() => {
			cleanup()
			reject(new Error("Ollama models request timed out"))
		}, 10000)

		const handler = (event: MessageEvent) => {
			const message: ExtensionMessage = event.data

			if (message.type === "ollamaModels") {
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
		vscode.postMessage({ type: "requestOllamaModels", apiConfiguration })
	})

/** Asks the server in `apiConfiguration`, which can be one that is still being edited in the settings. */
export const useOllamaModels = (modelId?: string, apiConfiguration?: ProviderSettings) =>
	useQuery({ queryKey: ["ollamaModels"], queryFn: () => (modelId ? getOllamaModels(apiConfiguration) : {}) })
