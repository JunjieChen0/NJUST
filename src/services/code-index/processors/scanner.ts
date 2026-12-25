import { listFiles } from "../../glob/list-files"
import { Ignore } from "ignore"
import { RooIgnoreController } from "../../../core/ignore/RooIgnoreController"
import { stat } from "fs/promises"
import * as path from "path"
import { generateNormalizedAbsolutePath, generateRelativeFilePath } from "../shared/get-relative-path"
import { getWorkspacePathForContext } from "../../../utils/path"
import { scannerExtensions } from "../shared/supported-extensions"
import { codeBlockPointId } from "../shared/point-id"
import * as vscode from "vscode"
import { CodeBlock, ICodeParser, IEmbedder, IVectorStore, IDirectoryScanner } from "../interfaces"
import { createHash } from "crypto"
import pLimit from "p-limit"
import { Mutex } from "async-mutex"
import { CacheManager } from "../cache-manager"
import { t } from "../../../i18n"
import {
	MAX_FILE_SIZE_BYTES,
	MAX_LIST_FILES_LIMIT_CODE_INDEX,
	BATCH_SEGMENT_THRESHOLD,
	MAX_BATCH_RETRIES,
	INITIAL_RETRY_DELAY_MS,
	PARSING_CONCURRENCY,
	BATCH_PROCESSING_CONCURRENCY,
	MAX_PENDING_BATCHES,
} from "../constants"
import { isPathInIgnoredDirectory } from "../../glob/ignore-utils"
import { Package } from "../../../shared/package"
import { logger } from "../../../shared/logger"
import { getErrorMessage } from "../../../shared/error-utils"
import { TelemetryService } from "@njust-ai/telemetry"
import { TelemetryEventName } from "@njust-ai/types"

export class DirectoryScanner implements IDirectoryScanner {
	private readonly batchSegmentThreshold: number

	constructor(
		private readonly embedder: IEmbedder,
		private readonly qdrantClient: IVectorStore,
		private readonly codeParser: ICodeParser,
		private readonly cacheManager: CacheManager,
		private readonly ignoreInstance: Ignore,
		batchSegmentThreshold?: number,
	) {
		// Get the configurable batch size from VSCode settings, fallback to default
		// If not provided in constructor, try to get from VSCode settings
		if (batchSegmentThreshold !== undefined) {
			this.batchSegmentThreshold = batchSegmentThreshold
		} else {
			try {
				this.batchSegmentThreshold = vscode.workspace
					.getConfiguration(Package.name)
					.get<number>("codeIndex.embeddingBatchSize", BATCH_SEGMENT_THRESHOLD)
			} catch {
				// In test environment, vscode.workspace might not be available
				this.batchSegmentThreshold = BATCH_SEGMENT_THRESHOLD
			}
		}
	}

