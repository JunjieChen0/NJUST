import * as vscode from "vscode"

import {
	type ClineMessage,
	type EditQueuedMessagePayload,
	type WebviewMessage,
	checkoutDiffPayloadSchema,
	checkoutRestorePayloadSchema,
	TelemetryEventName,
	verificationDecisionPayloadSchema,
} from "@njust-ai/types"
import { type ApiMessage } from "../../task-persistence/apiMessages"
import { saveTaskMessages } from "../../task-persistence"
import { getTheme } from "../../../integrations/theme/getTheme"
import { t } from "../../../i18n"
import { checkExistKey } from "../../../shared/checkExistApiConfig"
import { setPendingTodoList } from "../../tools/UpdateTodoListTool"
import { getCommand } from "../../../utils/commands"

import { handleCheckpointRestoreOperation, stopTaskForCheckpointRestore } from "../checkpointRestoreHandler"
import { resolveIncomingImages } from "./shared-utils"
import { MessageRouter, type MessageHandlerContext } from "./MessageRouter"
import { logger } from "../../../shared/logger"
import { getErrorMessage } from "../../../shared/error-utils"
import { TelemetryService } from "@njust-ai/telemetry"
import { latestDeliveryMessage } from "../../verification/verificationMessages"

export function registerTaskHandlers(router: MessageRouter): void {
	router.register("webviewDidLaunch", handleWebviewDidLaunch)
	router.register("requestClineMessages", handleRequestClineMessages)
	router.register("newTask", handleNewTask)
	router.register("clearTask", handleClearTask)
	router.register("cancelTask", handleCancelTask)
	router.register("cancelAutoApproval", handleCancelAutoApproval)
	router.register("exportCurrentTask", handleExportCurrentTask)
	router.register("showTaskWithId", handleShowTaskWithId)
	router.register("deleteTaskWithId", handleDeleteTaskWithId)
	router.register("deleteMultipleTasksWithIds", handleDeleteMultipleTasksWithIds)
	router.register("exportTaskWithId", handleExportTaskWithId)
	router.register("getTaskWithAggregatedCosts", handleGetTaskWithAggregatedCosts)
	router.register("condenseTaskContextRequest", handleCondenseTaskContextRequest)
	router.register("didShowAnnouncement", handleDidShowAnnouncement)
	router.register("deleteMessage", handleDeleteMessage)
	router.register("submitEditedMessage", handleSubmitEditedMessage)
	router.register("deleteMessageConfirm", handleDeleteMessageConfirmEntry)
	router.register("editMessageConfirm", handleEditMessageConfirmEntry)
	router.register("updateTodoList", handleUpdateTodoList)
	router.register("focusPanelRequest", handleFocusPanelRequest)
	router.register("switchTab", handleSwitchTab)
	router.register("queueMessage", handleQueueMessage)
	router.register("removeQueuedMessage", handleRemoveQueuedMessage)
	router.register("editQueuedMessage", handleEditQueuedMessage)
	router.register("checkpointDiff", handleCheckpointDiff)
	router.register("checkpointRestore", handleCheckpointRestore)
	router.register("planAction", handlePlanAction)
	router.register("verificationDecision", handleVerificationDecision)
}

async function handleVerificationDecision(context: MessageHandlerContext, message: WebviewMessage): Promise<void> {
	const parsed = verificationDecisionPayloadSchema.safeParse(message.verificationDecision)
	const task = context.provider.getCurrentTask()
	if (!parsed.success || !task) return
	const latest = latestDeliveryMessage(task.clineMessages)
	if (!latest || latest.ts !== parsed.data.ts || !latest.verification?.claimId || latest.verification.terminal) return
	if (parsed.data.claimId !== undefined && latest.verification.claimId !== parsed.data.claimId) return
	try {
		const result = await task.cangjieVerification.recordAcceptance(
			parsed.data.decision,
			latest.verification.claimId,
		)
		if (result === "recorded") await task.updateMemoryAcceptance(parsed.data.decision)
		if (result === "recorded" && parsed.data.decision === "changes_requested") {
			await context.provider.postMessageToWebview({
				type: "invoke",
				invoke: "setChatBoxMessage",
				text: t("delivery:followup_prompt"),
			})
		}
		if (result === "superseded") {
			await vscode.window.showWarningMessage(t("common:verification.delivery_expired"))
		}
	} finally {
		await task.refreshVerificationSummary()
	}
}

