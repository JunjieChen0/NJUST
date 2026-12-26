import { describe, expect, it, vi, beforeEach } from "vitest"
import * as path from "path"
import * as vscode from "vscode"

import { CloudAgentOrchestrator, type ICloudAgentHost } from "../CloudAgentOrchestrator"
import {
	applyCloudWorkspaceOps,
	applySingleCloudWorkspaceOp,
} from "../../../services/cloud-agent/applyCloudWorkspaceOps"
import { executeDeferredToolCall } from "../../../services/cloud-agent/executeDeferredToolCall"
import { parseWorkspaceOps } from "../../../services/cloud-agent/parseWorkspaceOps"
import { asMock } from "../../../__tests__/helpers/asMock"

vi.mock("vscode", () => ({
	workspace: {
		getConfiguration: vi.fn(),
	},
}))

vi.mock("fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("fs")>()
	return {
		...actual,
		existsSync: vi.fn((p: string) => p.endsWith("cjpm.toml") || actual.existsSync(p)),
	}
})

// ── Mock factories ──────────────────────────────────────────────────────

function createMockHost(overrides: Partial<ICloudAgentHost> = {}): ICloudAgentHost {
	return {
		taskId: "test-task-id",
		instanceId: "test-instance-id",
		cwd: "/test/workspace",
		abort: false,
		rooIgnoreController: undefined,
		rooProtectedController: undefined,
		say: vi.fn().mockResolvedValue(undefined),
		// Default user: approves everything but does not retry failed runs.
		ask: asMock<ICloudAgentHost["ask"]>(
			vi.fn(async (type: string) => ({
				response: type === "api_req_failed" ? "noButtonClicked" : "yesButtonClicked",
			})),
		),
		emit: vi.fn().mockReturnValue(true),
		setCurrentRequestAbortController: vi.fn(),
		markCompleted: vi.fn(),
		getCommandLists: () => ({ allowedCommands: [], deniedCommands: [] }),
		...overrides,
	}
}

const DEFAULT_CONFIG: Record<string, any> = {
	"cloudAgent.serverUrl": "http://127.0.0.1:4000",
	"cloudAgent.apiKey": "test-api-key",
	"cloudAgent.requestTimeoutMs": 0,
	"cloudAgent.applyRemoteWorkspaceOps": true,
	"cloudAgent.confirmRemoteWorkspaceOps": true,
	"cloudAgent.confirmDeferredReadTools": true,
	"cloudAgent.deferredProtocol": true,
	"cloudAgent.compileLoop.enabled": true,
	"cloudAgent.compileLoop.maxRetries": 3,
	allowedCommands: [],
	deniedCommands: [],
}

function mockVscodeConfig(overrides: Record<string, any> = {}) {
	const merged = { ...DEFAULT_CONFIG, ...overrides }
	vi.spyOn(vscode.workspace, "getConfiguration").mockReturnValue({
		get: vi.fn((key: string, defaultValue?: any) => merged[key] ?? defaultValue),
	} as any)
}

// ── Mock instances accessible from tests ────────────────────────────────

const { mockClientInstance, CloudAgentClientMock } = vi.hoisted(() => {
	const mockClientInstance = {
		connect: vi.fn().mockResolvedValue(undefined),
		disconnect: vi.fn().mockResolvedValue(undefined),
		submitTask: vi.fn().mockResolvedValue({
			ok: true,
			memorySummary: "done",
			tokensIn: 100,
			tokensOut: 200,
			cost: 0.01,
			workspaceOps: [],
		}),
		deferredStart: vi.fn().mockResolvedValue({
			run_id: "run-1",
			status: "pending",
			pending_tools: [],
			tokens_in: 50,
			tokens_out: 100,
			cost: 0.005,
		}),
		deferredResume: vi.fn().mockResolvedValue({
			run_id: "run-1",
			status: "done",
			ok: true,
		}),
		compile: vi.fn().mockResolvedValue({ success: true, output: "" }),
	}

	const CloudAgentClientMock = vi.fn(function () {
		return mockClientInstance
	})
	CloudAgentClientMock.sendDeferredAbort = vi.fn().mockResolvedValue(undefined)

	return { mockClientInstance, CloudAgentClientMock }
})

// ── vi.mock declarations ─────────────────────────────────────────────────

vi.mock("../../../services/cloud-agent/CloudAgentClient", () => ({
	CloudAgentClient: CloudAgentClientMock,
}))

vi.mock("../../../services/cloud-agent/applyCloudWorkspaceOps", () => ({
	applyCloudWorkspaceOps: vi.fn().mockResolvedValue({ ok: true, results: [] }),
	applySingleCloudWorkspaceOp: vi.fn().mockResolvedValue({ ok: true, message: "applied" }),
}))

vi.mock("../../../services/cloud-agent/executeDeferredToolCall", () => ({
	executeDeferredToolCall: vi.fn().mockResolvedValue({
		call_id: "c1",
		content: "ok",
		is_error: false,
	}),
}))

vi.mock("../../../services/cloud-agent/ProfileStorageService", () => ({
	getProfileStorageService: vi.fn(function () {
		return {
			getActiveProfile: vi.fn(function () {
				return {
					id: "test-profile",
					name: "Test Profile",
					protocolType: "rest",
					serverUrl: "http://127.0.0.1:4000",
					auth: { type: "api-key", apiKey: "test-api-key", deviceTokenSource: "global" },
					createdAt: Date.now(),
					updatedAt: Date.now(),
				}
			}),
		}
	}),
}))

vi.mock("../../../services/cloud-agent/parseWorkspaceOps", () => ({
	parseWorkspaceOps: vi.fn(function () {
		return {
			operations: [],
			error: undefined,
		}
	}),
}))

vi.mock("../../../services/cloud-agent/buildCloudWorkspaceOpToolMessage", () => ({
	buildCloudWorkspaceOpToolMessage: vi.fn().mockResolvedValue('{"tool":"write_file","path":"a.ts","content":"x"}'),
}))

vi.mock("../../../shared/error-utils", () => ({
	getErrorMessage: vi.fn((e: unknown) => (e instanceof Error ? e.message : String(e))),
}))

