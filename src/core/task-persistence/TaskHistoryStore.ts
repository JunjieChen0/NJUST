import * as fs from "fs/promises"
import * as fsSync from "fs"
import * as path from "path"

import type { HistoryItem } from "@njust-ai/types"

import { TelemetryService } from "@njust-ai/telemetry"
import { TelemetryEventName } from "@njust-ai/types"

import { GlobalFileNames } from "../../shared/globalFileNames"
import { safeWriteJson } from "../../utils/safeWriteJson"
import { getStorageBasePath } from "../../utils/storage"
import { logger } from "../../shared/logger"
import { TIMING, LIMITS } from "../../shared/constants"

/**
 * Index file format for fast startup reads.
 */
interface HistoryIndex {
	version: number
	updatedAt: number
	entries: HistoryItem[]
}

/**
 * TaskHistoryStore encapsulates all task history persistence logic.
 *
 * Each task's HistoryItem is stored as an individual JSON file in its
 * existing task directory (`globalStorage/tasks/<taskId>/history_item.json`).
 * A single index file (`globalStorage/tasks/_index.json`) is maintained
 * as a cache for fast list reads at startup.
 *
 * Cross-process safety comes from `safeWriteJson`'s `proper-lockfile`
 * on per-task file writes. Within a single extension host process,
 * an in-process write lock serializes mutations.
 *
 * **Invariants (S-5):** Per-task JSON under `tasks/<id>/` is the source of truth.
 * `_index.json` is a derived cache; `upsert`/`delete`/`reconcile` update the Map then
 * schedule index writes. The in-memory `cache` is bounded by {@link TaskHistoryStore.MAX_CACHED_TASKS}
 * (oldest `ts` first); evictions drop only memory — disk files are unchanged.
 */
export interface TaskHistoryStoreOptions {
	/**
	 * Optional callback invoked inside the write lock after each mutation
	 * (upsert, delete, deleteMany). Used for serialized write-through to
	 * globalState during the transition period.
	 */
	onWrite?: (items: HistoryItem[]) => Promise<void>
}

export class TaskHistoryStore {
	/** Upper bound on in-memory task entries (disk remains authoritative). */
	static readonly MAX_CACHED_TASKS = LIMITS.MAX_CACHED_TASKS

	private readonly globalStoragePath: string
	private readonly onWrite?: (items: HistoryItem[]) => Promise<void>
	private cache: Map<string, HistoryItem> = new Map()
	/** Tasks on disk that were dropped from the cache because of {@link MAX_CACHED_TASKS}. */
	private evictedIds: Set<string> = new Set()
	/** Tasks this window changed since its last index write; the index file does not know their items yet. */
	private changedIds: Set<string> = new Set()
	/** Tasks read from their own files, which can be newer than an index entry with the same time */
	private rereadIds: Set<string> = new Set()
	private writeLock: Promise<void> = Promise.resolve()
	private indexWrites: Promise<void> = Promise.resolve()
	private pendingIndexWrites = 0
	private walMarkerWork: Promise<void> = Promise.resolve()
	private indexWriteTimer: ReturnType<typeof setTimeout> | null = null
	private fsWatcher: fsSync.FSWatcher | null = null
	private reconcileTimer: ReturnType<typeof setTimeout> | null = null
	private disposed = false

	/**
	 * Promise that resolves when initialization is complete.
	 * Callers can await this to ensure the store is ready before reading.
	 */
	public readonly initialized: Promise<void>
	private resolveInitialized!: () => void

	/** Debounce window for index writes in milliseconds. */
	private static readonly INDEX_WRITE_DEBOUNCE_MS = TIMING.INDEX_WRITE_DEBOUNCE_MS

	/** Periodic reconciliation interval in milliseconds. */
	private static readonly RECONCILE_INTERVAL_MS = TIMING.RECONCILE_INTERVAL_MS

	constructor(globalStoragePath: string, options?: TaskHistoryStoreOptions) {
		this.globalStoragePath = globalStoragePath
		this.onWrite = options?.onWrite
		this.initialized = new Promise<void>((resolve) => {
			this.resolveInitialized = resolve
		})
	}

	// ────────────────────────────── Lifecycle ──────────────────────────────