// ── Shared helpers (message modification, task-internal) ──

type TaskMessageSource = {
	clineMessages: ClineMessage[]
	apiConversationHistory: ApiMessage[]
}

function findMessageIndices(messageTs: number, currentCline: TaskMessageSource) {
	const messageIndex = currentCline.clineMessages.findIndex((m: ClineMessage) => m.ts === messageTs)
	const allApiMatches = currentCline.apiConversationHistory
		.map((m: ApiMessage, idx: number) => ({ msg: m, idx }))
		.filter(({ msg }: { msg: ApiMessage }) => msg.ts === messageTs)
	const preferred = allApiMatches.find(({ msg }: { msg: ApiMessage }) => !msg.isSummary) || allApiMatches[0]
	return { messageIndex, apiConversationHistoryIndex: preferred?.idx ?? -1 }
}

function findFirstApiIndexAtOrAfter(ts: number, currentCline: TaskMessageSource) {
	if (typeof ts !== "number") return -1
	return currentCline.apiConversationHistory.findIndex((m: ApiMessage) => typeof m?.ts === "number" && m.ts >= ts)
}

async function doDeleteOperation(context: MessageHandlerContext, messageTs: number): Promise<void> {
	const currentCline = context.provider.getCurrentTask()
	if (!currentCline) {
		await vscode.window.showErrorMessage(t("common:errors.message.no_active_task_to_delete"))
		return
	}
	const { messageIndex } = findMessageIndices(messageTs, currentCline)
	let hasCheckpoint = false
	if (messageIndex !== -1) {
		const checkpoints = currentCline.clineMessages.filter(
			(m: ClineMessage) => m.say === "checkpoint_saved" && m.ts! > messageTs,
		)
		hasCheckpoint = checkpoints.length > 0
	}
	await context.provider.postMessageToWebview({ type: "showDeleteMessageDialog", messageTs, hasCheckpoint })
}

async function doDeleteConfirm(
	context: MessageHandlerContext,
	messageTs: number,
	restoreCheckpoint?: boolean,
): Promise<void> {
	const { provider } = context
	const currentCline = provider.getCurrentTask()
	if (!currentCline) return

	const { messageIndex, apiConversationHistoryIndex } = findMessageIndices(messageTs, currentCline)
	let apiIdx = apiConversationHistoryIndex
	if (apiIdx === -1 && typeof currentCline.clineMessages[messageIndex]?.ts === "number") {
		apiIdx = findFirstApiIndexAtOrAfter(currentCline.clineMessages[messageIndex].ts, currentCline)
	}
	if (messageIndex === -1) {
		await vscode.window.showErrorMessage(t("common:errors.message.message_not_found", { messageTs }))
		return
	}
	try {
		const target = currentCline.clineMessages[messageIndex]
		if (!target) {
			await vscode.window.showErrorMessage(t("common:errors.message.message_not_found", { messageTs }))
			return
		}
		if (restoreCheckpoint) {
			const cps = currentCline.clineMessages.filter(
				(m: ClineMessage) => m.say === "checkpoint_saved" && m.ts! > messageTs,
			)
			if (cps[0]?.text) {
				await handleCheckpointRestoreOperation({
					provider,
					currentCline,
					messageTs: target.ts!,
					messageIndex,
					checkpoint: { hash: cps[0].text },
					operation: "delete",
				})
			} else {
				vscode.window.showWarningMessage(t("common:notifications.checkpoint_none_before"))
			}
		} else {
			const saved = new Map<number, Record<string, unknown>>()
			for (let i = 0; i < messageIndex; i++) {
				const m = currentCline.clineMessages[i]
				if (m?.checkpoint && m.ts) saved.set(m.ts, m.checkpoint)
			}
			await currentCline.messageManager.rewindToTimestamp(target.ts!, { includeTargetMessage: false })
			for (const [ts, cp] of saved) {
				const idx = currentCline.clineMessages.findIndex((m: ClineMessage) => m.ts === ts)
				if (idx !== -1) currentCline.clineMessages[idx]!.checkpoint = cp
			}
			await saveTaskMessages({
				messages: currentCline.clineMessages,
				taskId: currentCline.taskId,
				globalStoragePath: provider.contextProxy.globalStorageUri.fsPath,
			})
			await provider.postStateToWebview()
		}
	} catch (e) {
		logger.error("TaskMessageHandler", "Error in delete message:", e)
		TelemetryService.reportError(e, TelemetryEventName.WEBVIEW_ERROR)
		vscode.window.showErrorMessage(t("common:errors.message.error_deleting_message", { error: getErrorMessage(e) }))
	}
}