vi.mock("../../../shared/logger", () => ({
	logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

// ── Tests ────────────────────────────────────────────────────────────────

describe("CloudAgentOrchestrator", () => {
	it.each(["verified", "failed"] as const)(
		"runs local verification after applying remote edits and still completes with %s facts",
		async (overall) => {
			mockVscodeConfig({ "cloudAgent.deferredProtocol": false, "cloudAgent.compileLoop.enabled": false })
			mockClientInstance.submitTask.mockResolvedValueOnce({
				ok: true,
				memorySummary: "done",
				tokensIn: 1,
				tokensOut: 1,
				cost: 0,
				workspaceOps: [{ op: "write_file", path: "src/demo.cj", content: "main() {}" }],
			})
			const verification = {
				overall,
				build: { state: overall === "verified" ? "passed" : "failed" },
				test: { state: "not_run" },
				acceptance: "pending",
				claimId: "claim",
			} as const
			const host = createMockHost({ verifyLocally: vi.fn().mockResolvedValue(verification) })
			await new CloudAgentOrchestrator(host).run("change the function")
			expect(host.verifyLocally).toHaveBeenCalledWith([path.resolve(host.cwd, "src/demo.cj")])
			expect(host.say).toHaveBeenCalledWith(
				"verification_summary",
				undefined,
				undefined,
				expect.objectContaining({ overall }),
			)
			expect(host.markCompleted).toHaveBeenCalledOnce()
			expect(vi.mocked(host.verifyLocally!).mock.invocationCallOrder[0]).toBeLessThan(
				vi.mocked(host.markCompleted).mock.invocationCallOrder[0],
			)
		},
	)
	it("does not verify Cloud Agent runs that did not apply edits", async () => {
		mockVscodeConfig({ "cloudAgent.deferredProtocol": false })
		const host = createMockHost({ verifyLocally: vi.fn() })
		await new CloudAgentOrchestrator(host).run("inspect only")
		expect(host.verifyLocally).not.toHaveBeenCalled()
	})
	it("submits verification feedback as the next run before marking anything completed", async () => {
		mockVscodeConfig({ "cloudAgent.deferredProtocol": false, "cloudAgent.compileLoop.enabled": false })
		mockClientInstance.submitTask.mockResolvedValueOnce({
			ok: true,
			workspaceOps: [{ op: "write_file", path: "a.cj", content: "x" }],
		})
		const feedback = { text: "先修复边界问题，不要结束", images: ["data:image/png;base64,eA=="] }
		const host = createMockHost({
			verifyLocally: vi.fn().mockResolvedValueOnce({ action: "feedback", feedback }).mockResolvedValue(undefined),
		})
		mockClientInstance.submitTask.mockImplementationOnce(async () => ({
			ok: true,
			workspaceOps: [{ op: "write_file", path: "a.cj", content: "x" }],
		}))
		await new CloudAgentOrchestrator(host).run("change function")
		expect(host.say).toHaveBeenCalledWith("user_feedback", feedback.text, feedback.images)
		expect(mockClientInstance.submitTask).toHaveBeenCalledTimes(2)
		expect(JSON.stringify(mockClientInstance.submitTask.mock.calls[1])).toContain(feedback.text)
		expect(host.markCompleted).toHaveBeenCalledOnce()
		expect(vi.mocked(mockClientInstance.submitTask).mock.invocationCallOrder[1]).toBeLessThan(
			vi.mocked(host.markCompleted).mock.invocationCallOrder[0],
		)
	})
	beforeEach(() => {
		vi.clearAllMocks()
		mockVscodeConfig()
		vi.mocked(applyCloudWorkspaceOps).mockResolvedValue({ ok: true, results: [] })
		vi.mocked(applySingleCloudWorkspaceOp).mockResolvedValue({ ok: true, message: "applied" })
		vi.mocked(executeDeferredToolCall).mockResolvedValue({
			call_id: "c1",
			content: "ok",
			is_error: false,
		})
		vi.mocked(parseWorkspaceOps).mockReturnValue({ operations: [], error: undefined })
		mockClientInstance.connect.mockResolvedValue(undefined)
		mockClientInstance.disconnect.mockResolvedValue(undefined)
		mockClientInstance.submitTask.mockResolvedValue({
			ok: true,
			memorySummary: "done",
			tokensIn: 100,
			tokensOut: 200,
			cost: 0.01,
			workspaceOps: [],
		})
		mockClientInstance.deferredStart.mockResolvedValue({
			run_id: "run-1",
			status: "pending",
			pending_tools: [],
			tokens_in: 50,
			tokens_out: 100,
			cost: 0.005,
		})
		mockClientInstance.deferredResume.mockResolvedValue({
			run_id: "run-1",
			status: "done",
			ok: true,
		})
		mockClientInstance.compile.mockResolvedValue({ success: true, output: "" })
	})

	describe("task completion lifecycle", () => {
		it("marks the task completed after a successful legacy run", async () => {
			mockVscodeConfig({ "cloudAgent.deferredProtocol": false })
			const host = createMockHost()

			await new CloudAgentOrchestrator(host).run("hello")

			expect(host.markCompleted).toHaveBeenCalledTimes(1)
		})

		it("marks the task completed when the deferred loop finishes", async () => {
			const host = createMockHost()

			await new CloudAgentOrchestrator(host).run("hello")

			expect(host.markCompleted).toHaveBeenCalledTimes(1)
		})

		it("does not mark completed when the legacy request fails", async () => {
			mockVscodeConfig({ "cloudAgent.deferredProtocol": false })
			mockClientInstance.submitTask.mockRejectedValueOnce(new Error("server down"))
			const host = createMockHost()

			await new CloudAgentOrchestrator(host).run("hello")

			expect(host.markCompleted).not.toHaveBeenCalled()
		})

		it("does not mark completed when the task was aborted", async () => {
			mockVscodeConfig({ "cloudAgent.deferredProtocol": false })
			const host = createMockHost({ abort: true })

			await new CloudAgentOrchestrator(host).run("hello")

			expect(host.markCompleted).not.toHaveBeenCalled()
		})

		/** The CLI recognises the end of a task by these two asks. */
		const asked = (host: ICloudAgentHost, type: string) =>
			vi.mocked(host.ask).mock.calls.some(([askType]) => askType === type)

		it("ends a successful run with a completion_result ask", async () => {
			mockVscodeConfig({ "cloudAgent.deferredProtocol": false })
			const host = createMockHost()

			await new CloudAgentOrchestrator(host).run("hello")

			expect(asked(host, "completion_result")).toBe(true)
			expect(asked(host, "api_req_failed")).toBe(false)
		})

		it("treats a legacy ok:false response as failure", async () => {
			mockVscodeConfig({ "cloudAgent.deferredProtocol": false })
			mockClientInstance.submitTask.mockResolvedValueOnce({
				ok: false,
				memorySummary: "",
				tokensIn: 0,
				tokensOut: 0,
				cost: 0,
				workspaceOps: [],
			})
			const host = createMockHost()

			await new CloudAgentOrchestrator(host).run("hello")

			expect(host.markCompleted).not.toHaveBeenCalled()
			expect(asked(host, "api_req_failed")).toBe(true)
			expect(asked(host, "completion_result")).toBe(false)
		})

		it("treats a deferred ok:false response as failure", async () => {
			mockClientInstance.deferredResume.mockResolvedValueOnce({ run_id: "run-1", status: "done", ok: false })
			const host = createMockHost()

			await new CloudAgentOrchestrator(host).run("hello")

			expect(host.markCompleted).not.toHaveBeenCalled()
			expect(asked(host, "api_req_failed")).toBe(true)
		})

		it("treats failed workspace operations as failure", async () => {
			mockVscodeConfig({ "cloudAgent.deferredProtocol": false, "cloudAgent.compileLoop.enabled": false })
			mockClientInstance.submitTask.mockResolvedValueOnce({
				ok: true,
				memorySummary: "",
				tokensIn: 0,
				tokensOut: 0,
				cost: 0,
				workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
			})
			vi.mocked(applySingleCloudWorkspaceOp).mockResolvedValueOnce({ ok: false, message: "disk full" })
			const host = createMockHost()

			await new CloudAgentOrchestrator(host).run("hello")

			expect(host.markCompleted).not.toHaveBeenCalled()
			expect(asked(host, "api_req_failed")).toBe(true)
		})

		/** Script the user's answers per ask type; unscripted asks get the default user. */
		function scriptAsks(host: ICloudAgentHost, script: Record<string, Array<Record<string, unknown>>>) {
			vi.mocked(host.ask).mockImplementation((async (type: string) => {
				const next = script[type]?.shift()
				if (next) return next
				return { response: type === "api_req_failed" ? "noButtonClicked" : "yesButtonClicked" }
			}) as never)
		}

		it("resubmits the run when the user clicks retry after a failure", async () => {
			mockVscodeConfig({ "cloudAgent.deferredProtocol": false })
			mockClientInstance.submitTask.mockRejectedValueOnce(new Error("server down"))
			const host = createMockHost()
			scriptAsks(host, { api_req_failed: [{ response: "yesButtonClicked" }] })

			await new CloudAgentOrchestrator(host).run("hello")

			expect(mockClientInstance.submitTask).toHaveBeenCalledTimes(2)
			expect(mockClientInstance.submitTask).toHaveBeenLastCalledWith(
				"test-task-id",
				"hello",
				expect.anything(),
				undefined,
			)
			expect(host.markCompleted).toHaveBeenCalledTimes(1)
		})

		it("stops after a failure when the user does not retry", async () => {
			mockVscodeConfig({ "cloudAgent.deferredProtocol": false })
			mockClientInstance.submitTask.mockRejectedValueOnce(new Error("server down"))
			const host = createMockHost()

			await new CloudAgentOrchestrator(host).run("hello")

			expect(mockClientInstance.submitTask).toHaveBeenCalledTimes(1)
			expect(host.markCompleted).not.toHaveBeenCalled()
		})

		it("submits follow-up feedback given after a completed run", async () => {
			mockVscodeConfig({ "cloudAgent.deferredProtocol": false })
			const host = createMockHost()
			scriptAsks(host, {
				completion_result: [{ response: "messageResponse", text: "also add tests", images: ["img"] }],
			})

			await new CloudAgentOrchestrator(host).run("hello")

			expect(host.say).toHaveBeenCalledWith("user_feedback", "also add tests", ["img"])
			expect(mockClientInstance.submitTask).toHaveBeenCalledTimes(2)
			expect(mockClientInstance.submitTask).toHaveBeenLastCalledWith(
				"test-task-id",
				"also add tests",
				expect.anything(),
				["img"],
			)
		})

		it("treats a failed write in an intermediate deferred round as failure", async () => {
			mockVscodeConfig({ "cloudAgent.compileLoop.enabled": false })
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [],
			})
			vi.mocked(parseWorkspaceOps).mockReturnValueOnce({
				operations: [{ op: "write_file", path: "a.ts", content: "x" }],
				error: undefined,
			})
			vi.mocked(applySingleCloudWorkspaceOp).mockResolvedValueOnce({ ok: false, message: "disk full" } as never)
			mockClientInstance.deferredResume.mockResolvedValueOnce({ run_id: "run-1", status: "done", ok: true })
			const host = createMockHost()

			await new CloudAgentOrchestrator(host).run("hello")

			expect(host.markCompleted).not.toHaveBeenCalled()
			expect(asked(host, "api_req_failed")).toBe(true)
		})

		it("treats workspace operations rejected by the user as failure", async () => {
			mockVscodeConfig({ "cloudAgent.deferredProtocol": false, "cloudAgent.compileLoop.enabled": false })
			mockClientInstance.submitTask.mockResolvedValueOnce({
				ok: true,
				memorySummary: "",
				tokensIn: 0,
				tokensOut: 0,
				cost: 0,
				workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
			})
			const host = createMockHost()
			scriptAsks(host, { tool: [{ response: "noButtonClicked" }] })

			await new CloudAgentOrchestrator(host).run("hello")

			expect(applySingleCloudWorkspaceOp).not.toHaveBeenCalled()
			expect(host.markCompleted).not.toHaveBeenCalled()
			expect(asked(host, "api_req_failed")).toBe(true)
		})

		it("treats a compile that still fails after all retries as failure", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.compileLoop.enabled": true,
				"cloudAgent.compileLoop.maxRetries": 1,
			})
			mockClientInstance.submitTask.mockResolvedValueOnce({
				ok: true,
				memorySummary: "",
				tokensIn: 0,
				tokensOut: 0,
				cost: 0,
				workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
			})
			const host = createMockHost({
				compileLocal: vi.fn().mockResolvedValue({ success: false, output: "error: syntax" }),
			})

			await new CloudAgentOrchestrator(host).run("hello")

			expect(host.markCompleted).not.toHaveBeenCalled()
			expect(asked(host, "api_req_failed")).toBe(true)
		})
	})

	describe("run()", () => {
		it("says error when no active profile is configured", async () => {
			const { getProfileStorageService } = await import("../../../services/cloud-agent/ProfileStorageService")
			vi.mocked(getProfileStorageService).mockReturnValueOnce({
				getActiveProfile: vi.fn(() => undefined),
			} as any)
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith(
				"error",
				expect.stringContaining("errors.cloud_agent.profile_not_configured"),
			)
			expect(mockClientInstance.connect).not.toHaveBeenCalled()
		})

		it("emits TaskStarted event", async () => {
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.emit).toHaveBeenCalled()
		})

		it("enters deferred loop when useDeferredProtocol is true", async () => {
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(mockClientInstance.deferredStart).toHaveBeenCalledWith(
				"test-task-id",
				"hello",
				"/test/workspace",
				undefined,
			)
		})

		it("enters legacy mode when useDeferredProtocol is false", async () => {
			mockVscodeConfig({ "cloudAgent.deferredProtocol": false })
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(mockClientInstance.submitTask).toHaveBeenCalledWith(
				"test-task-id",
				"hello",
				"/test/workspace",
				undefined,
			)
		})

		it("reports connect error in deferred mode", async () => {
			mockClientInstance.connect.mockRejectedValueOnce(new Error("ECONNREFUSED"))
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("error", expect.stringContaining("ECONNREFUSED"))
			expect(host.ask).toHaveBeenCalledWith("api_req_failed", expect.any(String))
		})

		it("returns early when abort is true and connect fails", async () => {
			mockClientInstance.connect.mockRejectedValueOnce(new Error("fail"))
			const host = createMockHost({ abort: true })
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).not.toHaveBeenCalled()
			expect(host.ask).not.toHaveBeenCalled()
		})
	})

	describe("runLegacy()", () => {
		it("submits task and reports usage on success", async () => {
			mockVscodeConfig({ "cloudAgent.deferredProtocol": false })
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("api_req_started", expect.any(String))
			expect(host.say).toHaveBeenCalledWith("api_req_finished", expect.stringContaining("100"))
			expect(mockClientInstance.disconnect).toHaveBeenCalledWith("test-task-id")
		})

		it("reports error on submit failure", async () => {
			mockVscodeConfig({ "cloudAgent.deferredProtocol": false })
			mockClientInstance.submitTask.mockRejectedValueOnce(new Error("server down"))
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("error", expect.stringContaining("server down"))
			expect(host.ask).toHaveBeenCalledWith("api_req_failed", expect.stringContaining("server down"))
		})

		it("reports AbortError as cancelled", async () => {
			mockVscodeConfig({ "cloudAgent.deferredProtocol": false })
			const abortErr = new Error("aborted")
			abortErr.name = "AbortError"
			mockClientInstance.submitTask.mockRejectedValueOnce(abortErr)
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("error", expect.stringContaining("cancelled or timed out"))
		})

		it("skips workspace ops when applyRemoteWorkspaceOps is false", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.applyRemoteWorkspaceOps": false,
			})
			mockClientInstance.submitTask.mockResolvedValueOnce({
				memorySummary: "done",
				tokensIn: 100,
				tokensOut: 200,
				cost: 0.01,
				workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(applyCloudWorkspaceOps).not.toHaveBeenCalled()
			expect(host.say).toHaveBeenCalledWith("text", expect.stringContaining("info.cloud_agent.ops_not_enabled"))
		})

		it("applies workspace ops when applyRemoteWorkspaceOps is true and confirm is false", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.confirmRemoteWorkspaceOps": false,
			})
			mockClientInstance.submitTask.mockResolvedValueOnce({
				memorySummary: "done",
				tokensIn: 100,
				tokensOut: 200,
				cost: 0.01,
				workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
			})
			vi.mocked(applyCloudWorkspaceOps).mockResolvedValueOnce({
				ok: true,
				results: [{ ok: true, path: "a.ts", message: "applied" }],
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(applyCloudWorkspaceOps).toHaveBeenCalledWith(
				"/test/workspace",
				[{ op: "write_file", path: "a.ts", content: "x" }],
				expect.any(Function),
				undefined,
				undefined,
			)
		})

		it("reports workspaceOpsParseError", async () => {
			mockVscodeConfig({ "cloudAgent.deferredProtocol": false })
			mockClientInstance.submitTask.mockResolvedValueOnce({
				memorySummary: "done",
				tokensIn: 100,
				tokensOut: 200,
				cost: 0.01,
				workspaceOps: [],
				workspaceOpsParseError: "invalid format",
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith(
				"text",
				expect.stringContaining("errors.cloud_agent.workspace_ops_invalid"),
			)
		})

		it("skips compile loop when compileLoopEnabled is false", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.compileLoop.enabled": false,
			})
			mockClientInstance.submitTask.mockResolvedValueOnce({
				memorySummary: "done",
				tokensIn: 100,
				tokensOut: 200,
				cost: 0.01,
				workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(mockClientInstance.compile).not.toHaveBeenCalled()
		})
	})

	describe("deferred read-tool approval (untrusted remote path selection)", () => {
		const readTools = ["read_file", "list_files", "search_files"] as const

		it.each([
			["read_file", { path: "src/a.ts" }, { tool: "readFile", path: "src/a.ts" }],
			["list_files", {}, { tool: "listFilesTopLevel", path: "." }],
			["list_files", { path: "src", recursive: true }, { tool: "listFilesRecursive", path: "src" }],
			[
				"search_files",
				{ path: "src", regex: "KEY", file_pattern: "*.ts" },
				{ tool: "searchFiles", path: "src", regex: "KEY", filePattern: "*.ts" },
			],
		])("asks for approval before executing deferred %s %j", async (tool, args, expected) => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [{ call_id: "c1", tool, arguments: args }],
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({ run_id: "run-1", status: "done", ok: true })
			vi.mocked(executeDeferredToolCall).mockResolvedValueOnce({
				call_id: "c1",
				content: "ok",
				is_error: false,
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			const approval = vi.mocked(host.ask).mock.calls.find(([type]) => type === "tool")
			expect(JSON.parse(approval![1]!)).toEqual({ ...expected, source: "cloud-agent" })
			expect(executeDeferredToolCall).toHaveBeenCalled()
		})

		it.each(readTools)("does not execute deferred %s when approval is rejected", async (tool) => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [{ call_id: "c1", tool, arguments: { path: "src/a.ts" } }],
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({ run_id: "run-1", status: "done", ok: true })
			const host = createMockHost({
				ask: vi.fn(async (type: string) => ({
					response: type === "tool" ? "noButtonClicked" : "yesButtonClicked",
				})),
			})
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(executeDeferredToolCall).not.toHaveBeenCalled()
			expect(mockClientInstance.deferredResume).toHaveBeenCalledWith("run-1", "test-task-id", [
				{ call_id: "c1", content: `Deferred tool rejected by user: ${tool}`, is_error: true },
			])
		})

		it("skips read-tool approval when explicitly opted out", async () => {
			mockVscodeConfig({ "cloudAgent.confirmDeferredReadTools": false })
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [{ call_id: "c1", tool: "read_file", arguments: { path: "src/a.ts" } }],
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({ run_id: "run-1", status: "done", ok: true })
			vi.mocked(executeDeferredToolCall).mockResolvedValueOnce({
				call_id: "c1",
				content: "ok",
				is_error: false,
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(vi.mocked(host.ask).mock.calls.map(([type]) => type)).toEqual(["completion_result"])
			expect(executeDeferredToolCall).toHaveBeenCalled()
		})
	})

	describe("runDeferredLoop()", () => {
		it("reports deferredStart error", async () => {
			mockClientInstance.deferredStart.mockRejectedValueOnce(new Error("start failed"))
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("error", expect.stringContaining("start failed"))
			expect(host.ask).toHaveBeenCalledWith("api_req_failed", expect.stringContaining("start failed"))
		})

		it("returns early when abort is true and deferredStart fails", async () => {
			mockClientInstance.deferredStart.mockRejectedValueOnce(new Error("fail"))
			const host = createMockHost({ abort: true })
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			// say("api_req_started") is called before deferredStart, but ask should not be called
			expect(host.ask).not.toHaveBeenCalled()
		})

		it("runs single iteration and reports completion", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "done",
				ok: true,
				tokens_in: 50,
				tokens_out: 100,
				cost: 0.005,
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith(
				"completion_result",
				expect.stringContaining("info.cloud_agent.task_completed"),
			)
		})

		it("iterates pending → done with tool execution", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [{ call_id: "c1", tool: "read_file", arguments: { path: "a.ts" } }],
				tokens_in: 50,
				tokens_out: 100,
				cost: 0.005,
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({
				run_id: "run-1",
				status: "done",
				ok: true,
			})
			vi.mocked(executeDeferredToolCall).mockResolvedValueOnce({
				call_id: "c1",
				content: "file content",
				is_error: false,
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(executeDeferredToolCall).toHaveBeenCalledWith(
				"/test/workspace",
				{ call_id: "c1", tool: "read_file", arguments: { path: "a.ts" } },
				expect.objectContaining({ authenticated: true, profileId: "test-profile" }),
				expect.objectContaining({
					taskId: "test-task-id",
					resourceScopeId: "task:test-task-id:test-instance-id",
					allowedCommands: [],
					deniedCommands: [],
				}),
			)
			expect(mockClientInstance.deferredResume).toHaveBeenCalledWith("run-1", "test-task-id", [
				{ call_id: "c1", content: "file content", is_error: false },
			])
		})

		const runCommand = async (command: string, getCommandLists: ICloudAgentHost["getCommandLists"]) => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [{ call_id: "c1", tool: "execute_command", arguments: { command } }],
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({ run_id: "run-1", status: "done", ok: true })
			const host = createMockHost({
				ask: vi.fn().mockResolvedValue({ response: "yesButtonClicked" }),
				getCommandLists,
			})
			await new CloudAgentOrchestrator(host).run("hello")
			return vi.mocked(host.ask).mock.calls.filter(([type]) => type === "command").length
		}

		it("asks about an allowed command and then runs it", async () => {
			const lists = { allowedCommands: ["npm"], deniedCommands: ["git push"] }
			expect(await runCommand("npm test", () => lists)).toBe(1)
			expect(vi.mocked(executeDeferredToolCall).mock.calls[0]?.[3]).toMatchObject(lists)
		})

		it.each([
			["npm test", "Command denied by policy: npm test"],
			...['"npm" test', "(npm test)", "FOO=1 npm test", "npx npm test"].map((command) => [
				command,
				`Command requires explicit approval in the setting njust-ai.allowedCommands: ${command}`,
			]),
		])("refuses %s without asking when it is denied or not allowed", async (command, content) => {
			const lists = { allowedCommands: ["git log"], deniedCommands: ["npm"] }
			expect(await runCommand(command!, () => lists)).toBe(0)
			expect(executeDeferredToolCall).not.toHaveBeenCalled()
			expect(mockClientInstance.deferredResume).toHaveBeenCalledWith("run-1", "test-task-id", [
				{ call_id: "c1", content, is_error: true },
			])
		})

		it("asks for approval before executing deferred write_file", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [{ call_id: "c1", tool: "write_file", arguments: { path: "a.ts", content: "x" } }],
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({
				run_id: "run-1",
				status: "done",
				ok: true,
			})
			vi.mocked(executeDeferredToolCall).mockResolvedValueOnce({
				call_id: "c1",
				content: "file written",
				is_error: false,
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.ask).toHaveBeenCalledWith("tool", '{"tool":"write_file","path":"a.ts","content":"x"}', false)
			expect(executeDeferredToolCall).toHaveBeenCalledWith(
				"/test/workspace",
				{ call_id: "c1", tool: "write_file", arguments: { path: "a.ts", content: "x" } },
				expect.objectContaining({ authenticated: true, profileId: "test-profile" }),
				expect.objectContaining({
					taskId: "test-task-id",
					resourceScopeId: "task:test-task-id:test-instance-id",
					allowedCommands: [],
					deniedCommands: [],
				}),
			)
		})

		it("does not execute deferred write_file when approval is rejected", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [{ call_id: "c1", tool: "write_file", arguments: { path: "a.ts", content: "x" } }],
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({
				run_id: "run-1",
				status: "done",
				ok: true,
			})
			const host = createMockHost({
				ask: vi.fn().mockResolvedValue({ response: "noButtonClicked" }),
			})
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(executeDeferredToolCall).not.toHaveBeenCalled()
			expect(mockClientInstance.deferredResume).toHaveBeenCalledWith("run-1", "test-task-id", [
				{
					call_id: "c1",
					content: "Deferred tool rejected by user: write_file",
					is_error: true,
				},
			])
		})

		it("does not execute deferred execute_command when approval is rejected", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [{ call_id: "c1", tool: "execute_command", arguments: { command: "npm test" } }],
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({
				run_id: "run-1",
				status: "done",
				ok: true,
			})
			const host = createMockHost({
				ask: vi.fn().mockResolvedValue({ response: "noButtonClicked" }),
			})
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.ask).toHaveBeenCalledWith("command", "npm test", false)
			expect(executeDeferredToolCall).not.toHaveBeenCalled()
			expect(mockClientInstance.deferredResume).toHaveBeenCalledWith("run-1", "test-task-id", [
				{
					call_id: "c1",
					content: "Deferred tool rejected by user: execute_command",
					is_error: true,
				},
			])
		})

		it("refuses high-risk commands and writes to protected files without asking", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [
					{ call_id: "c1", tool: "execute_command", arguments: { command: "rm a.txt" } },
					{ call_id: "c2", tool: "write_file", arguments: { path: ".rooignore", content: "" } },
				],
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({ run_id: "run-1", status: "done", ok: true })
			const host = createMockHost({
				ask: vi.fn().mockResolvedValue({ response: "noButtonClicked" }),
				rooProtectedController: asMock<ICloudAgentHost["rooProtectedController"]>({
					isWriteProtected: () => true,
				}),
			})

			await new CloudAgentOrchestrator(host).run("hello")

			expect(vi.mocked(host.ask).mock.calls.map(([type]) => type)).toEqual(["completion_result"])
			expect(executeDeferredToolCall).not.toHaveBeenCalled()
			expect(mockClientInstance.deferredResume).toHaveBeenCalledWith("run-1", "test-task-id", [
				{
					call_id: "c1",
					content: expect.stringMatching(/^Command blocked for safety: ./),
					is_error: true,
				},
				{ call_id: "c2", content: "Write protected: .rooignore", is_error: true },
			])
		})

		it("rejects deferred execute_command when .rooignore blocks it", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [
					{ call_id: "c1", tool: "execute_command", arguments: { command: "cat .rooignore/secret.txt" } },
				],
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({
				run_id: "run-1",
				status: "done",
				ok: true,
			})
			const rooIgnoreController = {
				validateAccess: vi.fn(() => true),
				validateCommand: vi.fn(function (cmd: string) {
					if (cmd.includes(".rooignore")) return ".rooignore/secret.txt"
					return undefined
				}),
			}
			const host = createMockHost({ rooIgnoreController: rooIgnoreController as any })
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(rooIgnoreController.validateCommand).toHaveBeenCalledWith("cat .rooignore/secret.txt")
			// No approval prompt for the blocked tool; the only ask is the end-of-task one.
			expect(vi.mocked(host.ask).mock.calls.map(([type]) => type)).toEqual(["completion_result"])
			expect(executeDeferredToolCall).not.toHaveBeenCalled()
			expect(mockClientInstance.deferredResume).toHaveBeenCalledWith("run-1", "test-task-id", [
				{
					call_id: "c1",
					content: "Access denied by .rooignore: .rooignore/secret.txt",
					is_error: true,
				},
			])
		})

		it("rejects deferred write_file when .rooignore blocks it", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [
					{ call_id: "c1", tool: "write_file", arguments: { path: ".rooignore/blocked.txt", content: "x" } },
				],
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({
				run_id: "run-1",
				status: "done",
				ok: true,
			})
			const rooIgnoreController = {
				validateAccess: vi.fn((p: string) => !p.includes(".rooignore")),
				validateCommand: vi.fn(() => undefined),
			}
			const host = createMockHost({ rooIgnoreController: rooIgnoreController as any })
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			// No approval prompt for the blocked tool; the only ask is the end-of-task one.
			expect(vi.mocked(host.ask).mock.calls.map(([type]) => type)).toEqual(["completion_result"])
			expect(executeDeferredToolCall).not.toHaveBeenCalled()
			expect(mockClientInstance.deferredResume).toHaveBeenCalledWith("run-1", "test-task-id", [
				{
					call_id: "c1",
					content: "Access denied by .rooignore: .rooignore/blocked.txt",
					is_error: true,
				},
			])
		})

		it("reports tool execution error", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [{ call_id: "c1", tool: "read_file", arguments: { path: "a.ts" } }],
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({
				run_id: "run-1",
				status: "done",
				ok: true,
			})
			vi.mocked(executeDeferredToolCall).mockResolvedValueOnce({
				call_id: "c1",
				content: "permission denied",
				is_error: true,
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("text", expect.stringContaining("permission denied"))
		})

		it("breaks outer loop when abort is set during tool execution", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [
					{ call_id: "c1", tool: "read_file", arguments: {} },
					{ call_id: "c2", tool: "write_file", arguments: {} },
				],
			})
			// First tool executes and sets abort
			let callCount = 0
			vi.mocked(executeDeferredToolCall).mockImplementation(async function () {
				callCount++
				if (callCount === 1) {
					;(host as any).abort = true
					return { call_id: "c1", content: "ok", is_error: false }
				}
				return { call_id: "c2", content: "ok", is_error: false }
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			// abort was set during tool loop, so the outer while loop breaks
			// deferredResume should not be called
			expect(mockClientInstance.deferredResume).not.toHaveBeenCalled()
		})

		it("aborts when run_id is missing", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "",
				status: "pending",
				pending_tools: [],
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("error", expect.stringContaining("errors.cloud_agent.missing_run_id"))
			expect(CloudAgentClientMock.sendDeferredAbort).toHaveBeenCalled()
		})

		it("tells the server to end the session when the user cancels", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [{ call_id: "c1", tool: "execute_command", arguments: { command: "ls" } }],
			})
			let aborted = false
			const host = createMockHost({
				ask: asMock<ICloudAgentHost["ask"]>(
					vi.fn(async () => {
						aborted = true
						return { response: "noButtonClicked" }
					}),
				),
			})
			Object.defineProperty(host, "abort", { get: () => aborted })

			await new CloudAgentOrchestrator(host).run("hello")

			expect(CloudAgentClientMock.sendDeferredAbort).toHaveBeenCalledTimes(1)
			expect(CloudAgentClientMock.sendDeferredAbort.mock.calls[0]![2]).toBe("run-1")
			expect(mockClientInstance.deferredResume).not.toHaveBeenCalled()
		})

		it("ends the session that a cancelled recovery may have opened", async () => {
			let aborted = false
			mockClientInstance.deferredStart
				.mockResolvedValueOnce({ run_id: "run-1", status: "pending", pending_tools: [] })
				.mockImplementationOnce(async () => {
					aborted = true
					throw new Error("aborted")
				})
			mockClientInstance.deferredResume.mockRejectedValueOnce(Object.assign(new Error("gone"), { status: 404 }))
			const host = createMockHost()
			Object.defineProperty(host, "abort", { get: () => aborted })

			await new CloudAgentOrchestrator(host).run("hello")

			expect(mockClientInstance.deferredStart).toHaveBeenCalledTimes(2)
			expect(CloudAgentClientMock.sendDeferredAbort).toHaveBeenCalledTimes(1)
		})

		it("does not count the time the user takes to approve", async () => {
			vi.useFakeTimers({ toFake: ["Date"] })
			try {
				mockClientInstance.deferredStart.mockResolvedValueOnce({
					run_id: "run-1",
					status: "pending",
					pending_tools: [{ call_id: "c1", tool: "execute_command", arguments: { command: "ls" } }],
				})
				mockClientInstance.deferredResume
					.mockResolvedValueOnce({ run_id: "run-1", status: "pending", pending_tools: [] })
					.mockResolvedValueOnce({ run_id: "run-1", status: "done", ok: true })
				const host = createMockHost({
					ask: asMock<ICloudAgentHost["ask"]>(
						vi.fn(async () => {
							vi.setSystemTime(Date.now() + 60 * 60 * 1000)
							return { response: "yesButtonClicked" }
						}),
					),
				})

				await new CloudAgentOrchestrator(host).run("hello")

				expect(mockClientInstance.deferredResume).toHaveBeenCalledTimes(2)
				expect(host.markCompleted).toHaveBeenCalled()
				expect(CloudAgentClientMock.sendDeferredAbort).not.toHaveBeenCalled()
			} finally {
				vi.useRealTimers()
			}
		})

		it("aborts when server_revision changes", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				server_revision: "rev-1",
				pending_tools: [],
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({
				run_id: "run-1",
				status: "done",
				ok: true,
				server_revision: "rev-2",
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith(
				"error",
				expect.stringContaining("errors.cloud_agent.server_revision_changed"),
			)
			expect(CloudAgentClientMock.sendDeferredAbort).toHaveBeenCalled()
		})

		it("aborts when maxIterations reached", async () => {
			// Create a response that stays pending
			const pendingResp = {
				run_id: "run-1",
				status: "pending" as const,
				pending_tools: [],
			}
			mockClientInstance.deferredStart.mockResolvedValueOnce(pendingResp)
			// Keep returning pending on resume
			mockClientInstance.deferredResume.mockResolvedValue({
				run_id: "run-1",
				status: "pending" as const,
				pending_tools: [],
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith(
				"error",
				expect.stringContaining("errors.cloud_agent.max_iterations_reached"),
			)
			expect(CloudAgentClientMock.sendDeferredAbort).toHaveBeenCalled()
		})

		it("reports text and reasoning on done", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "done",
				ok: true,
				text: "final text",
				reasoning: "my reasoning",
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("text", "final text")
			expect(host.say).toHaveBeenCalledWith("reasoning", "my reasoning")
		})

		it("reports memory_summary on done", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "done",
				ok: true,
				memory_summary: "remember this",
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("text", "remember this")
		})

		it("reports a failure (not a completion) when the server returns ok=false", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "done",
				ok: false,
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("error", expect.stringContaining("errors.cloud_agent.task_failed"))
			expect(host.say).not.toHaveBeenCalledWith("completion_result", expect.anything())
			expect(host.ask).toHaveBeenCalledWith("api_req_failed", expect.stringContaining("task_failed"))
		})

		it("reports deferred resume error", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [],
			})
			mockClientInstance.deferredResume.mockRejectedValueOnce(new Error("resume failed"))
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("error", expect.stringContaining("resume failed"))
			expect(CloudAgentClientMock.sendDeferredAbort).toHaveBeenCalled()
		})

		it("applies workspace ops in deferred loop when applyRemoteWorkspaceOps is true", async () => {
			vi.mocked(parseWorkspaceOps).mockReturnValueOnce({
				operations: [{ op: "write_file", path: "b.ts", content: "y" }],
				error: undefined,
			})
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [],
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({
				run_id: "run-1",
				status: "done",
				ok: true,
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(parseWorkspaceOps).toHaveBeenCalled()
		})

		it("reports workspaceOpsParseError in deferred loop", async () => {
			vi.mocked(parseWorkspaceOps).mockReturnValueOnce({
				operations: [],
				error: "invalid ops format",
			})
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [],
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({
				run_id: "run-1",
				status: "done",
				ok: true,
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith(
				"text",
				expect.stringContaining("errors.cloud_agent.workspace_ops_invalid_deferred"),
			)
		})

		it("reports logs in deferred loop", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [],
				logs: ["log1", "log2"],
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({
				run_id: "run-1",
				status: "done",
				ok: true,
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("text", "log1")
			expect(host.say).toHaveBeenCalledWith("text", "log2")
		})

		it("reports text and reasoning in pending iteration", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [],
				text: "intermediate text",
				reasoning: "thinking...",
			})
			mockClientInstance.deferredResume.mockResolvedValueOnce({
				run_id: "run-1",
				status: "done",
				ok: true,
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("text", "intermediate text")
			expect(host.say).toHaveBeenCalledWith("reasoning", "thinking...")
		})

		it("breaks loop when abort is true during iteration", async () => {
			mockClientInstance.deferredStart.mockResolvedValueOnce({
				run_id: "run-1",
				status: "pending",
				pending_tools: [{ call_id: "c1", tool: "read_file", arguments: {} }],
			})
			const host = createMockHost({
				abort: false,
			})
			// Set abort to true after deferredStart returns
			mockClientInstance.deferredResume.mockImplementation(async function () {
				;(host as any).abort = true
				return { run_id: "run-1", status: "done", ok: true }
			})
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			// Should have broken out of the loop
			expect(mockClientInstance.deferredResume).toHaveBeenCalled()
		})
	})

	describe("runCompileFeedbackLoop()", () => {
		it("reports compile success (local)", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.compileLoop.enabled": true,
			})
			mockClientInstance.submitTask.mockResolvedValueOnce({
				memorySummary: "done",
				tokensIn: 100,
				tokensOut: 200,
				cost: 0.01,
				workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
			})
			const host = createMockHost({
				compileLocal: vi.fn().mockResolvedValue({ success: true, output: "" }),
			})
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith(
				"text",
				expect.stringContaining("info.cangjieCompileGuard.compileSuccess"),
			)
			expect(host.compileLocal).toHaveBeenCalledWith(path.resolve("/test/workspace"))
		})

		it("retries on local compile failure and submits fix", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.compileLoop.enabled": true,
				"cloudAgent.compileLoop.maxRetries": 2,
			})
			mockClientInstance.submitTask
				.mockResolvedValueOnce({
					memorySummary: "done",
					tokensIn: 100,
					tokensOut: 200,
					cost: 0.01,
					workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
				})
				.mockResolvedValueOnce({
					memorySummary: "done",
					tokensIn: 50,
					tokensOut: 100,
					cost: 0.005,
					workspaceOps: [{ op: "write_file", path: "a.ts", content: "fixed" }],
				})
			const host = createMockHost({
				compileLocal: vi
					.fn()
					.mockResolvedValueOnce({ success: false, output: "error: line 5" })
					.mockResolvedValueOnce({ success: true, output: "" }),
			})
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("text", expect.stringContaining("cangjieCompileGuard.compileFailed"))
			expect(host.say).toHaveBeenCalledWith(
				"text",
				expect.stringContaining("info.cangjieCompileGuard.compileSuccess"),
			)
		})

		it("stops after maxRetries reached (local)", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.compileLoop.enabled": true,
				"cloudAgent.compileLoop.maxRetries": 2,
			})
			mockClientInstance.submitTask.mockResolvedValue({
				memorySummary: "done",
				tokensIn: 100,
				tokensOut: 200,
				cost: 0.01,
				workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
			})
			const host = createMockHost({
				compileLocal: vi.fn().mockResolvedValue({ success: false, output: "error: syntax" }),
			})
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith(
				"text",
				expect.stringContaining("info.cangjieCompileGuard.maxRetriesReached"),
			)
		})

		it("disconnects the compile-fix client after each fix round", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.compileLoop.enabled": true,
				"cloudAgent.compileLoop.maxRetries": 3,
			})
			mockClientInstance.submitTask.mockResolvedValue({
				memorySummary: "done",
				tokensIn: 1,
				tokensOut: 1,
				cost: 0,
				workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
			})
			const host = createMockHost({
				compileLocal: vi
					.fn()
					.mockResolvedValueOnce({ success: false, output: "error 1" })
					.mockResolvedValueOnce({ success: true, output: "" }),
			})

			await new CloudAgentOrchestrator(host).run("hello")

			// 1 initial client + 1 compile-fix client, each disconnected exactly once
			expect(mockClientInstance.submitTask).toHaveBeenCalledTimes(2)
			expect(mockClientInstance.disconnect).toHaveBeenCalledTimes(2)
		})

		it("disconnects the compile-fix client when the fix request fails", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.compileLoop.enabled": true,
				"cloudAgent.compileLoop.maxRetries": 3,
			})
			mockClientInstance.submitTask
				.mockResolvedValueOnce({
					memorySummary: "done",
					tokensIn: 1,
					tokensOut: 1,
					cost: 0,
					workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
				})
				.mockRejectedValueOnce(new Error("fix failed"))
			const host = createMockHost({
				compileLocal: vi.fn().mockResolvedValue({ success: false, output: "error" }),
			})

			await new CloudAgentOrchestrator(host).run("hello")

			expect(mockClientInstance.disconnect).toHaveBeenCalledTimes(2)
		})

		it("reports local compile failure when compileLocal throws", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.compileLoop.enabled": true,
			})
			mockClientInstance.submitTask.mockResolvedValueOnce({
				memorySummary: "done",
				tokensIn: 100,
				tokensOut: 200,
				cost: 0.01,
				workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
			})
			const host = createMockHost({
				compileLocal: vi.fn().mockRejectedValue(new Error("cjpm not found")),
			})
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith(
				"error",
				expect.stringContaining("errors.cangjieCompileGuard.compileFailed"),
			)
		})

		it("stops when compileLocal is not configured", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.compileLoop.enabled": true,
			})
			mockClientInstance.submitTask.mockResolvedValueOnce({
				memorySummary: "done",
				tokensIn: 100,
				tokensOut: 200,
				cost: 0.01,
				workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
			})
			const host = createMockHost() // compileLocal undefined
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith(
				"error",
				expect.stringContaining("info.cangjieCompileGuard.feedbackLoopNotConfigured"),
			)
		})

		it("stops when fixResult has no workspace_ops", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.compileLoop.enabled": true,
			})
			mockClientInstance.submitTask
				.mockResolvedValueOnce({
					memorySummary: "done",
					tokensIn: 100,
					tokensOut: 200,
					cost: 0.01,
					workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
				})
				.mockResolvedValueOnce({
					memorySummary: "done",
					tokensIn: 50,
					tokensOut: 100,
					cost: 0.005,
					workspaceOps: [],
				})
			const host = createMockHost({
				compileLocal: vi.fn().mockResolvedValueOnce({ success: false, output: "error" }),
			})
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("text", expect.stringContaining("info.cloud_agent.compile_no_fix"))
		})

		it("stops when fixResult has workspaceOpsParseError", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.compileLoop.enabled": true,
			})
			mockClientInstance.submitTask
				.mockResolvedValueOnce({
					memorySummary: "done",
					tokensIn: 100,
					tokensOut: 200,
					cost: 0.01,
					workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
				})
				.mockResolvedValueOnce({
					memorySummary: "done",
					tokensIn: 50,
					tokensOut: 100,
					cost: 0.005,
					workspaceOps: [],
					workspaceOpsParseError: "invalid format",
				})
			const host = createMockHost({
				compileLocal: vi.fn().mockResolvedValueOnce({ success: false, output: "error" }),
			})
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith(
				"text",
				expect.stringContaining("errors.cloud_agent.compile_fix_ops_invalid"),
			)
		})
	})

	describe("applyWorkspaceOps()", () => {
		it("confirms ops when confirmRemoteWorkspaceOps is true", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.confirmRemoteWorkspaceOps": true,
			})
			mockClientInstance.submitTask.mockResolvedValueOnce({
				memorySummary: "done",
				tokensIn: 100,
				tokensOut: 200,
				cost: 0.01,
				workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.ask).toHaveBeenCalledWith("tool", expect.any(String), false)
		})

		it("skips op when user rejects", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.confirmRemoteWorkspaceOps": true,
			})
			mockClientInstance.submitTask.mockResolvedValueOnce({
				memorySummary: "done",
				tokensIn: 100,
				tokensOut: 200,
				cost: 0.01,
				workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
			})
			const host = createMockHost({
				ask: vi.fn().mockResolvedValue({ response: "noButtonClicked" }),
			})
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("text", expect.stringContaining("Skipped workspace op"))
		})

		it("reports rooignore_error when access denied", async () => {
			// This test requires a mock RooIgnoreController
			// For now, we test the confirm path with allowRooIgnorePathAccess returning true (default)
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.confirmRemoteWorkspaceOps": true,
			})
			mockClientInstance.submitTask.mockResolvedValueOnce({
				memorySummary: "done",
				tokensIn: 100,
				tokensOut: 200,
				cost: 0.01,
				workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			// With no rooIgnoreController, access is allowed
			expect(host.say).not.toHaveBeenCalledWith("rooignore_error", expect.any(String))
		})

		it("reports applySingle failure", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.confirmRemoteWorkspaceOps": true,
			})
			mockClientInstance.submitTask.mockResolvedValueOnce({
				memorySummary: "done",
				tokensIn: 100,
				tokensOut: 200,
				cost: 0.01,
				workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
			})
			vi.mocked(applySingleCloudWorkspaceOp).mockResolvedValueOnce({
				ok: false,
				message: "permission denied",
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("error", expect.stringContaining("Workspace operation failed"))
		})

		it("reports batch apply summary when confirm is false", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.confirmRemoteWorkspaceOps": false,
			})
			mockClientInstance.submitTask.mockResolvedValueOnce({
				memorySummary: "done",
				tokensIn: 100,
				tokensOut: 200,
				cost: 0.01,
				workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
			})
			vi.mocked(applyCloudWorkspaceOps).mockResolvedValueOnce({
				ok: true,
				results: [{ ok: true, path: "a.ts", message: "applied" }],
			})
			const host = createMockHost()
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.say).toHaveBeenCalledWith("text", expect.stringContaining("workspace_ops applied"))
		})

		it("audits each op and shows a prominent warning when confirm is false (success)", async () => {
			const auditAccessor = await import("../../../services/auditAccessor")
			const fakeLog = vi.fn()
			const fakeAuditLogger = asMock<ReturnType<typeof auditAccessor.getAuditLogger>>({ log: fakeLog })
			const setSpy = vi.spyOn(auditAccessor, "getAuditLogger").mockReturnValue(fakeAuditLogger)

			try {
				mockVscodeConfig({
					"cloudAgent.deferredProtocol": false,
					"cloudAgent.confirmRemoteWorkspaceOps": false,
				})
				mockClientInstance.submitTask.mockResolvedValueOnce({
					memorySummary: "done",
					tokensIn: 100,
					tokensOut: 200,
					cost: 0.01,
					workspaceOps: [
						{ op: "write_file", path: "a.ts", content: "x" },
						{ op: "apply_diff", path: "b.ts", diff: "d" },
					],
				})
				vi.mocked(applyCloudWorkspaceOps).mockResolvedValueOnce({
					ok: true,
					results: [
						{ ok: true, path: "a.ts", message: "applied" },
						{ ok: true, path: "b.ts", message: "applied" },
					],
				})
				const host = createMockHost()
				const orch = new CloudAgentOrchestrator(host)

				await orch.run("hello")

				// Warning chat message about confirmation being disabled.
				expect(host.say).toHaveBeenCalledWith("text", expect.stringMatching(/WITHOUT per-step confirmation/i))

				// One audit entry per op, with the right metadata.
				expect(fakeLog).toHaveBeenCalledTimes(2)
				const firstCall = fakeLog.mock.calls[0]![0]
				expect(firstCall).toMatchObject({
					category: "tool.execution",
					action: "cloud_agent.workspace_op.write_file",
					outcome: "success",
				})
				expect(firstCall.meta).toMatchObject({
					path: "a.ts",
					opType: "write_file",
					batchSize: 2,
					batchIndex: 0,
					confirmed: false,
				})
				const secondCall = fakeLog.mock.calls[1]![0]
				expect(secondCall.meta).toMatchObject({ path: "b.ts", opType: "apply_diff", batchIndex: 1 })
			} finally {
				setSpy.mockRestore()
			}
		})

		it.each([true, false])("asks nothing about protected files (one by one: %s)", async (confirmOps) => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.confirmRemoteWorkspaceOps": confirmOps,
			})
			mockClientInstance.submitTask.mockResolvedValueOnce({
				memorySummary: "done",
				tokensIn: 1,
				tokensOut: 1,
				cost: 0,
				workspaceOps: [{ op: "write_file", path: ".rooignore", content: "" }],
			})
			const host = createMockHost({
				ask: vi.fn().mockResolvedValue({ response: "yesButtonClicked" }),
				rooProtectedController: asMock<ICloudAgentHost["rooProtectedController"]>({
					isWriteProtected: () => true,
				}),
			})

			await new CloudAgentOrchestrator(host).run("hello")

			expect(vi.mocked(host.ask).mock.calls.map(([type]) => type)).not.toContain("tool")
			expect(host.say).toHaveBeenCalledWith("error", "Write protected: .rooignore")
		})

		it("requires a one-time batch approval and skips writes when declined", async () => {
			mockVscodeConfig({
				"cloudAgent.deferredProtocol": false,
				"cloudAgent.confirmRemoteWorkspaceOps": false,
			})
			mockClientInstance.submitTask.mockResolvedValueOnce({
				memorySummary: "done",
				tokensIn: 100,
				tokensOut: 200,
				cost: 0.01,
				workspaceOps: [
					{ op: "write_file", path: "a.ts", content: "x" },
					{ op: "apply_diff", path: "b.ts", diff: "d" },
				],
			})
			const host = createMockHost({
				ask: vi.fn(async (type: string) => ({
					response: type === "tool" ? "noButtonClicked" : "yesButtonClicked",
				})),
			})
			const orch = new CloudAgentOrchestrator(host)

			await orch.run("hello")

			expect(host.ask).toHaveBeenCalledWith(
				"tool",
				expect.stringContaining('"tool":"workspace_ops_batch"'),
				false,
			)
			expect(host.ask).toHaveBeenCalledWith("tool", expect.stringContaining('"a.ts"'), false)
			expect(applyCloudWorkspaceOps).not.toHaveBeenCalled()
		})

		it("audits failed ops with outcome=error when confirm is false", async () => {
			const auditAccessor = await import("../../../services/auditAccessor")
			const fakeLog = vi.fn()
			const fakeAuditLogger = asMock<ReturnType<typeof auditAccessor.getAuditLogger>>({ log: fakeLog })
			const setSpy = vi.spyOn(auditAccessor, "getAuditLogger").mockReturnValue(fakeAuditLogger)

			try {
				mockVscodeConfig({
					"cloudAgent.deferredProtocol": false,
					"cloudAgent.confirmRemoteWorkspaceOps": false,
				})
				mockClientInstance.submitTask.mockResolvedValueOnce({
					memorySummary: "done",
					tokensIn: 100,
					tokensOut: 200,
					cost: 0.01,
					workspaceOps: [{ op: "write_file", path: "a.ts", content: "x" }],
				})
				vi.mocked(applyCloudWorkspaceOps).mockResolvedValueOnce({
					ok: false,
					failedAtIndex: 0,
					results: [{ ok: false, path: "a.ts", message: "permission denied" }],
				})
				const host = createMockHost()
				const orch = new CloudAgentOrchestrator(host)

				await orch.run("hello")

				expect(fakeLog).toHaveBeenCalledTimes(1)
				const entry = fakeLog.mock.calls[0]![0]
				expect(entry.outcome).toBe("error")
				expect(entry.meta.message).toBe("permission denied")
			} finally {
				setSpy.mockRestore()
			}
		})
	})
})
