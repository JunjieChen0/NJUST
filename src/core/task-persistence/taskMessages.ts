import { safeWriteJson } from "../../utils/safeWriteJson"
import * as path from "path"
import * as fs from "fs/promises"

import type { ClineMessage } from "@njust-ai/types"

import { fileExistsAtPath } from "../../utils/fs"

import { GlobalFileNames } from "../../shared/globalFileNames"
import { getTaskDirectoryPath } from "../../utils/storage"
import { getErrorMessage } from "../../shared/error-utils"
import { logger } from "../../shared/logger"
import { TelemetryService } from "@njust-ai/telemetry"
import { TelemetryEventName } from "@njust-ai/types"

export type ReadTaskMessagesOptions = {
	taskId: string
	globalStoragePath: string
}

export async function readTaskMessages({
	taskId,
	globalStoragePath,
}: ReadTaskMessagesOptions): Promise<ClineMessage[]> {
	const taskDir = await getTaskDirectoryPath(globalStoragePath, taskId)
	const filePath = path.join(taskDir, GlobalFileNames.uiMessages)
	const fileExists = await fileExistsAtPath(filePath)

	let messages: ClineMessage[] = []
	if (fileExists) {
		try {
			const parsedData = JSON.parse(await fs.readFile(filePath, "utf8"))
			if (!Array.isArray(parsedData)) {
				logger.warn(
					"TaskMessages",
					`[readTaskMessages] Parsed data is not an array (got ${typeof parsedData}), returning empty. TaskId: ${taskId}, Path: ${filePath}`,
				)
				return []
			}
			messages = parsedData
		} catch (error) {
			logger.warn(
				"TaskMessages",
				`[readTaskMessages] Failed to parse ${filePath} for task ${taskId}, returning empty: ${getErrorMessage(error)}`,
			)
			TelemetryService.reportError(
				error instanceof Error ? error : new Error(getErrorMessage(error)),
				TelemetryEventName.UTILITY_ERROR,
			)
			return []
		}
	}

	// Merge incremental .append file if it exists (crash recovery: prevents silent data loss
	// when the extension crashes between base file write and append file write)
	const appendFilePath = filePath + ".append"
	if (await fileExistsAtPath(appendFilePath)) {
		try {
			const appendData = await fs.readFile(appendFilePath, "utf8")
			for (const line of appendData.split("\n")) {
				const trimmed = line.trim()
				if (trimmed) {
					const parsed = JSON.parse(trimmed)
					if (Array.isArray(parsed)) {
						messages = messages.concat(parsed)
					}
				}
			}
		} catch (error) {
			logger.warn(
				"TaskMessages",
				`[readTaskMessages] Failed to parse append file for task ${taskId}: ${getErrorMessage(error)}`,
			)
		}
	}

	return messages
}

export type SaveTaskMessagesOptions = {
	messages: ClineMessage[]
	taskId: string
	globalStoragePath: string
}

export async function saveTaskMessages({ messages, taskId, globalStoragePath }: SaveTaskMessagesOptions) {
	const taskDir = await getTaskDirectoryPath(globalStoragePath, taskId)
	const filePath = path.join(taskDir, GlobalFileNames.uiMessages)
	// safeWriteJson: temp file + rename under lock (crash-safe).
	await safeWriteJson(filePath, messages)
}