async function doEditOperation(
	context: MessageHandlerContext,
	messageTs: number,
	editedContent: string,
	images?: string[],
): Promise<void> {
	const currentCline = context.provider.getCurrentTask()
	let hasCheckpoint = false
	if (currentCline) {
		const { messageIndex } = findMessageIndices(messageTs, currentCline)
		if (messageIndex !== -1) {
			hasCheckpoint =
				currentCline.clineMessages.filter(
					(m: ClineMessage) => m.say === "checkpoint_saved" && m.ts! > messageTs,
				).length > 0
		}
	}
	await context.provider.postMessageToWebview({
		type: "showEditMessageDialog",
		messageTs,
		text: editedContent,
		hasCheckpoint,
		images,
	})
}

async function doEditConfirm(
	context: MessageHandlerContext,
	messageTs: number,
	editedContent: string,
	restoreCheckpoint?: boolean,
	images?: string[],
): Promise<void> {
	const { provider } = context
	const currentCline = provider.getCurrentTask()
	if (!currentCline) return
	const { messageIndex, apiConversationHistoryIndex } = findMessageIndices(messageTs, currentCline)
	if (messageIndex === -1) {
		await vscode.window.showErrorMessage(t("common:errors.message.message_not_found", { messageTs }))
		return
	}
	try {
		const target = currentCline.clineMessages[messageIndex]
		if (!target) {
			await vscode.window.showErrorMessage(t("common:errors.message.message_not_found", { messageTs }))
			return
		}
		if (restoreCheckpoint) {
			const cps = currentCline.clineMessages.filter(
				(m: ClineMessage) => m.say === "checkpoint_saved" && m.ts! > messageTs,
			)
			if (cps[0]?.text) {
				await handleCheckpointRestoreOperation({
					provider,
					currentCline,
					messageTs: target.ts!,
					messageIndex,
					checkpoint: { hash: cps[0].text },
					operation: "edit",
					editData: { editedContent, images, apiConversationHistoryIndex },
				})
				return
			} else {
				vscode.window.showWarningMessage(t("common:notifications.checkpoint_none_before"))
			}
		}
		let delIdx = messageIndex
		let delApiIdx = apiConversationHistoryIndex
		for (let i = messageIndex; i >= 0; i--) {
			if (currentCline.clineMessages[i]?.say === "user_feedback") {
				delIdx = i
				const uts = currentCline.clineMessages[i]!.ts
				if (typeof uts === "number") {
					const ai = currentCline.apiConversationHistory.findIndex((m: ApiMessage) => m.ts === uts)
					if (ai !== -1) delApiIdx = ai
				}
				break
			}
		}
		if (delApiIdx === -1 && typeof currentCline.clineMessages[delIdx]?.ts === "number") {
			delApiIdx = findFirstApiIndexAtOrAfter(currentCline.clineMessages[delIdx]!.ts, currentCline)
		}
		const saved = new Map<number, Record<string, unknown>>()
		for (let i = 0; i < delIdx; i++) {
			const m = currentCline.clineMessages[i]
			if (m?.checkpoint && m.ts) saved.set(m.ts, m.checkpoint)
		}
		const rts = currentCline.clineMessages[delIdx]?.ts
		if (rts) await currentCline.messageManager.rewindToTimestamp(rts, { includeTargetMessage: false })
		for (const [ts, cp] of saved) {
			const idx = currentCline.clineMessages.findIndex((m: ClineMessage) => m.ts === ts)
			if (idx !== -1) currentCline.clineMessages[idx]!.checkpoint = cp
		}
		await saveTaskMessages({
			messages: currentCline.clineMessages,
			taskId: currentCline.taskId,
			globalStoragePath: provider.contextProxy.globalStorageUri.fsPath,
		})
		await provider.postStateToWebview()
		await currentCline.submitUserMessage(editedContent, images)
	} catch (e) {
		logger.error("TaskMessageHandler", "Error in edit message:", e)
		TelemetryService.reportError(e, TelemetryEventName.WEBVIEW_ERROR)
		vscode.window.showErrorMessage(t("common:errors.message.error_editing_message", { error: getErrorMessage(e) }))
	}
}