	/**
	 * Recursively scans a directory for code blocks in supported files.
	 * @param directoryPath The directory to scan
	 * @param rooIgnoreController Optional RooIgnoreController instance for filtering
	 * @param context VS Code ExtensionContext for cache storage
	 * @param onError Optional error handler callback
	 * @returns Promise<{codeBlocks: CodeBlock[], stats: {processed: number, skipped: number}}> Array of parsed code blocks and processing stats
	 */
	public async scanDirectory(
		directory: string,
		onError?: (error: Error) => void,
		onBlocksIndexed?: (indexedCount: number) => void,
		onFileParsed?: (fileBlockCount: number) => void,
		signal?: AbortSignal,
	): Promise<{ stats: { processed: number; skipped: number }; totalBlockCount: number }> {
		const directoryPath = directory
		// Capture workspace context at scan start
		const scanWorkspace = getWorkspacePathForContext(directoryPath)

		// Get all files recursively (handles .gitignore automatically)
		const [allPaths, _] = await listFiles(directoryPath, true, MAX_LIST_FILES_LIMIT_CODE_INDEX)

		// Filter out directories (marked with trailing '/')
		const filePaths = allPaths.filter((p) => !p.endsWith("/"))

		// Initialize RooIgnoreController if not provided
		const ignoreController = new RooIgnoreController(directoryPath)

		await ignoreController.initialize()

		// Filter paths using .rooignore
		const allowedPaths = ignoreController.filterPaths(filePaths)

		// Filter by supported extensions, ignore patterns, and excluded directories
		const supportedPaths = allowedPaths.filter((filePath) => {
			const ext = path.extname(filePath).toLowerCase()
			const relativeFilePath = generateRelativeFilePath(filePath, scanWorkspace)

			// Check if file is in an ignored directory using the shared helper
			// Use relative path to avoid matching parent directories outside the workspace
			if (isPathInIgnoredDirectory(relativeFilePath)) {
				return false
			}

			return scannerExtensions.includes(ext) && !this.ignoreInstance.ignores(relativeFilePath)
		})

		// Initialize tracking variables
		const processedFiles = new Set<string>()
		let processedCount = 0
		let skippedCount = 0

		// Initialize parallel processing tools
		const parseLimiter = pLimit(PARSING_CONCURRENCY) // Concurrency for file parsing
		const batchLimiter = pLimit(BATCH_PROCESSING_CONCURRENCY) // Concurrency for batch processing
		const mutex = new Mutex()

		// Shared batch accumulators (protected by mutex)
		let currentBatchBlocks: CodeBlock[] = []
		let currentBatchTexts: string[] = []
		// File path of each block in the current batch (parallel to currentBatchBlocks)
		let currentBatchFilePaths: string[] = []
		// Blocks still unwritten per file; a file's hash is updated only once all are written
		const pendingFiles = new Map<string, { remaining: number; fileHash: string }>()
		const activeBatchPromises = new Set<Promise<void>>()
		let pendingBatchCount = 0

		// Initialize block counter
		let totalBlockCount = 0

		// Process all files in parallel with concurrency control
		const parsePromises = supportedPaths.map((filePath) =>
			parseLimiter(async () => {
				// Check abort signal before processing each file
				if (signal?.aborted) return

				try {
					// Check file size
					const stats = await stat(filePath)
					if (stats.size > MAX_FILE_SIZE_BYTES) {
						skippedCount++ // Skip large files
						return
					}

					// Read file content
					const content = await vscode.workspace.fs
						.readFile(vscode.Uri.file(filePath))
						.then((buffer) => Buffer.from(buffer).toString("utf-8"))

					// Calculate current hash
					const currentFileHash = createHash("sha256").update(content).digest("hex")
					processedFiles.add(filePath)

					// Check against cache
					const cachedFileHash = this.cacheManager.getHash(filePath)
					const isNewFile = !cachedFileHash
					if (cachedFileHash === currentFileHash) {
						// File is unchanged
						skippedCount++
						return
					}

					// File is new or changed - parse it using the injected parser function
					const blocks = await this.codeParser.parseFile(filePath, { content, fileHash: currentFileHash })
					const fileBlockCount = blocks.length
					onFileParsed?.(fileBlockCount)
					processedCount++

					// Process embeddings if configured
					if (this.embedder && this.qdrantClient) {
						const embeddableBlocks = blocks.filter((block) => block.content.trim())
						// Another scan may be writing to the same index by now
						if (signal?.aborted) {
							throw new DOMException("Indexing aborted", "AbortError")
						}

						// Mark the file before touching its points. If this scan fails or stops
						// before all new blocks are written, the next scan re-indexes the file
						// (instead of trusting a hash whose points are gone or incomplete).
						await this.cacheManager.markIncomplete([filePath])

						// Delete this file's old points once, before any of its new blocks are
						// queued, so a later batch can never delete blocks an earlier one wrote.
						if (!isNewFile) {
							await this.deleteOldPoints(filePath, scanWorkspace)
						}

						// Parsed fine but nothing to index (e.g. the file was emptied): the old
						// points are gone, so the new hash can be recorded right away.
						if (embeddableBlocks.length === 0) {
							await this.cacheManager.updateHash(filePath, currentFileHash)
							return
						}

						const release = await mutex.acquire()
						try {
							totalBlockCount += fileBlockCount
							pendingFiles.set(filePath, {
								remaining: embeddableBlocks.length,
								fileHash: currentFileHash,
							})
						} finally {
							release()
						}

						// Add to batch accumulators
						for (const block of embeddableBlocks) {
							const trimmedContent = block.content.trim()
							const release = await mutex.acquire()
							try {
								currentBatchBlocks.push(block)
								currentBatchTexts.push(trimmedContent)
								currentBatchFilePaths.push(filePath)

								// Check if batch threshold is met
								// Check abort signal before dispatching batch
								if (signal?.aborted) {
									throw new DOMException("Indexing aborted", "AbortError")
								}

								if (currentBatchBlocks.length >= this.batchSegmentThreshold) {
									// Wait if we've reached the maximum pending batches
									while (pendingBatchCount >= MAX_PENDING_BATCHES) {
										if (signal?.aborted) {
											throw new DOMException("Indexing aborted", "AbortError")
										}
										await Promise.race(activeBatchPromises)
									}

									// Copy current batch data and clear accumulators
									const batchBlocks = [...currentBatchBlocks]
									const batchTexts = [...currentBatchTexts]
									const batchFilePaths = [...currentBatchFilePaths]
									currentBatchBlocks = []
									currentBatchTexts = []
									currentBatchFilePaths = []

									// Increment pending batch count
									pendingBatchCount++

									// Queue batch processing
									const batchPromise = batchLimiter(() =>
										this.processBatch(
											batchBlocks,
											batchTexts,
											batchFilePaths,
											pendingFiles,
											scanWorkspace,
											onError,
											onBlocksIndexed,
											signal,
										),
									)
									activeBatchPromises.add(batchPromise)

									// Clean up completed promises to prevent memory accumulation
									void batchPromise.finally(() => {
										activeBatchPromises.delete(batchPromise)
										pendingBatchCount--
									})
								}
							} finally {
								release()
							}
						}
					} else {
						// Only update hash if not being processed in a batch
						await this.cacheManager.updateHash(filePath, currentFileHash)
					}
				} catch (error) {
					// Re-throw AbortError — it's not a file processing error, just a user-initiated stop
					if (error instanceof DOMException && error.name === "AbortError") {
						throw error
					}
					logger.error(
						"DirectoryScanner",
						`Error processing file ${filePath} in workspace ${scanWorkspace}:`,
						error,
					)
					TelemetryService.reportError(error, TelemetryEventName.CODE_INDEX_ERROR)
					if (onError) {
						onError(
							error instanceof Error
								? new Error(`${error.message} (Workspace: ${scanWorkspace}, File: ${filePath})`)
								: new Error(
										t("embeddings:scanner.unknownErrorProcessingFile", { filePath }) +
											` (Workspace: ${scanWorkspace})`,
									),
						)
					}
				}
			}),
		)

		// Wait for all parsing to complete
		await Promise.all(parsePromises)

		// Check abort signal before processing remaining batch
		if (signal?.aborted) {
			return {
				stats: {
					processed: processedCount,
					skipped: skippedCount,
				},
				totalBlockCount,
			}
		}

		// Process any remaining items in batch
		if (currentBatchBlocks.length > 0) {
			const release = await mutex.acquire()
			try {
				// Copy current batch data and clear accumulators
				const batchBlocks = [...currentBatchBlocks]
				const batchTexts = [...currentBatchTexts]
				const batchFilePaths = [...currentBatchFilePaths]
				currentBatchBlocks = []
				currentBatchTexts = []
				currentBatchFilePaths = []

				// Increment pending batch count for final batch
				pendingBatchCount++

				// Queue final batch processing
				const batchPromise = batchLimiter(() =>
					this.processBatch(
						batchBlocks,
						batchTexts,
						batchFilePaths,
						pendingFiles,
						scanWorkspace,
						onError,
						onBlocksIndexed,
						signal,
					),
				)
				activeBatchPromises.add(batchPromise)

				// Clean up completed promises to prevent memory accumulation
				void batchPromise.finally(() => {
					activeBatchPromises.delete(batchPromise)
					pendingBatchCount--
				})
			} finally {
				release()
			}
		}

		// Wait for all batch processing to complete
		await Promise.all(activeBatchPromises)

		// Check abort signal before handling deleted files
		if (signal?.aborted) {
			return {
				stats: {
					processed: processedCount,
					skipped: skippedCount,
				},
				totalBlockCount,
			}
		}

		// Handle deleted files — batch all paths into a single Qdrant filter call
		const oldHashes = this.cacheManager.getAllHashes()
		const deletedFilePaths: string[] = []
		for (const cachedFilePath of Object.keys(oldHashes)) {
			if (!processedFiles.has(cachedFilePath)) {
				deletedFilePaths.push(cachedFilePath)
			}
		}

		if (deletedFilePaths.length > 0 && this.qdrantClient) {
			try {
				await this.qdrantClient.deletePointsByMultipleFilePaths(deletedFilePaths)
				for (const fp of deletedFilePaths) {
					await this.cacheManager.deleteHash(fp)
				}
			} catch (error: unknown) {
				logger.error(
					"DirectoryScanner",
					`Failed to batch-delete ${deletedFilePaths.length} files from workspace ${scanWorkspace}:`,
					error,
				)
				TelemetryService.reportError(error, TelemetryEventName.CODE_INDEX_ERROR)
				if (onError) {
					onError(
						error instanceof Error
							? error
							: new Error(
									t("embeddings:scanner.batchDeleteError", {
										count: deletedFilePaths.length,
									}) + ` (Workspace: ${scanWorkspace})`,
								),
					)
				}
			}
		}

		return {
			stats: {
				processed: processedCount,
				skipped: skippedCount,
			},
			totalBlockCount,
		}
	}

