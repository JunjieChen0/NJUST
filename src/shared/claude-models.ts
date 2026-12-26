// Matches "claude-opus-4-7" and "claude-sonnet-5", but not the date in "claude-opus-4-20250514".
const CLAUDE_VERSION = /claude-(opus|sonnet|haiku|fable|mythos)-(\d{1,2})(?:[-.](\d{1,2}))?(?!\d)/

function parseClaudeVersion(modelId: string): { family: string; major: number; minor: number } | undefined {
	const match = CLAUDE_VERSION.exec(modelId)
	return match ? { family: match[1]!, major: Number(match[2]), minor: Number(match[3] ?? 0) } : undefined
}

/** Claude 5 and later think unless told otherwise, and tie thinking blocks to the exact conversation. */
export function isClaude5OrLater(modelId: string): boolean {
	return (parseClaudeVersion(modelId)?.major ?? 0) >= 5
}

/** These models reject `temperature` and `thinking.budget_tokens` with a 400; they only accept adaptive thinking. */
export function requiresAdaptiveThinking(modelId: string): boolean {
	const version = parseClaudeVersion(modelId)
	if (!version) return modelId.includes("claude-mythos-preview")
	return version.major >= 5 || (version.family === "opus" && version.major === 4 && version.minor >= 7)
}
