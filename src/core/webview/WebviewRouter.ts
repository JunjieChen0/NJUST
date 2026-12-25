import type * as vscode from "vscode"

import type { ExtensionMessage, ExtensionState } from "@njust-ai/types"

import { logger } from "../../shared/logger"
import { ClineMessagesSync } from "./ClineMessagesSync"

/** Warn threshold for serialized webview message payload (1 MB) */
const PAYLOAD_WARN_BYTES = 1 * 1024 * 1024
/**
 * Truncate threshold for serialized webview message payload (64 MB). Messages carry their images
 * inline, so a lower limit would leave the chat of a task with a few screenshots empty.
 */
const PAYLOAD_TRUNCATE_BYTES = 64 * 1024 * 1024

export interface IWebviewRouterHost {
	isDisposed(): boolean
	getWebview(): vscode.Webview | undefined
	buildState(): Promise<ExtensionState>
}

export class WebviewRouter {
	private readonly messagesSync = new ClineMessagesSync()

	constructor(private readonly host: IWebviewRouterHost) {}

	/** Call when the webview has no messages yet, or lost track of them. */
	public enableMessageDeltas(): void {
		this.messagesSync.enable()
	}

	public async postMessage(original: ExtensionMessage): Promise<void> {
		if (this.host.isDisposed()) {
			return
		}

		let message = original
		try {
			if (message.type === "state" && message.state) {
				message = { ...message, state: this.messagesSync.encode(message.state) }
			} else if (message.type === "messageUpdated" && message.clineMessage) {
				this.messagesSync.markUpdated(message.clineMessage.id)
			}
			const serialized = JSON.stringify(message)
			const sizeBytes = Buffer.byteLength(serialized, "utf-8")

			if (sizeBytes > PAYLOAD_TRUNCATE_BYTES) {
				logger.error(
					"WebviewRouter",
					`postMessage payload ${Math.round(sizeBytes / 1024 / 1024)}MB exceeds ${Math.round(PAYLOAD_TRUNCATE_BYTES / 1024 / 1024)}MB limit (type: ${message.type}). Truncating large fields.`,
				)

				// For state messages, strip known large arrays and retry
				if (message.type === "state" && message.state) {
					const {
						taskHistory: _t,
						clineMessages: _c,
						clineMessagesDelta: _d,
						clineMessagesRevision: _r,
						...truncatedState
					} = message.state
					this.messagesSync.invalidate()
					await this.host.getWebview()?.postMessage({
						type: "state",
						state: { ...truncatedState, _truncated: true },
					})
				} else {
					logger.error("WebviewRouter", `Skipping undelivered message (type: ${message.type})`)
				}
				return
			}

			if (sizeBytes > PAYLOAD_WARN_BYTES) {
				logger.warn(
					"WebviewRouter",
					`postMessage payload ${Math.round(sizeBytes / 1024 / 1024)}MB exceeds ${Math.round(PAYLOAD_WARN_BYTES / 1024 / 1024)}MB threshold (type: ${message.type}). Consider chunked delivery.`,
				)
			}

			const delivered = await this.host.getWebview()?.postMessage(message)
			if (delivered === false) this.messagesSync.invalidate()
		} catch (error) {
			this.messagesSync.invalidate()
			logger.debug("ClineProvider", `postMessageToWebview: view disposed (message type: ${message.type})`, error)
		}
	}

	public async postState(): Promise<void> {
		const state = await this.host.buildState()
		await this.postMessage({ type: "state", state })
	}

	public async postStateWithoutTaskHistory(): Promise<void> {
		const state = await this.host.buildState()
		const { taskHistory: _omit, ...rest } = state
		await this.postMessage({ type: "state", state: rest })
	}

	public async postStateWithoutClineMessages(): Promise<void> {
		const state = await this.host.buildState()
		const { clineMessages: _omitMessages, taskHistory: _omitHistory, ...rest } = state
		await this.postMessage({ type: "state", state: rest })
	}
}
