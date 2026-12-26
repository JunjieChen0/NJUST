import {
	type ClineAsk,
	type ClineSayTool,
	type McpServerUse,
	type FollowUpData,
	type ExtensionState,
	isNonBlockingAsk,
	ALWAYS_ALLOW_ALL_MODES,
} from "@njust-ai/types"

import { ClineAskResponse } from "../shared/WebviewMessage.js"
import { logger } from "../shared/logger.js"

import { isWriteToolAction, isReadOnlyToolAction } from "./tools.js"
import { isMcpToolAlwaysAllowed } from "./mcp.js"
import { getCommandDecision } from "./commands.js"
import { isIrreversibleCommand, needsConfirmationInBypass } from "./commandPolicy.js"
import { classifyBashCommand } from "./bashClassifier.js"
import { matchPatternRules, type PatternRule } from "./patternRules.js"
import { getPromptedCommand } from "./highRiskPrompt.js"

// We have auto-approval actions for different categories.
export type AutoApprovalState =
	| "alwaysAllowReadOnly"
	| "alwaysAllowWrite"
	| "alwaysAllowMcp"
	| "alwaysAllowModeSwitch"
	| "alwaysAllowSubtasks"
	| "alwaysAllowExecute"
	| "alwaysAllowFollowupQuestions"

// Some of these actions have additional settings associated with them.
export type AutoApprovalStateOptions =
	| "autoApprovalEnabled"
	| "alwaysAllowReadOnlyOutsideWorkspace" // For `alwaysAllowReadOnly`.
	| "alwaysAllowWriteOutsideWorkspace" // For `alwaysAllowWrite`.
	| "alwaysAllowWriteProtected"
	| "followupAutoApproveTimeoutMs" // For `alwaysAllowFollowupQuestions`.
	| "mcpServers" // For `alwaysAllowMcp`.
	| "allowedCommands" // For `alwaysAllowExecute`.
	| "deniedCommands"
	| "commandPatternRules"

export type CheckAutoApprovalResult =
	| { decision: "approve" }
	| { decision: "deny" }
	| { decision: "ask" }
	| {
			decision: "timeout"
			timeout: number
			fn: () => { askResponse: ClineAskResponse; text?: string; images?: string[] }
	  }

