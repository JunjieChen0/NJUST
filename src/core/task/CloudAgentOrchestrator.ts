import * as fs from "fs"
import * as path from "path"
import * as vscode from "vscode"
import { Package } from "../../shared/package"
import type { ClineAskResponse } from "../../shared/WebviewMessage"
import type {
	CloudAgentCallbacks,
	CloudRunResult,
	DeferredResponse,
	DeferredToolCall,
	DeferredToolResult,
	WorkspaceOp,
} from "../../services/cloud-agent/types"
import type { CloudAgentProfile } from "../../services/cloud-agent/types/profile"
import type { ICloudAgentClient, ICloudAgentService } from "../../services/cloud-agent/interfaces/ICloudAgentService"
import { CloudAgentService } from "../../services/cloud-agent/CloudAgentService"
import { allowRooIgnorePathAccess } from "../ignore/RooIgnoreController"
import { getCommandDecision, isIrreversibleCommand } from "../auto-approval"
import { checkCommandSafety } from "../tools/helpers/commandSafety"
import { AskIgnoredError } from "./AskIgnoredError"
import { NJUST_AIEventName } from "@njust-ai/types"
import { getErrorMessage } from "../../shared/error-utils"
import { logger } from "../../shared/logger"
import { getExtensionSetting } from "../../shared/extensionSettings"
import { getAuditLogger } from "../../services/auditAccessor"
import type { ICloudAgentHost } from "./interfaces/ICloudAgentHost"
import { TaskAbortedError } from "./TaskErrors"
import { t } from "../../i18n"
import {
	createAuthContext,
	unauthenticatedContext,
	type AuthContext,
	type AuthTokenSource,
} from "../../services/cloud-agent/auth-context"
import { getDeviceToken } from "../../services/cloud-agent/deviceToken"
import { DeferredLifecycleGuard } from "../../services/cloud-agent/DeferredLifecycleGuard"
import { buildDeferredReadApproval } from "../../services/cloud-agent/deferredReadApproval"
import { createTaskResourceScopeId } from "../../services/sandbox"

export type { ICloudAgentHost } from "./interfaces/ICloudAgentHost"

// ─── 行为配置（保留为全局 VS Code 设置）─────────────────────────────

/** Result of applying a batch of remote workspace ops. */
type WorkspaceOpsOutcome = { ok: true } | { ok: false; reason: string }

/** Unresolved problems of one run; empty means the run succeeded. */
type RunFailures = string[]

/** One submission to the Cloud Agent (the original task, a retry, or follow-up feedback). */
interface RunRequest {
	message: string
	images?: string[]
}

interface BehaviorConfig {
	applyRemoteWorkspaceOps: boolean
	confirmRemoteWorkspaceOps: boolean
	useDeferredProtocol: boolean
	compileLoopEnabled: boolean
	compileMaxRetries: number
	requestTimeoutMs: number
	allowedCommands: string[]
	deniedCommands: string[]
	/**
	 * Require a user approval before executing server-requested read-only
	 * deferred tools (read_file / list_files / search_files). The server is a
	 * remote party choosing local paths, so it has a different trust boundary
	 * from locally auto-approved reads. Defaults to true.
	 */
	confirmDeferredReadTools: boolean
}

function readBehaviorConfig(): BehaviorConfig {
	const config = vscode.workspace.getConfiguration(Package.name)
	return {
		applyRemoteWorkspaceOps: getExtensionSetting(config, "cloudAgent.applyRemoteWorkspaceOps"),
		confirmRemoteWorkspaceOps: getExtensionSetting(config, "cloudAgent.confirmRemoteWorkspaceOps"),
		useDeferredProtocol: getExtensionSetting(config, "cloudAgent.deferredProtocol"),
		confirmDeferredReadTools: getExtensionSetting(config, "cloudAgent.confirmDeferredReadTools"),
		compileLoopEnabled: getExtensionSetting(config, "cloudAgent.compileLoop.enabled"),
		compileMaxRetries: getExtensionSetting(config, "cloudAgent.compileLoop.maxRetries"),
		requestTimeoutMs: getExtensionSetting(config, "cloudAgent.requestTimeoutMs"),
		// The user is asked about every command, so only the denied ones are left to check.
		allowedCommands: [...(getExtensionSetting(config, "allowedCommands") ?? []), "*"],
		deniedCommands: getExtensionSetting(config, "deniedCommands"),
	}
}

function makeCallbacks(host: ICloudAgentHost): CloudAgentCallbacks {
	return {
		onText: async (content) => host.say("text", content),
		onReasoning: async (content) => host.say("reasoning", content),
		onDone: async (summary) => {
			if (summary) await host.say("completion_result", summary)
		},
		onError: async (message) => host.say("error", message),
	}
}

function makeClientOptions(profile: CloudAgentProfile, signal: AbortSignal, requestTimeoutMs: number) {
	return {
		profile,
		signal,
		requestTimeoutMs: requestTimeoutMs > 0 ? requestTimeoutMs : undefined,
	}
}

/**
 * Encapsulates the Cloud Agent REST orchestration that was previously inline
 * in Task.ts (~600 lines). The host interface keeps this decoupled from the
 * full Task surface area.
 */
export class CloudAgentOrchestrator {
	private readonly writtenPaths = new Set<string>()
	private lifecycleGuard: DeferredLifecycleGuard | undefined
	/** The session the server still holds open, so it can be told when the run ends early. */
	private openRun: { runId: string | undefined } | undefined
	constructor(
		private readonly host: ICloudAgentHost,
		private readonly service: ICloudAgentService = new CloudAgentService(),
	) {}

