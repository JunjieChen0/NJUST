import type { ExtensionState } from "@njust-ai/types"

import { findLast } from "../../shared/array"

interface SentMessage {
	id: string
	/** Serialized form the webview holds, or undefined when its copy may differ. */
	json: string | undefined
}

/**
 * Tracks which chat messages the webview already holds, so that a state push
 * carries only new and changed ones instead of the whole conversation.
 *
 * Inactive until the webview announces support: other consumers of the state
 * (such as the CLI) keep receiving every message.
 */
export class ClineMessagesSync {
	private enabled = false
	private revision = 0
	private lastSeq = 0
	private sent: SentMessage[] | undefined

	/** The webview supports deltas and holds nothing yet: send everything next time. */
	enable(): void {
		this.enabled = true
		this.sent = undefined
	}

	/** A push may not have arrived: send everything next time. */
	invalidate(): void {
		this.sent = undefined
	}

	/** The message was sent on its own, so include it again in the next push. */
	markUpdated(id: string): void {
		const entry = findLast(this.sent ?? [], (message) => message.id === id)
		if (entry) entry.json = undefined
	}

	encode(state: Partial<ExtensionState>): Partial<ExtensionState> {
		if (!this.enabled || !state.clineMessages) return state

		const { clineMessages, ...rest } = state
		if (state.clineMessagesSeq !== undefined) {
			// Built before the last push, possibly for another task.
			if (state.clineMessagesSeq < this.lastSeq) return rest
			this.lastSeq = state.clineMessagesSeq
		}

		const previous = this.sent
		const current = clineMessages.map((message) => ({ id: message.id, json: JSON.stringify(message) }))
		this.sent = current
		const baseRevision = this.revision
		this.revision += 1

		if (!previous) return { ...state, clineMessagesRevision: this.revision }
		return {
			...rest,
			clineMessagesRevision: this.revision,
			clineMessagesDelta: {
				baseRevision,
				length: clineMessages.length,
				changed: clineMessages.flatMap((message, index) =>
					current[index]!.json === previous[index]?.json ? [] : [{ index, message }],
				),
			},
		}
	}
}
