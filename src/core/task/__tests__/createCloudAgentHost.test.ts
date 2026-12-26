import type { VerificationApproval } from "../../verification/verificationApproval"
import { EventEmitter } from "events"
import { describe, expect, it, vi } from "vitest"
import * as vscode from "vscode"
import { NJUST_AIEventName } from "@njust-ai/types"

import { asMock } from "../../../__tests__/helpers/asMock"
import { createCloudAgentHost } from "../createCloudAgentHost"
import type { ITaskHost } from "../interfaces/ITaskHost"

const { captureTaskCompleted } = vi.hoisted(() => ({ captureTaskCompleted: vi.fn() }))
vi.mock("@njust-ai/telemetry", () => ({ TelemetryService: { instance: { captureTaskCompleted } } }))
vi.mock("../../../i18n", () => ({ t: (key: string) => key }))

function makeTask() {
	const tokenUsage = { totalTokensIn: 1, totalTokensOut: 2, totalCost: 0, contextTokens: 0 }
	return Object.assign(new EventEmitter(), {
		taskId: "task-1",
		instanceId: "inst-1",
		cwd: "/ws",
		abort: false,
		parentTaskId: "parent-1",
		toolUsage: {},
		say: vi.fn(),
		ask: vi.fn(),
		hostRef: { deref: () => undefined },
		getTokenUsage: vi.fn(() => tokenUsage),
		emitFinalTokenUsageUpdate: vi.fn(),
		markTaskCompleted: vi.fn(),
	})
}

