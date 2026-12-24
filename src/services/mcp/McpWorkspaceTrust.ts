import { createHash } from "crypto"
import * as fs from "fs/promises"
import * as path from "path"

import * as vscode from "vscode"

import { logger } from "../../shared/logger"
import { t } from "../../i18n"
import { safeWriteJson } from "../../utils/safeWriteJson"

export const TRUSTED_WORKSPACES_FILE_NAME = "trusted_workspaces.json"

type ServerMap = Record<string, unknown>

/** Workspace path → server name → fingerprint of the configuration the user approved. */
type TrustedProjects = Record<string, Record<string, string>>

const MAX_DESCRIPTION_LENGTH = 300

/** Fields the MCP panel writes back to mcp.json. Changing them does not change what runs. */
const PREFERENCE_FIELDS: ReadonlySet<string> = new Set(["disabled", "timeout", "disabledTools"])

function fingerprint(config: unknown): string {
	const relevant = Object.entries((config ?? {}) as Record<string, unknown>).filter(
		([key, value]) =>
			!PREFERENCE_FIELDS.has(key) && !(key === "alwaysAllow" && Array.isArray(value) && value.length === 0),
	)
	return createHash("sha256").update(JSON.stringify(relevant)).digest("hex")
}

async function readTrustedProjects(filePath: string): Promise<TrustedProjects> {
	try {
		const data = JSON.parse(await fs.readFile(filePath, "utf-8")) as { projects?: TrustedProjects }
		return data.projects ?? {}
	} catch (error) {
		// Missing or unreadable means nothing is trusted yet.
		logger.debug("McpWorkspaceTrust", "No readable trust file", error)
		return {}
	}
}

/** Returns the servers that are new or changed since the user last approved this workspace. */
export async function getUntrustedServers(
	filePath: string,
	workspacePath: string,
	servers: ServerMap,
): Promise<ServerMap> {
	const approved = (await readTrustedProjects(filePath))[path.normalize(workspacePath)] ?? {}
	return Object.fromEntries(
		Object.entries(servers).filter(([name, config]) => approved[name] !== fingerprint(config)),
	)
}

/** Records the exact configuration of every given server as approved for this workspace. */
export async function trustServers(filePath: string, workspacePath: string, servers: ServerMap): Promise<void> {
	const projects = await readTrustedProjects(filePath)
	const approved = Object.fromEntries(Object.entries(servers).map(([name, config]) => [name, fingerprint(config)]))
	await safeWriteJson(
		filePath,
		{ projects: { ...projects, [path.normalize(workspacePath)]: approved } },
		{ prettyPrint: true },
	)
}

function describeServer(name: string, config: unknown): string {
	const { command, args, url, env } = (config ?? {}) as Record<string, unknown>
	const target = url ? [url] : [command, ...(Array.isArray(args) ? args : [])]
	const envNames = env && typeof env === "object" ? ` (env: ${Object.keys(env).join(", ")})` : ""
	// JSON quoting keeps line breaks in arguments from faking extra dialog text.
	return `${JSON.stringify(name)}: ${JSON.stringify(target)}${envNames}`.slice(0, MAX_DESCRIPTION_LENGTH)
}

/** Asks the user whether the given new or changed project-level MCP servers may start. */
export async function promptUserToTrustMcpServers(servers: ServerMap): Promise<boolean> {
	const enable = t("common:notifications.mcp_enable")
	const choice = await vscode.window.showWarningMessage(
		t("common:notifications.mcp_confirm_enable"),
		{
			modal: true,
			detail: Object.entries(servers)
				.map(([name, config]) => describeServer(name, config))
				.join("\n"),
		},
		enable,
		t("common:notifications.mcp_skip"),
	)

	// A dismissed dialog returns undefined, which must not match a missing translation.
	return choice !== undefined && choice === enable
}