// ── Registered handlers ──

async function handleRequestClineMessages(context: MessageHandlerContext): Promise<void> {
	context.provider.webviewRouter.enableMessageDeltas()
	await context.provider.postStateToWebviewWithoutTaskHistory()
}

async function handleWebviewDidLaunch(context: MessageHandlerContext, message: WebviewMessage): Promise<void> {
	const { provider, updateGlobalState } = context
	if (message.messageDeltas) provider.webviewRouter.enableMessageDeltas()
	const customModes = await provider.customModesManager.getCustomModes()
	await updateGlobalState("customModes", customModes)
	void provider.postStateToWebview()
	void provider.workspaceTracker?.initializeFilePaths()
	void getTheme().then((t) => provider.postMessageToWebview({ type: "theme", text: JSON.stringify(t) }))
	const mcpHub = provider.getMcpHub()
	if (mcpHub) void provider.postMessageToWebview({ type: "mcpServers", mcpServers: mcpHub.getAllServers() })
	provider.providerSettingsManager
		.listConfig()
		.then(async (list) => {
			if (!list) return
			if (list.length === 1) {
				if (!checkExistKey(list[0])) {
					const { apiConfiguration } = await provider.getState()
					if (checkExistKey(apiConfiguration)) {
						await provider.providerSettingsManager.saveConfig(list[0]!.name ?? "default", apiConfiguration)
						list[0]!.apiProvider = apiConfiguration.apiProvider
					}
				}
			}
			const curName = context.getGlobalState("currentApiConfigName")
			if (curName && !(await provider.providerSettingsManager.hasConfig(curName))) {
				const name = list[0]?.name
				await updateGlobalState("currentApiConfigName", name)
				if (name) {
					await provider.activateProviderProfile({ name })
					return
				}
			}
			await Promise.all([
				updateGlobalState("listApiConfigMeta", list),
				provider.postMessageToWebview({ type: "listApiConfig", listApiConfig: list }),
			])
		})
		.catch((e: Error) =>
			provider.log(`Error list api configuration: ${JSON.stringify(e, Object.getOwnPropertyNames(e), 2)}`),
		)
	provider.isViewLaunched = true
}

async function handleNewTask(context: MessageHandlerContext, message: WebviewMessage): Promise<void> {
	try {
		const resolved = await resolveIncomingImages(context, { text: message.text, images: message.images })
		await context.provider.createTask(
			resolved.text,
			resolved.images,
			undefined,
			{ taskId: message.taskId },
			message.taskConfiguration,
		)
		await context.provider.postMessageToWebview({ type: "invoke", invoke: "newChat" })
	} catch (error) {
		await context.provider.postMessageToWebview({ type: "invoke", invoke: "newChat" })
		vscode.window.showErrorMessage(t("common:notifications.task_create_failed", { error: getErrorMessage(error) }))
	}
}

async function handleClearTask(context: MessageHandlerContext, _message: WebviewMessage): Promise<void> {
	await context.provider.clearTask()
	void context.provider.postStateToWebview()
}

async function handleCancelTask(context: MessageHandlerContext, _message: WebviewMessage): Promise<void> {
	await context.provider.cancelTask()
}

function handleCancelAutoApproval(context: MessageHandlerContext, _message: WebviewMessage): void {
	context.provider.getCurrentTask()?.cancelAutoApprovalTimeout()
}

function handleExportCurrentTask(context: MessageHandlerContext, _message: WebviewMessage): void {
	const id = context.provider.getCurrentTask()?.taskId
	if (id) void context.provider.exportTaskWithId(id)
}

function handleShowTaskWithId(context: MessageHandlerContext, message: WebviewMessage): void {
	if (!message.text) return
	void context.provider.showTaskWithId(message.text)
}

