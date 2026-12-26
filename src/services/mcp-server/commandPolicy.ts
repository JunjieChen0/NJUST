import { getCommandDecision } from "../../core/auto-approval"

/**
 * Why a command chosen by a remote party must not run, or undefined if it may.
 * It has to be in the allowed commands even if the user approves it: denied commands
 * are only compared as text, and the same command can be written in many ways.
 * For the same reason there is no exception for the programs of the Cangjie SDK.
 */
export function getCommandPolicyError(
	command: string,
	allowedCommands: string[] = [],
	deniedCommands: string[] = [],
): string | undefined {
	if (allowedCommands.length === 0 && deniedCommands.length === 0) return undefined

	const decision = getCommandDecision(command, allowedCommands, deniedCommands)
	if (decision === "auto_approve") return undefined
	return decision === "auto_deny"
		? `Command denied by policy: ${command}`
		: `Command requires explicit approval in the setting njust-ai.allowedCommands: ${command}`
}
