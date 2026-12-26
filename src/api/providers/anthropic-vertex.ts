import { Anthropic } from "@anthropic-ai/sdk"
import { AnthropicVertex } from "@anthropic-ai/vertex-sdk"
import { GoogleAuth, JWTInput } from "google-auth-library"

import { type ModelInfo } from "@njust-ai/types"
import {
	type VertexModelId,
	vertexDefaultModelId,
	vertexModels,
	ANTHROPIC_DEFAULT_MAX_TOKENS,
	VERTEX_1M_CONTEXT_MODEL_IDS,
} from "@njust-ai/core/providers"
import { safeJsonParse } from "@njust-ai/core"

import { ApiHandlerOptions } from "../../shared/api"
import { isClaude5OrLater } from "../../shared/claude-models"

import {
	AnthropicUsageTracker,
	ThinkingBlockCollector,
	stripThinkingBlocks,
	withThinkingFallback,
	type CollectedThinkingBlock,
} from "../transform/anthropic-stream"
import { ApiStream } from "../transform/stream"
import { addCacheBreakpoints } from "../transform/caching/vertex"
import { getModelParams } from "../transform/model-params"
import { filterNonAnthropicBlocks } from "../transform/anthropic-filter"
import { convertOpenAIToolsToAnthropic, convertOpenAIToolChoiceToAnthropic } from "../transform/native-tool-converters"

import { BaseProvider } from "./base-provider"
import type { SingleCompletionHandler, ApiHandlerCreateMessageMetadata } from "../types"
import { requireApiKey } from "../interfaces/api-key-validator"
import { getApiRequestTimeout } from "./utils/timeout-config"
import { unknownModelInfo } from "./resolveModelInfo"

// https://docs.anthropic.com/en/api/claude-on-vertex-ai
export class AnthropicVertexHandler extends BaseProvider implements SingleCompletionHandler {
	protected options: ApiHandlerOptions
	private client: AnthropicVertex
	private lastThinkingBlocks: ThinkingBlockCollector | undefined

	constructor(options: ApiHandlerOptions) {
		super()

		this.options = options

		// https://cloud.google.com/vertex-ai/generative-ai/docs/partner-models/use-claude#regions
		const projectId = requireApiKey(this.options.vertexProjectId, "Vertex AI Project ID")
		const region = this.options.vertexRegion ?? "us-east5"

		const timeout = getApiRequestTimeout()
		const clientOptions = timeout !== undefined ? { timeout } : {}

		if (this.options.vertexJsonCredentials) {
			this.client = new AnthropicVertex({
				projectId,
				region,
				googleAuth: new GoogleAuth({
					scopes: ["https://www.googleapis.com/auth/cloud-platform"],
					credentials: safeJsonParse<JWTInput>(this.options.vertexJsonCredentials, undefined),
				}),
				...clientOptions,
			})
		} else if (this.options.vertexKeyFile) {
			this.client = new AnthropicVertex({
				projectId,
				region,
				googleAuth: new GoogleAuth({
					scopes: ["https://www.googleapis.com/auth/cloud-platform"],
					keyFile: this.options.vertexKeyFile,
				}),
				...clientOptions,
			})
		} else {
			this.client = new AnthropicVertex({ projectId, region, ...clientOptions })
		}
	}

	override async *createMessage(
		systemPrompt: string,
		messages: Anthropic.Messages.MessageParam[],
		metadata?: ApiHandlerCreateMessageMetadata,
	): ApiStream {
		yield* this.guardEmptyStream(this.createMessageInner(systemPrompt, messages, metadata))
	}

