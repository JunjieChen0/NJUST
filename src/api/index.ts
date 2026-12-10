import type { ProviderSettings } from "@njust-ai/types"

import { ModelFallbackManager } from "@njust-ai/core/task"
import type { IToolCallParser } from "./interfaces/IToolCallParser"

import { providerRegistry } from "./registry/ProviderRegistry"
import { FallbackApiHandler, withoutNestedFallback, type FallbackProviderConfig } from "./fallbackApiHandler"
import type { ApiHandler } from "./types"

// Auto-register all built-in providers (side-effect import)
import "./providers/register-all"

export type { ApiHandler, ApiHandlerCreateMessageMetadata, SingleCompletionHandler } from "./types"
export type { FallbackProviderConfig, ModelFallbackEvent } from "./fallbackApiHandler"
export { FallbackApiHandler } from "./fallbackApiHandler"
export interface ApiHandlerDependencies {
	/** Callback to persist secrets to VS Code SecretStorage. */
	storeSecret?: (key: string, value: string) => Promise<void>
	/**
	 * Tool-call parser passed through to the provider. Callers should
	 * pass `defaultToolCallParser` from `../core/assistant-message/ToolCallParserImpl`
	 * to keep prior behavior. Kept out of this module to avoid pulling
	 * assistant-message parser code into the public api/ surface.
	 */
	toolCallParser?: IToolCallParser
}

export function buildApiHandler(
	configuration: ProviderSettings,
	fallbackOptions?: FallbackProviderConfig,
	dependencies?: ApiHandlerDependencies,
): ApiHandler {
	const handler = createHandler(configuration, dependencies)

	if (fallbackOptions?.fallbackProvider) {
		const fallbackHandler = createHandler(withoutNestedFallback(fallbackOptions.fallbackProvider), dependencies)
		const primaryModelId = handler.getModel().id
		const fallbackModelId = fallbackHandler.getModel().id

		// Exactly one fallback handler exists, so the chain is [primary, fallback].
		const fallbackManager = new ModelFallbackManager(primaryModelId, {
			...fallbackOptions.fallbackConfig,
			fallbackModels: [fallbackModelId],
		})

		return new FallbackApiHandler(handler, fallbackHandler, fallbackManager, {
			onFallbackEvent: fallbackOptions.onFallbackEvent,
		})
	}

	return handler
}

function createHandler(configuration: ProviderSettings, dependencies?: ApiHandlerDependencies): ApiHandler {
	return providerRegistry.createHandler(configuration, {
		toolCallParser: dependencies?.toolCallParser,
		storeSecret: dependencies?.storeSecret,
	})
}