function handleCondenseTaskContextRequest(context: MessageHandlerContext, message: WebviewMessage): void {
	if (!message.text) return
	void context.provider.condenseTaskContext(message.text)
}

function handleDeleteTaskWithId(context: MessageHandlerContext, message: WebviewMessage): void {
	if (!message.text) return
	void context.provider.deleteTaskWithId(message.text)
}

async function handleDeleteMultipleTasksWithIds(
	context: MessageHandlerContext,
	message: WebviewMessage,
): Promise<void> {
	const { provider } = context
	const ids = message.ids
	if (!Array.isArray(ids)) return
	const BATCH = 20
	const results: { id: string; success: boolean }[] = []
	logger.info("TaskMessageHandler", `Batch deletion started: ${ids.length} tasks total`)
	for (let i = 0; i < ids.length; i += BATCH) {
		const batch = ids.slice(i, i + BATCH)
		const r = await Promise.all(
			batch.map(async (id: string) => {
				try {
					await provider.deleteTaskWithId(id)
					return { id, success: true }
				} catch (e) {
					logger.info("TaskMessageHandler", `Failed to delete task ${id}: ${getErrorMessage(e)}`)
					return { id, success: false }
				}
			}),
		)
		results.push(...r)
		await provider.postStateToWebview()
	}
	const ok = results.filter((r) => r.success).length
	logger.info(
		"TaskMessageHandler",
		`Batch deletion completed: ${ok}/${ids.length} tasks successful, ${ids.length - ok} tasks failed`,
	)
}

function handleExportTaskWithId(context: MessageHandlerContext, message: WebviewMessage): void {
	if (!message.text) return
	void context.provider.exportTaskWithId(message.text)
}

async function handleGetTaskWithAggregatedCosts(
	context: MessageHandlerContext,
	message: WebviewMessage,
): Promise<void> {
	const { provider } = context
	try {
		const taskId = message.text
		if (!taskId) throw new Error("Task ID is required")
		const result = await provider.getTaskWithAggregatedCosts(taskId)
		await provider.postMessageToWebview({
			type: "taskWithAggregatedCosts",
			text: taskId,
			historyItem: result.historyItem,
			aggregatedCosts: result.aggregatedCosts,
		})
	} catch (error) {
		logger.error("TaskMessageHandler", "Error getting task with aggregated costs:", error)
		TelemetryService.reportError(error, TelemetryEventName.WEBVIEW_ERROR)
		await provider.postMessageToWebview({
			type: "taskWithAggregatedCosts",
			text: message.text,
			error: getErrorMessage(error),
		})
	}
}

async function handleDidShowAnnouncement(context: MessageHandlerContext, _message: WebviewMessage): Promise<void> {
	const { provider, updateGlobalState } = context
	await updateGlobalState("lastShownAnnouncementId", provider.latestAnnouncementId)
	await provider.postStateToWebview()
}

async function handleDeleteMessage(context: MessageHandlerContext, message: WebviewMessage): Promise<void> {
	if (!context.provider.getCurrentTask()) {
		await vscode.window.showErrorMessage(t("common:errors.message.no_active_task_to_delete"))
		return
	}
	if (typeof message.value !== "number" || !Number.isFinite(message.value) || message.value <= 0) {
		await vscode.window.showErrorMessage(t("common:errors.message.invalid_timestamp_for_deletion"))
		return
	}
	await doDeleteOperation(context, message.value)
}

async function handleSubmitEditedMessage(context: MessageHandlerContext, message: WebviewMessage): Promise<void> {
	if (
		context.provider.getCurrentTask() &&
		typeof message.value === "number" &&
		message.value &&
		(message.editedMessageContent || message.images?.length)
	) {
		await doEditOperation(context, message.value, message.editedMessageContent ?? "", message.images)
	}
}

async function handleDeleteMessageConfirmEntry(context: MessageHandlerContext, message: WebviewMessage): Promise<void> {
	if (!message.messageTs) {
		await vscode.window.showErrorMessage(t("common:errors.message.cannot_delete_missing_timestamp"))
		return
	}
	if (typeof message.messageTs !== "number") {
		await vscode.window.showErrorMessage(t("common:errors.message.cannot_delete_invalid_timestamp"))
		return
	}
	await doDeleteConfirm(context, message.messageTs, message.restoreCheckpoint)
}

