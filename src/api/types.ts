import { Anthropic } from "@anthropic-ai/sdk"
import OpenAI from "openai"

import type { ModelInfo } from "@njust-ai/types"

import type { CollectedThinkingBlock } from "./transform/anthropic-stream"
import type { ApiStream } from "./transform/stream"

export interface SingleCompletionHandler {
	completePrompt(prompt: string): Promise<string>
}

export interface ApiHandlerCreateMessageMetadata {
	/**
	 * Task ID used for tracking and provider-specific features:
	 * - Njust-AI: Sent as X-Njust-AI-Task-ID header
	 * - Requesty: Sent as trace_id
	 */
	taskId: string
	/**
	 * Current mode slug for provider-specific tracking:
	 * - Requesty: Sent in extra metadata
	 */
	mode?: string
	suppressPreviousResponseId?: boolean
	/**
	 * Controls whether the response should be stored for 30 days in OpenAI's Responses API.
	 * When true (default), responses are stored and can be referenced in future requests
	 * using the previous_response_id for efficient conversation continuity.
	 * Set to false to opt out of response storage for privacy or compliance reasons.
	 * @default true
	 */
	store?: boolean
	/**
	 * Optional array of tool definitions to pass to the model.
	 * For OpenAI-compatible providers, these are ChatCompletionTool definitions.
	 */
	tools?: OpenAI.Chat.ChatCompletionTool[]
	/**
	 * Controls which (if any) tool is called by the model.
	 * Can be "none", "auto", "required", or a specific tool choice.
	 */
	tool_choice?: OpenAI.Chat.ChatCompletionCreateParams["tool_choice"]
	/**
	 * Controls whether the model can return multiple tool calls in a single response.
	 * When set from the task pipeline, it reflects `parallelToolCalls` in the current API profile
	 * (OpenAI-compatible `parallel_tool_calls`; default off unless enabled in settings).
	 */
	parallelToolCalls?: boolean
	/**
	 * Optional array of tool names that the model is allowed to call.
	 * When provided, all tool definitions are passed to the model (so it can reference
	 * historical tool calls), but only the specified tools can actually be invoked.
	 * This is used when switching modes to prevent model errors from missing tool
	 * definitions while still restricting callable tools to the current mode's permissions.
	 * Only applies to providers that support function calling restrictions (e.g., Gemini).
	 */
	allowedFunctionNames?: string[]
	/**
	 * Optional AbortSignal for cancelling the underlying HTTP connection.
	 * Without this, aborting a stream only breaks the consumer loop but
	 * the TCP connection stays open until timeout.
	 */
	signal?: AbortSignal
}

export interface ApiHandler {
	/** Resolve and freeze metadata before prompt construction and token budgeting. */
	prepareModel?(signal?: AbortSignal): Promise<void>
	createMessage(
		systemPrompt: string,
		messages: Anthropic.Messages.MessageParam[],
		metadata?: ApiHandlerCreateMessageMetadata,
	): ApiStream

	getModel(): { id: string; info: ModelInfo }

	/** Signed thinking blocks of the last response, for providers that must get them back. */
	getThinkingBlocks?(): CollectedThinkingBlock[]

	/** Whether requests may carry thinking blocks from earlier responses. They are removed otherwise. */
	replaysThinkingBlocks?(): boolean

	/** Encrypted reasoning of the last response. Only the Responses API issues it, and only it accepts it back. */
	getEncryptedContent?(): { encrypted_content: string; id?: string } | undefined

	/** Whether requests may carry encrypted reasoning; by default those of handlers with getEncryptedContent. */
	acceptsEncryptedReasoning?(): boolean

	getResponseId?(): string | undefined
	getThoughtSignature?(): string | undefined
	getSummary?(): unknown[] | undefined
	getReasoningDetails?(): unknown[] | undefined

	/**
	 * Counts tokens for content blocks
	 * All providers extend BaseProvider which provides a default tiktoken implementation,
	 * but they can override this to use their native token counting endpoints
	 *
	 * @param content The content to count tokens for
	 * @returns A promise resolving to the token count
	 */
	countTokens(content: Array<Anthropic.Messages.ContentBlockParam>): Promise<number>
}
