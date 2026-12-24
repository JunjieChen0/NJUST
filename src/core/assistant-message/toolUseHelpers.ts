import { serializeError } from "serialize-error"
import { Anthropic } from "@anthropic-ai/sdk"
import type { ToolName, ClineAsk, ExtensionState, ToolProgressStatus } from "@njust-ai/types"
import { TelemetryEventName } from "@njust-ai/types"
import { TelemetryService } from "@njust-ai/telemetry"
import { customToolRegistry } from "@njust-ai/core/custom-tools"
import type { ToolResponse, ToolUse, PushToolResultOptions } from "../../shared/tools"
import { getErrorMessage } from "../../shared/error-utils"
import { logger } from "../../shared/logger"
import { formatResponse } from "../prompts/responses"
import { sanitizeToolUseId } from "../../utils/tool-id"
import { checkAutoApproval } from "../auto-approval"
import { AskIgnoredError } from "../task/AskIgnoredError"
import { Task } from "../task/Task"
import { toolRegistry } from "../tools/ToolRegistry"
import { ReadFileTool } from "../tools/ReadFileTool"
import { dedupeReadonlyToolCalls, partitionToolCalls } from "../tools/toolOrchestration"
import type { ToolCallbacks } from "../tools/BaseTool"
import { mergeToolParamsForValidation, validateToolUse } from "../tools/validateToolUse"
import { isReadOnlyCangjieAgent, validateCheckOnlyToolUse } from "../verification/checkOnlyGuard"
import { validateToolParams } from "../tools/toolParamValidator"
import { getToolResultBudget, truncateToolResult, estimateTokens } from "../tools/toolResultBudget"
import type { ModeConfig } from "@njust-ai/types"
import { defaultModeSlug, getModeBySlug } from "../../shared/modes"
import { markUserContentReadyIfDrained } from "./streamState"

/**
 * Calls that a batch checked but did not run because they need the user's approval.
 * A batch never prompts, because a prompt is dropped when another call in the batch
 * adds a message; these run serially.
 */
const callsAwaitingApproval = new WeakSet<ToolUse>()

/**
 * Shows progress on the message of the current tool call. It must not add a message of its own:
 * that would split a command from its approval prompt and output.
 */
export async function reportToolProgress(
	cline: Pick<Task, "clineMessages" | "updateClineMessage">,
	status: ToolProgressStatus,
): Promise<void> {
	const lastMessage = cline.clineMessages.at(-1)
	if (lastMessage?.type !== "ask") return
	lastMessage.progressStatus = status
	await cline.updateClineMessage(lastMessage)
}