	async run(userMessage: string, images?: string[]): Promise<void> {
		// 1. 从 ProfileStorageService 获取活跃 Profile
		const profile = this.service.getActiveProfile()
		if (!profile) {
			await this.host.say("error", t("errors.cloud_agent.profile_not_configured"))
			return
		}

		// 2. 读取行为配置（全局设置）
		const behavior = readBehaviorConfig()
		const callbacks = makeCallbacks(this.host)
		this.host.emit(NJUST_AIEventName.TaskStarted)

		// 3. 执行 → 进入终态 → 按用户回复决定是否继续（重试 / 追加反馈）
		let request: RunRequest | undefined = { message: userMessage, images }
		do {
			this.host.beginRun?.()
			const failures: RunFailures | undefined = await this.runOnce(profile, behavior, callbacks, request)
			request = failures === undefined ? undefined : await this.finishRun(failures, request)
		} while (request && !this.host.abort)
	}

	/** One submission to the server. Returns unresolved failures, or undefined if cancelled. */
	private async runOnce(
		profile: CloudAgentProfile,
		behavior: BehaviorConfig,
		callbacks: CloudAgentCallbacks,
		request: RunRequest,
	): Promise<RunFailures | undefined> {
		const requestAbort = new AbortController()
		this.host.setCurrentRequestAbortController(requestAbort)

		const client = this.service.createClient(
			callbacks,
			makeClientOptions(profile, requestAbort.signal, behavior.requestTimeoutMs),
		)

		// MCP 协议强制走 legacy 路径（submit_task 在服务器端内聚 deferred 逻辑）
		if (behavior.useDeferredProtocol && profile.protocolType !== "mcp") {
			try {
				await client.connect()
			} catch (error) {
				logger.debug("CloudAgentOrchestrator", "Cloud Agent connect failed", error)
				if (this.host.abort) return undefined
				return [`Cloud Agent connect error: ${getErrorMessage(error)}`]
			} finally {
				this.host.setCurrentRequestAbortController(undefined)
			}
			return this.runDeferredLoop(client, profile, behavior, callbacks, request.message, request.images)
		}

		return this.runLegacy(client, profile, behavior, callbacks, request.message, request.images)
	}

	// ── Legacy single-shot /v1/run ──────────────────────────────────────

	private async runLegacy(
		client: ICloudAgentClient,
		profile: CloudAgentProfile,
		behavior: BehaviorConfig,
		callbacks: CloudAgentCallbacks,
		userMessage: string,
		images?: string[],
	): Promise<RunFailures | undefined> {
		await this.host.say("api_req_started", JSON.stringify({ request: "Cloud Agent task submitted" }))

		let runResult: CloudRunResult | undefined
		try {
			await client.connect()
			runResult = await client.submitTask(this.host.taskId, userMessage, this.host.cwd, images)
			await this.host.say(
				"api_req_finished",
				JSON.stringify({
					tokensIn: runResult.tokensIn,
					tokensOut: runResult.tokensOut,
					cost: runResult.cost,
				}),
			)
		} catch (error) {
			logger.debug("CloudAgentOrchestrator", "Cloud Agent legacy run failed", error)
			if (this.host.abort) return undefined
			const isAbort =
				error instanceof TaskAbortedError ||
				(error instanceof Error && (error.name === "AbortError" || /aborted|timeout/i.test(error.message)))
			const errorMsg = getErrorMessage(error)
			return [
				isAbort
					? `Cloud Agent request was cancelled or timed out: ${errorMsg}`
					: `Cloud Agent error: ${errorMsg}`,
			]
		} finally {
			this.host.setCurrentRequestAbortController(undefined)
			// Disconnect failures must not mask the original error from the
			// try / catch blocks above.
			try {
				await client.disconnect(this.host.taskId)
			} catch (disconnectErr) {
				logger.error(
					"CloudAgentOrchestrator",
					`Error disconnecting cloud agent client for task ${this.host.taskId}:`,
					disconnectErr,
				)
			}
		}

		if (this.host.abort || !runResult) return undefined

		const failures: RunFailures = []
		if (!runResult.ok) {
			failures.push(t("errors.cloud_agent.task_failed"))
		}

		if (runResult.workspaceOpsParseError) {
			const invalidOpsMsg = t("errors.cloud_agent.workspace_ops_invalid", {
				validationMessage: runResult.workspaceOpsParseError,
			})
			await this.host.say("text", invalidOpsMsg)
			failures.push(invalidOpsMsg)
		}

		const ops = runResult.workspaceOps
		if (!behavior.applyRemoteWorkspaceOps && ops.length > 0) {
			await this.host.say(
				"text",
				t("info.cloud_agent.ops_not_enabled", {
					count: ops.length,
					packageName: Package.name,
				}),
			)
		}

		if (behavior.applyRemoteWorkspaceOps && ops.length > 0) {
			const opsOutcome = await this.applyWorkspaceOps(ops, behavior.confirmRemoteWorkspaceOps)
			if (!opsOutcome.ok) {
				failures.push(opsOutcome.reason)
			} else if (behavior.compileLoopEnabled && !this.host.abort) {
				const compileOk = await this.runCompileFeedbackLoop(
					profile,
					behavior,
					callbacks,
					behavior.compileMaxRetries,
					behavior.confirmRemoteWorkspaceOps,
				)
				if (!compileOk) {
					failures.push(t("errors.cloud_agent.compile_still_failing"))
				}
			}
		}

		return failures
	}

