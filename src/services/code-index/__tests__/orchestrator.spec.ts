import { describe, it, expect, beforeEach, vi } from "vitest"
import { CodeIndexOrchestrator } from "../orchestrator"

// Mock vscode workspace so startIndexing passes workspace check
vi.mock("vscode", () => {
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const path = require("path")
	const testWorkspacePath = path.join(path.sep, "test", "workspace")
	return {
		window: {
			activeTextEditor: null,
		},
		workspace: {
			workspaceFolders: [
				{
					uri: { fsPath: testWorkspacePath },
					name: "test",
					index: 0,
				},
			],
			createFileSystemWatcher: vi.fn().mockReturnValue({
				onDidCreate: vi.fn().mockReturnValue({ dispose: vi.fn() }),
				onDidChange: vi.fn().mockReturnValue({ dispose: vi.fn() }),
				onDidDelete: vi.fn().mockReturnValue({ dispose: vi.fn() }),
				dispose: vi.fn(),
			}),
		},
		EventEmitter: class {
			event = vi.fn()
			fire = vi.fn()
			dispose = vi.fn()
		},
		RelativePattern: vi.fn(function (base: string, pattern: string) {
			return {
				base,
				pattern,
			}
		}),
	}
})

// Mock TelemetryService
vi.mock("@njust-ai/telemetry", () => ({
	TelemetryService: {
		reportError: vi.fn(),
		instance: {
			captureEvent: vi.fn(),
		},
	},
}))

// Mock i18n translator used in orchestrator messages
vi.mock("../../i18n", () => ({
	t: (key: string, params?: any) => {
		if (key === "embeddings:orchestrator.failedDuringInitialScan" && params?.errorMessage) {
			return `Failed during initial scan: ${params.errorMessage}`
		}
		return key
	},
}))