	/**
	 * Load index, reconcile if needed, start watchers.
	 */
	async initialize(): Promise<void> {
		try {
			const tasksDir = await this.getTasksDir()
			await fs.mkdir(tasksDir, { recursive: true })

			// 1. Load existing index into the cache
			await this.loadIndex()

			// 2. Reconcile cache against actual task directories on disk.
			// If a WAL marker exists (unclean shutdown), reconciliation
			// rebuilds the index from per-task files.
			const isIndexStale = await this.hasWalMarker()
			if (isIndexStale) {
				logger.info("TaskHistoryStore", "[TaskHistoryStore] WAL marker found — forcing full reconciliation")
			}
			await this.reconcile({ rereadCached: isIndexStale })

			// 3. Start fs.watch for cross-instance reactivity
			this.startWatcher()

			// 4. Start periodic reconciliation as a defensive fallback
			this.startPeriodicReconciliation()
		} finally {
			// Mark initialization as complete so callers awaiting `initialized` can proceed
			this.resolveInitialized()
		}
	}

	/**
	 * Flush pending writes, clear watchers, release resources.
	 */
	dispose(): void {
		this.disposed = true

		if (this.indexWriteTimer) {
			clearTimeout(this.indexWriteTimer)
			this.indexWriteTimer = null
		}

		if (this.reconcileTimer) {
			clearTimeout(this.reconcileTimer)
			this.reconcileTimer = null
		}

		if (this.fsWatcher) {
			this.fsWatcher.close()
			this.fsWatcher = null
		}

		// Fire-and-forget flush (best-effort)
		this.flushIndex().catch((err) => {
			logger.error("TaskHistoryStore", "Error flushing index on dispose:", err)
			TelemetryService.reportError(
				err instanceof Error ? err : new Error(String(err)),
				TelemetryEventName.UTILITY_ERROR,
			)
		})
	}

	/**
	 * Dispose and await the final index flush.
	 * Use this when the caller needs to guarantee persistence before shutdown.
	 */
	async disposeAsync(): Promise<void> {
		this.disposed = true

		if (this.indexWriteTimer) {
			clearTimeout(this.indexWriteTimer)
			this.indexWriteTimer = null
		}

		if (this.reconcileTimer) {
			clearTimeout(this.reconcileTimer)
			this.reconcileTimer = null
		}

		if (this.fsWatcher) {
			this.fsWatcher.close()
			this.fsWatcher = null
		}

		await this.flushIndex()
	}

	// ────────────────────────────── Reads ──────────────────────────────

	/**
	 * Get a single history item by task ID.
	 */
	get(taskId: string): HistoryItem | undefined {
		return this.cache.get(taskId)
	}

	/**
	 * Get all history items, sorted by timestamp descending (newest first).
	 */
	getAll(): HistoryItem[] {
		return Array.from(this.cache.values()).sort((a, b) => b.ts - a.ts)
	}

	/**
	 * Get history items filtered by workspace path.
	 */
	getByWorkspace(workspace: string): HistoryItem[] {
		return this.getAll().filter((item) => item.workspace === workspace)
	}

	// ────────────────────────────── Mutations ──────────────────────────────

	/**
	 * Insert or update a history item.
	 *
	 * Writes the per-task file immediately (source of truth),
	 * updates the in-memory Map, and schedules a debounced index write.
	 */
	async upsert(item: HistoryItem): Promise<HistoryItem[]> {
		return this.withLock(async () => {
			const existing =
				this.cache.get(item.id) ?? (this.evictedIds.has(item.id) ? await this.readTaskFile(item.id) : undefined)

			// Merge: preserve existing metadata unless explicitly overwritten
			const merged = existing ? { ...existing, ...item } : item

			// Write per-task file (source of truth)
			await this.writeTaskFile(merged)

			// Update in-memory cache
			this.cache.set(merged.id, merged)
			this.changedIds.add(merged.id)
			this.evictedIds.delete(merged.id)
			this.trimCacheToMaxSize()

			// Schedule debounced index write
			this.scheduleIndexWrite()

			const all = this.getAll()

			// Call onWrite callback inside the lock for serialized write-through
			if (this.onWrite) {
				await this.onWrite(all)
			}

			return all
		})
	}

	/**
	 * Delete a single task's history item.
	 */
	async delete(taskId: string): Promise<void> {
		return this.withLock(async () => {
			this.cache.delete(taskId)
			this.evictedIds.delete(taskId)

			// Remove per-task file (best-effort)
			try {
				const filePath = await this.getTaskFilePath(taskId)
				await fs.unlink(filePath)
			} catch (error) {
				logger.debug("TaskHistoryStore", "task file deletion failed", error)
				// File may already be deleted
			}

			this.scheduleIndexWrite()

			// Call onWrite callback inside the lock for serialized write-through
			if (this.onWrite) {
				await this.onWrite(this.getAll())
			}
		})
	}