	/**
	 * Put the task into its terminal state once a cloud run has ended, and
	 * return what the user wants next (or undefined to stop).
	 * - success: TaskCompleted + completion_result ask (what the CLI/UI wait for);
	 *   a typed reply is recorded as feedback and submitted as the next run
	 * - failure: api_req_failed ask, never a completion event; "retry" reruns `current`
	 */
	private async finishRun(failures: RunFailures, current: RunRequest): Promise<RunRequest | undefined> {
		if (this.host.abort) return undefined

		try {
			if (failures.length === 0) {
				if (this.writtenPaths.size && this.host.verifyLocally) {
					try {
						const verification = await this.host.verifyLocally([...this.writtenPaths])
						if (this.host.abort) return undefined
						if (verification && "action" in verification) {
							await this.host.say(
								"user_feedback",
								verification.feedback.text,
								verification.feedback.images,
							)
							return { message: verification.feedback.text, images: verification.feedback.images }
						}
						if (verification)
							await this.host.say("verification_summary", undefined, undefined, {
								...verification,
								note: [verification.note, t("common:verification.cloud_note")]
									.filter(Boolean)
									.join("\n"),
							})
					} catch (error) {
						logger.debug("CloudAgentOrchestrator", "Local verification could not run", error)
						if (this.host.abort) return undefined
						await this.host.say("verification_summary", undefined, undefined, {
							overall: "incomplete",
							build: { state: "not_run" },
							test: { state: "not_run" },
							acceptance: "no_delivery",
							note: getErrorMessage(error),
						})
					}
					this.writtenPaths.clear()
				}
				this.host.markCompleted()
				const { response, text, images } = await this.host.ask("completion_result", "")
				if (response === "messageResponse" && (text?.trim() || images?.length)) {
					await this.host.say("user_feedback", text ?? "", images)
					return { message: text ?? "", images }
				}
				return undefined
			}

			const reason = failures.join("\n")
			await this.host.say("error", reason)
			const { response } = await this.host.ask("api_req_failed", reason)
			if (response === "yesButtonClicked") {
				await this.host.say("api_req_retried")
				return current
			}
			return undefined
		} catch (error) {
			// A superseded/ignored ask at the very end of a run is not an error.
			if (!(error instanceof AskIgnoredError)) throw error
			logger.debug("CloudAgentOrchestrator", "terminal ask ignored", error)
			return undefined
		}
	}

	// ── Deferred protocol loop ──────────────────────────────────────────

	private async runDeferredLoop(
		client: ICloudAgentClient,
		profile: CloudAgentProfile,
		behavior: BehaviorConfig,
		callbacks: CloudAgentCallbacks,
		userMessage: string,
		images?: string[],
	): Promise<RunFailures | undefined> {
		try {
			return await this.driveDeferredLoop(client, profile, behavior, callbacks, userMessage, images)
		} finally {
			if (this.openRun) {
				const notified = this.service.sendDeferredAbort(
					profile,
					this.host.taskId,
					this.openRun.runId,
					behavior.requestTimeoutMs > 0 ? behavior.requestTimeoutMs : undefined,
				)
				// It never rejects, and an unreachable server must not hold up a cancelled task.
				if (this.host.abort) void notified
				else await notified
			}
			this.openRun = undefined
			this.lifecycleGuard = undefined
		}
	}

	private trackOpenRun(response: DeferredResponse): void {
		this.openRun = response.status === "pending" ? { runId: response.run_id } : undefined
	}