async function handleEditMessageConfirmEntry(context: MessageHandlerContext, message: WebviewMessage): Promise<void> {
	if (message.messageTs && (message.text || message.images?.length)) {
		const resolved = await resolveIncomingImages(context, { text: message.text, images: message.images })
		await doEditConfirm(context, message.messageTs, resolved.text, message.restoreCheckpoint, resolved.images)
	}
}

async function handleUpdateTodoList(_context: MessageHandlerContext, message: WebviewMessage): Promise<void> {
	const todos = (message.payload as Record<string, unknown> | undefined)?.todos
	if (Array.isArray(todos)) await setPendingTodoList(todos)
}

async function handleFocusPanelRequest(_context: MessageHandlerContext, _message: WebviewMessage): Promise<void> {
	await vscode.commands.executeCommand(getCommand("focusPanel"))
}

async function handleSwitchTab(context: MessageHandlerContext, message: WebviewMessage): Promise<void> {
	if (message.tab)
		await context.provider.postMessageToWebview({
			type: "action",
			action: "switchTab",
			tab: message.tab,
			values: message.values,
		})
}

async function handleQueueMessage(context: MessageHandlerContext, message: WebviewMessage): Promise<void> {
	const resolved = await resolveIncomingImages(context, { text: message.text, images: message.images })
	context.provider.getCurrentTask()?.messageQueueService.addMessage(resolved.text, resolved.images)
}

function handleRemoveQueuedMessage(context: MessageHandlerContext, message: WebviewMessage): void {
	context.provider.getCurrentTask()?.messageQueueService.removeMessage(message.text ?? "")
}

function handleEditQueuedMessage(context: MessageHandlerContext, message: WebviewMessage): void {
	if (message.payload) {
		const { id, text, images } = message.payload as EditQueuedMessagePayload
		context.provider.getCurrentTask()?.messageQueueService.updateMessage(id, text, images)
	}
}

async function handleCheckpointDiff(context: MessageHandlerContext, message: WebviewMessage): Promise<void> {
	const r = checkoutDiffPayloadSchema.safeParse(message.payload)
	if (r.success) await context.provider.getCurrentTask()?.checkpointDiff(r.data)
}

async function handleCheckpointRestore(context: MessageHandlerContext, message: WebviewMessage): Promise<void> {
	const { provider } = context
	const r = checkoutRestorePayloadSchema.safeParse(message.payload)
	if (!r.success) return
	const task = provider.getCurrentTask()
	if (!task) return
	try {
		await stopTaskForCheckpointRestore(task)
		if (provider.getCurrentTask() !== task) throw new Error(t("common:errors.checkpoint_task_changed"))
		await task.checkpointRestore(r.data)
		await provider.cancelTask()
	} catch (error) {
		logger.error("CheckpointRestore", "Checkpoint restore failed", error)
		void vscode.window.showErrorMessage(getErrorMessage(error))
	}
}

async function handlePlanAction(context: MessageHandlerContext, message: WebviewMessage): Promise<void> {
	const { provider } = context
	const engine = provider.planEngine
	const pid = message.planId
	if (!pid) return
	switch (message.action) {
		case "approve":
			await engine.approvePlan(pid)
			await provider.postMessageToWebview({ type: "planUpdate", plan: engine.getPlan(pid) })
			break
		case "execute":
			engine
				.executePlan(pid, {
					onPlanUpdate: async (p) => {
						await provider.postMessageToWebview({ type: "planUpdate", plan: p })
					},
				})
				.catch((err: Error) => provider.log(`[PlanEngine] Execution error: ${err}`))
			break
		case "pause":
			engine.pausePlan()
			break
		case "cancel":
			engine.deletePlan(pid)
			await provider.postMessageToWebview({ type: "planUpdate", plan: null })
			break
		case "updateStep":
			if (message.stepId) {
				engine.updateStep(pid, message.stepId, { description: message.description })
			}
			await provider.postMessageToWebview({ type: "planUpdate", plan: engine.getPlan(pid) })
			break
	}
}
