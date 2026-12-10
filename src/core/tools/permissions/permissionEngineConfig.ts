/**
 * Workspace configuration → PermissionRuleEngine wiring.
 *
 * Reads two VS Code settings under the extension namespace:
 *  - `permissionRules`: array of serializable permission rules (no conditions)
 *  - `permissionClassifierEnabled`: whether the static pattern classifier
 *    participates in the evaluation chain (default: false, explicit-rules-only).
 *
 * Invalid configuration fails closed: a single malformed rule disables all
 * configured rules, installs an `ask`-everything rule and switches the engine
 * into force-ask mode so an allow rule from another source cannot weaken it.
 */

import * as vscode from "vscode"

import { logger } from "../../../shared/logger"
import { Package } from "../../../shared/package"
import { computePermissionMode } from "../../webview/ClineProviderState"

import { PermissionRuleEngine } from "./PermissionRuleEngine"
import type { PermissionAction, PermissionRule, PermissionSource } from "./PermissionRule"

export type { PermissionRuleEngine }

export const PERMISSION_RULES_SETTING = "permissionRules"
export const PERMISSION_CLASSIFIER_SETTING = "permissionClassifierEnabled"

const VALID_ACTIONS: ReadonlySet<string> = new Set<PermissionAction>(["allow", "deny", "ask"])
const VALID_SOURCES: ReadonlySet<string> = new Set<PermissionSource>([
	"user",
	"project",
	"policy",
	"session",
	"policySettings",
])

const FAIL_CLOSED_RULE_ID = "invalid-config:ask-all"

export interface ParseRulesResult {
	rules: PermissionRule[]
	errors: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
}

function describeError(index: number, message: string): string {
	return `permissionRules[${index}]: ${message}`
}

function parseRule(value: unknown, index: number): PermissionRule | string {
	if (!isRecord(value)) {
		return describeError(index, "rule must be an object")
	}

	const { id, description, action, toolPattern, priority, source } = value

	if (typeof id !== "string" || id.trim().length === 0) {
		return describeError(index, "`id` must be a non-empty string")
	}
	if (description !== undefined && typeof description !== "string") {
		return describeError(index, "`description` must be a string when present")
	}
	if (typeof action !== "string" || !VALID_ACTIONS.has(action)) {
		return describeError(index, `\`action\` must be one of allow|deny|ask`)
	}
	if (typeof toolPattern !== "string" || toolPattern.trim().length === 0) {
		return describeError(index, "`toolPattern` must be a non-empty string")
	}
	if (priority !== undefined && (typeof priority !== "number" || !Number.isFinite(priority))) {
		return describeError(index, "`priority` must be a finite number when present")
	}
	if (source !== undefined && (typeof source !== "string" || !VALID_SOURCES.has(source))) {
		return describeError(index, "`source` must be one of user|project|policy|session|policySettings")
	}

	return {
		id: id.trim(),
		description: typeof description === "string" ? description : "",
		action: action as PermissionAction,
		toolPattern: toolPattern.trim(),
		priority: typeof priority === "number" ? priority : 0,
		// Workspace settings are machine-local, so default to the "user" layer.
		source: (source as PermissionSource | undefined) ?? "user",
	}
}

/**
 * Validate and convert the raw setting value into engine rules.
 * Never throws; returns all validation errors alongside the parsed rules.
 */
export function parsePermissionRules(raw: unknown): ParseRulesResult {
	if (raw === undefined || raw === null) {
		return { rules: [], errors: [] }
	}
	if (!Array.isArray(raw)) {
		return { rules: [], errors: ["permissionRules: expected an array of rule objects"] }
	}

	const rules: PermissionRule[] = []
	const errors: string[] = []
	for (let index = 0; index < raw.length; index++) {
		const parsed = parseRule(raw[index], index)
		if (typeof parsed === "string") {
			errors.push(parsed)
			continue
		}
		if (rules.some((rule) => rule.id === parsed.id)) {
			errors.push(describeError(index, `duplicate rule id "${parsed.id}"`))
			continue
		}
		rules.push(parsed)
	}

	return { rules, errors }
}

/**
 * Synchronise the engine with the current workspace settings.
 *
 * Replaces previously configured workspace rules (source "user"), applies the
 * classifier toggle, and installs a fail-closed ask-all rule when the array is
 * malformed. Idempotent: safe to call on every task start.
 */
export function configurePermissionEngineFromWorkspace(engine: PermissionRuleEngine): void {
	const config = vscode.workspace.getConfiguration(Package.name)

	// This module is the only producer of "user"-source rules.
	for (const existing of [...engine.getRules()]) {
		if (existing.source === "user" || existing.id === FAIL_CLOSED_RULE_ID) {
			engine.removeRule(existing.id)
		}
	}

	const { rules, errors } = parsePermissionRules(config.get<unknown>(PERMISSION_RULES_SETTING))

	if (errors.length > 0) {
		for (const error of errors) {
			logger.error("PermissionEngineConfig", error)
		}
		engine.addRule({
			id: FAIL_CLOSED_RULE_ID,
			description: "Invalid njust-ai.permissionRules configuration; require approval for all tools",
			action: "ask",
			toolPattern: "*",
			priority: Number.MAX_SAFE_INTEGER,
			source: "policy",
		})
		// Rule precedence is deny > allow > ask, so the ask-all rule alone would
		// lose to any allow rule from another source. Force-ask makes the
		// fail-closed guarantee independent of what else is installed.
		engine.setForceAskAll(true)
	} else {
		for (const rule of rules) {
			engine.addRule(rule)
		}
		engine.setForceAskAll(false)
	}

	const classifierEnabled = config.get<boolean>(PERMISSION_CLASSIFIER_SETTING) ?? false
	engine.setClassifierConfig({
		enabledClassifiers: classifierEnabled ? ["static-pattern"] : [],
	})

	logger.debug(
		"PermissionEngineConfig",
		`permission engine configured: rules=${errors.length > 0 ? "fail-closed" : rules.length} classifier=${classifierEnabled}`,
	)
}

type PermissionHost = {
	getState(): Promise<Parameters<typeof computePermissionMode>[0] & { unattendedMode?: boolean }>
}

/**
 * Refresh the engine's mode and unattended flag from live host state.
 * Failures fail closed: "ask" mode plus unattended, so prompts that need a
 * human are refused instead of waiting for a response nobody can give.
 */
export async function refreshTaskPermissionEngine(
	engine: PermissionRuleEngine,
	hostRef: WeakRef<PermissionHost>,
): Promise<void> {
	try {
		const host = hostRef.deref()
		if (!host) {
			engine.setMode("default")
			engine.setUnattended(false)
			return
		}
		const state = await host.getState()
		engine.setMode(computePermissionMode(state))
		engine.setUnattended(state.unattendedMode === true)
	} catch (error) {
		logger.error("PermissionEngineConfig", "Failed to refresh permission state; failing closed", error)
		engine.setMode("ask")
		engine.setUnattended(true)
	}
}

/**
 * Create the engine every Task wires into BaseTool.permissionContext. Explicit
 * workspace rules come first; unmatched tools auto-allow to preserve historical
 * behavior. Mode refresh failures fail closed to "ask".
 */
export function createTaskPermissionEngine(hostRef: WeakRef<PermissionHost>): PermissionRuleEngine {
	const engine = new PermissionRuleEngine()
	configurePermissionEngineFromWorkspace(engine)
	engine.setDefaultUnmatchedAction("allow")
	void refreshTaskPermissionEngine(engine, hostRef)
	return engine
}
