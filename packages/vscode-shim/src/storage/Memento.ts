import * as crypto from "crypto"
import * as fs from "fs"
import * as path from "path"
import { ensureDirectoryExists } from "../utils/paths.js"
import type { Memento } from "../types.js"

/**
 * File-based implementation of VSCode's Memento interface
 *
 * Provides persistent key-value storage backed by a JSON file.
 * This implementation automatically loads from and saves to disk.
 *
 * @example
 * ```typescript
 * const memento = new FileMemento('/path/to/state.json')
 *
 * // Store a value
 * await memento.update('lastOpenFile', '/path/to/file.txt')
 *
 * // Retrieve a value
 * const file = memento.get<string>('lastOpenFile')
 *
 * // With default value
 * const count = memento.get<number>('count', 0)
 * ```
 */
export class FileMemento implements Memento {
	private data: Record<string, unknown> = {}
	private filePath: string
	/** False when the file exists but cannot be read: saving would replace what is in it. */
	private canSave = true

	/**
	 * Create a new FileMemento
	 *
	 * @param filePath - Path to the JSON file for persistence
	 */
	constructor(filePath: string) {
		this.filePath = filePath
		this.loadFromFile()
	}

	/**
	 * Load data from the JSON file
	 */
	private loadFromFile(): void {
		let content: string
		try {
			content = fs.readFileSync(this.filePath, "utf-8")
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return
			console.warn(`Could not read ${this.filePath}; changes of this session are not saved:`, error)
			this.canSave = false
			return
		}
		try {
			const data: unknown = JSON.parse(content)
			if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error("Not a JSON object")
			this.data = data as Record<string, unknown>
		} catch (error) {
			console.warn(`Failed to load state from ${this.filePath}:`, error)
			this.data = {}
			this.preserveUnreadableFile()
		}
	}

	/** Move a file that cannot be parsed aside, because the next update would replace it. */
	private preserveUnreadableFile(): void {
		try {
			fs.renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`)
		} catch (error) {
			// Another process may have moved it already
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return
			console.warn(`Could not back up ${this.filePath}; changes of this session are not saved:`, error)
			this.canSave = false
		}
	}

	/**
	 * Save data to the JSON file. The file is replaced in one step, so that a crash or
	 * another CLI process never sees it half written.
	 */
	private saveToFile(): void {
		if (!this.canSave) return
		try {
			// Ensure directory exists
			const dir = path.dirname(this.filePath)
			ensureDirectoryExists(dir)
			const temporary = `${this.filePath}.${crypto.randomUUID()}.tmp`
			try {
				fs.writeFileSync(temporary, JSON.stringify(this.data, null, 2))
				fs.renameSync(temporary, this.filePath)
			} catch (error) {
				fs.rmSync(temporary, { force: true })
				throw error
			}
		} catch (error) {
			console.warn(`Failed to save state to ${this.filePath}:`, error)
		}
	}

	/**
	 * Get a value from storage
	 *
	 * @param key - The key to retrieve
	 * @param defaultValue - Optional default value if key doesn't exist
	 * @returns The stored value or default value
	 */
	get<T>(key: string): T | undefined
	get<T>(key: string, defaultValue: T): T
	get<T>(key: string, defaultValue?: T): T | undefined {
		const value = this.data[key]
		return value !== undefined && value !== null ? (value as T) : defaultValue
	}

	/**
	 * Update a value in storage
	 *
	 * @param key - The key to update
	 * @param value - The value to store (undefined to delete)
	 * @returns A promise that resolves when the update is complete
	 */
	async update(key: string, value: unknown): Promise<void> {
		if (value === undefined) {
			delete this.data[key]
		} else {
			this.data[key] = value
		}
		this.saveToFile()
	}

	/**
	 * Get all keys in storage
	 *
	 * @returns An array of all keys
	 */
	keys(): readonly string[] {
		return Object.keys(this.data)
	}

	/**
	 * Clear all data from storage
	 */
	clear(): void {
		this.data = {}
		this.saveToFile()
	}
}