	/**
	 * Delete multiple tasks' history items in a batch.
	 */
	async deleteMany(taskIds: string[]): Promise<void> {
		return this.withLock(async () => {
			for (const taskId of taskIds) {
				this.cache.delete(taskId)
				this.evictedIds.delete(taskId)

				try {
					const filePath = await this.getTaskFilePath(taskId)
					await fs.unlink(filePath)
				} catch (error) {
					logger.debug("TaskHistoryStore", "task file deletion failed", error)
					// File may already be deleted
				}
			}

			this.scheduleIndexWrite()

			// Call onWrite callback inside the lock for serialized write-through
			if (this.onWrite) {
				await this.onWrite(this.getAll())
			}
		})
	}

	// ────────────────────────────── Reconciliation ──────────────────────────────

	/**
	 * Scan task directories vs index and fix any drift.
	 *
	 * - Tasks on disk but missing from cache: read and add
	 * - Tasks in cache but missing from disk: remove
	 * - With `rereadCached`, cached tasks are refreshed from their files as well
	 */
	async reconcile({ rereadCached = false }: { rereadCached?: boolean } = {}): Promise<void> {
		// Run through the write lock to prevent interleaving with upsert/delete
		return this.withLock(async () => {
			const tasksDir = await this.getTasksDir()

			let dirEntries: string[]
			try {
				dirEntries = await fs.readdir(tasksDir)
			} catch (err) {
				logger.debug("TaskHistoryStore", "tasks dir read failed", err)
				return
			}

			// Filter out the index file and hidden files
			const taskDirNames = dirEntries.filter((name) => !name.startsWith("_") && !name.startsWith("."))

			const onDiskIds = new Set(taskDirNames)
			const cacheIds = new Set(this.cache.keys())
			let changed = false

			// Evicted tasks are known already. Reading them again would mark the index as
			// changed, and writing the index triggers the watcher and the next reconcile.
			this.evictedIds = new Set([...this.evictedIds].filter((taskId) => onDiskIds.has(taskId)))

			// Tasks on disk but not in cache: read their history_item.json
			for (const taskId of onDiskIds) {
				if (rereadCached || (!cacheIds.has(taskId) && !this.evictedIds.has(taskId))) {
					try {
						const item = await this.readTaskFile(taskId)
						if (item) {
							this.cache.set(taskId, item)
							this.rereadIds.add(taskId)
							this.evictedIds.delete(taskId)
							changed = true
						} else if (!(await this.hasTaskFile(taskId)) && this.cache.delete(taskId)) {
							// Deleted right before a crash: only its directory and the old index are left
							changed = true
						}
					} catch (error) {
						logger.debug("TaskHistoryStore", "corrupted task file skipped", error)
						// Corrupted or missing file, skip
					}
				}
			}

			// Tasks in cache but not on disk: remove from cache
			for (const taskId of cacheIds) {
				if (!onDiskIds.has(taskId)) {
					this.cache.delete(taskId)
					changed = true
				}
			}

			// Writing the index also clears the marker that asked for reading everything again
			if (changed || rereadCached) {
				this.trimCacheToMaxSize()
				this.scheduleIndexWrite()
			}
		})
	}

	// ────────────────────────────── Cache invalidation ──────────────────────────────

	/**
	 * Invalidate a single task's cache entry (re-read from disk on next access).
	 */
	async invalidate(taskId: string): Promise<void> {
		try {
			const item = await this.readTaskFile(taskId)
			if (item) {
				this.cache.set(taskId, item)
				this.trimCacheToMaxSize()
			} else {
				this.cache.delete(taskId)
			}
		} catch (err) {
			logger.debug("TaskHistoryStore", "invalidate re-read failed", err)
			this.cache.delete(taskId)
		}
	}

	/**
	 * Clear all in-memory cache and reload from index.
	 */
	invalidateAll(): void {
		this.cache.clear()
		this.evictedIds.clear()
		this.changedIds.clear()
		this.rereadIds.clear()
	}

	// ────────────────────────────── Migration ──────────────────────────────

