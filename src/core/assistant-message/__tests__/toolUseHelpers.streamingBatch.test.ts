import { afterEach, describe, expect, it, vi } from "vitest"
import type { Task } from "../../task/Task"
import type { ToolUse } from "../../../shared/tools"
import { toolRegistry, ToolRegistryImpl } from "../../tools/ToolRegistry"
import { readFileTool } from "../../tools/ReadFileTool"
import { StreamingToolExecutor } from "../../tools/StreamingToolExecutor"
import { ToolRepetitionDetector } from "../../tools/ToolRepetitionDetector"
import { asMock } from "../../../__tests__/helpers/asMock"

vi.mock("@njust-ai/telemetry", () => ({ TelemetryService: { reportError: vi.fn() } }))

import { presentAssistantMessage } from "../presentAssistantMessage"
import { tryEagerBatch } from "../toolUseHelpers"

afterEach(() => vi.restoreAllMocks())

describe("streaming batch dispatch", () => {
	function setup(partials: boolean[]) {
		const blocks = partials.map((partial, i) => ({
			type: "tool_use",
			name: "read_file",
			id: `call_${i}`,
			params: {},
			nativeArgs: { path: `file_${i}.cj` },
			partial,
		})) as ToolUse[]
		const results: unknown[] = []
		const handle = vi.fn(async (_task, block, callbacks) => {
			// BaseTool handles partial calls as UI updates and produces no tool_result.
			if (!block.partial) callbacks.pushToolResult(`read ${block.nativeArgs.path}`)
		})
		vi.spyOn(toolRegistry, "getConcurrencySafeNames").mockReturnValue(new Set(["read_file"]))
		vi.spyOn(toolRegistry, "get").mockReturnValue({
			isPartialArgsStable: () => true,
			getEagerExecutionDecision: () => "eager",
			handle,
		} as never)
		const task = asMock<Task>({
			providerRef: { deref: () => ({ getState: async () => ({ autoApprovalEnabled: true }) }) },
			api: { getModel: () => ({ info: { contextWindow: 200_000 } }) },
			assistantMessageContent: blocks,
			userMessageContent: results,
			pushToolResultToUserContent: (result: unknown) => results.push(result),
			currentStreamingContentIndex: 0,
			didCompleteReadingStream: true,
			userMessageContentReady: false,
			toolRepetitionDetector: new ToolRepetitionDetector(),
			toolExecution: { streamingExecutor: new StreamingToolExecutor(4) },
		})
		return { task, blocks, results, handle }
	}

	it("leaves reads with individual approval pending for serial dispatch", async () => {
		const { task, results, handle } = setup([false, false])
		const registry = new ToolRegistryImpl()
		registry.register(readFileTool)
		vi.mocked(toolRegistry.getConcurrencySafeNames).mockReturnValue(registry.getConcurrencySafeNames())
		expect(await tryEagerBatch(task)).toBe(false)
		expect(handle).not.toHaveBeenCalled()
		expect(results).toHaveLength(0)
		expect(task.currentStreamingContentIndex).toBe(0)
		expect(task.userMessageContentReady).toBe(false)
	})

	it.each([
		[true, true],
		[false, true],
	])("keeps unfinished calls pending (%j)", async (...partials) => {
		const { task, blocks, results, handle } = setup(partials)
		expect(await tryEagerBatch(task)).toBe(false)
		expect(task.currentStreamingContentIndex).toBe(0)
		expect(task.userMessageContentReady).toBe(false)
		expect(handle).not.toHaveBeenCalled()
		expect(results).toHaveLength(0)

		blocks.forEach((block) => (block.partial = false))
		expect(await tryEagerBatch(task)).toBe(true)
		expect(handle).toHaveBeenCalledTimes(2)
		expect(results).toHaveLength(2)
		expect(task.currentStreamingContentIndex).toBe(2)
		expect(task.userMessageContentReady).toBe(true)
	})
})