	protected async *createMessageInner(
		systemPrompt: string,
		messages: Anthropic.Messages.MessageParam[],
		metadata?: ApiHandlerCreateMessageMetadata,
	): ApiStream {
		const { id, info, temperature, maxTokens, reasoning: thinking, betas } = this.getModel()

		const { supportsPromptCache } = info

		// Filter out non-Anthropic blocks (reasoning, thoughtSignature, etc.) before sending to the API
		const anthropicMessages = filterNonAnthropicBlocks(messages)
		const sanitizedMessages = this.replaysThinkingBlocks()
			? anthropicMessages
			: stripThinkingBlocks(anthropicMessages)

		const nativeToolParams = {
			tools: convertOpenAIToolsToAnthropic(metadata?.tools ?? []),
			tool_choice: convertOpenAIToolChoiceToAnthropic(metadata?.tool_choice, metadata?.parallelToolCalls),
		}

		/**
		 * Vertex API has specific limitations for prompt caching:
		 * 1. Maximum of 4 blocks can have cache_control
		 * 2. Only text blocks can be cached (images and other content types cannot)
		 * 3. Cache control can only be applied to user messages, not assistant messages
		 *
		 * Our caching strategy:
		 * - Cache the system prompt (1 block)
		 * - Cache the last text block of the second-to-last user message (1 block)
		 * - Cache the last text block of the last user message (1 block)
		 * This ensures we stay under the 4-block limit while maintaining effective caching
		 * for the most relevant context.
		 */
		const buildParams = (
			requestMessages: Anthropic.Messages.MessageParam[],
			canUseBudget: boolean,
		): Anthropic.Messages.MessageCreateParamsStreaming => ({
			model: id,
			max_tokens: maxTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS,
			temperature,
			thinking: canUseBudget || thinking?.type !== "enabled" ? thinking : undefined,
			// Cache the system prompt if caching is enabled.
			system: supportsPromptCache
				? [{ text: systemPrompt, type: "text" as const, cache_control: { type: "ephemeral" } }]
				: systemPrompt,
			messages: supportsPromptCache ? addCacheBreakpoints(requestMessages) : requestMessages,
			stream: true,
			...nativeToolParams,
		})

		const requestOptions =
			betas?.length || metadata?.signal
				? {
						...(betas?.length ? { headers: { "anthropic-beta": betas.join(",") } } : {}),
						...(metadata?.signal ? { signal: metadata.signal } : {}),
					}
				: undefined

		const thinkingBlocks = new ThinkingBlockCollector()
		this.lastThinkingBlocks = thinkingBlocks

		const stream = await withThinkingFallback(sanitizedMessages, (requestMessages, canUseBudget) =>
			this.client.messages.create(buildParams(requestMessages, canUseBudget), requestOptions),
		)

		const usage = new AnthropicUsageTracker()

		for await (const chunk of stream) {
			thinkingBlocks.observe(chunk)
			switch (chunk.type) {
				case "message_start": {
					if (!chunk.message?.usage) continue
					yield usage.update(chunk.message.usage)

					break
				}
				case "message_delta": {
					if (!chunk.usage) continue
					yield usage.update(chunk.usage)

					break
				}
				case "content_block_start": {
					const contentBlock = chunk.content_block
					if (!contentBlock) continue

					switch (contentBlock.type) {
						case "text": {
							if (chunk.index && chunk.index > 0) {
								yield { type: "text", text: "\n" }
							}

							yield { type: "text", text: contentBlock.text }
							break
						}
						case "thinking": {
							if (chunk.index && chunk.index > 0) {
								yield { type: "reasoning", text: "\n" }
							}

							yield { type: "reasoning", text: contentBlock.thinking }
							break
						}
						case "tool_use": {
							// Emit initial tool call partial with id and name
							yield {
								type: "tool_call_partial",
								index: chunk.index,
								id: contentBlock.id,
								name: contentBlock.name,
								arguments: undefined,
							}
							break
						}
					}

					break
				}
				case "content_block_delta": {
					const delta = chunk.delta
					if (!delta) continue

					switch (delta.type) {
						case "text_delta": {
							yield { type: "text", text: delta.text }
							break
						}
						case "thinking_delta": {
							yield { type: "reasoning", text: delta.thinking }
							break
						}
						case "input_json_delta": {
							// Emit tool call partial chunks as arguments stream in
							yield {
								type: "tool_call_partial",
								index: chunk.index,
								id: undefined,
								name: undefined,
								arguments: delta.partial_json,
							}
							break
						}
					}

					break
				}
				case "content_block_stop": {
					// NativeToolCallParser handles tool call completion.
					break
				}
			}
		}
	}

	getThinkingBlocks(): CollectedThinkingBlock[] {
		return this.replaysThinkingBlocks() ? (this.lastThinkingBlocks?.getBlocks() ?? []) : []
	}

	/**
	 * Models before Claude 5 need the thinking of the current tool loop back. Later models also check that
	 * the system prompt has not changed since, and ours does, so they get the history without it.
	 */
	replaysThinkingBlocks(): boolean {
		const { id, reasoning } = this.getModel()
		return reasoning !== undefined && !isClaude5OrLater(id)
	}

	getModel() {
		const modelId = this.options.apiModelId
		const id = modelId || vertexDefaultModelId
		let info: ModelInfo = vertexModels[id as VertexModelId] ?? unknownModelInfo

		// Check if 1M context beta should be enabled for supported models
		const supports1MContext = VERTEX_1M_CONTEXT_MODEL_IDS.includes(
			id as (typeof VERTEX_1M_CONTEXT_MODEL_IDS)[number],
		)
		const enable1MContext = supports1MContext && this.options.vertex1MContext

		// If 1M context beta is enabled, update the model info with tier pricing
		if (enable1MContext) {
			const tier = info.tiers?.[0]
			if (tier) {
				info = {
					...info,
					contextWindow: tier.contextWindow,
					inputPrice: tier.inputPrice,
					outputPrice: tier.outputPrice,
					cacheWritesPrice: tier.cacheWritesPrice,
					cacheReadsPrice: tier.cacheReadsPrice,
				}
			}
		}

		const params = getModelParams({
			format: "anthropic",
			modelId: id,
			model: info,
			settings: this.options,
			defaultTemperature: 0,
		})

		// Build betas array for request headers
		const betas: string[] = []

		// Add 1M context beta flag if enabled for supported models
		if (enable1MContext) {
			betas.push("context-1m-2025-08-07")
		}

		// The `:thinking` suffix indicates that the model is a "Hybrid"
		// reasoning model and that reasoning is required to be enabled.
		// The actual model ID honored by Anthropic's API does not have this
		// suffix.
		return {
			id: id.endsWith(":thinking") ? id.replace(":thinking", "") : id,
			info,
			betas: betas.length > 0 ? betas : undefined,
			...params,
		}
	}

	async completePrompt(prompt: string) {
		try {
			const {
				id,
				info: { supportsPromptCache },
				temperature,
				maxTokens = ANTHROPIC_DEFAULT_MAX_TOKENS,
				reasoning: thinking,
			} = this.getModel()

			const params: Anthropic.Messages.MessageCreateParamsNonStreaming = {
				model: id,
				max_tokens: maxTokens,
				temperature,
				thinking,
				messages: [
					{
						role: "user",
						content: supportsPromptCache
							? [{ type: "text" as const, text: prompt, cache_control: { type: "ephemeral" } }]
							: prompt,
					},
				],
				stream: false,
			}

			const response = await this.client.messages.create(params)
			// Thinking comes first when it is enabled.
			const content = response.content.find(({ type }) => type === "text")
			return content?.type === "text" ? content.text : ""
		} catch (error) {
			if (error instanceof Error) {
				throw new Error(`Vertex completion error: ${error.message}`)
			}

			throw error
		}
	}
}