	/**
	 * Migrate from globalState taskHistory array to per-task files.
	 *
	 * For each entry in the globalState array, writes a `history_item.json`
	 * file if one doesn't already exist. This is idempotent and safe to re-run.
	 */
	async migrateFromGlobalState(taskHistoryEntries: HistoryItem[]): Promise<void> {
		if (!taskHistoryEntries || taskHistoryEntries.length === 0) {
			return
		}

		for (const item of taskHistoryEntries) {
			if (!item.id) {
				continue
			}

			// Check if task directory exists on disk
			const tasksDir = await this.getTasksDir()
			const taskDir = path.join(tasksDir, item.id)

			try {
				await fs.access(taskDir)
			} catch (err) {
				logger.debug("TaskHistoryStore", "task dir access failed during migration", err)
				// Task directory doesn't exist; skip this entry as it's orphaned in globalState
				continue
			}

			// Write history_item.json if it doesn't exist yet
			const filePath = path.join(taskDir, GlobalFileNames.historyItem)
			try {
				await fs.access(filePath)
				// File already exists, skip (don't overwrite existing per-task files)
			} catch (err) {
				logger.debug("TaskHistoryStore", "history_item.json access failed during migration", err)
				// File doesn't exist, write it
				await safeWriteJson(filePath, item)
				this.cache.set(item.id, item)
				this.trimCacheToMaxSize()
			}
		}

		// Write the index
		await this.writeIndex()
	}

	// ────────────────────────────── Private: Index management ──────────────────────────────

	private trimCacheToMaxSize(): void {
		if (this.cache.size <= TaskHistoryStore.MAX_CACHED_TASKS) {
			return
		}
		const all = this.getAll()
		const evicted = all.slice(TaskHistoryStore.MAX_CACHED_TASKS)
		this.cache = new Map(all.slice(0, TaskHistoryStore.MAX_CACHED_TASKS).map((item) => [item.id, item]))
		this.evictedIds = new Set([...this.evictedIds, ...evicted.map((item) => item.id)])
	}

	/**
	 * Load the `_index.json` file into the in-memory cache.
	 */
	private async loadIndex(): Promise<void> {
		for (const entry of await this.readIndexEntries()) {
			this.cache.set(entry.id, entry)
		}
		this.trimCacheToMaxSize()
	}

	private async readIndexEntries(): Promise<HistoryItem[]> {
		try {
			const index: HistoryIndex = JSON.parse(await fs.readFile(await this.getIndexPath(), "utf8"))
			return index.version === 1 && Array.isArray(index.entries) ? index.entries.filter((entry) => entry.id) : []
		} catch (error) {
			logger.debug("TaskHistoryStore", "task index read failed", error)
			// Index doesn't exist or is corrupted; reconciliation rebuilds it from per-task files.
			return []
		}
	}

	/**
	 * Write the full index to disk, one write after another: a write that starts before
	 * the previous one has finished would read the old entries and restore them.
	 */
	private writeIndex(): Promise<void> {
		this.pendingIndexWrites++
		const write = this.indexWrites
			.then(() => this.mergeAndWriteIndex())
			.finally(() => {
				this.pendingIndexWrites--
			})
		this.indexWrites = write.catch((error) =>
			logger.debug("TaskHistoryStore", "index write failed, the next one goes on", error),
		)
		return write
	}

	private async mergeAndWriteIndex(): Promise<void> {
		const indexPath = await this.getIndexPath()
		for (const entry of await this.readIndexEntries()) {
			const cached = this.cache.get(entry.id)
			// The same time does not mean the same entry: changing the mode, for example, keeps it.
			const isNewer = cached
				? entry.ts > cached.ts || (entry.ts === cached.ts && !this.rereadIds.has(entry.id))
				: this.evictedIds.has(entry.id)
			if (isNewer && !this.changedIds.has(entry.id)) {
				this.cache.set(entry.id, entry) // Another window may have continued or changed this task.
				this.evictedIds.delete(entry.id)
			}
		}
		this.trimCacheToMaxSize()
		const index: HistoryIndex = {
			version: 1,
			updatedAt: Date.now(),
			entries: this.getAll(),
		}

		await safeWriteJson(indexPath, index)

		// Items that were changed again during the write are still missing in the file.
		const written = new Set(index.entries)
		const isUnwritten = (id: string) => {
			const cached = this.cache.get(id)
			return cached !== undefined && !written.has(cached)
		}
		this.changedIds = new Set([...this.changedIds].filter(isUnwritten))
		this.rereadIds = new Set([...this.rereadIds].filter(isUnwritten))
	}

