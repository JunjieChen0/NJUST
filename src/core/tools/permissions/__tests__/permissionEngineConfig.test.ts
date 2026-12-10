import { beforeEach, describe, expect, it, vi } from "vitest"

const configGet = vi.fn()

vi.mock("vscode", () => ({
	workspace: {
		getConfiguration: vi.fn(() => ({ get: configGet })),
	},
}))

vi.mock("../../../../shared/logger", () => ({
	logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock("../../../security/metrics", () => ({
	recordSecurityMetric: vi.fn(),
}))

import * as vscode from "vscode"
import { logger } from "../../../../shared/logger"
import type { PermissionRuleEngine } from "../PermissionRuleEngine"
import { PermissionRuleEngine as Engine } from "../PermissionRuleEngine"
import {
	configurePermissionEngineFromWorkspace,
	parsePermissionRules,
	refreshTaskPermissionEngine,
} from "../permissionEngineConfig"

function setSetting(key: string, value: unknown) {
	configGet.mockImplementation((name: string) => (name === key ? value : undefined))
}

describe("parsePermissionRules", () => {
	it("returns an empty result for undefined/null", () => {
		expect(parsePermissionRules(undefined)).toEqual({ rules: [], errors: [] })
		expect(parsePermissionRules(null)).toEqual({ rules: [], errors: [] })
	})

	it("rejects a non-array value", () => {
		expect(parsePermissionRules({})).toEqual({
			rules: [],
			errors: ["permissionRules: expected an array of rule objects"],
		})
	})

	it("parses valid rules with defaults", () => {
		const result = parsePermissionRules([{ id: "r1", action: "deny", toolPattern: "execute_command" }])
		expect(result.errors).toEqual([])
		expect(result.rules).toEqual([
			{
				id: "r1",
				description: "",
				action: "deny",
				toolPattern: "execute_command",
				priority: 0,
				source: "user",
			},
		])
	})

	it("preserves explicit priority, source and description", () => {
		const result = parsePermissionRules([
			{
				id: "r1",
				description: "no shell",
				action: "deny",
				toolPattern: "execute_command",
				priority: 42,
				source: "project",
			},
		])
		expect(result.rules[0]).toMatchObject({ priority: 42, source: "project", description: "no shell" })
	})

	it.each([
		[{ id: "", action: "deny", toolPattern: "*" }, "`id` must be a non-empty string"],
		[{ id: "r1", action: "block", toolPattern: "*" }, "`action` must be one of allow|deny|ask"],
		[{ id: "r1", action: "deny", toolPattern: "" }, "`toolPattern` must be a non-empty string"],
		[{ id: "r1", action: "deny", toolPattern: "*", priority: Number.NaN }, "`priority` must be a finite number"],
		[
			{ id: "r1", action: "deny", toolPattern: "*", source: "root" },
			"`source` must be one of user|project|policy|session|policySettings",
		],
		[{ id: "r1", action: "deny", toolPattern: "*", description: 7 }, "`description` must be a string"],
	])("rejects malformed rule %o", (raw, message) => {
		const result = parsePermissionRules([raw])
		expect(result.rules).toEqual([])
		expect(result.errors[0]).toContain(message)
	})

	it("rejects duplicate rule ids", () => {
		const result = parsePermissionRules([
			{ id: "r1", action: "deny", toolPattern: "a" },
			{ id: "r1", action: "allow", toolPattern: "b" },
		])
		expect(result.rules).toHaveLength(1)
		expect(result.errors[0]).toContain('duplicate rule id "r1"')
	})
})

describe("configurePermissionEngineFromWorkspace", () => {
	let engine: PermissionRuleEngine

	beforeEach(() => {
		vi.clearAllMocks()
		engine = new Engine()
		// Disable the built-in classifier so rule assertions are not affected.
		engine.setClassifierConfig({ enabledClassifiers: [] })
		configGet.mockReturnValue(undefined)
	})

	it("applies valid rules and leaves the classifier disabled by default", () => {
		configGet.mockImplementation((name: string) => {
			if (name === "permissionRules") {
				return [{ id: "deny-rm", action: "deny", toolPattern: "execute_command" }]
			}
			return undefined
		})

		configurePermissionEngineFromWorkspace(engine)

		expect(vscode.workspace.getConfiguration).toHaveBeenCalled()
		expect(engine.getRules().map((r) => r.id)).toEqual(["deny-rm"])
		expect(engine.getClassifierConfig().enabledClassifiers).toEqual([])
		expect(engine.evaluate("execute_command", {}, { isReadOnly: false, isDestructive: true })).toBe("deny")
	})

	it("enables the static classifier when the setting is true", () => {
		setSetting("permissionClassifierEnabled", true)
		configurePermissionEngineFromWorkspace(engine)
		expect(engine.getClassifierConfig().enabledClassifiers).toEqual(["static-pattern"])
	})

	it("fails closed on malformed configuration", () => {
		setSetting("permissionRules", [{ id: "broken", action: "explode", toolPattern: "*" }])
		engine.setDefaultUnmatchedAction("allow")

		configurePermissionEngineFromWorkspace(engine)

		const rules = engine.getRules()
		expect(rules).toHaveLength(1)
		expect(rules[0]).toMatchObject({ id: "invalid-config:ask-all", action: "ask", toolPattern: "*" })
		expect(logger.error).toHaveBeenCalled()
		// Even with unmatched=allow, the fail-closed rule demands approval.
		expect(engine.evaluate("write_to_file", {}, { isReadOnly: false, isDestructive: false })).toBe("ask")
	})

	it("removes stale workspace rules on reconfiguration", () => {
		setSetting("permissionRules", [{ id: "old", action: "deny", toolPattern: "read_file" }])
		configurePermissionEngineFromWorkspace(engine)
		expect(engine.getRules().map((r) => r.id)).toEqual(["old"])

		setSetting("permissionRules", [])
		configurePermissionEngineFromWorkspace(engine)
		expect(engine.getRules()).toEqual([])
	})

	it("is idempotent across repeated calls", () => {
		setSetting("permissionRules", [{ id: "r1", action: "deny", toolPattern: "a" }])
		configurePermissionEngineFromWorkspace(engine)
		configurePermissionEngineFromWorkspace(engine)
		expect(engine.getRules()).toHaveLength(1)
	})

	it("keeps asking even when another source allows the tool", () => {
		engine.addRule({
			id: "policy-allow",
			description: "org policy allow",
			action: "allow",
			toolPattern: "write_*",
			priority: 100,
			source: "policy",
		})
		setSetting("permissionRules", [{ id: "broken", action: "explode", toolPattern: "*" }])

		configurePermissionEngineFromWorkspace(engine)

		expect(engine.isForceAskAll()).toBe(true)
		expect(engine.evaluate("write_to_file", {}, { isReadOnly: false, isDestructive: false })).toBe("ask")
		// Explicit deny rules stay authoritative.
		engine.addRule({
			id: "policy-deny",
			description: "org policy deny",
			action: "deny",
			toolPattern: "delete_*",
			priority: 100,
			source: "policy",
		})
		expect(engine.evaluate("delete_file", {}, { isReadOnly: false, isDestructive: true })).toBe("deny")
	})

	it("clears force-ask once the configuration is valid again", () => {
		setSetting("permissionRules", [{ id: "broken", action: "explode", toolPattern: "*" }])
		configurePermissionEngineFromWorkspace(engine)
		expect(engine.isForceAskAll()).toBe(true)

		setSetting("permissionRules", [{ id: "ok", action: "deny", toolPattern: "execute_command" }])
		configurePermissionEngineFromWorkspace(engine)
		expect(engine.isForceAskAll()).toBe(false)
	})

	it("does not remove or overwrite non-workspace rules", () => {
		engine.addRule({
			id: "policy-1",
			description: "org policy",
			action: "deny",
			toolPattern: "x",
			priority: 1,
			source: "policy",
		})
		setSetting("permissionRules", [{ id: "r1", action: "deny", toolPattern: "a" }])
		configurePermissionEngineFromWorkspace(engine)
		expect(
			engine
				.getRules()
				.map((r) => r.id)
				.sort(),
		).toEqual(["policy-1", "r1"])
	})
})

describe("refreshTaskPermissionEngine", () => {
	let engine: PermissionRuleEngine

	beforeEach(() => {
		vi.clearAllMocks()
		engine = new Engine()
	})

	it("marks the engine unattended when the host state says so", async () => {
		const hostRef = { deref: () => ({ getState: async () => ({ unattendedMode: true }) }) }

		await refreshTaskPermissionEngine(engine, hostRef)

		expect(engine.isUnattended()).toBe(true)
		expect(engine.getMode()).toBe("default")
	})

	it("clears the unattended flag for interactive runs", async () => {
		engine.setUnattended(true)
		const hostRef = { deref: () => ({ getState: async () => ({}) }) }

		await refreshTaskPermissionEngine(engine, hostRef)

		expect(engine.isUnattended()).toBe(false)
	})

	it("fails closed when the host state cannot be read", async () => {
		const hostRef = {
			deref: () => ({ getState: async () => Promise.reject(new Error("state unavailable")) }),
		}

		await refreshTaskPermissionEngine(engine, hostRef)

		expect(engine.getMode()).toBe("ask")
		expect(engine.isUnattended()).toBe(true)
		expect(logger.error).toHaveBeenCalled()
	})

	it("falls back to an interactive default when the host is gone", async () => {
		engine.setMode("ask")
		engine.setUnattended(true)

		await refreshTaskPermissionEngine(engine, { deref: () => undefined })

		expect(engine.getMode()).toBe("default")
		expect(engine.isUnattended()).toBe(false)
	})
})
