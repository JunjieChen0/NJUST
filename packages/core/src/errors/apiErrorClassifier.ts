export type ApiErrorKind =
	| "prompt_too_long"
	| "max_output_tokens"
	| "context_window_exceeded"
	| "rate_limit"
	| "auth_error"
	| "capacity"
	| "server_error"
	| "network_error"
	| "stale_connection"
	| "timeout"
	| "media_too_large"
	| "model_overloaded"
	| "invalid_tool_use"
	| "content_policy"
	| "partial_response"
	| "unknown"

type ApiErrorLike = {
	message?: unknown
	status?: unknown
	code?: unknown
	stop_reason?: unknown
	stopReason?: unknown
}

function asApiErrorLike(error: unknown): ApiErrorLike {
	return error !== null && typeof error === "object" ? (error as ApiErrorLike) : {}
}

const MAX_CLASSIFIED_MESSAGE_LENGTH = 4_000

/** Like `/first.*second.*third/`, but linear: that expression backtracks for seconds on repetitive text. */
function hasInOrder(text: string, ...words: string[]): boolean {
	return text.split(/[\n\r\u2028\u2029]/).some((line) => {
		let from = 0
		return words.every((word) => {
			const index = line.indexOf(word, from)
			from = index + word.length
			return index !== -1
		})
	})
}

export function classifyApiError(error: unknown): ApiErrorKind {
	const e = asApiErrorLike(error)
	// Bounded because the message can be long, such as an HTML error page.
	const msg = String(e.message ?? "")
		.slice(0, MAX_CLASSIFIED_MESSAGE_LENGTH)
		.toLowerCase()
	const status = Number(e.status ?? 0)
	const code = String(e.code ?? "").toLowerCase()
	const stopReason = String(e.stop_reason ?? e.stopReason ?? "").toLowerCase()

	if (
		/too large|size exceeds|payload too large/.test(msg) ||
		hasInOrder(msg, "file", "too", "big") ||
		hasInOrder(msg, "media", "limit") ||
		status === 413
	) {
		return "media_too_large"
	}
	if (/content policy|content_policy|safety|content filter|moderation|flagged|blocked by policy/.test(msg)) {
		return "content_policy"
	}
	if (
		/tool_use|invalid tool|tool call|invalid_tool/.test(msg) ||
		hasInOrder(msg, "tool", "schema") ||
		hasInOrder(msg, "tool", "format")
	) {
		return "invalid_tool_use"
	}
	if (
		hasInOrder(msg, "prompt", "too", "long") ||
		hasInOrder(msg, "input", "too", "long") ||
		hasInOrder(msg, "request", "too", "large")
	) {
		return "prompt_too_long"
	}

	if (/max[_\s-]?tokens|max[_\s-]?output[_\s-]?tokens|output token limit/.test(msg)) {
		return "max_output_tokens"
	}
	if (/context window|context length|token limit exceeded/.test(msg)) {
		return "context_window_exceeded"
	}
	if (stopReason === "max_tokens" || stopReason === "length") {
		return "partial_response"
	}

	if (status === 429 || /rate limit|too many requests/.test(msg)) {
		return "rate_limit"
	}
	if (
		status === 401 ||
		status === 403 ||
		/unauthorized|forbidden|authentication/.test(msg) ||
		hasInOrder(msg, "invalid", "api", "key")
	) {
		return "auth_error"
	}

	if (status === 529 || /capacity/.test(msg)) {
		return "capacity"
	}
	if (
		status === 503 ||
		/overloaded/.test(msg) ||
		hasInOrder(msg, "model", "unavailable") ||
		hasInOrder(msg, "service", "unavailable")
	) {
		return "model_overloaded"
	}
	if (status >= 500) {
		return "server_error"
	}

	if (/econnreset|epipe|socket hang up/.test(msg)) {
		return "stale_connection"
	}
	if (/etimedout|esockettimedout/.test(msg) || /etimedout|esockettimedout/.test(code) || /timeout/.test(msg)) {
		return "timeout"
	}
	if (/network|econn|fetch failed|enotfound|econnrefused/.test(msg)) {
		return "network_error"
	}

	return "unknown"
}