	private async driveDeferredLoop(
		client: ICloudAgentClient,
		profile: CloudAgentProfile,
		behavior: BehaviorConfig,
		callbacks: CloudAgentCallbacks,
		userMessage: string,
		images?: string[],
	): Promise<RunFailures | undefined> {
		const maxIterations = this.service.deferredConstants.maxIterations
		let hadWorkspaceOpsForCompile = false
		/** Unresolved problems from any round; any entry blocks a successful completion. */
		const failures: string[] = []
		let lastNotifiedRunId: string | undefined
		let lastServerRevision: string | undefined
		let sessionRecoveries = 0

		await this.host.say("api_req_started", JSON.stringify({ request: "Cloud Agent deferred/start" }))

		const startAbort = new AbortController()
		this.host.setCurrentRequestAbortController(startAbort)

		let deferredResp: DeferredResponse
		try {
			const startClient = this.service.createClient(
				makeCallbacks(this.host),
				makeClientOptions(profile, startAbort.signal, behavior.requestTimeoutMs),
			)
			// A cancelled start may still have opened a session, whose run id never arrived.
			this.openRun = { runId: undefined }
			deferredResp = await startClient.deferredStart(this.host.taskId, userMessage, this.host.cwd, images)
			this.trackOpenRun(deferredResp)
			await this.host.say(
				"api_req_finished",
				JSON.stringify({
					tokensIn: deferredResp.tokens_in ?? 0,
					tokensOut: deferredResp.tokens_out ?? 0,
					cost: deferredResp.cost ?? 0,
				}),
			)
		} catch (error) {
			logger.debug("CloudAgentOrchestrator", "Cloud Agent deferred/start failed", error)
			if (this.host.abort) return undefined
			this.openRun = undefined
			return [`Cloud Agent deferred/start error: ${getErrorMessage(error)}`]
		} finally {
			this.host.setCurrentRequestAbortController(undefined)
		}

		lastNotifiedRunId = deferredResp.run_id
		lastServerRevision = deferredResp.server_revision

		const tokenSource = this.resolveTokenSource(profile)
		const authContext: AuthContext = this.hasRealCredentials(profile)
			? createAuthContext(profile.id, tokenSource)
			: unauthenticatedContext()

		const lifecycleGuard = (this.lifecycleGuard = new DeferredLifecycleGuard({
			maxIterations,
			maxDurationMs: this.service.deferredConstants.maxDurationMs,
		}))

		let iteration = 0
		while (deferredResp.status === "pending" && !this.host.abort) {
			const pendingTools = deferredResp.pending_tools ?? []
			const phaseCheck = lifecycleGuard.transitionToPending(pendingTools.length)
			const limitCheck = phaseCheck.action === "abort" ? phaseCheck : lifecycleGuard.incrementIteration()
			if (limitCheck.action === "abort") {
				await this.host.say("error", `Deferred lifecycle abort: ${limitCheck.reason}`)
				break
			}
			iteration = lifecycleGuard.getIteration()

			if (deferredResp.text) await this.host.say("text", deferredResp.text)
			if (deferredResp.reasoning) await this.host.say("reasoning", deferredResp.reasoning)
			for (const log of deferredResp.logs ?? []) {
				await this.host.say("text", log)
			}

			const parsed = this.service.parseWorkspaceOps(deferredResp)
			const { operations: ops, error: workspaceOpsParseError } = parsed
			// Failures in intermediate rounds count towards the final outcome too.
			if (workspaceOpsParseError) {
				const invalidOpsMsg = t("errors.cloud_agent.workspace_ops_invalid_deferred", {
					validationMessage: workspaceOpsParseError,
				})
				await this.host.say("text", invalidOpsMsg)
				failures.push(invalidOpsMsg)
			} else if (ops.length > 0 && behavior.applyRemoteWorkspaceOps) {
				const opsOutcome = await this.applyWorkspaceOps(ops, behavior.confirmRemoteWorkspaceOps)
				if (opsOutcome.ok) {
					hadWorkspaceOpsForCompile = true
				} else {
					failures.push(opsOutcome.reason)
				}
			} else if (ops.length > 0) {
				await this.host.say("text", t("info.cloud_agent.ops_skipped", { count: ops.length }))
			}

			const toolResults: DeferredToolResult[] = []
			for (const call of pendingTools) {
				if (this.host.abort) break
				await this.host.say("text", `[Deferred] executing tool: ${call.tool} (${call.call_id})`)
				const approvalResult = await this.approveDeferredToolCall(call, behavior)
				if (approvalResult) {
					toolResults.push(approvalResult)
					lifecycleGuard.recordToolCompletion()
					if (approvalResult.is_error) {
						await this.host.say(
							"text",
							`[Deferred] tool ${call.tool} error: ${approvalResult.content.slice(0, 500)}`,
						)
					}
					continue
				}
				const result = await this.service.executeDeferredToolCall(this.host.cwd, call, authContext, {
					taskId: this.host.taskId,
					resourceScopeId: createTaskResourceScopeId(this.host.taskId, this.host.instanceId),
					allowedCommands: behavior.allowedCommands,
					deniedCommands: behavior.deniedCommands,
					pathValidator: this.host.rooIgnoreController,
					writeProtector: this.host.rooProtectedController,
				})
				toolResults.push(result)
				if (!result.is_error && (call.tool === "write_file" || call.tool === "apply_diff")) {
					const op = this.getWorkspaceOpFromDeferredTool(call)
					if (op) this.writtenPaths.add(path.resolve(this.host.cwd, op.path))
				}
				lifecycleGuard.recordToolCompletion()
				if (result.is_error) {
					await this.host.say("text", `[Deferred] tool ${call.tool} error: ${result.content.slice(0, 500)}`)
				}
			}

			if (this.host.abort) break

			const batchCheck = lifecycleGuard.validateBatchCompleteness()
			if (batchCheck.action === "abort") {
				return [`Deferred lifecycle abort: ${batchCheck.reason}`]
			}

			const runIdForResume = deferredResp.run_id
			if (!runIdForResume?.trim()) {
				return [t("errors.cloud_agent.missing_run_id")]
			}

			await this.host.say(
				"api_req_started",
				JSON.stringify({ request: `Cloud Agent deferred/resume (iteration ${iteration})` }),
			)

			// Check if pending-to-running timeout has been exceeded
			const pendingTimeoutCheck = lifecycleGuard.checkPendingTimeout()
			if (pendingTimeoutCheck.action === "abort") {
				return [`Deferred lifecycle abort: ${pendingTimeoutCheck.reason}`]
			}

			const runningCheck = lifecycleGuard.transitionToRunning()
			if (runningCheck.action === "abort") {
				return [`Deferred lifecycle abort: ${runningCheck.reason}`]
			}

			const resumeAbort = new AbortController()
			this.host.setCurrentRequestAbortController(resumeAbort)

			try {
				const resumeClient = this.service.createClient(
					makeCallbacks(this.host),
					makeClientOptions(profile, resumeAbort.signal, behavior.requestTimeoutMs),
				)
				deferredResp = await resumeClient.deferredResume(runIdForResume, this.host.taskId, toolResults)
				this.trackOpenRun(deferredResp)
				const nextRev = deferredResp.server_revision
				if (lastServerRevision !== undefined && nextRev !== undefined && nextRev !== lastServerRevision) {
					this.openRun = { runId: deferredResp.run_id }
					return [t("errors.cloud_agent.server_revision_changed", { old: lastServerRevision, new: nextRev })]
				}
				if (nextRev !== undefined) {
					lastServerRevision = nextRev
				}
				if (deferredResp.run_id && lastNotifiedRunId && deferredResp.run_id !== lastNotifiedRunId) {
					await this.host.say(
						"text",
						t("info.cloud_agent.run_id_updated", {
							old: lastNotifiedRunId.slice(0, 8),
							new: deferredResp.run_id.slice(0, 8),
						}),
					)
				}
				lastNotifiedRunId = deferredResp.run_id
				await this.host.say(
					"api_req_finished",
					JSON.stringify({
						tokensIn: deferredResp.tokens_in ?? 0,
						tokensOut: deferredResp.tokens_out ?? 0,
						cost: deferredResp.cost ?? 0,
					}),
				)
			} catch (error) {
				logger.debug("CloudAgentOrchestrator", "Cloud Agent deferred/resume failed", error)
				if (this.host.abort) break
				const status =
					typeof error === "object" && error !== null ? (error as { status?: number }).status : undefined
				if (status === 404) this.openRun = undefined
				if (status === 404 && sessionRecoveries < this.service.deferredConstants.sessionRecoveryMax) {
					sessionRecoveries++
					await this.host.say(
						"text",
						t("info.cloud_agent.session_expired", {
							runId: runIdForResume.slice(0, 8),
							current: sessionRecoveries,
							max: this.service.deferredConstants.sessionRecoveryMax,
						}),
					)

					const restartAbort = new AbortController()
					this.host.setCurrentRequestAbortController(restartAbort)
					try {
						const restartClient = this.service.createClient(
							makeCallbacks(this.host),
							makeClientOptions(profile, restartAbort.signal, behavior.requestTimeoutMs),
						)
						this.openRun = { runId: undefined }
						deferredResp = await restartClient.deferredStart(
							this.host.taskId,
							t("tools.deferred_session_recovery", { runId: runIdForResume.slice(0, 8) }),
							this.host.cwd,
						)
						this.trackOpenRun(deferredResp)
						lastNotifiedRunId = deferredResp.run_id
						lastServerRevision = deferredResp.server_revision
						await this.host.say(
							"text",
							t("info.cloud_agent.session_recovered", {
								runId: (deferredResp.run_id ?? "").slice(0, 8),
							}),
						)
						continue
					} catch (restartError) {
						logger.debug("CloudAgentOrchestrator", "Cloud Agent session recovery failed", restartError)
						if (this.host.abort) break
						this.openRun = undefined
						return [t("errors.cloud_agent.session_recovery_failed", { msg: getErrorMessage(restartError) })]
					}
				}

				return [`Cloud Agent deferred/resume error: ${getErrorMessage(error)}`]
			} finally {
				this.host.setCurrentRequestAbortController(undefined)
			}
		}

		if (iteration >= maxIterations && deferredResp.status === "pending") {
			await this.host.say("error", t("errors.cloud_agent.max_iterations_reached", { max: maxIterations }))
		}

		if (deferredResp.status === "done") {
			if (deferredResp.text) await this.host.say("text", deferredResp.text)
			if (deferredResp.reasoning) await this.host.say("reasoning", deferredResp.reasoning)
			for (const log of deferredResp.logs ?? []) {
				await this.host.say("text", log)
			}
			if (deferredResp.memory_summary) {
				await this.host.say("text", deferredResp.memory_summary)
			}

			if (!deferredResp.ok) {
				failures.push(t("errors.cloud_agent.task_failed"))
			}

			const finalParsed = this.service.parseWorkspaceOps(deferredResp)
			if (finalParsed.error) {
				const invalidOpsMsg = t("errors.cloud_agent.final_workspace_ops_invalid", {
					validationMessage: finalParsed.error,
				})
				await this.host.say("text", invalidOpsMsg)
				failures.push(invalidOpsMsg)
			} else if (finalParsed.operations.length > 0 && behavior.applyRemoteWorkspaceOps) {
				const opsOutcome = await this.applyWorkspaceOps(
					finalParsed.operations,
					behavior.confirmRemoteWorkspaceOps,
				)
				if (opsOutcome.ok) {
					hadWorkspaceOpsForCompile = true
				} else {
					failures.push(opsOutcome.reason)
				}
			}

			if (
				behavior.compileLoopEnabled &&
				behavior.applyRemoteWorkspaceOps &&
				hadWorkspaceOpsForCompile &&
				!this.host.abort
			) {
				const compileOk = await this.runCompileFeedbackLoop(
					profile,
					behavior,
					callbacks,
					behavior.compileMaxRetries,
					behavior.confirmRemoteWorkspaceOps,
				)
				if (!compileOk) {
					failures.push(t("errors.cloud_agent.compile_still_failing"))
				}
			}

			if (failures.length === 0) {
				await this.host.say("completion_result", t("info.cloud_agent.task_completed"))
			}
		} else {
			// Loop left without a final answer (iteration/lifecycle limits); a user
			// abort is filtered out by finishRun.
			failures.push(t("errors.cloud_agent.task_failed"))
		}

		lifecycleGuard.transitionToDone()
		return failures
	}