	/** Deletes a modified file's existing points before its new blocks are queued. */
	private async deleteOldPoints(filePath: string, scanWorkspace: string): Promise<void> {
		try {
			await this.qdrantClient.deletePointsByMultipleFilePaths([filePath])
		} catch (deleteError: unknown) {
			logger.error(
				"DirectoryScanner",
				`Failed to delete old points before upsert in workspace ${scanWorkspace}:`,
				deleteError,
			)
			TelemetryService.reportError(deleteError, TelemetryEventName.CODE_INDEX_ERROR)

			// Re-throw with workspace context; the file is skipped and its hash kept stale
			throw new Error(
				`Failed to delete old points for ${filePath}. Workspace: ${scanWorkspace}. ${getErrorMessage(deleteError)}`,
				{ cause: deleteError },
			)
		}
	}

	/** Counts written blocks per file and updates a file's hash once all its blocks are written. */
	private async markBlocksWritten(
		batchFilePaths: string[],
		pendingFiles: Map<string, { remaining: number; fileHash: string }>,
	): Promise<void> {
		for (const filePath of batchFilePaths) {
			const pending = pendingFiles.get(filePath)
			if (!pending) continue

			pending.remaining--
			if (pending.remaining === 0) {
				pendingFiles.delete(filePath)
				await this.cacheManager.updateHash(filePath, pending.fileHash)
			}
		}
	}

