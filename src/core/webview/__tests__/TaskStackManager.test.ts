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
})