export function applyToolResultTokenBudget(cline: Task, text: string): string {
	const contextWindow = cline.api.getModel().info?.contextWindow ?? 200_000
	const budget = getToolResultBudget(contextWindow)
	if (estimateTokens(text) <= budget.singleMax) {
		return text
	}
	return truncateToolResult(text, budget.singleMax)
}
function isConcurrencySafeToolUseBlock(block: ToolUse): boolean {
	return toolRegistry.getConcurrencySafeNames().has(block.name as ToolName)
}
async function handleConcurrencySafeToolUse(
	cline: Task,
	block: ToolUse,
	callbacks: ToolCallbacks,
	abortSignal?: AbortSignal,
): Promise<boolean> {
	const tool = toolRegistry.get(block.name)
	if (tool && toolRegistry.getConcurrencySafeNames().has(block.name as ToolName)) {
		const merged: ToolCallbacks = abortSignal ? { ...callbacks, abortSignal } : callbacks
		await tool.handle(cline, block as ToolUse, merged)
		return true
	}
	return false
}
export function buildToolDescription(block: ToolUse, customModes?: ModeConfig[]): string {
	switch (block.name) {
		case "execute_command":
			return `[${block.name} for '${block.params.command}']`
		case "read_file":
			if (block.nativeArgs) {
				return (toolRegistry.get("read_file") as ReadFileTool).getReadFileToolDescription(
					block.name,
					block.nativeArgs as { path?: string },
				)
			}
			return (toolRegistry.get("read_file") as ReadFileTool).getReadFileToolDescription(block.name, block.params)
		case "write_to_file": {
			const na = block.nativeArgs as { path?: string } | undefined
			const p = block.params?.path ?? na?.path ?? ""
			return `[${block.name} for '${p}']`
		}
		case "apply_diff":
			return block.params?.path ? `[${block.name} for '${block.params.path}']` : `[${block.name}]`
		case "search_files":
			return `[${block.name} for '${block.params.regex}'${
				block.params.file_pattern ? ` in '${block.params.file_pattern}'` : ""
			}]`
		case "edit":
		case "search_and_replace":
		case "search_replace":
		case "edit_file":
			return `[${block.name} for '${block.params.file_path}']`
		case "apply_patch":
		case "attempt_completion":
		case "update_todo_list":
			return `[${block.name}]`
		case "list_files": {
			const na = block.nativeArgs as { path?: string } | undefined
			const p = (block.params?.path as string | undefined) ?? na?.path ?? "."
			return `[${block.name} for '${p}']`
		}
		case "use_mcp_tool":
		case "access_mcp_resource":
			return `[${block.name} for '${block.params.server_name}']`
		case "ask_followup_question":
			return `[${block.name} for '${block.params.question}']`
		case "switch_mode":
			return `[${block.name} to '${block.params.mode_slug}'${block.params.reason ? ` because: ${block.params.reason}` : ""}]`
		case "codebase_search":
			return `[${block.name} for '${block.params.query}']`
		case "read_command_output":
			return `[${block.name} for '${block.params.artifact_id}']`
		case "new_task": {
			const mode = block.params.mode ?? defaultModeSlug
			const message = block.params.message ?? "(no message)"
			const modeName = getModeBySlug(mode, customModes)?.name ?? mode
			return `[${block.name} in ${modeName} mode: '${message}']`
		}
		case "run_slash_command":
			return `[${block.name} for '${block.params.command}'${block.params.args ? ` with args: ${block.params.args}` : ""}]`
		case "skill":
			return `[${block.name} for '${block.params.skill}'${block.params.args ? ` with args: ${block.params.args}` : ""}]`
		case "generate_image":
			return `[${block.name} for '${block.params.path}']`
		case "web_search":
			return `[${block.name} for '${block.params.search_query}']`
		default:
			return `[${block.name}]`
	}
}
export async function validateToolUseBlock(
	cline: Task,
	block: ToolUse,
	toolCallId: string,
	mode: string | undefined,
	customModes: ModeConfig[] | undefined,
	stateExperiments: Record<string, unknown> | undefined,
	disabledTools: string[] | undefined,
	allowedTools: string[] | undefined,
): Promise<boolean> {
	if (block.partial) return true
	const modelInfo = cline.api.getModel()
	const rawIncludedTools = modelInfo?.info?.includedTools
	const { resolveToolAlias } = await import("../prompts/tools/filter-tools-for-mode")
	const includedTools = Array.isArray(rawIncludedTools)
		? rawIncludedTools
				.filter((tool): tool is string => typeof tool === "string")
				.map((tool) => resolveToolAlias(tool))
		: undefined
	try {
		const merged = mergeToolParamsForValidation(block)
		const agentStageError = cline.cangjieRuntimePolicy?.validateAgentStageToolUse?.(
			block.name,
			merged,
			Boolean(cline.parentTaskId || cline.allowedTools || allowedTools),
		)
		if (agentStageError) {
			throw new Error(agentStageError)
		}
		const isCheckOnlyContext =
			(cline.taskMode === "cangjie" && cline.cangjieRuntimePolicy?.isCheckOnlyRoute?.() === true) ||
			isReadOnlyCangjieAgent(cline.agentType)
		const checkOnlyError = isCheckOnlyContext
			? validateCheckOnlyToolUse(
					stateExperiments?.customTools && customToolRegistry.has(block.name)
						? "custom_tool"
						: resolveToolAlias(block.name),
					merged,
				)
			: null
		if (checkOnlyError) {
			throw new Error(checkOnlyError)
		}
		const toolRequirements =
			disabledTools?.reduce(
				(acc: Record<string, boolean>, tool: string) => {
					acc[tool] = false
					const resolvedToolName = resolveToolAlias(tool)
					acc[resolvedToolName] = false
					return acc
				},
				{} as Record<string, boolean>,
			) ?? {}
		validateToolUse(
			block.name as ToolName,
			mode ?? defaultModeSlug,
			customModes ?? [],
			toolRequirements,
			merged,
			stateExperiments as Record<string, boolean> | undefined,
			includedTools,
			allowedTools,
		)
		if (!block.partial) {
			const paramCheck = validateToolParams(block.name, merged)
			if (!paramCheck.valid) {
				throw new Error(paramCheck.error!)
			}
		}
	} catch (error) {
		cline.consecutiveMistakeCount++
		try {
			cline.recordToolError(block.name as ToolName, getErrorMessage(error))
		} catch (recordError) {
			logger.debug("ToolUse", "recordToolError failed", recordError)
		}
		const errorContent = formatResponse.toolError(getErrorMessage(error))
		cline.pushToolResultToUserContent({
			type: "tool_result",
			tool_use_id: sanitizeToolUseId(toolCallId),
			content: typeof errorContent === "string" ? errorContent : "(validation error)",
			is_error: true,
		})
		TelemetryService.reportError(error, TelemetryEventName.ASSISTANT_MESSAGE_ERROR)
		return false
	}
	return true
}
export async function checkToolRepetition(
	cline: Task,
	block: ToolUse,
	pushToolResult: (content: ToolResponse) => void,
): Promise<boolean> {
	if (block.partial) return true
	// `block` is a copy; the batch marks and counts the original.
	const original = cline.assistantMessageContent[cline.currentStreamingContentIndex]
	if (original?.type === "tool_use" && callsAwaitingApproval.has(original)) return true
	const repetitionCheck = cline.toolRepetitionDetector.check(block)
	if (!repetitionCheck.allowExecution && repetitionCheck.askUser) {
		const { response, text, images } = await cline.ask(
			repetitionCheck.askUser.messageKey as ClineAsk,
			repetitionCheck.askUser.messageDetail.replace("{toolName}", block.name),
		)

		if (response === "messageResponse") {
			cline.userMessageContent.push(
				{
					type: "text" as const,
					text: `Tool repetition limit reached. User feedback: ${text}`,
				},
				...formatResponse.imageBlocks(images),
			)
			await cline.say("user_feedback", text, images)
		}
		pushToolResult(
			formatResponse.toolError(
				`Tool call repetition limit reached for ${block.name}. Please try a different approach.`,
			),
		)
		return false
	}
	return true
}
/** Applies the checks of serial dispatch, in order. Rejected calls get their result here. */
async function filterValidCalls(
	cline: Task,
	calls: ToolUse[],
	state: Partial<ExtensionState> | undefined,
): Promise<ToolUse[]> {
	const allowedTools = cline.allowedTools ? Array.from(cline.allowedTools) : undefined
	const valid: ToolUse[] = []
	for (const call of calls) {
		const toolCallId = call.id ?? ""
		const isValid = await validateToolUseBlock(
			cline,
			call,
			toolCallId,
			state?.mode,
			state?.customModes,
			state?.experiments,
			state?.disabledTools,
			allowedTools,
		)
		if (!isValid) continue
		const canProceed = await checkToolRepetition(cline, call, (content) =>
			cline.pushToolResultToUserContent({
				type: "tool_result",
				tool_use_id: sanitizeToolUseId(toolCallId),
				content: typeof content === "string" ? content : JSON.stringify(content),
			}),
		)
		if (canProceed) valid.push(call)
	}
	return valid
}

