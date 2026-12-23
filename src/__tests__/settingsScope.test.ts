import { readFileSync } from "fs"
import * as path from "path"

import { describe, expect, it } from "vitest"

const manifest = JSON.parse(readFileSync(path.resolve(__dirname, "../package.json"), "utf8")) as {
	contributes: { configuration: { properties: Record<string, { scope?: string }> } }
}
const { properties } = manifest.contributes.configuration

/**
 * A repository can ship .vscode/settings.json. Settings that choose where data
 * goes, what runs without asking, or where state is stored must ignore it.
 */
const USER_ONLY_SETTINGS = [
	"allowedCommands",
	"deniedCommands",
	"permissionRules",
	"permissionClassifierEnabled",
	"customStoragePath",
	"autoImportSettingsPath",
	"errorReporting.endpoint",
	"memrl.embeddingApiKey",
	"memrl.embeddingBaseUrl",
	"cloudAgent.serverUrl",
	"cloudAgent.applyRemoteWorkspaceOps",
	"cloudAgent.confirmRemoteWorkspaceOps",
	"cloudAgent.confirmDeferredReadTools",
	"mcpServer.enabled",
	"mcpServer.port",
	"mcpServer.bindAddress",
]

describe("settings scope", () => {
	it.each(USER_ONLY_SETTINGS)("njust-ai.%s cannot be set by a workspace", (key) => {
		expect(properties[`njust-ai.${key}`]?.scope).toBe("machine")
	})

	it("keeps every credential out of workspace settings", () => {
		const exposed = Object.keys(properties).filter(
			(key) => /(?:apiKey|token)$/i.test(key) && properties[key]!.scope !== "machine",
		)
		expect(exposed).toEqual([])
	})
})
