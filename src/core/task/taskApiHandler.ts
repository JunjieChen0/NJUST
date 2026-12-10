import type { ProviderSettings } from "@njust-ai/types"

import { buildApiHandler, type ApiHandler, type ApiHandlerDependencies, type ModelFallbackEvent } from "../../api"

export interface TaskApiHandlerOptions {
	configuration: ProviderSettings
	dependencies?: ApiHandlerDependencies
	/** Observer for model switches and chain exhaustion; FallbackApiHandler invokes it. */
	onFallbackEvent?: (event: ModelFallbackEvent) => void
}

/**
 * Builds a Task's ApiHandler, promoting `fallbackProvider`/`fallbackConfig`
 * from the active provider profile into a FallbackApiHandler. Fallback state
 * is per-handler, so every new Task or configuration switch starts over from
 * the primary model.
 */
export function buildTaskApiHandler(options: TaskApiHandlerOptions): ApiHandler {
	const { configuration, dependencies, onFallbackEvent } = options
	const { fallbackProvider, fallbackConfig } = configuration

	if (!fallbackProvider) {
		return buildApiHandler(configuration, undefined, dependencies)
	}

	return buildApiHandler(configuration, { fallbackProvider, fallbackConfig, onFallbackEvent }, dependencies)
}
