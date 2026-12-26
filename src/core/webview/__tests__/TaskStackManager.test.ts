import { asMock } from "../../../__tests__/helpers/asMock"
import type { Task } from "../../task/Task"
import { TaskStackManager, type TaskStackHost } from "../TaskStackManager"

describe("TaskStackManager.remove", () => {
	it("aborts and removes deleted tasks below the current one", async () => {
		const stack = new TaskStackManager(
			asMock<TaskStackHost>({
				outputChannel: { appendLine: vi.fn() },
				getState: async () => ({ mode: "code" }),
			}),
		)
		const createTask = (taskId: string) => asMock<Task>({ taskId, emit: vi.fn(), abortTask: vi.fn() })
		const [parent, current] = [createTask("parent"), createTask("current")]
		await stack.push(parent)
		await stack.push(current)

		await stack.remove(["parent", "child"])

		expect(stack.taskIds).toEqual(["current"])
		expect(parent.abortTask).toHaveBeenCalledWith(true)
		expect(current.abortTask).not.toHaveBeenCalled()
	})

	it.each([
		["removes", true, async (stack: TaskStackManager) => await stack.remove(["child"])],
		["removes", true, async (stack: TaskStackManager) => await stack.pop()],
		["keeps", false, async (stack: TaskStackManager) => await stack.pop({ keepPausedParent: true })],
	])("%s a parent that waits for the closed subtask (%s)", async (_verb, isRemoved, close) => {
		const stack = new TaskStackManager(
			asMock<TaskStackHost>({
				outputChannel: { appendLine: vi.fn() },
				getState: async () => ({ mode: "code" }),
			}),
		)
		const parent = asMock<Task>({ taskId: "parent", isPaused: true, emit: vi.fn(), abortTask: vi.fn() })
		await stack.push(parent)
		await stack.push(asMock<Task>({ taskId: "child", emit: vi.fn(), abortTask: vi.fn() }))

		await close(stack)

		expect(stack.taskIds).toEqual(isRemoved ? [] : ["parent"])
		expect(parent.abortTask).toHaveBeenCalledTimes(isRemoved ? 1 : 0)
	})
})
