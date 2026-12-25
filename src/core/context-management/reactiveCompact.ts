import type { ApiMessage } from "../task-persistence/apiMessages"
import { microcompactMessages } from "./microcompact"
import { snipCompactMessages } from "./snipCompact"
import { truncateConversation } from "./truncation"

/**
 * Aggressive compact path used only after API hard failures (e.g. prompt too long).
 */
export function reactiveCompactMessages(messages: ApiMessage[], contextPercent: number, taskId: string): ApiMessage[] {
	const micro = microcompactMessages(messages)
	const snip = snipCompactMessages(micro, {
		contextPercent: Math.max(85, contextPercent),
		triggerPercent: 0,
		keepRecentMessages: 6,
	})
	if (snip.length <= 12) return snip
	return truncateConversation(snip, 0.4, taskId).messages
}
