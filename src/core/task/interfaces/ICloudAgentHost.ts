import type { ClineAsk, ClineSay, VerificationSummary } from "@njust-ai/types"

import type { ClineAskResponse } from "../../../shared/WebviewMessage"
import type { RooIgnoreController } from "../../ignore/RooIgnoreController"
import type { RooProtectedController } from "../../protect/RooProtectedController"
import type { VerificationFeedback } from "../../verification/verificationApproval"

export interface ICloudAgentHost {
	readonly taskId: string
	readonly instanceId: string
	readonly cwd: string
	readonly abort: boolean
	readonly rooIgnoreController?: RooIgnoreController
	readonly rooProtectedController?: RooProtectedController

	/** The commands that a server may run at the moment; they can change during a run. */
	getCommandLists(): { allowedCommands: string[]; deniedCommands: string[] }

	say(type: ClineSay, text?: string, images?: string[], verification?: VerificationSummary): Promise<void>
	verifyLocally?(
		writtenPaths: string[],
	): Promise<VerificationSummary | { action: "feedback"; feedback: VerificationFeedback } | undefined>
	beginRun?(): void
	ask(
		type: ClineAsk,
		text?: string,
		partial?: boolean,
	): Promise<{
		response: ClineAskResponse
		text?: string
		images?: string[]
	}>
	emit(event: string, ...args: unknown[]): boolean

	setCurrentRequestAbortController(controller: AbortController | undefined): void

	/**
	 * Put the task into its completed state (TaskCompleted event + task flag),
	 * mirroring what attempt_completion does for local agent runs.
	 */
	markCompleted(): void

	/**
	 * Compile the local workspace using the Cangjie SDK (cjpm build).
	 * Called by CloudAgentOrchestrator when compileLoop is enabled.
	 * Should throw if the SDK is not available so the orchestrator can abort.
	 */
	compileLocal?(cwd: string): Promise<{ success: boolean; output: string }>
}
