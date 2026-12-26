// npx vitest run __tests__/provider-delegation.spec.ts

import { describe, it, expect, vi } from "vitest"
import { NJUST_AIEventName } from "@njust-ai/types"
import { delegateParentAndOpenChildWithProvider, type IDelegationHost } from "../core/webview/ClineProviderDelegation"
import { asMock } from "./helpers/asMock"

/** Minimal parent task surface used by delegateParentAndOpenChild (flush + lineage). */
function createDelegationParentStub(overrides: { taskId?: string } = {}) {
	const taskId = overrides.taskId ?? "parent-1"
	return {
		taskId,
		emit: vi.fn(),
		getTaskMode: vi.fn().mockResolvedValue("orchestrator"),
		getTaskApiConfigName: vi.fn().mockResolvedValue("parent-profile"),
		setTaskMode: vi.fn(),
		setTaskApiConfigName: vi.fn(),
		flushPendingToolResultsToHistory: vi.fn().mockResolvedValue(true),
		retrySaveApiConversationHistory: vi.fn().mockResolvedValue(true),
		cangjieRuntimePolicy: {
			noteAgentDelegation: vi.fn(),
		},
		isPaused: false,
	}
}

describe("ClineProvider.delegateParentAndOpenChild()", () => {
	it("persists parent delegation metadata and emits TaskDelegated", async () => {
		const providerEmit = vi.fn()
		const parentTask = createDelegationParentStub()

		const childStart = vi.fn()
		const updateTaskHistory = vi.fn()
		const stackPop = vi.fn().mockResolvedValue(undefined)
		const createTask = vi.fn().mockResolvedValue({ taskId: "child-1", start: childStart })
		const handleModeSwitch = vi.fn().mockResolvedValue(undefined)
		const getTaskWithId = vi.fn(async function (id: string) {
			if (id === "parent-1") {
				return {
					historyItem: {
						id: "parent-1",
						task: "Parent",
						tokensIn: 0,
						tokensOut: 0,
						totalCost: 0,
						childIds: [],
					},
				}
			}
			// child-1
			return {
				historyItem: {
					id: "child-1",
					task: "Do something",
					tokensIn: 0,
					tokensOut: 0,
					totalCost: 0,
				},
			}
		})

		const provider = asMock<IDelegationHost>({
			emit: providerEmit,
			getCurrentTask: vi.fn(() => parentTask),
			stack: {
				pop: stackPop,
			},
			createTask,
			getTaskWithId,
			updateTaskHistory,
			handleModeSwitch,
			log: vi.fn(),
		})

		const params = {
			parentTaskId: "parent-1",
			message: "Do something",
			initialTodos: [],
			mode: "code",
			allowedTools: ["read_file", "execute_command"],
			agentType: "CangjieVerify",
		}

		const child = await delegateParentAndOpenChildWithProvider(provider, params)

		expect(child.taskId).toBe("child-1")

		// Parent stays below the child and is paused instead of being aborted.
		expect(stackPop).not.toHaveBeenCalled()
		expect(parentTask.isPaused).toBe(true)
		expect(parentTask.cangjieRuntimePolicy.noteAgentDelegation).toHaveBeenCalledWith("CangjieVerify")
		// Child task is created with startTask: false and initialStatus: "active"
		expect(createTask).toHaveBeenCalledWith("Do something", undefined, parentTask, {
			initialTodos: [],
			initialStatus: "active",
			startTask: false,
			allowedTools: ["read_file", "execute_command"],
			taskMode: "code",
			agentType: "CangjieVerify",
		})

		// Metadata persistence - parent gets "delegated" status (child status is set at creation via initialStatus)
		expect(updateTaskHistory).toHaveBeenCalledTimes(1)

		// Parent set to "delegated"
		const parentSaved = updateTaskHistory.mock.calls[0][0]
		expect(parentSaved).toEqual(
			expect.objectContaining({
				id: "parent-1",
				status: "delegated",
				delegatedToId: "child-1",
				awaitingChildId: "child-1",
				childIds: expect.arrayContaining(["child-1"]),
				delegatedAgentTypes: ["CangjieVerify"],
				mode: "orchestrator",
				apiConfigName: "parent-profile",
			}),
		)
		// The switch to the child's mode must not stick to the paused parent.
		expect(parentTask.setTaskMode).toHaveBeenCalledWith("orchestrator")
		expect(parentTask.setTaskApiConfigName).toHaveBeenCalledWith("parent-profile")

		// child.start() must be called AFTER parent metadata is persisted
		expect(childStart).toHaveBeenCalledTimes(1)

		// Event emission (provider-level)
		expect(providerEmit).toHaveBeenCalledWith(NJUST_AIEventName.TaskDelegated, "parent-1", "child-1")

		// Mode switch
		expect(handleModeSwitch).toHaveBeenCalledWith("code")
	})

	it("calls child.start() only after parent metadata is persisted (no race condition)", async () => {
		const callOrder: string[] = []

		const parentTask = createDelegationParentStub()
		const childStart = vi.fn(() => callOrder.push("child.start"))

		const updateTaskHistory = vi.fn(async function () {
			callOrder.push("updateTaskHistory")
		})
		const stackPop = vi.fn().mockResolvedValue(undefined)
		const createTask = vi.fn(async function () {
			callOrder.push("createTask")
			return { taskId: "child-1", start: childStart }
		})
		const handleModeSwitch = vi.fn().mockResolvedValue(undefined)
		const getTaskWithId = vi.fn().mockResolvedValue({
			historyItem: {
				id: "parent-1",
				task: "Parent",
				tokensIn: 0,
				tokensOut: 0,
				totalCost: 0,
				childIds: [],
			},
		})

		const provider = asMock<IDelegationHost>({
			emit: vi.fn(),
			getCurrentTask: vi.fn(() => parentTask),
			stack: {
				pop: stackPop,
			},
			createTask,
			getTaskWithId,
			updateTaskHistory,
			handleModeSwitch,
			log: vi.fn(),
		})

		await delegateParentAndOpenChildWithProvider(provider, {
			parentTaskId: "parent-1",
			message: "Do something",
			initialTodos: [],
			mode: "code",
			allowedTools: undefined,
		})

		// Verify ordering: createTask → updateTaskHistory → child.start
		expect(callOrder).toEqual(["createTask", "updateTaskHistory", "child.start"])
	})

	it.each([
		["", undefined],
		[" and its mode cannot be restored", new Error("no such mode")],
	])("unpauses the parent if child creation fails%s", async (_case, restoreError) => {
		const parentTask = createDelegationParentStub()
		const provider = asMock<IDelegationHost>({
			emit: vi.fn(),
			getCurrentTask: vi.fn(() => parentTask),
			stack: { pop: vi.fn() },
			createTask: vi.fn().mockRejectedValue(new Error("create failed")),
			getTaskWithId: vi.fn().mockResolvedValue({ historyItem: { id: "parent-1", mode: "code", task: "Parent" } }),
			updateTaskHistory: vi.fn(),
			handleModeSwitch: vi.fn().mockResolvedValue(undefined),
			restoreTaskModeAndProfile: vi.fn(async () => {
				if (restoreError) throw restoreError
			}),
			log: vi.fn(),
		})

		await expect(
			delegateParentAndOpenChildWithProvider(provider, {
				parentTaskId: "parent-1",
				message: "Do something",
				initialTodos: [],
				mode: "code",
			}),
		).rejects.toThrow("create failed")
		expect(parentTask.isPaused).toBe(false)
		expect(provider.restoreTaskModeAndProfile).toHaveBeenCalledWith(
			expect.objectContaining({ mode: "orchestrator", apiConfigName: "parent-profile" }),
		)
		expect(provider.updateTaskHistory).toHaveBeenCalledWith(
			expect.objectContaining({ task: "Parent", mode: "orchestrator", apiConfigName: "parent-profile" }),
		)
	})
})
