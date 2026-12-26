const HEADER = "[High risk] Confirm before running this command:\n"
const REASONS = "\n\nReasons: "

/** The approval text of a command that the user has to look at closely. */
export function formatHighRiskPrompt(command: string, reasons: string[]): string {
	return `${HEADER}${command}${REASONS}${reasons.join("; ")}`
}

/** The command in a text made by `formatHighRiskPrompt`. Never use it on other text, which can imitate one. */
export function getPromptedCommand(text: string): string {
	if (!text.startsWith(HEADER)) return text
	const reasonsStart = text.lastIndexOf(REASONS)
	return text.slice(HEADER.length, reasonsStart < HEADER.length ? undefined : reasonsStart)
}