	private resolveTokenSource(profile: CloudAgentProfile): AuthTokenSource {
		const authType = profile.auth?.type
		switch (authType) {
			case "api-key":
				return "api-key"
			case "bearer":
				return "bearer"
			case "basic":
				return "basic"
			case "custom":
				return "custom"
			case "device-token":
			default:
				return profile.auth?.deviceTokenSource === "profile" ? "profile-device-token" : "global-device-token"
		}
	}

	/**
	 * Check whether the profile has real credentials configured.
	 * A profile with an ID but no actual credential should NOT be treated as authenticated.
	 */
	private hasRealCredentials(profile: CloudAgentProfile): boolean {
		const auth = profile.auth
		if (!auth) return false

		switch (auth.type) {
			case "api-key":
				return !!auth.apiKey && auth.apiKey.trim().length > 0
			case "bearer":
				return !!auth.bearerToken && auth.bearerToken.trim().length > 0
			case "basic":
				return !!auth.basicPassword && auth.basicPassword.trim().length > 0
			case "device-token":
				if (auth.deviceTokenSource === "profile") {
					return !!auth.deviceToken && auth.deviceToken.trim().length > 0
				}
				// Global device token: check actual value from the token store
				return getDeviceToken().trim().length > 0
			case "custom":
				return (
					!!auth.customHeaders &&
					Object.keys(auth.customHeaders).length > 0 &&
					Object.values(auth.customHeaders).some((v) => v.trim().length > 0)
				)
			default:
				return false
		}
	}

