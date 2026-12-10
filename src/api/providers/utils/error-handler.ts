/**
 * General error handler for API provider errors
 * Transforms technical errors into user-friendly messages while preserving metadata
 *
 * This utility ensures consistent error handling across all API providers:
 * - Preserves HTTP status codes for UI-aware error display
 * - Maintains error details for retry logic (e.g., RetryInfo for 429 errors)
 * - Provides consistent error message formatting
 * - Enables telemetry and debugging with complete error context
 */

import { ApiProviderError } from "@njust-ai/types"
import i18n from "../../../i18n/setup"
import { logger } from "../../../shared/logger"
import { redactApiSecrets } from "../../../utils/redactApiSecrets"

type ProviderErrorLike = Error & {
	error?: { metadata?: { raw?: unknown } }
	status?: number
	/** Some SDKs (e.g. the Ollama client) expose the HTTP status only as `statusCode`. */
	statusCode?: number
	errorDetails?: unknown
	code?: string
	$metadata?: unknown
	headers?: unknown
	retryAfter?: number
}

/**
 * Extract an HTTP status code from a caught error value.
 *
 * Works with SDK error objects that carry `.status`, `.statusCode`, `.code`, or
 * `.$metadata.httpStatusCode` (AWS SDK / Bedrock).  Returns `undefined`
 * when no numeric status can be found.
 */
export function extractHttpStatus(error: unknown): number | undefined {
	if (typeof error !== "object" || error === null) return undefined
	const e = error as Record<string, unknown>
	if (typeof e.status === "number") return e.status
	if (typeof e.statusCode === "number") return e.statusCode
	if (typeof e.code === "number") return e.code as number
	const meta = e.$metadata as Record<string, unknown> | undefined
	if (meta && typeof meta.httpStatusCode === "number") return meta.httpStatusCode
	return undefined
}

/**
 * Handles API provider errors and transforms them into user-friendly messages
 * while preserving important metadata for retry logic and UI display.
 *
 * @param error - The error to handle
 * @param providerName - The name of the provider for context in error messages
 * @param options - Optional configuration for error handling
 * @returns A wrapped Error with preserved metadata (status, errorDetails, code)
 *
 * @example
 * // Basic usage
 * try {
 *   await apiClient.createMessage(...)
 * } catch (error) {
 *   throw handleProviderError(error, "OpenAI")
 * }
 *
 * @example
 * // With custom message prefix
 * catch (error) {
 *   throw handleProviderError(error, "Anthropic", { messagePrefix: "streaming" })
 * }
 */
export function handleProviderError(
	error: unknown,
	providerName: string,
	options?: {
		/** Custom message prefix (default: "completion") */
		messagePrefix?: string
		/** Custom message transformer */
		messageTransformer?: (msg: string) => string
	},
): ApiProviderError {
	const messagePrefix = options?.messagePrefix || "completion"

	if (error instanceof Error) {
		const anyErr = error as ProviderErrorLike
		const rawMsg = anyErr?.error?.metadata?.raw || error.message || ""
		const msg = redactApiSecrets(String(rawMsg))

		// Log the original error details for debugging
		logger.error(providerName, "API error:", {
			message: msg,
			name: error.name,
			stack: error.stack ? redactApiSecrets(error.stack) : undefined,
			status: anyErr.status,
		})

		let wrapped: ApiProviderError

		// Special case: Invalid character/ByteString conversion error in API key
		// This is specific to OpenAI-compatible SDKs
		if (msg.includes("Cannot convert argument to a ByteString")) {
			wrapped = new ApiProviderError(i18n.t("common:errors.api.invalidKeyInvalidChars"))
		} else {
			// Apply custom transformer if provided, otherwise use default format
			const safeMsg = msg
			const finalMessage = options?.messageTransformer
				? redactApiSecrets(options.messageTransformer(safeMsg))
				: redactApiSecrets(`${providerName} ${messagePrefix} error: ${safeMsg}`)
			wrapped = new ApiProviderError(finalMessage)
		}

		// Preserve HTTP status and structured details for retry/backoff + UI
		// These fields are used by Task.backoffAndAnnounce() and ChatRow/ErrorRow
		// to provide status-aware error messages and handling
		const status = anyErr.status ?? (typeof anyErr.statusCode === "number" ? anyErr.statusCode : undefined)
		if (status !== undefined) {
			wrapped.status = status
		}
		if (anyErr.errorDetails !== undefined) {
			wrapped.errorDetails = anyErr.errorDetails
		}
		if (anyErr.code !== undefined) {
			wrapped.code = anyErr.code
		}
		// Preserve AWS-specific metadata if present (for Bedrock)
		if (anyErr.$metadata !== undefined) {
			wrapped.$metadata = anyErr.$metadata
		}
		// Preserve headers / retryAfter so ApiRetryExecutor can honour Retry-After
		if (anyErr.headers !== undefined) {
			;(wrapped as ApiProviderError & { headers?: unknown }).headers = anyErr.headers
		}
		if (typeof anyErr.retryAfter === "number") {
			;(wrapped as ApiProviderError & { retryAfter?: number }).retryAfter = anyErr.retryAfter
		}

		return wrapped
	}

	// Non-Error: wrap with provider-specific prefix
	logger.error(providerName, "Non-Error exception:", redactApiSecrets(String(error)))
	const wrapped = new ApiProviderError(redactApiSecrets(`${providerName} ${messagePrefix} error: ${String(error)}`))

	// Also try to preserve status for non-Error exceptions (e.g., plain objects with status)
	const nonErrorStatus = extractHttpStatus(error)
	if (nonErrorStatus !== undefined) {
		wrapped.status = nonErrorStatus
	}

	return wrapped
}