export async function tryEagerBatch(cline: Task): Promise<boolean> {
	try {
		const state = await cline.providerRef.deref()?.getState()
		const autoApproveOn = Boolean(state?.autoApprovalEnabled)
		if (autoApproveOn && !cline.didRejectTool) {
			const start = cline.currentStreamingContentIndex
			const run: ToolUse[] = []
			const finishedIds = new Set(
				cline.userMessageContent.flatMap((content) =>
					content.type === "tool_result" ? [content.tool_use_id] : [],
				),
			)
			for (let i = start; i < cline.assistantMessageContent.length; i++) {
				const b = cline.assistantMessageContent[i]
				if (!b || b.type !== "tool_use") break
				// Partial handlers only update the UI; consuming them would lose the final tool call.
				if (b.partial) break
				if (!b.id || !b.nativeArgs) break
				const tb = b
				if (callsAwaitingApproval.has(tb)) break
				// Finished in an earlier batch that stopped at a call needing approval.
				if (finishedIds.has(sanitizeToolUseId(b.id))) break
				if (!isConcurrencySafeToolUseBlock(tb)) break
				if (cline.toolExecution.streamingExecutor.shouldEagerExecute(cline, tb) !== "eager") break
				run.push(tb)
			}
			if (run.length > 1) {
				const deduped = dedupeReadonlyToolCalls(await filterValidCalls(cline, run, state))
				const duplicateToOriginal = deduped.duplicateToOriginal
				const runUnique = deduped.uniqueCalls
				const batches = partitionToolCalls(runUnique, (call) => isConcurrencySafeToolUseBlock(call))
				let cascadeStop = false
				const allowedToolsSet: ReadonlySet<string> | undefined = cline.allowedTools
					? cline.allowedTools instanceof Set
						? cline.allowedTools
						: new Set(cline.allowedTools)
					: undefined
				const runOne = async (toolBlock: ToolUse, batchSignal?: AbortSignal) => {
					if (cline.abort || cline.didRejectTool || cascadeStop) return
					if (batchSignal?.aborted) return
					const toolCallId = toolBlock.id ?? ""
					if (allowedToolsSet && !allowedToolsSet.has(toolBlock.name)) {
						cline.pushToolResultToUserContent({
							type: "tool_result",
							tool_use_id: sanitizeToolUseId(toolCallId),
							content: formatResponse.toolError(
								`Tool "${toolBlock.name}" is not allowed for this delegated agent context.`,
							),
							is_error: true,
						})
						return
					}
					let hasToolResult = false
					const pushToolResult = (content: ToolResponse, second?: string[] | PushToolResultOptions) => {
						if (hasToolResult) return
						const opts = second && !Array.isArray(second) ? second : undefined
						let resultContent: string
						let imageBlocks: Anthropic.ImageBlockParam[] = []
						if (typeof content === "string") {
							resultContent = content || "(tool did not return anything)"
						} else {
							const textBlocks = content.filter((item) => item.type === "text")
							imageBlocks = content.filter((item) => item.type === "image") as Anthropic.ImageBlockParam[]
							resultContent =
								textBlocks.map((item) => (item as Anthropic.TextBlockParam).text).join("\n") ||
								"(tool did not return anything)"
						}
						const isErrorResult =
							opts?.isError ?? (typeof content === "string" && content.includes("<error>"))
						const budgetedResultContent = applyToolResultTokenBudget(cline, resultContent)
						cline.pushToolResultToUserContent({
							type: "tool_result",
							tool_use_id: sanitizeToolUseId(toolCallId),
							content: budgetedResultContent,
							is_error: isErrorResult || undefined,
						})
						if (imageBlocks.length > 0) cline.userMessageContent.push(...imageBlocks)
						if (toolBlock.name === "execute_command" && isErrorResult) {
							cascadeStop = true
						}
						hasToolResult = true
					}
					const askApproval: ToolCallbacks["askApproval"] = async (
						type,
						partialMessage,
						progressStatus,
						isProtected,
					) => {
						if (type !== "tool") {
							return await cline
								.ask(type, partialMessage, false, progressStatus, isProtected || false)
								.then((r) => r.response === "yesButtonClicked")
						}
						const approval = await checkAutoApproval({
							state: await cline.providerRef.deref()?.getState(),
							ask: type,
							text: partialMessage,
							isProtected,
						})
						if (approval.decision === "approve") return true
						callsAwaitingApproval.add(toolBlock)
						throw new AskIgnoredError("needs approval outside the batch")
					}
					const handleError: ToolCallbacks["handleError"] = async (action, error) => {
						if (error instanceof AskIgnoredError) return
						const err = error instanceof Error ? error : new Error(String(error))
						const errorString = `Error ${action}: ${JSON.stringify(serializeError(err))}`
						await cline.say("error", `Error ${action}:\n${getErrorMessage(err)}`)
						pushToolResult(formatResponse.toolError(errorString), { isError: true })
						if (toolBlock.name === "execute_command") {
							cascadeStop = true
						}
					}
					const reportProgress: ToolCallbacks["reportProgress"] = (status) =>
						reportToolProgress(cline, status)
					try {
						await handleConcurrencySafeToolUse(
							cline,
							toolBlock,
							{
								askApproval,
								handleError,
								pushToolResult,
								reportProgress,
							},
							batchSignal,
						)
					} catch (error) {
						if (!(error instanceof AskIgnoredError)) throw error
						logger.debug(
							"ToolUse",
							`Left ${toolBlock.name} (${toolBlock.id}) for individual approval`,
							error,
						)
					}
				}
				for (const batch of batches) {
					if (cascadeStop) {
						for (const skipped of batch.calls) {
							cline.pushToolResultToUserContent({
								type: "tool_result",
								tool_use_id: sanitizeToolUseId(skipped.id ?? ""),
								content: formatResponse.toolError(
									"Skipped due to prior execute_command failure in this tool batch.",
								),
								is_error: true,
							})
						}
						continue
					}
					if (batch.mode === "parallel") {
						await cline.toolExecution.streamingExecutor.runEagerBatch(
							cline,
							batch.calls,
							async (toolBlock, signal) => runOne(toolBlock, signal),
						)
					} else {
						await runOne(batch.calls[0]!)
					}
				}
				for (const [dupId, originId] of duplicateToOriginal.entries()) {
					const existing = cline.userMessageContent.find(
						(block): block is Anthropic.ToolResultBlockParam =>
							block.type === "tool_result" && block.tool_use_id === sanitizeToolUseId(originId),
					)
					if (existing) {
						cline.pushToolResultToUserContent({
							type: "tool_result",
							tool_use_id: sanitizeToolUseId(dupId),
							content: existing.content,
							is_error: existing.is_error,
						})
						continue
					}
					const duplicate = run.find((call) => call.id === dupId)
					const original = run.find((call) => call.id === originId)
					if (duplicate && original && callsAwaitingApproval.has(original)) {
						callsAwaitingApproval.add(duplicate)
					}
				}
				// Serial dispatch resumes at the first call that needs approval and skips
				// the later ones that already have a result.
				const firstAwaiting = run.findIndex((call) => callsAwaitingApproval.has(call))
				cline.currentStreamingContentIndex += firstAwaiting === -1 ? run.length : firstAwaiting
				markUserContentReadyIfDrained(cline)
				return true
			}
		}
	} catch (err) {
		logger.error(
			"PresentAssistantMessage",
			"[presentAssistantMessage] Auto-approve eager batch path failed; falling back to serial execution:",
			err,
		)
		TelemetryService.reportError(err, TelemetryEventName.ASSISTANT_MESSAGE_ERROR)
	}
	return false
}
