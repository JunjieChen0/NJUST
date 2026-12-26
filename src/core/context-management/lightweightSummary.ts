import { MAX_CONDENSE_THRESHOLD, MIN_CONDENSE_THRESHOLD } from "../condense"
import { ANTHROPIC_DEFAULT_MAX_TOKENS } from "@njust-ai/core/providers"
import { TOKEN_BUFFER_TOKENS } from "./truncation"

export type WillManageContextOptions = {
	totalTokens: number
	contextWindow: number
	maxTokens?: number | null
	autoCondenseContext: boolean
	autoCondenseContextPercent: number
	profileThresholds: Record<string, number>
	currentProfileId: string
	lastMessageTokens: number
}

/**
 * Checks whether context management (condensation or truncation) will likely run based on current token usage.
 *
 * This is useful for showing UI indicators before `manageContext` is actually called,
 * without duplicating the threshold calculation logic.
 *
 * @param {WillManageContextOptions} options - The options for threshold calculation
 * @returns {boolean} True if context management will likely run, false otherwise
 */

export function willManageContext({
	totalTokens,
	contextWindow,
	maxTokens,
	autoCondenseContext,
	autoCondenseContextPercent,
	profileThresholds,
	currentProfileId,
	lastMessageTokens,
}: WillManageContextOptions): boolean {
	if (!autoCondenseContext) {
		// When auto-condense is disabled, only truncation can occur
		const reservedTokens = maxTokens || ANTHROPIC_DEFAULT_MAX_TOKENS
		const prevContextTokens = totalTokens + lastMessageTokens
		const allowedTokens = Math.max(0, contextWindow - reservedTokens - TOKEN_BUFFER_TOKENS)
		return prevContextTokens > allowedTokens
	}

	const reservedTokens = maxTokens || ANTHROPIC_DEFAULT_MAX_TOKENS
	const prevContextTokens = totalTokens + lastMessageTokens
	const allowedTokens = Math.max(0, contextWindow - reservedTokens - TOKEN_BUFFER_TOKENS)

	// Determine the effective threshold to use
	let effectiveThreshold = autoCondenseContextPercent
	const profileThreshold = profileThresholds[currentProfileId]
	if (profileThreshold !== undefined) {
		if (profileThreshold === -1) {
			effectiveThreshold = autoCondenseContextPercent
		} else if (profileThreshold >= MIN_CONDENSE_THRESHOLD && profileThreshold <= MAX_CONDENSE_THRESHOLD) {
			effectiveThreshold = profileThreshold
		}
		// Invalid values fall back to global setting (effectiveThreshold already set)
	}

	const contextPercent = contextWindow > 0 ? Math.round((100 * prevContextTokens) / contextWindow) : 0
	// Start condense slightly before the exact profile threshold to reduce “one more turn then hit limit” surprises.
	const nearCondenseThreshold =
		autoCondenseContext &&
		contextWindow > 0 &&
		contextPercent >= effectiveThreshold - 1.5 &&
		contextPercent < effectiveThreshold

	return contextPercent >= effectiveThreshold || prevContextTokens > allowedTokens || Boolean(nearCondenseThreshold)
}
