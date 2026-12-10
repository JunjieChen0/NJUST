import { logger } from "../../shared/logger"

type VerificationOverrideHost = {
	ask(type: "tool", text?: string): Promise<{ response: string }>
	permissionRuleEngine?: { isUnattended(): boolean }
}

/**
 * Ask the user to accept a delivery whose system verification could not run.
 *
 * Unattended runs (CLI print/stream mode, evals) have nobody to answer, so the
 * override is refused instead of waiting for a response that can never arrive.
 * Bypass mode does not auto-approve either: verification that could not run
 * must stay visible, and silently accepting it would deliver unverified work.
 */
export async function requestVerificationOverride(host: VerificationOverrideHost, reason: string): Promise<boolean> {
	if (host.permissionRuleEngine?.isUnattended()) {
		logger.warn("VerificationOverride", "Unattended run: refusing manual verification override", { reason })
		return false
	}

	const { response } = await host.ask(
		"tool",
		JSON.stringify({
			tool: "attempt_completion",
			isProtected: false,
			isVerificationOverride: true,
			reason,
		}),
	)
	return response === "yesButtonClicked"
}
