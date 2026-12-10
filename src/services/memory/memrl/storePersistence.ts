/**
 * Shared persistence primitives for the MemRL memory stores.
 *
 * Instances can outlive a task while an embedding/write is pending, so the
 * write queue is process-wide and keyed by absolute file path rather than
 * owned by a single service instance.
 */

import * as path from "path"

import { logger } from "../../../shared/logger"

const fileWrites = new Map<string, Promise<void>>()

/** Thrown when a memory store exists but is unreadable, invalid, or structurally unexpected. */
export class MemoryStoreCorruptError extends Error {
	constructor(
		readonly filePath: string,
		detail: string,
	) {
		super(`Memory store is corrupt and will not be overwritten: ${filePath} (${detail})`)
		this.name = "MemoryStoreCorruptError"
	}
}

export function isEnoentError(error: unknown): boolean {
	return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT"
}

/**
 * Serialize a read-modify-write operation per absolute file path.
 *
 * The returned promise carries the operation's own result/rejection; the
 * internal chain swallows failures so a failed write never blocks later ones.
 */
export function enqueueFileWrite(filePath: string, operation: () => Promise<void>): Promise<void> {
	const absolutePath = path.resolve(filePath)
	const key = process.platform === "win32" ? absolutePath.toLowerCase() : absolutePath
	const result = (fileWrites.get(key) ?? Promise.resolve()).then(operation)
	const settled = result.catch((error) => logger.debug("MemRL", "Queued memory write failed", error))
	fileWrites.set(key, settled)
	void settled.then(() => {
		if (fileWrites.get(key) === settled) fileWrites.delete(key)
	})
	return result
}