describe("createCloudAgentHost.markCompleted", () => {
	it("reads the current command lists and adds only the denied commands of imported settings", () => {
		const getValue = vi.fn((key: string) => [key])
		const hostRef = { deref: () => asMock<ITaskHost>({ contextProxy: { getValue } }) }
		const host = createCloudAgentHost(Object.assign(makeTask(), { hostRef }))
		const get = vi.fn((key: string): string[] => (key === "allowedCommands" ? ["git log"] : ["rm"]))
		vi.spyOn(vscode.workspace, "getConfiguration").mockReturnValue(asMock({ get }))

		expect(host.getCommandLists()).toEqual({
			allowedCommands: ["git log"],
			deniedCommands: ["deniedCommands", "rm"],
		})
		get.mockReturnValue(["npm"])
		expect(host.getCommandLists().deniedCommands).toContain("npm")

		// Without a valid setting (the CLI knows no defaults) the default list applies, not an empty one.
		get.mockReturnValue(asMock(undefined))
		expect(host.getCommandLists().allowedCommands).toEqual(["git log", "git diff", "git show"])
	})

	it("starts each cloud submission separately from prior completed state", () => {
		const task = Object.assign(makeTask(), { markCloudRunStarted: vi.fn() })
		createCloudAgentHost(task).beginRun?.()
		expect(task.markCloudRunStarted).toHaveBeenCalledOnce()
	})

	it("records applied paths and uses normal command approval for local verification", async () => {
		const summary = {
			overall: "failed",
			acceptance: "pending",
			build: { state: "failed" },
			test: { state: "not_run" },
		}
		let approve: ((command: string) => Promise<VerificationApproval>) | undefined
		const task = Object.assign(makeTask(), {
			cangjieRuntimePolicy: { noteDelegatedWrites: vi.fn() },
			cangjieVerification: {
				verifyForCompletion: vi.fn(async (callback: typeof approve) => {
					approve = callback
					return { action: "block" }
				}),
				currentSummary: vi.fn().mockResolvedValue(summary),
			},
		})
		task.ask.mockResolvedValue({ response: "yesButtonClicked" })
		await expect(createCloudAgentHost(task as any).verifyLocally?.(["/ws/src/a.cj"])).resolves.toEqual(summary)
		expect(task.cangjieRuntimePolicy.noteDelegatedWrites).toHaveBeenCalledWith(["/ws/src/a.cj"])
		await expect(approve!("cjpm test")).resolves.toEqual({ approved: true })
		expect(task.ask).toHaveBeenCalledWith("command", "cjpm test")
	})
	it("emits TaskCompleted and marks the task completed", () => {
		const task = makeTask()
		const onCompleted = vi.fn()
		task.on(NJUST_AIEventName.TaskCompleted, onCompleted)

		createCloudAgentHost(task).markCompleted()

		expect(task.emitFinalTokenUsageUpdate).toHaveBeenCalled()
		expect(captureTaskCompleted).toHaveBeenCalledWith("task-1")
		expect(onCompleted).toHaveBeenCalledWith("task-1", task.getTokenUsage(), task.toolUsage, { isSubtask: true })
		expect(task.markTaskCompleted).toHaveBeenCalled()
	})
	it("returns approval feedback without substituting an old summary", async () => {
		const feedback = { text: "先修复边界问题，不要结束", images: ["data:image/png;base64,eA=="] }
		const task = Object.assign(makeTask(), {
			cangjieVerification: {
				verifyForCompletion: vi.fn(async (approve: (command: string) => Promise<VerificationApproval>) => {
					const result = await approve("cjpm test")
					return { action: "feedback", feedback: result.feedback }
				}),
				currentSummary: vi.fn(),
			},
		})
		task.ask.mockResolvedValue({ response: "messageResponse", ...feedback })
		await expect(createCloudAgentHost(task as any).verifyLocally?.(["/ws/a.cj"])).resolves.toEqual({
			action: "feedback",
			feedback,
		})
		expect(task.cangjieVerification.currentSummary).not.toHaveBeenCalled()
	})

	it("requires a manual override when local verification could not run", async () => {
		const overrideSummary = {
			overall: "incomplete",
			acceptance: "pending",
			build: { state: "not_run" },
			test: { state: "not_run" },
		}
		const task = Object.assign(makeTask(), {
			cangjieVerification: {
				verifyForCompletion: vi.fn().mockResolvedValue({
					action: "block",
					reason: "System verification could not run: record is corrupt",
					manualOverride: { summary: overrideSummary, facts: "facts" },
				}),
				currentSummary: vi.fn().mockResolvedValue(overrideSummary),
			},
		})
		task.ask.mockResolvedValue({ response: "yesButtonClicked" })

		await expect(createCloudAgentHost(task as any).verifyLocally?.(["/ws/a.cj"])).resolves.toEqual(overrideSummary)
		expect(task.ask).toHaveBeenCalledWith("tool", expect.stringContaining("could not run"))
		expect(task.cangjieVerification.currentSummary).not.toHaveBeenCalled()
	})

	it("refuses the override without prompting when the run is unattended", async () => {
		const fallbackSummary = {
			overall: "incomplete",
			acceptance: "pending",
			build: { state: "not_run" },
			test: { state: "not_run" },
		}
		const task = Object.assign(makeTask(), {
			permissionRuleEngine: { getMode: () => "bypass", isUnattended: () => true },
			cangjieVerification: {
				verifyForCompletion: vi.fn().mockResolvedValue({
					action: "block",
					reason: "System verification could not run: record is corrupt",
					manualOverride: { summary: fallbackSummary, facts: "facts" },
				}),
				currentSummary: vi.fn().mockResolvedValue(fallbackSummary),
			},
		})

		await expect(createCloudAgentHost(task as any).verifyLocally?.(["/ws/a.cj"])).resolves.toEqual(fallbackSummary)
		expect(task.ask).not.toHaveBeenCalled()
		expect(task.cangjieVerification.currentSummary).toHaveBeenCalled()
	})

	it("falls back to the recorded summary when the override is declined", async () => {
		const fallbackSummary = {
			overall: "incomplete",
			acceptance: "pending",
			build: { state: "not_run" },
			test: { state: "not_run" },
		}
		const task = Object.assign(makeTask(), {
			cangjieVerification: {
				verifyForCompletion: vi.fn().mockResolvedValue({
					action: "block",
					reason: "System verification could not run: record is corrupt",
					manualOverride: { summary: { ...fallbackSummary, overall: "failed" }, facts: "facts" },
				}),
				currentSummary: vi.fn().mockResolvedValue(fallbackSummary),
			},
		})
		task.ask.mockResolvedValue({ response: "noButtonClicked" })

		await expect(createCloudAgentHost(task as any).verifyLocally?.(["/ws/a.cj"])).resolves.toEqual(fallbackSummary)
		expect(task.cangjieVerification.currentSummary).toHaveBeenCalled()
	})
})