	private async processBatch(
		batchBlocks: CodeBlock[],
		batchTexts: string[],
		batchFilePaths: string[],
		pendingFiles: Map<string, { remaining: number; fileHash: string }>,
		scanWorkspace: string,
		onError?: (error: Error) => void,
		onBlocksIndexed?: (indexedCount: number) => void,
		signal?: AbortSignal,
	): Promise<void> {
		if (batchBlocks.length === 0) return

		let attempts = 0
		let success = false
		let lastError: Error | null = null

		while (attempts < MAX_BATCH_RETRIES && !success) {
			if (signal?.aborted) return
			attempts++
			try {
				// Create embeddings for batch
				const { embeddings } = await this.embedder.createEmbeddings(batchTexts)
				// After a change of the model, the index no longer takes these vectors
				if (signal?.aborted) return

				// Prepare points for Qdrant
				const points = batchBlocks.map((block, index) => {
					const normalizedAbsolutePath = generateNormalizedAbsolutePath(block.file_path, scanWorkspace)

					return {
						// Shared with the file watcher; unique per segment of the same line
						id: codeBlockPointId(block.segmentHash),
						vector: embeddings[index]!,
						payload: {
							filePath: generateRelativeFilePath(normalizedAbsolutePath, scanWorkspace),
							codeChunk: block.content,
							startLine: block.start_line,
							endLine: block.end_line,
							segmentHash: block.segmentHash,
						},
					}
				})

				// Upsert points to Qdrant
				await this.qdrantClient.upsertPoints(points)
				onBlocksIndexed?.(batchBlocks.length)
				success = true
			} catch (error) {
				lastError = error as Error
				logger.error(
					"DirectoryScanner",
					`Error processing batch (attempt ${attempts}) in workspace ${scanWorkspace}:`,
					error,
				)
				TelemetryService.reportError(error, TelemetryEventName.CODE_INDEX_ERROR)

				if (attempts < MAX_BATCH_RETRIES) {
					const delay = INITIAL_RETRY_DELAY_MS * Math.pow(2, attempts - 1)
					await new Promise((resolve) => setTimeout(resolve, delay))
				}
			}
		}

		// Outside the retry loop so a retried batch never double-counts its blocks
		if (success && !signal?.aborted) {
			await this.markBlocksWritten(batchFilePaths, pendingFiles)
		}

		if (!success && lastError) {
			logger.error("DirectoryScanner", `Failed to process batch after ${MAX_BATCH_RETRIES} attempts`)
			if (onError) {
				// Preserve the original error message from embedders which now have detailed i18n messages
				const errorMessage = lastError.message || "Unknown error"

				// For other errors, provide context
				onError(
					new Error(
						t("embeddings:scanner.failedToProcessBatchWithError", {
							maxRetries: MAX_BATCH_RETRIES,
							errorMessage,
						}),
					),
				)
			}
		}
	}
}