describe("streaming batch approval", () => {
	const inside = (id: string) => ({ id, outside: false })
	const outside = (id: string) => ({ id, outside: true })

	function setup(
		calls: { id: string; outside: boolean; pattern?: string }[],
		settings: Record<string, unknown>,
		name = "grep",
	) {
		const results: { tool_use_id: string; content: string }[] = []
		const executed: string[] = []
		const handle = vi.fn(async (_task, block, callbacks) => {
			const isOutsideWorkspace = block.nativeArgs.outside
			const text = JSON.stringify({ tool: "searchFiles", path: block.id, isOutsideWorkspace })
			try {
				if (!(await callbacks.askApproval("tool", text))) return
			} catch (error) {
				await callbacks.handleError("searching", error)
				return
			}
			executed.push(block.id)
			callbacks.pushToolResult(`found ${block.id}`)
		})
		vi.spyOn(toolRegistry, "getConcurrencySafeNames").mockReturnValue(new Set([name]))
		vi.spyOn(toolRegistry, "get").mockReturnValue({
			isPartialArgsStable: () => true,
			getEagerExecutionDecision: () => "eager",
			handle,
		} as never)
		const ask = vi.fn(async (_type: string, _text?: string) => ({ response: "yesButtonClicked" }))
		const say = vi.fn()
		const task = asMock<Task>({
			ask,
			say,
			forceTaskState: vi.fn(),
			recordToolUsage: vi.fn(),
			recordToolError: vi.fn(),
			consecutiveMistakeCount: 0,
			providerRef: { deref: () => ({ getState: async () => ({ autoApprovalEnabled: true, ...settings }) }) },
			api: { getModel: () => ({ info: { contextWindow: 200_000 } }) },
			assistantMessageContent: calls.map(({ id, outside, pattern = id }) => ({
				type: "tool_use",
				name,
				id,
				params: {},
				nativeArgs: { pattern, regex: pattern, path: ".", outside },
				partial: false,
			})),
			userMessageContent: results,
			pushToolResultToUserContent: (result: (typeof results)[number]) => results.push(result),
			currentStreamingContentIndex: 0,
			didCompleteReadingStream: true,
			userMessageContentReady: false,
			toolRepetitionDetector: new ToolRepetitionDetector(),
			toolExecution: { streamingExecutor: new StreamingToolExecutor(4) },
		})
		return { task, ask, say, executed, results }
	}

	it("runs calls in parallel without asking when their category is auto-approved", async () => {
		const { task, ask, executed } = setup([inside("a"), inside("b")], { alwaysAllowReadOnly: true })

		expect(await tryEagerBatch(task)).toBe(true)

		expect(executed).toEqual(["a", "b"])
		expect(ask).not.toHaveBeenCalled()
		expect(task.userMessageContentReady).toBe(true)
	})

	it("does not run a call whose category is not auto-approved", async () => {
		const { task, say, executed, results } = setup([inside("a"), inside("b")], { alwaysAllowReadOnly: false })

		await tryEagerBatch(task)

		expect(executed).toEqual([])
		expect(results).toEqual([])
		expect(say).not.toHaveBeenCalled()
		expect(task.currentStreamingContentIndex).toBe(0)
		expect(task.userMessageContentReady).toBe(false)
	})

	it("asks one at a time for the calls that need approval", async () => {
		const { task, ask, executed, results } = setup([inside("a"), outside("b"), inside("c"), outside("d")], {
			alwaysAllowReadOnly: true,
		})
		let pending = 0
		ask.mockImplementation(async () => {
			expect(++pending).toBe(1)
			await new Promise((resolve) => setTimeout(resolve, 5))
			pending--
			return { response: "yesButtonClicked" }
		})

		await presentAssistantMessage(task)

		expect(ask.mock.calls.map(([, text]) => JSON.parse(text!).path)).toEqual(["b", "d"])
		expect([...executed].sort()).toEqual(["a", "b", "c", "d"])
		expect(results.map((result) => result.tool_use_id).sort()).toEqual(["a", "b", "c", "d"])
		expect(task.currentStreamingContentIndex).toBe(4)
		expect(task.userMessageContentReady).toBe(true)
	})

	it("skips the remaining calls that need approval after a rejection", async () => {
		const { task, ask, executed, results } = setup([inside("a"), outside("b"), outside("c")], {
			alwaysAllowReadOnly: true,
		})
		ask.mockResolvedValue({ response: "noButtonClicked" })

		await presentAssistantMessage(task)

		expect(ask).toHaveBeenCalledTimes(1)
		expect(executed).toEqual(["a"])
		expect(results.map((result) => result.tool_use_id)).toEqual(["a", "b", "c"])
		expect(task.userMessageContentReady).toBe(true)
	})

	it("rejects a disabled tool without running it", async () => {
		const { task, executed, results } = setup([inside("a"), inside("b")], {
			alwaysAllowReadOnly: true,
			disabledTools: ["grep"],
		})

		await presentAssistantMessage(task)

		expect(executed).toEqual([])
		expect(results).toMatchObject([
			{ tool_use_id: "a", is_error: true },
			{ tool_use_id: "b", is_error: true },
		])
		expect(task.consecutiveMistakeCount).toBe(2)
		expect(task.userMessageContentReady).toBe(true)
	})

	it("rejects a tool that the current mode does not allow", async () => {
		const { task, executed, results } = setup([inside("a"), inside("b")], {
			alwaysAllowReadOnly: true,
			mode: "no-tools",
			customModes: [{ slug: "no-tools", name: "No tools", roleDefinition: "test", groups: [] }],
		})

		await presentAssistantMessage(task)

		expect(executed).toEqual([])
		expect(results).toHaveLength(2)
	})

	it("stops at the repetition limit", async () => {
		const same = (id: string) => ({ ...inside(id), pattern: "same" })
		const { task, ask, executed, results } = setup(["a", "b", "c", "d"].map(same), { alwaysAllowReadOnly: true })

		await presentAssistantMessage(task)

		expect(ask.mock.calls.map(([type]) => type)).toEqual(["mistake_limit_reached"])
		expect([...executed].sort()).toEqual(["a", "b", "c"])
		expect(results.map((result) => result.tool_use_id).sort()).toEqual(["a", "b", "c", "d"])
	})

	it("counts a call once when it moves from the batch to serial approval", async () => {
		const { task, ask, executed } = setup([inside("a"), outside("b")], { alwaysAllowReadOnly: true })
		const check = vi.spyOn(task.toolRepetitionDetector, "check")

		await presentAssistantMessage(task)

		expect(ask).toHaveBeenCalledTimes(1)
		expect(executed).toEqual(["a", "b"])
		expect(check.mock.calls.map(([block]) => block.id)).toEqual(["a", "b"])
	})

	it("counts duplicates of a call that needs approval once", async () => {
		const { task, ask, executed } = setup(
			["a", "b"].map((id) => ({ ...outside(id), pattern: "same" })),
			{ alwaysAllowReadOnly: true },
			"search_files",
		)
		const check = vi.spyOn(task.toolRepetitionDetector, "check")

		await presentAssistantMessage(task)

		expect(ask).toHaveBeenCalledTimes(2)
		expect(executed).toEqual(["a", "b"])
		expect(check).toHaveBeenCalledTimes(2)
	})

	it("does not repeat finished calls that follow one needing approval", async () => {
		const { task, executed, results } = setup([outside("a"), inside("b"), inside("c")], {
			alwaysAllowReadOnly: true,
		})
		const check = vi.spyOn(task.toolRepetitionDetector, "check")

		await presentAssistantMessage(task)

		expect([...executed].sort()).toEqual(["a", "b", "c"])
		expect(results.map((result) => result.tool_use_id).sort()).toEqual(["a", "b", "c"])
		expect(check).toHaveBeenCalledTimes(3)
	})
})