describe("CodeIndexOrchestrator - error path cleanup gating", () => {
	const workspacePath = "/test/workspace"

	let configManager: any
	let stateManager: any
	let cacheManager: any
	let vectorStore: any
	let scanner: any
	let fileWatcher: any

	beforeEach(() => {
		vi.useFakeTimers()
		vi.clearAllMocks()

		configManager = {
			isFeatureConfigured: true,
		}

		// Minimal state manager that tracks state transitions
		let currentState = "Standby"
		stateManager = {
			get state() {
				return currentState
			},
			setSystemState: vi.fn(function (state: string, _msg: string) {
				currentState = state
			}),
			reportFileQueueProgress: vi.fn(),
			reportBlockIndexingProgress: vi.fn(),
		}

		cacheManager = {
			clearCacheFile: vi.fn().mockResolvedValue(undefined),
			flush: vi.fn().mockResolvedValue(undefined),
		}

		vectorStore = {
			initialize: vi.fn(),
			hasIndexedData: vi.fn(),
			markIndexingIncomplete: vi.fn(),
			markIndexingComplete: vi.fn(),
			clearCollection: vi.fn().mockResolvedValue(undefined),
		}

		scanner = {
			scanDirectory: vi.fn(),
		}

		fileWatcher = {
			initialize: vi.fn().mockResolvedValue(undefined),
			onDidStartBatchProcessing: vi.fn().mockReturnValue({ dispose: vi.fn() }),
			onBatchProgressUpdate: vi.fn().mockReturnValue({ dispose: vi.fn() }),
			onDidFinishBatchProcessing: vi.fn().mockReturnValue({ dispose: vi.fn() }),
			dispose: vi.fn(),
		}
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it("should not call clearCollection() or clear cache when initialize() fails (indexing not started)", async () => {
		// Arrange: fail at initialize()
		vectorStore.initialize.mockRejectedValue(new Error("Qdrant unreachable"))

		const orchestrator = new CodeIndexOrchestrator(
			configManager,
			stateManager,
			workspacePath,
			cacheManager,
			vectorStore,
			scanner,
			fileWatcher,
		)

		// Act
		await orchestrator.startIndexing()

		// Assert
		expect(vectorStore.clearCollection).not.toHaveBeenCalled()
		expect(cacheManager.clearCacheFile).not.toHaveBeenCalled()

		// Error state should be set
		expect(stateManager.setSystemState).toHaveBeenCalled()
		const lastCall = stateManager.setSystemState.mock.calls[stateManager.setSystemState.mock.calls.length - 1]
		expect(lastCall[0]).toBe("Error")
	})

	it("should call clearCollection() and clear cache when an error occurs after initialize() succeeds (indexing started)", async () => {
		// Arrange: initialize succeeds; fail soon after to enter error path with indexingStarted=true
		vectorStore.initialize.mockResolvedValue(false) // existing collection
		vectorStore.hasIndexedData.mockResolvedValue(false) // force full scan path
		vectorStore.markIndexingIncomplete.mockRejectedValue(new Error("mark incomplete failure"))

		const orchestrator = new CodeIndexOrchestrator(
			configManager,
			stateManager,
			workspacePath,
			cacheManager,
			vectorStore,
			scanner,
			fileWatcher,
		)

		// Act
		await orchestrator.startIndexing()

		// Assert: cleanup gated behind indexingStarted should have happened
		expect(vectorStore.clearCollection).toHaveBeenCalledTimes(1)
		expect(cacheManager.clearCacheFile).toHaveBeenCalledTimes(1)

		// Error state should be set
		expect(stateManager.setSystemState).toHaveBeenCalled()
		const lastCall = stateManager.setSystemState.mock.calls[stateManager.setSystemState.mock.calls.length - 1]
		expect(lastCall[0]).toBe("Error")
	})
})

describe("CodeIndexOrchestrator - stopIndexing", () => {
	const workspacePath = "/test/workspace"

	let configManager: any
	let stateManager: any
	let cacheManager: any
	let vectorStore: any
	let scanner: any
	let fileWatcher: any

	beforeEach(() => {
		vi.useFakeTimers()
		vi.clearAllMocks()

		configManager = {
			isFeatureConfigured: true,
		}

		let currentState = "Standby"
		stateManager = {
			get state() {
				return currentState
			},
			setSystemState: vi.fn(function (state: string, _msg: string) {
				currentState = state
			}),
			reportFileQueueProgress: vi.fn(),
			reportBlockIndexingProgress: vi.fn(),
		}

		cacheManager = {
			clearCacheFile: vi.fn().mockResolvedValue(undefined),
			flush: vi.fn().mockResolvedValue(undefined),
		}

		vectorStore = {
			initialize: vi.fn().mockResolvedValue(false),
			hasIndexedData: vi.fn().mockResolvedValue(false),
			markIndexingIncomplete: vi.fn().mockResolvedValue(undefined),
			markIndexingComplete: vi.fn().mockResolvedValue(undefined),
			clearCollection: vi.fn().mockResolvedValue(undefined),
		}

		scanner = {
			scanDirectory: vi.fn(),
		}

		fileWatcher = {
			initialize: vi.fn().mockResolvedValue(undefined),
			onDidStartBatchProcessing: vi.fn().mockReturnValue({ dispose: vi.fn() }),
			onBatchProgressUpdate: vi.fn().mockReturnValue({ dispose: vi.fn() }),
			onDidFinishBatchProcessing: vi.fn().mockReturnValue({ dispose: vi.fn() }),
			dispose: vi.fn(),
		}
	})

	it("should abort indexing when stopIndexing() is called", async () => {
		// Make scanner hang until aborted
		scanner.scanDirectory.mockImplementation(async function (
			_dir: string,
			_onError?: any,
			_onBlocksIndexed?: any,
			_onFileParsed?: any,
			signal?: AbortSignal,
		) {
			// Wait for abort signal
			await new Promise<void>((resolve) => {
				if (signal?.aborted) {
					resolve()
					return
				}
				signal?.addEventListener("abort", () => resolve())
			})
			return { stats: { processed: 0, skipped: 0 }, totalBlockCount: 0 }
		})

		const orchestrator = new CodeIndexOrchestrator(
			configManager,
			stateManager,
			workspacePath,
			cacheManager,
			vectorStore,
			scanner,
			fileWatcher,
		)

		// Start indexing (async, don't await)
		const indexingPromise = orchestrator.startIndexing()

		// Give it a tick to begin
		await vi.advanceTimersByTimeAsync(10)

		// Stop indexing
		orchestrator.stopIndexing()

		// Wait for indexing to complete
		await indexingPromise

		// State should be Standby (not Error)
		const setStateCalls = stateManager.setSystemState.mock.calls
		const lastCall = setStateCalls[setStateCalls.length - 1]
		expect(lastCall[0]).toBe("Standby")
	})

	it("should set state to Standby after abort, not Error", async () => {
		// Make scanner throw AbortError when signal is aborted
		scanner.scanDirectory.mockImplementation(async function (
			_dir: string,
			_onError?: any,
			_onBlocksIndexed?: any,
			_onFileParsed?: any,
			signal?: AbortSignal,
		) {
			await new Promise<void>((resolve) => {
				if (signal?.aborted) {
					resolve()
					return
				}
				signal?.addEventListener("abort", () => resolve())
			})
			throw new DOMException("Indexing aborted", "AbortError")
		})

		const orchestrator = new CodeIndexOrchestrator(
			configManager,
			stateManager,
			workspacePath,
			cacheManager,
			vectorStore,
			scanner,
			fileWatcher,
		)

		const indexingPromise = orchestrator.startIndexing()
		await vi.advanceTimersByTimeAsync(10)

		orchestrator.stopIndexing()
		await indexingPromise

		const states = stateManager.setSystemState.mock.calls.map((call: any[]) => call[0])
		expect(states).not.toContain("Error")
		expect(states.at(-1)).toBe("Standby")
		expect(vectorStore.clearCollection).not.toHaveBeenCalled()
		expect(cacheManager.clearCacheFile).not.toHaveBeenCalled()
	})

	it("ignores progress that arrives after a stop", async () => {
		let reportProgress = () => {}
		scanner.scanDirectory.mockImplementation(
			(
				_dir: string,
				_onError: unknown,
				onIndexed: (n: number) => void,
				onParsed: (n: number) => void,
				signal: AbortSignal,
			) => {
				reportProgress = () => {
					onParsed(1)
					onIndexed(1)
				}
				return new Promise((_resolve, reject) =>
					signal.addEventListener("abort", () => reject(new DOMException("Indexing aborted", "AbortError"))),
				)
			},
		)
		stateManager.reportBlockIndexingProgress = vi.fn()
		const orchestrator = new CodeIndexOrchestrator(
			configManager,
			stateManager,
			workspacePath,
			cacheManager,
			vectorStore,
			scanner,
			fileWatcher,
		)
		const indexingPromise = orchestrator.startIndexing()
		await vi.advanceTimersByTimeAsync(10)
		orchestrator.stopIndexing()
		await indexingPromise

		reportProgress()

		expect(stateManager.reportBlockIndexingProgress).not.toHaveBeenCalled()
	})

	it("stops reporting state once it has been replaced", async () => {
		scanner.scanDirectory.mockImplementation(
			(_dir: string, _onError: unknown, _onIndexed: unknown, _onParsed: unknown, signal: AbortSignal) =>
				new Promise((resolve) =>
					signal.addEventListener("abort", () =>
						resolve({ stats: { processed: 0, skipped: 0 }, totalBlockCount: 0 }),
					),
				),
		)
		const orchestrator = new CodeIndexOrchestrator(
			configManager,
			stateManager,
			workspacePath,
			cacheManager,
			vectorStore,
			scanner,
			fileWatcher,
		)
		const indexingPromise = orchestrator.startIndexing()
		await vi.advanceTimersByTimeAsync(10)

		const reported = stateManager.setSystemState.mock.calls.length
		orchestrator.dispose()
		await indexingPromise

		expect(stateManager.setSystemState).toHaveBeenCalledTimes(reported)
		// The cache belongs to the new services, which may have cleared it already
		expect(cacheManager.flush).not.toHaveBeenCalled()
	})

	it("leaves a new run alone when the stopped one ends late", async () => {
		const scans: Array<(result: unknown) => void> = []
		scanner.scanDirectory.mockImplementation(() => new Promise((resolve) => scans.push(resolve)))
		vectorStore.deleteCollection = vi.fn()
		const orchestrator = new CodeIndexOrchestrator(
			configManager,
			stateManager,
			workspacePath,
			cacheManager,
			vectorStore,
			scanner,
			fileWatcher,
		)
		const first = orchestrator.startIndexing()
		await vi.advanceTimersByTimeAsync(10)
		orchestrator.stopIndexing()
		await orchestrator.clearIndexData()
		void orchestrator.startIndexing()
		await vi.advanceTimersByTimeAsync(10)
		expect(scans).toHaveLength(2)
		fileWatcher.dispose.mockClear()

		scans[0]!(undefined)
		await first

		expect(fileWatcher.dispose).not.toHaveBeenCalled()
		expect(orchestrator.state).toBe("Indexing")
	})

	it("should preserve partial index data after stop", async () => {
		scanner.scanDirectory.mockImplementation(async function (
			_dir: string,
			_onError?: any,
			_onBlocksIndexed?: any,
			_onFileParsed?: any,
			signal?: AbortSignal,
		) {
			await new Promise<void>((resolve) => {
				if (signal?.aborted) {
					resolve()
					return
				}
				signal?.addEventListener("abort", () => resolve())
			})
			return { stats: { processed: 5, skipped: 0 }, totalBlockCount: 5 }
		})

		const orchestrator = new CodeIndexOrchestrator(
			configManager,
			stateManager,
			workspacePath,
			cacheManager,
			vectorStore,
			scanner,
			fileWatcher,
		)

		const indexingPromise = orchestrator.startIndexing()
		await vi.advanceTimersByTimeAsync(10)

		orchestrator.stopIndexing()
		await indexingPromise

		// Cache should NOT be cleared on user-initiated stop
		expect(cacheManager.clearCacheFile).not.toHaveBeenCalled()
		// Collection should NOT be cleared on user-initiated stop
		expect(vectorStore.clearCollection).not.toHaveBeenCalled()
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	it.each(["leaves the finished run that replaced it alone", "reports a stop during its last step"])(
		"%s",
		async (name) => {
			const orchestrator = new CodeIndexOrchestrator(
				configManager,
				stateManager,
				workspacePath,
				cacheManager,
				vectorStore,
				scanner,
				fileWatcher,
			)
			const result = { stats: { processed: 1, skipped: 0 }, totalBlockCount: 0 }
			if (name.startsWith("reports")) {
				scanner.scanDirectory.mockResolvedValue(result)
				vectorStore.hasIndexedData.mockResolvedValue(true)
				vectorStore.markIndexingComplete.mockImplementation(async () => orchestrator.stopIndexing())
				await orchestrator.startIndexing()
				expect(orchestrator.state).toBe("Standby")
				return
			}

			let endFirst = (_result: unknown) => {}
			scanner.scanDirectory.mockImplementationOnce(() => new Promise((resolve) => (endFirst = resolve)))
			scanner.scanDirectory.mockResolvedValue(result)
			vectorStore.deleteCollection = vi.fn()
			vectorStore.hasIndexedData.mockResolvedValue(true)
			const first = orchestrator.startIndexing()
			await vi.advanceTimersByTimeAsync(10)
			orchestrator.stopIndexing()
			await orchestrator.clearIndexData()
			await orchestrator.startIndexing()
			expect(orchestrator.state).toBe("Indexed")
			fileWatcher.dispose.mockClear()

			endFirst(undefined)
			await first

			expect(fileWatcher.dispose).not.toHaveBeenCalled()
			expect(orchestrator.state).toBe("Indexed")
		},
	)
})
