import type { ClineSayTool } from "@njust-ai/types"

import type { DeferredToolCall } from "./types"

/**
 * Describe a server-selected read for the approval prompt, or return undefined
 * when the call is not a read. The chat UI only renders its own tool names, so
 * a raw protocol name such as `read_file` would show an empty prompt.
 *
 * `source` keeps these prompts out of the local read-only auto-approval.
 */
export function buildDeferredReadApproval(call: DeferredToolCall): ClineSayTool | undefined {
	const stringArg = (key: string): string | undefined => {
		const value = call.arguments[key]
		return typeof value === "string" ? value : undefined
	}
	const target = { path: stringArg("path") ?? ".", source: "cloud-agent" }

	switch (call.tool) {
		case "read_file":
			return { tool: "readFile", ...target }
		case "list_files":
			return { tool: call.arguments.recursive === true ? "listFilesRecursive" : "listFilesTopLevel", ...target }
		case "search_files":
			return { tool: "searchFiles", ...target, regex: stringArg("regex"), filePattern: stringArg("file_pattern") }
		default:
			return undefined
	}
}