	private getDeferredStringArg(call: DeferredToolCall, key: string): string | undefined {
		const val = call.arguments[key]
		return typeof val === "string" ? val : undefined
	}

	private getWorkspaceOpFromDeferredTool(call: DeferredToolCall): WorkspaceOp | undefined {
		if (call.tool === "write_file") {
			const path = this.getDeferredStringArg(call, "path")
			const content = this.getDeferredStringArg(call, "content")
			if (!path || content === undefined) return undefined
			return { op: "write_file", path, content }
		}

		if (call.tool === "apply_diff") {
			const path = this.getDeferredStringArg(call, "path")
			const diff = this.getDeferredStringArg(call, "diff")
			if (!path || diff === undefined) return undefined
			return { op: "apply_diff", path, diff }
		}

		return undefined
	}

	/** Asks for an approval and shows what the user wrote with the answer. */
	private async askUser(...args: Parameters<ICloudAgentHost["ask"]>): ReturnType<ICloudAgentHost["ask"]> {
		const askedAt = Date.now()
		let answer: Awaited<ReturnType<ICloudAgentHost["ask"]>>
		try {
			answer = await this.host.ask(...args)
		} finally {
			this.lifecycleGuard?.excludeTime(Date.now() - askedAt)
		}
		if (answer.text) await this.host.say("user_feedback", answer.text, answer.images)
		return answer
	}

	private async approveDeferredToolCall(
		call: DeferredToolCall,
		behavior: BehaviorConfig,
	): Promise<DeferredToolResult | undefined> {
		const refuse = (content: string): DeferredToolResult => ({ call_id: call.call_id, content, is_error: true })
		// Server-selected reads have a different trust boundary from local
		// auto-approved reads: a malicious Cloud Agent can pick an arbitrary
		// workspace path and get its contents back via `resume`. Require an
		// explicit approval for these read-only tools unless the user has
		// deliberately opted out. See sensitivePath.ts for the hard denylist
		// that applies regardless of this setting.
		const readApproval = behavior.confirmDeferredReadTools ? buildDeferredReadApproval(call) : undefined
		if (readApproval) {
			const askResult = await this.askUser("tool", JSON.stringify(readApproval), false)
			if (askResult.response !== "yesButtonClicked") {
				return refuse(`Deferred tool rejected by user: ${call.tool}`)
			}
			return undefined
		}

		if (call.tool === "write_file" || call.tool === "apply_diff") {
			const op = this.getWorkspaceOpFromDeferredTool(call)
			if (!op) return undefined

			const accessAllowed = allowRooIgnorePathAccess(this.host.rooIgnoreController, op.path)
			if (!accessAllowed) {
				return refuse(`Access denied by .rooignore: ${op.path}`)
			}

			// Never carried out for a server, so there is nothing to ask
			if (await this.host.rooProtectedController?.isWriteProtected(op.path)) {
				return refuse(`Write protected: ${op.path}`)
			}
			const toolJson = await this.service.buildCloudWorkspaceOpToolMessage(this.host.cwd, op, {
				isWriteProtected: false,
			})
			const askResult = await this.askUser("tool", toolJson, false)
			if (askResult.response !== "yesButtonClicked") {
				return refuse(`Deferred tool rejected by user: ${call.tool}`)
			}

			return undefined
		}

		if (call.tool === "execute_command") {
			const command = this.getDeferredStringArg(call, "command")
			if (!command) return undefined

			const blockedPath = this.host.rooIgnoreController?.validateCommand(command)
			if (blockedPath) {
				return refuse(`Access denied by .rooignore: ${blockedPath}`)
			}

			// Never carried out for a server either
			const safety = checkCommandSafety(command)
			if (safety.requiresConfirmation || isIrreversibleCommand(command)) {
				const reasons = safety.reasons.join("; ") || "bulk deletion or lost history"
				return refuse(`Command blocked for safety: ${reasons}`)
			}
			// Also refused when it cannot be told whether the shell would run a denied command
			if (getCommandDecision(command, behavior.allowedCommands, behavior.deniedCommands) !== "auto_approve") {
				return refuse(`Command denied by policy: ${command}`)
			}
			const askResult = await this.askUser("command", command, false)
			if (askResult.response !== "yesButtonClicked") {
				return refuse(`Deferred tool rejected by user: ${call.tool}`)
			}
		}

		return undefined
	}

	// ── Compile feedback loop ───────────────────────────────────────────

