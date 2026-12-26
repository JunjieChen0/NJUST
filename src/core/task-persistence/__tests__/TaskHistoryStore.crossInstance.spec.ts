// pnpm --filter njust-ai test core/task-persistence/__tests__/TaskHistoryStore.crossInstance.spec.ts

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

import * as fs from "fs/promises"
import * as path from "path"
import * as os from "os"

import type { HistoryItem } from "@njust-ai/types"

import { asMock } from "../../../__tests__/helpers/asMock"
import { safeWriteJson } from "../../../utils/safeWriteJson"
import { TaskHistoryStore } from "../TaskHistoryStore"

vi.mock("../../../utils/storage", () => ({
	getStorageBasePath: vi.fn().mockImplementation((defaultPath: string) => defaultPath),
}))

// Mock safeWriteJson to use plain fs writes in tests (avoids proper-lockfile issues)
vi.mock("../../../utils/safeWriteJson", () => ({
	safeWriteJson: vi.fn(async function (filePath: string, data: any) {
		await fs.mkdir(path.dirname(filePath), { recursive: true })
		await fs.writeFile(filePath, JSON.stringify(data, null, "\t"), "utf8")
	}),
}))

function makeHistoryItem(overrides: Partial<HistoryItem> = {}): HistoryItem {
	return {
		id: `task-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
		number: 1,
		ts: Date.now(),
		task: "Test task",
		tokensIn: 100,
		tokensOut: 50,
		totalCost: 0.01,
		workspace: "/test/workspace",
		...overrides,
	}
}

describe("TaskHistoryStore cross-instance safety", () => {
	let tmpDir: string
	let storeA: TaskHistoryStore
	let storeB: TaskHistoryStore

	beforeEach(async () => {
		tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "task-history-cross-"))
		// Two stores pointing at the same globalStoragePath (simulating two VS Code windows)
		storeA = new TaskHistoryStore(tmpDir)
		storeB = new TaskHistoryStore(tmpDir)
	})

	afterEach(async () => {
		storeA.dispose()
		storeB.dispose()
		await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
	})

	it("keeps the index entry of a task that the other window continued", async () => {
		await storeA.initialize()
		await storeB.initialize()
		await storeA.upsert(makeHistoryItem({ id: "shared", ts: 100 }))
		await storeA.flushIndex()
		await storeB.upsert(makeHistoryItem({ id: "shared", ts: 200 }))
		await storeB.flushIndex()

		await storeA.upsert(makeHistoryItem({ id: "other", ts: 300 }))
		await storeA.flushIndex()

		const index = JSON.parse(await fs.readFile(path.join(tmpDir, "tasks", "_index.json"), "utf8"))
		expect(index.entries.find((entry: HistoryItem) => entry.id === "shared").ts).toBe(200)
	})

	it("keeps a change by the other window that does not change the time of the task", async () => {
		await storeA.initialize()
		await storeB.initialize()
		await storeA.upsert(makeHistoryItem({ id: "shared", ts: 100, mode: "code" }))
		await storeA.flushIndex()
		await storeB.reconcile()
		await storeB.flushIndex()
		await storeA.upsert(makeHistoryItem({ id: "shared", ts: 100, mode: "debug" }))
		await storeA.flushIndex()

		await storeB.upsert(makeHistoryItem({ id: "other", ts: 300 }))
		await storeB.flushIndex()

		const index = JSON.parse(await fs.readFile(path.join(tmpDir, "tasks", "_index.json"), "utf8"))
		expect(index.entries.find((entry: HistoryItem) => entry.id === "shared").mode).toBe("debug")
		expect(storeB.get("shared")!.mode).toBe("debug")
	})

	it("does not replace a newer index entry by a task that it has just read from its file", async () => {
		await storeA.initialize()
		await storeB.initialize()
		await storeB.upsert(makeHistoryItem({ id: "shared", ts: 100 }))
		await storeA.reconcile()
		await storeB.upsert(makeHistoryItem({ id: "shared", ts: 200 }))
		await storeB.flushIndex()

		await storeA.flushIndex()

		const index = JSON.parse(await fs.readFile(path.join(tmpDir, "tasks", "_index.json"), "utf8"))
		expect(index.entries[0].ts).toBe(200)
	})

	it("keeps a change with the same time when two index writes overlap", async () => {
		await storeA.initialize()
		await storeA.upsert(makeHistoryItem({ id: "shared", ts: 100, mode: "code" }))
		await storeA.flushIndex()
		await storeA.upsert(makeHistoryItem({ id: "shared", ts: 100, mode: "architect" }))
		const write = vi.mocked(safeWriteJson).getMockImplementation()!
		let isWriting = () => {}
		const started = new Promise<void>((resolve) => (isWriting = resolve))
		let finishWriting = () => {}
		vi.mocked(safeWriteJson).mockImplementationOnce(async (...args) => {
			isWriting()
			await new Promise<void>((resolve) => (finishWriting = resolve))
			await write(...args)
		})

		const first = storeA.flushIndex()
		await started
		// The second write has read the old index by the time the first one is done, unless it waits.
		const readFile = vi.spyOn(asMock<{ readIndexEntries: () => Promise<unknown> }>(storeA), "readIndexEntries")
		const second = storeA.flushIndex()
		await new Promise((resolve) => setTimeout(resolve, 50))
		expect(readFile).not.toHaveBeenCalled()
		// The marker stays until the last write is done, so that a crash in between is noticed.
		const marker = path.join(tmpDir, "tasks", "_index.wal")
		await fs.writeFile(marker, "1")
		vi.mocked(safeWriteJson).mockRejectedValueOnce(new Error("locked"))
		finishWriting()
		await first
		await expect(second).rejects.toThrow("locked")
		await expect(fs.access(marker)).resolves.toBeUndefined()

		await storeA.flushIndex()
		await expect(fs.access(marker)).rejects.toThrow()

		const index = JSON.parse(await fs.readFile(path.join(tmpDir, "tasks", "_index.json"), "utf8"))
		expect(index.entries[0].mode).toBe("architect")
	})

	it("keeps the marker of a change that arrives while the previous marker is being cleared", async () => {
		await storeA.initialize()
		await storeA.upsert(makeHistoryItem({ id: "shared", ts: 100 }))
		const flushed = storeA.flushIndex()
		await vi.waitFor(() => expect(asMock<{ pendingIndexWrites: number }>(storeA).pendingIndexWrites).toBe(0))
		await storeA.upsert(makeHistoryItem({ id: "shared", ts: 200 }))
		await flushed
		await asMock<{ walMarkerWork: Promise<void> }>(storeA).walMarkerWork

		await expect(fs.access(path.join(tmpDir, "tasks", "_index.wal"))).resolves.toBeUndefined()
	})

	it("clears the marker of a written change even if writing the marker takes longer", async () => {
		await storeA.initialize()
		const marker = path.join(tmpDir, "tasks", "_index.wal")
		const internals = asMock<{ getWalPath: () => Promise<string>; walMarkerWork: Promise<void> }>(storeA)
		let release = () => {}
		const held = new Promise<void>((resolve) => (release = resolve))
		vi.spyOn(internals, "getWalPath").mockImplementationOnce(() => held.then(() => marker))

		await storeA.upsert(makeHistoryItem({ id: "shared", ts: 100 }))
		const flushed = storeA.flushIndex()
		await new Promise((resolve) => setTimeout(resolve, 200))
		release()
		await flushed
		await internals.walMarkerWork
		await new Promise((resolve) => setTimeout(resolve, 50))

		await expect(fs.access(marker)).rejects.toThrow()
	})

	it("prefers the file of a task to an older index entry with the same time", async () => {
		await storeA.initialize()
		await storeA.upsert(makeHistoryItem({ id: "shared", ts: 100, mode: "code" }))
		await storeA.flushIndex()
		const file = path.join(tmpDir, "tasks", "shared", "history_item.json")
		const item = JSON.parse(await fs.readFile(file, "utf8"))
		await fs.writeFile(file, JSON.stringify({ ...item, mode: "debug" }))

		await storeA.reconcile({ rereadCached: true })
		// A write that fails must not make the older entry win the next time.
		vi.mocked(safeWriteJson).mockRejectedValueOnce(new Error("locked"))
		await storeA.flushIndex().catch(() => {})
		await storeA.flushIndex()

		const index = JSON.parse(await fs.readFile(path.join(tmpDir, "tasks", "_index.json"), "utf8"))
		expect(index.entries[0].mode).toBe("debug")
	})

	it("takes over an old task that the other window continued", async () => {
		const limit = vi.spyOn(TaskHistoryStore, "MAX_CACHED_TASKS", "get").mockReturnValue(2)
		try {
			await storeA.initialize()
			for (const ts of [1, 2, 3]) await storeA.upsert(makeHistoryItem({ id: `task-${ts}`, ts }))
			await storeA.flushIndex()
			await storeB.initialize()
			await storeB.upsert(makeHistoryItem({ id: "task-1", ts: 10 }))
			await storeB.flushIndex()

			await storeA.upsert(makeHistoryItem({ id: "task-4", ts: 11 }))
			await storeA.flushIndex()

			const index = JSON.parse(await fs.readFile(path.join(tmpDir, "tasks", "_index.json"), "utf8"))
			expect(index.entries.map((entry: HistoryItem) => entry.id)).toEqual(["task-4", "task-1"])
		} finally {
			limit.mockRestore()
		}
	})

	it("two instances can write different tasks without conflict", async () => {
		await storeA.initialize()
		await storeB.initialize()

		// Instance A writes task-a
		await storeA.upsert(makeHistoryItem({ id: "task-a", task: "Task from instance A" }))

		// Instance B writes task-b
		await storeB.upsert(makeHistoryItem({ id: "task-b", task: "Task from instance B" }))

		// Each instance sees its own task
		expect(storeA.get("task-a")).toBeDefined()
		expect(storeB.get("task-b")).toBeDefined()

		// After reconciliation, instance A should see task-b and vice versa
		await storeA.reconcile()
		await storeB.reconcile()

		expect(storeA.get("task-b")).toBeDefined()
		expect(storeB.get("task-a")).toBeDefined()

		expect(storeA.getAll()).toHaveLength(2)
		expect(storeB.getAll()).toHaveLength(2)
	})

	it("reconciliation in instance B detects a task created by instance A", async () => {
		await storeA.initialize()
		await storeB.initialize()

		// Instance A creates a task
		const item = makeHistoryItem({ id: "cross-task", task: "Created by A" })
		await storeA.upsert(item)

		// Instance B doesn't know about it yet
		expect(storeB.get("cross-task")).toBeUndefined()

		// Reconciliation picks it up
		await storeB.reconcile()

		expect(storeB.get("cross-task")).toBeDefined()
		expect(storeB.get("cross-task")!.task).toBe("Created by A")
	})

	it("delete by instance A is detected by instance B reconciliation", async () => {
		await storeA.initialize()
		await storeB.initialize()

		// Both instances have a task
		const item = makeHistoryItem({ id: "shared-task" })
		await storeA.upsert(item)
		await storeB.reconcile() // B picks it up

		expect(storeB.get("shared-task")).toBeDefined()

		// Instance A deletes the task (per-task file + directory would be removed)
		await storeA.delete("shared-task")

		// Remove the task directory to simulate full deletion (deleteTaskWithId removes the dir)
		const taskDir = path.join(tmpDir, "tasks", "shared-task")
		await fs.rm(taskDir, { recursive: true, force: true })

		// Instance B still has it in cache
		expect(storeB.get("shared-task")).toBeDefined()

		// After reconciliation, instance B sees it's gone
		await storeB.reconcile()
		expect(storeB.get("shared-task")).toBeUndefined()
	})

	it("per-task file updates by one instance are visible to another after invalidation", async () => {
		await storeA.initialize()
		await storeB.initialize()

		// Instance A creates a task
		const item = makeHistoryItem({ id: "update-task", tokensIn: 100 })
		await storeA.upsert(item)

		// Instance B picks it up via reconciliation
		await storeB.reconcile()
		expect(storeB.get("update-task")!.tokensIn).toBe(100)

		// Instance A updates the task
		await storeA.upsert({ ...item, tokensIn: 500 })

		// Instance B invalidates and re-reads
		await storeB.invalidate("update-task")
		expect(storeB.get("update-task")!.tokensIn).toBe(500)
	})

	it("concurrent writes to different tasks from two instances produce correct final state", async () => {
		await storeA.initialize()
		await storeB.initialize()

		// Write alternating tasks from each instance
		const promises = []
		for (let i = 0; i < 5; i++) {
			promises.push(storeA.upsert(makeHistoryItem({ id: `a-task-${i}`, ts: 1000 + i })))
			promises.push(storeB.upsert(makeHistoryItem({ id: `b-task-${i}`, ts: 2000 + i })))
		}

		await Promise.all(promises)

		// After reconciliation, both should see all 10 tasks
		await storeA.reconcile()
		await storeB.reconcile()

		expect(storeA.getAll().length).toBe(10)
		expect(storeB.getAll().length).toBe(10)
	})

	it("does not write older entries of another instance's tasks to the index", async () => {
		const item = makeHistoryItem({ id: "shared", ts: 1000, tokensIn: 1 })
		await storeA.initialize()
		await storeA.upsert(item)
		await storeA.flushIndex()
		await storeB.initialize()

		await storeA.upsert({ ...item, ts: 2000, tokensIn: 2 })
		await storeA.flushIndex()
		await storeB.upsert(makeHistoryItem({ id: "other" }))
		await storeB.flushIndex()

		const index = JSON.parse(await fs.readFile(path.join(tmpDir, "tasks", "_index.json"), "utf8"))
		expect(index.entries.find((entry: HistoryItem) => entry.id === "shared").tokensIn).toBe(2)
	})
})
