import type { ClineMessage } from "./message.js"

/** The difference between the chat messages the webview holds and the current ones. */
export interface ClineMessagesDelta {
	/** `clineMessagesRevision` the webview must hold for the delta to apply. */
	baseRevision: number
	/** Number of messages after applying the delta. */
	length: number
	/** New and changed messages with their positions. */
	changed: { index: number; message: ClineMessage }[]
}