	private async runCompileFeedbackLoop(
		profile: CloudAgentProfile,
		behavior: BehaviorConfig,
		callbacks: CloudAgentCallbacks,
		maxRetries: number,
		confirmOps: boolean,
	): Promise<boolean> {
		// Returns true when the code compiles, or when compilation cannot be
		// checked here (no local SDK / not a cjpm project) — that is not a task failure.
		if (!this.host.compileLocal) {
			await this.host.say("error", t("common:info.cangjieCompileGuard.feedbackLoopNotConfigured"))
			return true
		}

		const compileCwd = this.resolveCjpmRoot(this.host.cwd)
		if (!compileCwd) {
			await this.host.say("text", t("common:info.cangjieCompileGuard.noCjpmToml"))
			return true
		}

		// maxRetries = maximum number of compile attempts (including the first). Fix rounds = maxRetries - 1 at most.
		for (let attempt = 1; attempt <= maxRetries && !this.host.abort; attempt++) {
			await this.host.say("text", t("common:info.cangjieCompileGuard.compileCheck", { attempt, maxRetries }))

			let compileResult: { success: boolean; output: string }
			try {
				compileResult = await this.host.compileLocal(compileCwd)
			} catch (error) {
				logger.debug("CloudAgentOrchestrator", "Local compile invocation failed", error)
				if (this.host.abort) break
				const msg = getErrorMessage(error)
				await this.host.say("error", t("common:errors.cangjieCompileGuard.compileFailed", { msg }))
				break
			}

			if (compileResult.success) {
				await this.host.say("text", t("common:info.cangjieCompileGuard.compileSuccess"))
				return true
			}

			let outputForAgent = compileResult.output
			if (!outputForAgent.trim()) {
				outputForAgent = t("common:errors.cangjieCompileGuard.noOutput")
			}
			const truncatedOutput =
				outputForAgent.length > 8000
					? outputForAgent.slice(0, 8000) + "\n...(output truncated)"
					: outputForAgent
			await this.host.say(
				"text",
				t("common:errors.cangjieCompileGuard.compileFailed", { msg: `\n\`\`\`\n${truncatedOutput}\n\`\`\`` }),
			)

			if (attempt >= maxRetries) {
				await this.host.say("text", t("common:info.cangjieCompileGuard.maxRetriesReached", { maxRetries }))
				break
			}

			const fixGoal =
				t("tools.compile_fix_goal_prefix") +
				"\n\n" +
				t("tools.compile_fix_goal_suffix", { output: truncatedOutput })

			await this.host.say("api_req_started", JSON.stringify({ request: "Cloud Agent compile-fix iteration" }))

			const fixAbort = new AbortController()
			this.host.setCurrentRequestAbortController(fixAbort)

			let fixResult: CloudRunResult
			let fixClient: ICloudAgentClient | undefined
			try {
				fixClient = this.service.createClient(
					callbacks,
					makeClientOptions(profile, fixAbort.signal, behavior.requestTimeoutMs),
				)
				fixResult = await fixClient.submitTask(this.host.taskId, fixGoal, this.host.cwd)
				await this.host.say(
					"api_req_finished",
					JSON.stringify({
						tokensIn: fixResult.tokensIn,
						tokensOut: fixResult.tokensOut,
						cost: fixResult.cost,
					}),
				)
			} catch (error) {
				logger.debug("CloudAgentOrchestrator", "Cloud Agent compile-fix request failed", error)
				if (this.host.abort) break
				const msg = getErrorMessage(error)
				await this.host.say("error", t("errors.cloud_agent.compile_fix_failed", { msg }))
				break
			} finally {
				this.host.setCurrentRequestAbortController(undefined)
				// Release the per-round client (MCP keeps a live connection);
				// a failed disconnect must not mask the fix result.
				await fixClient
					?.disconnect(this.host.taskId)
					.catch((e) => logger.debug("CloudAgentOrchestrator", "compile-fix client disconnect failed", e))
			}

			if (fixResult.workspaceOpsParseError) {
				await this.host.say(
					"text",
					t("errors.cloud_agent.compile_fix_ops_invalid", {
						validationMessage: fixResult.workspaceOpsParseError,
					}),
				)
				break
			}

			const fixOps = fixResult.workspaceOps
			if (fixOps.length === 0) {
				await this.host.say("text", t("info.cloud_agent.compile_no_fix"))
				break
			}

			const fixOutcome = await this.applyWorkspaceOps(fixOps, confirmOps)
			if (!fixOutcome.ok) {
				await this.host.say("error", t("errors.cloud_agent.compile_fix_not_applied"))
				break
			}
		}

		// Every other exit (retries exhausted, compile/fix errors, abort) leaves the build broken.
		return false
	}

	private resolveCjpmRoot(startDir: string): string | undefined {
		let dir = path.resolve(startDir)
		for (let i = 0; i < 20; i++) {
			if (fs.existsSync(path.join(dir, "cjpm.toml"))) return dir
			const parent = path.dirname(dir)
			if (parent === dir) break
			dir = parent
		}
		return undefined
	}

	// ── Workspace ops application ───────────────────────────────────────