	/**
	 * Schedule a debounced index write.
	 */
	private scheduleIndexWrite(): void {
		if (this.disposed) {
			return
		}

		// Write WAL marker immediately to survive crashes during the debounce window
		this.writeWalMarker().catch((err) => {
			logger.error("TaskHistoryStore", "Failed to write WAL marker:", err)
			TelemetryService.reportError(
				err instanceof Error ? err : new Error(String(err)),
				TelemetryEventName.UTILITY_ERROR,
			)
		})

		if (this.indexWriteTimer) {
			clearTimeout(this.indexWriteTimer)
		}

		this.indexWriteTimer = setTimeout(async () => {
			this.indexWriteTimer = null
			try {
				await this.writeIndex()
				await this.clearWalMarker()
			} catch (err) {
				logger.error("TaskHistoryStore", "Failed to write index:", err)
				TelemetryService.reportError(
					err instanceof Error ? err : new Error(String(err)),
					TelemetryEventName.UTILITY_ERROR,
				)
			}
		}, TaskHistoryStore.INDEX_WRITE_DEBOUNCE_MS)
	}

	/**
	 * Force an immediate index write (called on dispose/shutdown).
	 */
	async flushIndex(): Promise<void> {
		if (this.indexWriteTimer) {
			clearTimeout(this.indexWriteTimer)
			this.indexWriteTimer = null
		}

		await this.writeIndex()
		await this.clearWalMarker()
	}

	// ────────────────────────────── Private: Per-task file I/O ──────────────────────────────

	/**
	 * Write a HistoryItem to its per-task `history_item.json` file.
	 */
	private async writeTaskFile(item: HistoryItem): Promise<void> {
		const filePath = await this.getTaskFilePath(item.id)
		await safeWriteJson(filePath, item)
	}

	/** False only when the file is known to be missing, not when it cannot be read. */
	private async hasTaskFile(taskId: string): Promise<boolean> {
		try {
			await fs.access(await this.getTaskFilePath(taskId))
			return true
		} catch (error) {
			logger.debug("TaskHistoryStore", "task file check failed", error)
			return (error as NodeJS.ErrnoException).code !== "ENOENT"
		}
	}

	/**
	 * Read a HistoryItem from its per-task `history_item.json` file.
	 */
	private async readTaskFile(taskId: string): Promise<HistoryItem | null> {
		const filePath = await this.getTaskFilePath(taskId)

		try {
			const raw = await fs.readFile(filePath, "utf8")
			const item: HistoryItem = JSON.parse(raw)
			return item.id ? item : null
		} catch (err) {
			logger.debug("TaskHistoryStore", "task file read failed", err)
			return null
		}
	}

	// ────────────────────────────── Private: fs.watch ──────────────────────────────

	/**
	 * Watch the tasks directory for changes from other instances.
	 */
	private startWatcher(): void {
		if (this.disposed) {
			return
		}

		// Use a debounced handler to avoid excessive reconciliation
		let watchDebounce: ReturnType<typeof setTimeout> | null = null

		this.getTasksDir()
			.then((tasksDir) => {
				if (this.disposed) {
					return
				}

				try {
					this.fsWatcher = fsSync.watch(tasksDir, { recursive: false }, (_eventType, _filename) => {
						if (this.disposed) {
							return
						}

						// Debounce the reconciliation triggered by fs.watch
						if (watchDebounce) {
							clearTimeout(watchDebounce)
						}
						watchDebounce = setTimeout(() => {
							this.reconcile().catch((err) => {
								logger.error("TaskHistoryStore", "Reconciliation after fs.watch failed:", err)
								TelemetryService.reportError(
									err instanceof Error ? err : new Error(String(err)),
									TelemetryEventName.UTILITY_ERROR,
								)
							})
						}, 500)
					})

					this.fsWatcher.on("error", (err) => {
						logger.error("TaskHistoryStore", "fs.watch error:", err)
						TelemetryService.reportError(
							err instanceof Error ? err : new Error(String(err)),
							TelemetryEventName.UTILITY_ERROR,
						)
						// fs.watch is unreliable on some platforms; periodic reconciliation
						// serves as the fallback.
					})
				} catch (err) {
					logger.error("TaskHistoryStore", "Failed to start fs.watch:", err)
					TelemetryService.reportError(
						err instanceof Error ? err : new Error(String(err)),
						TelemetryEventName.UTILITY_ERROR,
					)
				}
			})
			.catch((err) => {
				logger.error("TaskHistoryStore", "Failed to get tasks dir for watcher:", err)
				TelemetryService.reportError(
					err instanceof Error ? err : new Error(String(err)),
					TelemetryEventName.UTILITY_ERROR,
				)
			})
	}