export async function checkAutoApproval({
	state,
	ask,
	text,
	isProtected,
}: {
	state?: Partial<ExtensionState> & { commandPatternRules?: PatternRule[]; unattendedMode?: boolean }
	ask: ClineAsk
	text?: string
	/** A write to a protected file, or a command whose `text` comes from `formatHighRiskPrompt` */
	isProtected?: boolean
}): Promise<CheckAutoApprovalResult> {
	// Recovery confirmations must not reset retry budgets through automatic approval.
	if (ask === "api_req_failed") return { decision: "ask" }

	if (isNonBlockingAsk(ask)) {
		return { decision: "approve" }
	}

	if (!state || !state.autoApprovalEnabled) {
		return { decision: "ask" }
	}

	// The rules are about the command, not about the warning around a high-risk one. The model controls
	// the text, so the text itself cannot tell whether there is a warning.
	const command = ask === "command" && isProtected && text ? getPromptedCommand(text) : text

	// Master "approve all" toggle: when enabled AND the current mode is in
	// the allowed list, approve everything without checking individual toggles.
	// In disallowed modes the toggle is silently ignored (falls through to
	// per-category checks below).
	//
	// Exception: deletes, commits, irreversible commands and writes to protected files still need a
	// person, even when bypass is active. Unattended runs have nobody to ask, so they are refused instead.
	if (
		state.alwaysAllowAll === true &&
		state.mode &&
		(ALWAYS_ALLOW_ALL_MODES as readonly string[]).includes(state.mode)
	) {
		if (ask === "command" && command && needsConfirmationInBypass(command)) {
			return { decision: state.unattendedMode === true ? "deny" : "ask" }
		}
		if (ask === "tool" && isProtected && state.alwaysAllowWriteProtected !== true) {
			return { decision: state.unattendedMode === true ? "deny" : "ask" }
		}
		return { decision: "approve" }
	}

	if (ask === "followup") {
		if (state.alwaysAllowFollowupQuestions === true) {
			try {
				const suggestion = (JSON.parse(text || "{}") as FollowUpData).suggest?.[0]

				if (
					suggestion &&
					typeof state.followupAutoApproveTimeoutMs === "number" &&
					state.followupAutoApproveTimeoutMs > 0
				) {
					return {
						decision: "timeout",
						timeout: state.followupAutoApproveTimeoutMs,
						fn: () => ({ askResponse: "messageResponse", text: suggestion.answer }),
					}
				} else {
					return { decision: "ask" }
				}
			} catch (err) {
				logger.debug("AutoApproval", "followup JSON parse failed, falling back to ask", err)
				return { decision: "ask" }
			}
		} else {
			return { decision: "ask" }
		}
	}

	if (ask === "use_mcp_server") {
		if (!text) {
			return { decision: "ask" }
		}

		try {
			const mcpServerUse = JSON.parse(text) as McpServerUse

			if (mcpServerUse.type === "use_mcp_tool") {
				return state.alwaysAllowMcp === true && isMcpToolAlwaysAllowed(mcpServerUse, state.mcpServers)
					? { decision: "approve" }
					: { decision: "ask" }
			} else if (mcpServerUse.type === "access_mcp_resource") {
				return state.alwaysAllowMcp === true ? { decision: "approve" } : { decision: "ask" }
			}
		} catch (err) {
			logger.debug("AutoApproval", "MCP use JSON parse failed, falling back to ask", err)
			return { decision: "ask" }
		}

		return { decision: "ask" }
	}

	if (ask === "command") {
		if (!command) {
			return { decision: "ask" }
		}

		// Always classify dangerous commands first - pattern rules cannot override this.
		const risk = classifyBashCommand(command)
		if (risk === "dangerous") return { decision: "deny" }

		const patternRules = state.commandPatternRules ?? []
		// A high-risk command can be denied by the rules, but the user still has to confirm it.
		const patternDecision = matchPatternRules(command, patternRules)
		if (patternDecision === "deny") return { decision: "deny" }
		if (patternDecision === "allow" && !isProtected) return { decision: "approve" }

		if (risk === "medium" && state.alwaysAllowExecute !== true) return { decision: "ask" }

		if (state.alwaysAllowExecute === true) {
			const decision = getCommandDecision(command, state.allowedCommands || [], state.deniedCommands || [])

			if (decision === "auto_approve") {
				// A bare "*" does not cover high-risk and irreversible commands; an explicit entry does.
				const explicitlyAllowed = (state.allowedCommands || []).filter((entry) => entry.trim() !== "*")
				const needsConfirmation =
					state.unattendedMode !== true &&
					(isProtected || isIrreversibleCommand(command)) &&
					getCommandDecision(command, explicitlyAllowed, state.deniedCommands || []) !== "auto_approve"
				return { decision: needsConfirmation ? "ask" : "approve" }
			} else if (decision === "auto_deny") {
				return { decision: "deny" }
			} else {
				return { decision: "ask" }
			}
		}
	}

	if (ask === "tool") {
		let tool: ClineSayTool | undefined

		try {
			tool = JSON.parse(text || "{}")
		} catch (error) {
			logger.error("AutoApproval", "Failed to parse tool:", error)
		}

		if (!tool) {
			return { decision: "ask" }
		}

		// updateTodoList is a low-risk UI-only operation (no file or network access).
		// Auto-approve when auto-approval is enabled; otherwise require confirmation.
		if (tool.tool === "updateTodoList") {
			return { decision: "approve" }
		}

		// The skill tool loads pre-defined instructions from global or project skills.
		// It does not read arbitrary files — skills must be explicitly installed/defined by the user.
		// However, skills may trigger subsequent tool calls which are individually evaluated.
		// Only auto-approve when the user has explicitly enabled read-only auto-approval.
		if (tool.tool === "skill") {
			return state.alwaysAllowReadOnly === true ? { decision: "approve" } : { decision: "ask" }
		}

		if (tool?.tool === "switchMode") {
			return state.alwaysAllowModeSwitch === true ? { decision: "approve" } : { decision: "ask" }
		}

		if (["newTask", "finishTask", "send_message", "agent"].includes(tool?.tool)) {
			return state.alwaysAllowSubtasks === true ? { decision: "approve" } : { decision: "ask" }
		}

		// Reads picked by a remote server never inherit the local read-only auto-approval.
		if (tool.source === "cloud-agent" && isReadOnlyToolAction(tool)) {
			return { decision: "ask" }
		}

		const isOutsideWorkspace = !!tool.isOutsideWorkspace

		if (isReadOnlyToolAction(tool)) {
			return state.alwaysAllowReadOnly === true &&
				(!isOutsideWorkspace || state.alwaysAllowReadOnlyOutsideWorkspace === true)
				? { decision: "approve" }
				: { decision: "ask" }
		}

		if (isWriteToolAction(tool)) {
			return state.alwaysAllowWrite === true &&
				(!isOutsideWorkspace || state.alwaysAllowWriteOutsideWorkspace === true) &&
				(!isProtected || state.alwaysAllowWriteProtected === true)
				? { decision: "approve" }
				: { decision: "ask" }
		}
	}

	return { decision: "ask" }
}

export { AutoApprovalHandler } from "./AutoApprovalHandler.js"
export { isIrreversibleCommand, needsConfirmationInBypass } from "./commandPolicy.js"
export { formatHighRiskPrompt } from "./highRiskPrompt.js"
export { containsDangerousSubstitution, getCommandDecision, getSingleCommandDecision } from "./commands.js"
