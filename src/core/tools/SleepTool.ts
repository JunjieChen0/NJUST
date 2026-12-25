import { setTimeout } from "node:timers/promises"

import { z } from "zod"

import { Task } from "../task/Task"

import { wrapAsError } from "../../shared/error-utils"
import { BaseTool, ToolCallbacks } from "./BaseTool"

interface SleepParams {
	seconds: number
}

const MAX_SLEEP_SECONDS = 300

export class SleepTool extends BaseTool<"sleep"> {
	readonly name = "sleep" as const

	override isReadOnly(): boolean {
		return true
	}

	override isConcurrencySafe(): boolean {
		return true
	}

	override get shouldDefer(): boolean {
		return true
	}

	override userFacingName(): string {
		return "Sleep"
	}

	override get searchHint(): string {
		return "sleep wait delay pause timer"
	}

	protected override get inputSchema() {
		return z.object({
			seconds: z.number().nonnegative("seconds must be a non-negative number"),
		})
	}

	async execute(params: SleepParams, task: Task, callbacks: ToolCallbacks): Promise<void> {
		const { pushToolResult, handleError } = callbacks

		try {
			const { seconds } = params

			const clampedSeconds = Math.min(seconds, MAX_SLEEP_SECONDS)

			await setTimeout(clampedSeconds * 1000, undefined, { signal: task.toolAbortController?.signal })

			task.consecutiveMistakeCount = 0
			pushToolResult(`Waited for ${clampedSeconds} seconds.`)
		} catch (error) {
			if (task.abort) return // The user stopped the task, which is not an error
			await handleError("sleeping", wrapAsError(error))
		}
	}
}

export const sleepTool = new SleepTool()
