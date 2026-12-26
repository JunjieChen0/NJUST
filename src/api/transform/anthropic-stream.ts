import type { Anthropic } from "@anthropic-ai/sdk"

import { logger } from "../../shared/logger"
import { sanitizeToolUseId } from "../../utils/tool-id"

import type { ApiStreamUsageChunk } from "./stream"

type CumulativeUsage = {
	input_tokens?: number | null
	output_tokens?: number | null
	cache_creation_input_tokens?: number | null
	cache_read_input_tokens?: number | null
}

/**
 * Turns the running totals in `message_start` and `message_delta` into increments, because usage chunks are summed.
 */
export class AnthropicUsageTracker {
	input = 0
	output = 0
	cacheWrite = 0
	cacheRead = 0

	update(usage: CumulativeUsage): ApiStreamUsageChunk {
		const previous = { input: this.input, output: this.output, write: this.cacheWrite, read: this.cacheRead }
		this.input = Math.max(this.input, usage.input_tokens ?? 0)
		this.output = Math.max(this.output, usage.output_tokens ?? 0)
		this.cacheWrite = Math.max(this.cacheWrite, usage.cache_creation_input_tokens ?? 0)
		this.cacheRead = Math.max(this.cacheRead, usage.cache_read_input_tokens ?? 0)

		return {
			type: "usage",
			inputTokens: this.input - previous.input,
			outputTokens: this.output - previous.output,
			cacheWriteTokens: this.cacheWrite - previous.write || undefined,
			cacheReadTokens: this.cacheRead - previous.read || undefined,
		}
	}
}

type ThinkingBlock = Anthropic.Messages.ThinkingBlockParam | Anthropic.Messages.RedactedThinkingBlockParam

/** A signed thinking block and the tool call it came before; without one it came before the text. */
export type CollectedThinkingBlock = { block: ThinkingBlock; beforeToolUseId?: string }

/** Collects thinking blocks exactly as they were streamed: the API rejects them if anything changes. */
export class ThinkingBlockCollector {
	private readonly collected: CollectedThinkingBlock[] = []
	private pending: ThinkingBlock[] = []
	private open: { thinking: string; signature: string } | undefined
	private hasOtherBlock = false
	private hasToolUse = false

	observe(event: Anthropic.Messages.RawMessageStreamEvent): void {
		if (event.type === "content_block_start") {
			const block = event.content_block
			if (block?.type === "thinking") {
				this.append(block)
			} else if (block?.type === "redacted_thinking") {
				this.addRedacted(block.data)
			} else {
				this.startOtherBlock(block?.type === "tool_use" ? block.id : undefined)
			}
		} else if (event.type === "content_block_delta") {
			if (event.delta?.type === "thinking_delta" || event.delta?.type === "signature_delta") {
				this.append(event.delta)
			}
		} else if (event.type === "content_block_stop") {
			this.endBlock()
		}
	}

	append(part: { thinking?: string; signature?: string }): void {
		this.open = {
			thinking: (this.open?.thinking ?? "") + (part.thinking ?? ""),
			signature: (this.open?.signature ?? "") + (part.signature ?? ""),
		}
	}

	addRedacted(data: string): void {
		this.pending.push({ type: "redacted_thinking", data })
	}

	endBlock(): void {
		if (this.open?.signature) {
			this.pending.push({ type: "thinking", ...this.open })
		}
		this.open = undefined
	}

	startOtherBlock(toolUseId?: string): void {
		// The saved message has all its text before the tool calls. Thinking that opened the response has
		// to open the message too, and thinking for text after a tool call has no place left.
		const beforeToolUseId = this.hasOtherBlock ? toolUseId : undefined
		if (toolUseId || !this.hasToolUse) {
			this.collected.push(
				...this.pending.map((block) => (beforeToolUseId ? { block, beforeToolUseId } : { block })),
			)
		}
		this.pending = []
		this.hasOtherBlock = true
		this.hasToolUse ||= toolUseId !== undefined
	}

	/** Thinking that nothing followed is left out: an assistant message must not end with it. */
	getBlocks(): CollectedThinkingBlock[] {
		return this.collected
	}
}

/** Puts collected thinking blocks back where the model produced them. */
export function insertThinkingBlocks<T extends { type: string; id?: string }>(
	content: T[],
	collected: CollectedThinkingBlock[],
): (T | ThinkingBlock)[] {
	const leading = collected.filter(({ beforeToolUseId }) => !beforeToolUseId).map(({ block }) => block)
	const rest = content.flatMap((item) => {
		if (item.type !== "tool_use" || !item.id) return [item]
		const id = sanitizeToolUseId(item.id)
		const before = collected.filter(
			({ beforeToolUseId }) => beforeToolUseId && sanitizeToolUseId(beforeToolUseId) === id,
		)
		return [...before.map(({ block }) => block), item]
	})
	return [...leading, ...rest]
}

function isThinkingBlock(block: unknown): boolean {
	const type = (block as { type?: string } | null)?.type
	return type === "thinking" || type === "redacted_thinking"
}

export function stripThinkingBlocks<T extends { content?: unknown }>(messages: T[]): T[] {
	return messages.map((message) =>
		Array.isArray(message.content) && message.content.some(isThinkingBlock)
			? { ...message, content: message.content.filter((block) => !isThinkingBlock(block)) }
			: message,
	)
}

/** Whether tool results follow the last answer, so that the model continues its turn. */
function continuesToolUse(messages: Anthropic.Messages.MessageParam[]): boolean {
	const lastAnswer = messages.map(({ role }) => role).lastIndexOf("assistant")
	return messages
		.slice(lastAnswer + 1)
		.some(({ content }) => Array.isArray(content) && content.some((block) => block.type === "tool_result"))
}

/**
 * Sends the request again without thinking blocks if the API refuses them, for example because another
 * endpoint signed them earlier in the task. With a thinking budget, a turn that continues after tool
 * results must start with a thinking block, so `canUseBudget` is false for a retry in such a turn.
 */
export async function withThinkingFallback<T>(
	messages: Anthropic.Messages.MessageParam[],
	send: (messages: Anthropic.Messages.MessageParam[], canUseBudget: boolean) => Promise<T>,
): Promise<T> {
	try {
		return await send(messages, true)
	} catch (error) {
		const { status, $metadata, message } = (error ?? {}) as {
			status?: number
			$metadata?: { httpStatusCode?: number }
			message?: string
		}
		const hasThinking = messages.some(({ content }) => Array.isArray(content) && content.some(isThinkingBlock))
		const isContinuation = continuesToolUse(messages)
		if (
			(!hasThinking && !isContinuation) ||
			(status ?? $metadata?.httpStatusCode) !== 400 ||
			!/signature|thinking/i.test(message ?? "")
		) {
			throw error
		}
		logger.warn("AnthropicStream", "Thinking blocks were refused; retrying without them", error)
		return send(stripThinkingBlocks(messages), !isContinuation)
	}
}
