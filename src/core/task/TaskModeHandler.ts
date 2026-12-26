import type { HistoryItem } from "@njust-ai/types"

import { defaultModeSlug } from "../../shared/modes"
import { getErrorMessage } from "../../shared/error-utils"
import type { ITaskHost } from "./interfaces/ITaskHost"

export class TaskModeHandler {
	private _taskMode: string | undefined
	private _taskModeReady: Promise<void>
	private _taskApiConfigName: string | undefined
	private _taskApiConfigReady: Promise<void>

	constructor() {
		this._taskModeReady = Promise.resolve()
		this._taskApiConfigReady = Promise.resolve()
	}

	initializeFromHistory(historyItem: HistoryItem): void {
		this._taskMode = historyItem.mode || defaultModeSlug
		this._taskApiConfigName = historyItem.apiConfigName
		this._taskModeReady = Promise.resolve()
		this._taskApiConfigReady = Promise.resolve()
	}

	initializeAsync(host: ITaskHost, modeOverride?: string): void {
		this._taskMode = modeOverride
		this._taskApiConfigName = undefined
		this._taskModeReady = modeOverride ? Promise.resolve() : this.initializeTaskMode(host)
		this._taskApiConfigReady = this.initializeTaskApiConfigName(host)
	}

	private async initializeTaskMode(host: ITaskHost): Promise<void> {
		try {
			const state = await host.getState()
			this._taskMode = state?.mode || defaultModeSlug
		} catch (error) {
			this._taskMode = defaultModeSlug
			const errorMessage = `Failed to initialize task mode: ${getErrorMessage(error)}`
			host.log(errorMessage)
		}
	}

	private async initializeTaskApiConfigName(host: ITaskHost): Promise<void> {
		try {
			const state = await host.getState()
			if (this._taskApiConfigName === undefined) {
				this._taskApiConfigName = state?.currentApiConfigName ?? "default"
			}
		} catch (error) {
			if (this._taskApiConfigName === undefined) {
				this._taskApiConfigName = "default"
			}
			const errorMessage = `Failed to initialize task API config name: ${getErrorMessage(error)}`
			host.log(errorMessage)
		}
	}

	async waitForModeInitialization(): Promise<void> {
		return this._taskModeReady
	}

	async getTaskMode(): Promise<string> {
		await this._taskModeReady
		return this._taskMode || defaultModeSlug
	}

	get taskMode(): string {
		if (this._taskMode === undefined) {
			throw new Error("Task mode accessed before initialization. Use getTaskMode() or wait for taskModeReady.")
		}
		return this._taskMode
	}

	setTaskMode(mode: string): void {
		this._taskMode = mode
	}

	async waitForApiConfigInitialization(): Promise<void> {
		return this._taskApiConfigReady
	}

	async getTaskApiConfigName(): Promise<string | undefined> {
		await this._taskApiConfigReady
		return this._taskApiConfigName
	}

	get taskApiConfigName(): string | undefined {
		return this._taskApiConfigName
	}

	setTaskApiConfigName(apiConfigName: string | undefined): void {
		this._taskApiConfigName = apiConfigName
	}
}
