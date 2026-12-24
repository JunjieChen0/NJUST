import type { ClineSayTool } from "@njust-ai/types"

import { redactApiSecrets } from "../../utils/redactApiSecrets"

const SECRET_KEY = /(?:apiKey|token)$/i

/** Hides credentials by key name, in nested objects as well. */
export function redactSecrets(key: string, value: unknown): unknown {
	if (value && typeof value === "object" && !Array.isArray(value)) {
		return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, redactSecrets(name, item)]))
	}
	return SECRET_KEY.test(key) && value ? "[redacted]" : value
}

/**
 * Describes a tool call for an approval prompt that has no dedicated layout.
 *
 * Uses its own `tool` value rather than the tool's name: auto-approval matches
 * on that value, and a generic permission request must always reach the user.
 */
export function permissionRequestText(toolName: string, params: Record<string, unknown>): string {
	// `{ key, value }` arguments name the secret in one field and hold it in the other.
	const args = typeof params.key === "string" ? { ...params, value: redactSecrets(params.key, params.value) } : params
	return JSON.stringify({
		tool: "toolPermission",
		toolName,
		content: redactApiSecrets(JSON.stringify(redactSecrets("", args), null, 2)),
	} satisfies ClineSayTool)
}
