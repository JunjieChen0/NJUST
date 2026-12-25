import type { ToolName } from "@njust-ai/types"
import type OpenAI from "openai"

import { asMock } from "../../../__tests__/helpers/asMock"
import type { ToolUse } from "../../../shared/tools"
import { NativeToolCallFormatter } from "../../assistant-message/NativeToolCallFormatter"
import { getNativeTools } from "../../prompts/tools/native-tools"
import type { Task } from "../../task/Task"
import type { BaseTool, ToolCallbacks } from "../BaseTool"
import "../registerAllTools"
import { validateToolParams } from "../toolParamValidator"
import { toolRegistry } from "../ToolRegistry"
import { mergeToolParamsForValidation } from "../validateToolUse"

type JsonSchema = {
	type?: string | string[]
	enum?: unknown[]
	items?: JsonSchema
	properties?: Record<string, JsonSchema>
	required?: string[]
}

/** Arguments that a tool needs in addition to the ones its JSON schema marks as required. */
const EXTRA_ARGUMENTS: Record<string, Record<string, unknown>> = {
	config: { key: "language" },
	lsp: { line: 1, character: 1 },
	notebook_edit: { content: "text" },
	web_fetch: { url: "https://example.com" },
}

function sample(schema: JsonSchema): unknown {
	if (schema.enum) return schema.enum[0]
	switch (Array.isArray(schema.type) ? schema.type[0] : schema.type) {
		case "number":
		case "integer":
			return 1
		case "boolean":
			return true
		case "array":
			return [sample(schema.items ?? { type: "string" })]
		case "object":
			return Object.fromEntries(
				Object.entries(schema.properties ?? {}).map(([key, value]) => [key, sample(value)]),
			)
		default:
			return "x"
	}
}

/** Models with strict schemas send null for every optional parameter that they do not use. */
function toolArguments(name: string, schema: JsonSchema, useOptional: boolean): Record<string, unknown> {
	const entries = Object.entries(schema.properties ?? {}).map(([key, value]) => {
		const optional = value.type?.includes("null") || !schema.required?.includes(key)
		return [key, optional && !useOptional ? null : sample(value)]
	})
	return { ...Object.fromEntries(entries), ...EXTRA_ARGUMENTS[name] }
}

const tools = getNativeTools().filter(
	(tool): tool is OpenAI.Chat.ChatCompletionFunctionTool => tool.type === "function",
)

describe.each([
	["all parameters", true],
	["optional parameters sent as null", false],
])("tool calls with %s", (_case, useOptional) => {
	it.each(tools.map((tool) => [tool.function.name, tool.function.parameters as JsonSchema] as const))(
		"%s runs",
		async (name, schema) => {
			const tool = asMock<BaseTool<ToolName>>(toolRegistry.get(name as ToolName))
			const block = NativeToolCallFormatter.parseToolCall({
				id: "call-1",
				name: name as ToolName,
				arguments: JSON.stringify(toolArguments(name, schema, useOptional)),
			})
			expect(validateToolParams(name, mergeToolParamsForValidation(block as ToolUse))).toMatchObject({
				valid: true,
			})

			const execute = vi.spyOn(tool, "execute").mockResolvedValue(undefined)
			const pushToolResult = vi.fn()
			try {
				await tool.handle(
					asMock<Task>({ taskId: "task", cwd: process.cwd(), permissionRuleEngine: undefined }),
					asMock<Parameters<typeof tool.handle>[1]>(block),
					asMock<ToolCallbacks>({
						askApproval: vi.fn().mockResolvedValue(true),
						handleError: vi.fn(),
						pushToolResult,
					}),
				)
				expect(pushToolResult).not.toHaveBeenCalled()
				expect(execute).toHaveBeenCalledOnce()
			} finally {
				execute.mockRestore()
			}
		},
	)
})
