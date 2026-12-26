import type { Anthropic } from "@anthropic-ai/sdk"

import type { ModelInfo, ProviderSettings } from "@njust-ai/types"
import type { FallbackConfig, ModelFallbackManager } from "@njust-ai/core/task"

import { logger } from "../shared/logger"
import type { ApiStream, ApiStreamChunk } from "./transform/stream"
import type { CollectedThinkingBlock } from "./transform/anthropic-stream"
import type { ApiHandler, ApiHandlerCreateMessageMetadata, SingleCompletionHandler } from "./types"

/** Event emitted when consecutive failures switch models or exhaust the fallback chain. */
export interface ModelFallbackEvent {
	nextModel: string | null
	reason: string
}

export interface FallbackProviderConfig {
	/** Fallback provider settings (used when primary provider fails) */
	fallbackProvider?: ProviderSettings
	/**
	 * Fallback behavior configuration. `fallbackModels` is excluded: the manager
	 * tracks exactly one configured fallback handler, so extra model ids would
	 * never be reachable.
	 */
	fallbackConfig?: Omit<Partial<FallbackConfig>, "fallbackModels">
	/** Optional observer notified when a model switch happens or all models are exhausted. */
	onFallbackEvent?: (event: ModelFallbackEvent) => void
}

/**
 * Fallback wiring is single-hop by construction. A persisted profile whose
 * fallback settings themselves carry a fallback would otherwise build an
 * unbounded handler chain, so nesting is removed before creating the handler.
 */
export function withoutNestedFallback(settings: ProviderSettings): ProviderSettings {
	if (!settings.fallbackProvider) return settings
	const { fallbackProvider: _nested, ...rest } = settings
	return rest
}

/**
 * Delegates to the primary handler and reports model failures to the fallback
 * manager. Only failures *before the first streamed chunk* count: once the
 * transport has produced output, a mid-stream error is surfaced as-is and the
 * model is never switched mid-response. The existing retry machinery re-invokes
 * `createMessage`, and that next call observes the switched active handler.
 */
function hasCompletePrompt(handler: ApiHandler): handler is ApiHandler & SingleCompletionHandler {
	// The registry's retry wrapper exposes the method lazily, so `in` is the
	// only reliable runtime probe.
	return "completePrompt" in handler
}

export class FallbackApiHandler implements ApiHandler {
	public readonly fallbackManager: ModelFallbackManager
	/** The handler that produced the last response, which also holds the reasoning of that response. */
	private lastHandler: ApiHandler | undefined

	constructor(
		private primaryHandler: ApiHandler,
		private fallbackHandler: ApiHandler,
		fallbackManager: ModelFallbackManager,
		private readonly options: FallbackProviderConfig = {},
	) {
		this.fallbackManager = fallbackManager
	}

	private get activeHandler(): ApiHandler {
		return this.fallbackManager.isInFallbackMode() ? this.fallbackHandler : this.primaryHandler
	}

	createMessage(
		systemPrompt: string,
		messages: Anthropic.Messages.MessageParam[],
		metadata?: ApiHandlerCreateMessageMetadata,
	): ApiStream {
		const handler = this.activeHandler
		this.lastHandler = handler
		return this.wrapStream(handler.createMessage(systemPrompt, messages, metadata), metadata)
	}

	private async *wrapStream(stream: ApiStream, metadata?: ApiHandlerCreateMessageMetadata): ApiStream {
		const iterator = stream[Symbol.asyncIterator]()
		let receivedFirstChunk = false

		try {
			while (true) {
				let result: IteratorResult<ApiStreamChunk>
				try {
					result = await iterator.next()
				} catch (error) {
					if (!receivedFirstChunk) {
						this.recordFailure(error, metadata)
					}
					throw error
				}

				if (result.done) {
					if (!receivedFirstChunk) {
						// A completion without output is still a successful call; it must not
						// accumulate towards a fallback switch.
						this.fallbackManager.reportSuccess()
					}
					return
				}

				if (!receivedFirstChunk) {
					receivedFirstChunk = true
					this.fallbackManager.reportSuccess()
				}

				yield result.value
			}
		} finally {
			try {
				await iterator.return?.(undefined)
			} catch (error) {
				logger.debug("FallbackApiHandler", "Failed to close model stream", error)
			}
		}
	}

	private recordFailure(error: unknown, metadata?: ApiHandlerCreateMessageMetadata): void {
		if (metadata?.signal?.aborted) return
		if (typeof error === "object" && error !== null && "name" in error && error.name === "TaskAbortedError") {
			return
		}

		const result = this.fallbackManager.reportFailure(error instanceof Error ? error : new Error(String(error)))

		if (result.shouldNotifyUser) {
			this.options.onFallbackEvent?.({ nextModel: result.nextModel, reason: result.reason })
		}
	}

	getModel(): { id: string; info: ModelInfo } {
		return this.activeHandler.getModel()
	}

	async prepareModel(signal?: AbortSignal): Promise<void> {
		await this.activeHandler.prepareModel?.(signal)
	}

	replaysThinkingBlocks(): boolean {
		return this.activeHandler.replaysThinkingBlocks?.() ?? false
	}

	acceptsEncryptedReasoning(): boolean {
		return "getEncryptedContent" in this.activeHandler
	}

	getThinkingBlocks(): CollectedThinkingBlock[] {
		return this.lastHandler?.getThinkingBlocks?.() ?? []
	}

	getEncryptedContent(): { encrypted_content: string; id?: string } | undefined {
		return this.lastHandler?.getEncryptedContent?.()
	}

	getResponseId(): string | undefined {
		return this.lastHandler?.getResponseId?.()
	}

	getThoughtSignature(): string | undefined {
		return this.lastHandler?.getThoughtSignature?.()
	}

	getSummary(): unknown[] | undefined {
		return this.lastHandler?.getSummary?.()
	}

	getReasoningDetails(): unknown[] | undefined {
		return this.lastHandler?.getReasoningDetails?.()
	}

	countTokens(content: Array<Anthropic.Messages.ContentBlockParam>): Promise<number> {
		return this.activeHandler.countTokens(content)
	}

	async completePrompt(prompt: string): Promise<string> {
		const handler = this.activeHandler
		if (!hasCompletePrompt(handler)) {
			throw new Error("The active API provider does not support single completions")
		}
		return handler.completePrompt(prompt)
	}
}