	/**
	 * Start periodic reconciliation as a defensive fallback for platforms
	 * where fs.watch is unreliable.
	 */
	private startPeriodicReconciliation(): void {
		if (this.disposed) {
			return
		}

		this.reconcileTimer = setTimeout(async () => {
			if (this.disposed) {
				return
			}
			try {
				await this.reconcile()
			} catch (err) {
				logger.error("TaskHistoryStore", "Periodic reconciliation failed:", err)
				TelemetryService.reportError(
					err instanceof Error ? err : new Error(String(err)),
					TelemetryEventName.UTILITY_ERROR,
				)
			}
			this.startPeriodicReconciliation()
		}, TaskHistoryStore.RECONCILE_INTERVAL_MS)
	}

	// ────────────────────────────── Private: Write lock ──────────────────────────────

	/**
	 * Serializes all read-modify-write operations within a single extension
	 * host process to prevent concurrent interleaving.
	 */
	private withLock<T>(fn: () => Promise<T>): Promise<T> {
		const result = this.writeLock.then(fn, fn)
		this.writeLock = result.then(
			() => {},
			() => {},
		)
		return result
	}

	// ────────────────────────────── Private: WAL (Write-Ahead Log) ──────────────────────────────

	/**
	 * Write a small WAL marker recording that the index may be stale.
	 * On startup, if this marker exists, full reconciliation is triggered
	 * to rebuild the index from per-task files.
	 */
	private writeWalMarker(): Promise<void> {
		return this.queueWalMarkerWork(async () => {
			const walPath = await this.getWalPath()
			await fs.mkdir(path.dirname(walPath), { recursive: true })
			await fs.writeFile(walPath, String(Date.now()), "utf-8")
		})
	}

	private clearWalMarker(): Promise<void> {
		return this.queueWalMarkerWork(async () => {
			try {
				const walPath = await this.getWalPath()
				// A newer change is still waiting to be written.
				if (this.indexWriteTimer || this.pendingIndexWrites > 0) return
				await fs.unlink(walPath)
			} catch (error) {
				logger.debug("TaskHistoryStore", "WAL marker deletion failed", error)
				// WAL already cleared or never existed
			}
		})
	}

	/** One after another, so that clearing the marker never deletes the one of a newer change. */
	private queueWalMarkerWork(work: () => Promise<void>): Promise<void> {
		const result = this.walMarkerWork.then(work)
		this.walMarkerWork = result.catch((error) =>
			logger.debug("TaskHistoryStore", "WAL marker work failed, the next one goes on", error),
		)
		return result
	}

	/**
	 * Check if WAL marker exists (indicating a previous unclean shutdown).
	 */
	private async hasWalMarker(): Promise<boolean> {
		try {
			const walPath = await this.getWalPath()
			await fs.access(walPath)
			return true
		} catch (err) {
			// A missing marker is the normal clean-start state. Keep diagnostics for
			// other filesystem failures without turning ENOENT into noisy log output.
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
				logger.debug("TaskHistoryStore", "WAL marker check failed", err)
			}
			return false
		}
	}

	private async getWalPath(): Promise<string> {
		const tasksDir = await this.getTasksDir()
		return path.join(tasksDir, "_index.wal")
	}

	// ────────────────────────────── Private: Path helpers ──────────────────────────────

	/**
	 * Get the tasks base directory path, resolving custom storage paths.
	 */
	private async getTasksDir(): Promise<string> {
		const basePath = await getStorageBasePath(this.globalStoragePath)
		return path.join(basePath, "tasks")
	}

	/**
	 * Get the path to a task's `history_item.json` file.
	 */
	private async getTaskFilePath(taskId: string): Promise<string> {
		const tasksDir = await this.getTasksDir()
		return path.join(tasksDir, taskId, GlobalFileNames.historyItem)
	}

	/**
	 * Get the path to the `_index.json` file.
	 */
	private async getIndexPath(): Promise<string> {
		const tasksDir = await this.getTasksDir()
		return path.join(tasksDir, GlobalFileNames.historyIndex)
	}
}