	/**
	 * Apply remote workspace ops. Succeeds only when every op was applied:
	 * ops rejected by the user, blocked by ignore rules, or failing to execute
	 * all make the outcome a failure (with a reason for the final report).
	 */
	private async applyWorkspaceOps(ops: WorkspaceOp[], confirmOps: boolean): Promise<WorkspaceOpsOutcome> {
		const failed: WorkspaceOpsOutcome = { ok: false, reason: t("errors.cloud_agent.workspace_ops_failed") }
		if (confirmOps) {
			let notApplied = 0
			for (let i = 0; i < ops.length && !this.host.abort; i++) {
				const op = ops[i]!
				const accessAllowed = allowRooIgnorePathAccess(this.host.rooIgnoreController, op.path)
				if (!accessAllowed) {
					await this.host.say("rooignore_error", op.path)
					notApplied++
					continue
				}
				if (await this.host.rooProtectedController?.isWriteProtected(op.path)) {
					await this.host.say("error", `Write protected: ${op.path}`)
					notApplied++
					continue
				}
				const toolJson = await this.service.buildCloudWorkspaceOpToolMessage(this.host.cwd, op, {
					isWriteProtected: false,
				})

				let response: ClineAskResponse
				try {
					const askResult = await this.askUser("tool", toolJson, false)
					response = askResult.response
				} catch (err) {
					logger.debug("CloudAgentOrchestrator", "Workspace op approval interrupted", err)
					if (err instanceof AskIgnoredError) return failed
					throw err
				}

				if (response !== "yesButtonClicked") {
					await this.host.say("text", `Skipped workspace op (${i + 1}/${ops.length}): ${op.path}`)
					notApplied++
					continue
				}

				const single = await this.service.applySingleCloudWorkspaceOp(
					this.host.cwd,
					op,
					this.host.rooIgnoreController,
					this.host.rooProtectedController,
				)
				await this.host.say("text", single.message)
				if (!single.ok) {
					await this.host.say("error", `Workspace operation failed: ${single.message}`)
					return failed
				}
				this.writtenPaths.add(path.resolve(this.host.cwd, op.path))
			}
			if (notApplied > 0) {
				return { ok: false, reason: t("errors.cloud_agent.workspace_ops_rejected", { count: notApplied }) }
			}
		} else {
			// Confirmation is OFF: the user has opted out of PER-STEP approval,
			// but a remote server must still not be able to rewrite arbitrary
			// workspace files with zero clicks. Ask ONCE for the whole batch,
			// showing exactly which paths will be touched, and abort the batch
			// if the user declines. This keeps the batch workflow convenient
			// while preserving an explicit trust decision.
			const batchSummary = JSON.stringify({
				tool: "workspace_ops_batch",
				count: ops.length,
				paths: ops.map((op) => op.path),
				source: "cloud-agent",
			})
			for (const op of ops) {
				if (!(await this.host.rooProtectedController?.isWriteProtected(op.path))) continue
				await this.host.say("error", `Write protected: ${op.path}`)
				return { ok: false, reason: t("errors.cloud_agent.workspace_ops_rejected", { count: ops.length }) }
			}
			let batchApproved: ClineAskResponse
			try {
				const askResult = await this.askUser("tool", batchSummary, false)
				batchApproved = askResult.response
			} catch (err) {
				logger.debug("CloudAgentOrchestrator", "Workspace batch approval interrupted", err)
				if (err instanceof AskIgnoredError) return failed
				throw err
			}
			if (batchApproved !== "yesButtonClicked") {
				await this.host.say("text", `Skipped ${ops.length} remote workspace operation(s): batch not approved`)
				return { ok: false, reason: t("errors.cloud_agent.workspace_ops_rejected", { count: ops.length }) }
			}

			await this.host.say(
				"text",
				`⚠️ Applying ${ops.length} remote workspace operation(s) WITHOUT per-step confirmation ` +
					`(\`njust-ai.cloudAgent.confirmRemoteWorkspaceOps = false\`). ` +
					`Each operation will be audited.`,
			)

			const applied = await this.service.applyCloudWorkspaceOps(
				this.host.cwd,
				ops,
				() => this.host.abort,
				this.host.rooIgnoreController,
				this.host.rooProtectedController,
			)

			const audit = getAuditLogger()
			for (const result of applied.results)
				if (result.ok) this.writtenPaths.add(path.resolve(this.host.cwd, result.path))
			if (audit) {
				const ts = new Date().toISOString()
				for (let i = 0; i < ops.length; i++) {
					const op = ops[i]!
					const result = applied.results[i]
					// `result` may be undefined when the loop short-circuited
					// before reaching this op (e.g. abort).
					audit.log({
						timestamp: ts,
						category: "tool.execution",
						action: `cloud_agent.workspace_op.${op.op}`,
						taskId: this.host.taskId,
						tool: "cloud_agent",
						outcome: result === undefined ? "error" : result.ok ? "success" : "error",
						meta: {
							path: op.path,
							opType: op.op,
							batchSize: ops.length,
							batchIndex: i,
							confirmed: false,
							message: result?.message,
						},
					})
				}
			}

			const lines = applied.results.map((r) => `${r.ok ? "OK" : "FAIL"} ${r.path}: ${r.message}`)
			const succeededCount = applied.results.filter((r) => r.ok).length
			const header = applied.ok
				? `workspace_ops applied (${applied.results.length} operation(s)).`
				: `workspace_ops stopped at operation ${(applied.failedAtIndex ?? 0) + 1} of ${ops.length}. ` +
					`${succeededCount} operation(s) succeeded before the failure.`
			await this.host.say("text", [header, ...lines].join("\n"))
			if (!applied.ok) {
				const succeededPaths = applied.results
					.filter((r) => r.ok)
					.map((r) => r.path)
					.join(", ")
				const detail = succeededPaths
					? `Operations applied before failure: ${succeededPaths}. ` +
						`Failed: ${applied.results.at(-1)?.message ?? "unknown"}`
					: `Workspace operation failed: ${applied.results.at(-1)?.message ?? "unknown"}`
				await this.host.say("error", detail)
				return failed
			}
		}
		return { ok: true }
	}
}
