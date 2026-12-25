import { beforeEach, describe, expect, it, vi } from "vitest"

import { WebviewRouter, type IWebviewRouterHost } from "../WebviewRouter"

describe("WebviewRouter", () => {
	let postMessage: ReturnType<typeof vi.fn>
	let host: IWebviewRouterHost
	let router: WebviewRouter

	beforeEach(() => {
		postMessage = vi.fn().mockResolvedValue(true)
		host = {
			isDisposed: vi.fn(() => false),
			getWebview: vi.fn(
				() =>
					({
						postMessage,
					}) as any,
			),
			buildState: vi.fn().mockResolvedValue({
				clineMessages: ["message"],
				taskHistory: ["history"],
				version: "1.0.0",
			}),
		}
		router = new WebviewRouter(host)
	})

	it("does not post after disposal", async () => {
		vi.mocked(host.isDisposed).mockReturnValue(true)

		await router.postMessage({ type: "action", action: "chatButtonClicked" } as any)

		expect(postMessage).not.toHaveBeenCalled()
	})

	it("posts full state", async () => {
		await router.postState()

		expect(postMessage).toHaveBeenCalledWith({
			type: "state",
			state: expect.objectContaining({
				clineMessages: ["message"],
				taskHistory: ["history"],
			}),
		})
	})

	it("delivers the messages of a task with several screenshots", async () => {
		const screenshot = "x".repeat(4 * 1024 * 1024)
		vi.mocked(host.buildState).mockResolvedValue({ clineMessages: Array(3).fill(screenshot) } as any)

		await router.postState()

		expect(postMessage.mock.calls[0]?.[0].state.clineMessages).toHaveLength(3)
	})

	it("omits task history for lightweight state updates", async () => {
		await router.postStateWithoutTaskHistory()

		const message = postMessage.mock.calls[0]?.[0]
		expect(message.state.clineMessages).toEqual(["message"])
		expect(message.state.taskHistory).toBeUndefined()
	})

	it("omits messages and history for minimal state updates", async () => {
		await router.postStateWithoutClineMessages()

		const message = postMessage.mock.calls[0]?.[0]
		expect(message.state.clineMessages).toBeUndefined()
		expect(message.state.taskHistory).toBeUndefined()
		expect(message.state.version).toBe("1.0.0")
	})

	describe("message deltas", () => {
		type Message = { id: string; text: string }
		let messages: Message[]
		let seq: number

		const lastState = () => postMessage.mock.calls.at(-1)?.[0].state
		const push = () => router.postStateWithoutTaskHistory()

		beforeEach(() => {
			messages = [
				{ id: "a", text: "first" },
				{ id: "b", text: "second" },
			]
			seq = 0
			vi.mocked(host.buildState).mockImplementation(
				async () => ({ clineMessages: messages, clineMessagesSeq: ++seq, version: "1.0.0" }) as any,
			)
		})

		it("keeps sending every message to a client that never announced support", async () => {
			await push()
			await push()

			expect(lastState().clineMessages).toEqual(messages)
			expect(lastState().clineMessagesDelta).toBeUndefined()
		})

		it("sends everything once, then only new and changed messages", async () => {
			router.enableMessageDeltas()
			await push()
			expect(lastState()).toMatchObject({ clineMessages: messages, clineMessagesRevision: 1 })

			messages[0]!.text = "edited in place"
			messages.push({ id: "c", text: "third" })
			await push()

			expect(lastState().clineMessages).toBeUndefined()
			expect(lastState()).toMatchObject({
				version: "1.0.0",
				clineMessagesRevision: 2,
				clineMessagesDelta: {
					baseRevision: 1,
					length: 3,
					changed: [
						{ index: 0, message: { id: "a", text: "edited in place" } },
						{ index: 2, message: { id: "c", text: "third" } },
					],
				},
			})
		})

		it("does not grow with the length of the conversation", async () => {
			router.enableMessageDeltas()
			messages = Array.from({ length: 2000 }, (_, i) => ({ id: `m${i}`, text: "x".repeat(1000) }))
			await push()
			messages.push({ id: "new", text: "hello" })
			await push()

			expect(JSON.stringify(lastState()).length).toBeLessThan(500)
		})

		it("reports a shorter conversation", async () => {
			router.enableMessageDeltas()
			await push()
			messages = messages.slice(0, 1)
			await push()

			expect(lastState().clineMessagesDelta).toMatchObject({ length: 1, changed: [] })
		})

		it("includes a message again after it was updated on its own", async () => {
			router.enableMessageDeltas()
			await push()
			await router.postMessage({ type: "messageUpdated", clineMessage: { id: "b", text: "partial" } } as any)
			await push()

			expect(lastState().clineMessagesDelta.changed).toEqual([{ index: 1, message: messages[1] }])
		})

		it.each([
			["was not delivered", () => postMessage.mockResolvedValueOnce(false)],
			["failed", () => postMessage.mockRejectedValueOnce(new Error("disposed"))],
		])("sends everything again after a push that %s", async (_case, fail) => {
			router.enableMessageDeltas()
			await push()
			fail()
			await push()
			await push()

			expect(lastState().clineMessages).toEqual(messages)
		})

		it("sends everything again to a reloaded webview", async () => {
			router.enableMessageDeltas()
			await push()
			router.enableMessageDeltas()
			await push()

			expect(lastState().clineMessages).toEqual(messages)
		})

		it("drops messages from a state built before the last push", async () => {
			router.enableMessageDeltas()
			await push()
			seq = -1
			await push()

			expect(lastState().version).toBe("1.0.0")
			expect(lastState().clineMessages).toBeUndefined()
			expect(lastState().clineMessagesDelta).toBeUndefined()
		})
	})
})
