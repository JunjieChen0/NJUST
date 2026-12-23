import { render, screen, act } from "@/utils/test-utils"

vi.mock("@src/utils/vscode", () => ({
	vscode: {
		postMessage: vi.fn(),
	},
}))

import {
	type ProviderSettings,
	type ExperimentId,
	type ExtensionState,
	type ClineMessage,
	DEFAULT_CHECKPOINT_TIMEOUT_SECONDS,
	DEFAULT_SANDBOX_SETTINGS,
} from "@njust-ai/types"

import { ExtensionStateContextProvider, useExtensionState, mergeExtensionState } from "../ExtensionStateContext"
import { vscode } from "@src/utils/vscode"

const TestComponent = () => {
	const { allowedCommands, setAllowedCommands, soundEnabled, showRooIgnoredFiles, setShowRooIgnoredFiles } =
		useExtensionState()

	return (
		<div>
			<div data-testid="allowed-commands">{JSON.stringify(allowedCommands)}</div>
			<div data-testid="sound-enabled">{JSON.stringify(soundEnabled)}</div>
			<div data-testid="show-rooignored-files">{JSON.stringify(showRooIgnoredFiles)}</div>
			<button data-testid="update-button" onClick={() => setAllowedCommands(["npm install", "git status"])}>
				Update Commands
			</button>
			<button data-testid="toggle-rooignore-button" onClick={() => setShowRooIgnoredFiles(!showRooIgnoredFiles)}>
				Update Commands
			</button>
		</div>
	)
}

const ApiConfigTestComponent = () => {
	const { apiConfiguration, setApiConfiguration } = useExtensionState()

	return (
		<div>
			<div data-testid="api-configuration">{JSON.stringify(apiConfiguration)}</div>
			<button
				data-testid="update-api-config-button"
				onClick={() => setApiConfiguration({ apiModelId: "new-model", apiProvider: "anthropic" })}>
				Update API Config
			</button>
			<button data-testid="partial-update-button" onClick={() => setApiConfiguration({ modelTemperature: 0.7 })}>
				Partial Update
			</button>
		</div>
	)
}

const SandboxStateTestComponent = () => {
	const { sandboxBackend, sandboxDockerImage, sandboxDockerStatus } = useExtensionState()
	return (
		<div data-testid="sandbox-state">
			{JSON.stringify({ sandboxBackend, sandboxDockerImage, sandboxDockerStatus })}
		</div>
	)
}

describe("ExtensionStateContext", () => {
	it("initializes with empty allowedCommands array", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		expect(JSON.parse(screen.getByTestId("allowed-commands").textContent!)).toEqual([])
	})

	it("initializes with soundEnabled set to false", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		expect(JSON.parse(screen.getByTestId("sound-enabled").textContent!)).toBe(false)
	})

	it("initializes with showRooIgnoredFiles set to true", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		expect(JSON.parse(screen.getByTestId("show-rooignored-files").textContent!)).toBe(true)
	})

	it("initializes sandbox state from the shared defaults", () => {
		render(
			<ExtensionStateContextProvider>
				<SandboxStateTestComponent />
			</ExtensionStateContextProvider>,
		)

		expect(JSON.parse(screen.getByTestId("sandbox-state").textContent!)).toEqual({
			sandboxBackend: DEFAULT_SANDBOX_SETTINGS.backend,
			sandboxDockerImage: DEFAULT_SANDBOX_SETTINGS.dockerImage,
			sandboxDockerStatus: "unknown",
		})
	})

	it("updates showRooIgnoredFiles through setShowRooIgnoredFiles", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		act(() => {
			screen.getByTestId("toggle-rooignore-button").click()
		})

		expect(JSON.parse(screen.getByTestId("show-rooignored-files").textContent!)).toBe(false)
	})

	it("updates allowedCommands through setAllowedCommands", () => {
		render(
			<ExtensionStateContextProvider>
				<TestComponent />
			</ExtensionStateContextProvider>,
		)

		act(() => {
			screen.getByTestId("update-button").click()
		})

		expect(JSON.parse(screen.getByTestId("allowed-commands").textContent!)).toEqual(["npm install", "git status"])
	})

	it("throws error when used outside provider", () => {
		// Suppress console.error for this test since we expect an error
		const consoleSpy = vi.spyOn(console, "error")
		consoleSpy.mockImplementation(() => {})

		expect(() => {
			render(<TestComponent />)
		}).toThrow("useExtensionState must be used within an ExtensionStateContextProvider")

		consoleSpy.mockRestore()
	})

	it("updates apiConfiguration through setApiConfiguration", () => {
		render(
			<ExtensionStateContextProvider>
				<ApiConfigTestComponent />
			</ExtensionStateContextProvider>,
		)

		const initialContent = screen.getByTestId("api-configuration").textContent!
		expect(initialContent).toBeDefined()

		act(() => {
			screen.getByTestId("update-api-config-button").click()
		})

		const updatedContent = screen.getByTestId("api-configuration").textContent!
		const updatedConfig = JSON.parse(updatedContent || "{}")

		expect(updatedConfig).toEqual(
			expect.objectContaining({
				apiModelId: "new-model",
				apiProvider: "anthropic",
			}),
		)
	})

	it("correctly merges partial updates to apiConfiguration", () => {
		render(
			<ExtensionStateContextProvider>
				<ApiConfigTestComponent />
			</ExtensionStateContextProvider>,
		)

		// First set the initial configuration
		act(() => {
			screen.getByTestId("update-api-config-button").click()
		})

		// Verify initial update
		const initialContent = screen.getByTestId("api-configuration").textContent!
		const initialConfig = JSON.parse(initialContent || "{}")
		expect(initialConfig).toEqual(
			expect.objectContaining({
				apiModelId: "new-model",
				apiProvider: "anthropic",
			}),
		)

		// Now perform a partial update
		act(() => {
			screen.getByTestId("partial-update-button").click()
		})

		// Verify that the partial update was merged with the existing configuration
		const updatedContent = screen.getByTestId("api-configuration").textContent!
		const updatedConfig = JSON.parse(updatedContent || "{}")
		expect(updatedConfig).toEqual(
			expect.objectContaining({
				apiModelId: "new-model", // Should retain this from previous update
				apiProvider: "anthropic", // Should retain this from previous update
				modelTemperature: 0.7, // Should add this from partial update
			}),
		)
	})
})

describe("mergeExtensionState", () => {
	it("should correctly merge extension states", () => {
		const baseState: ExtensionState = {
			version: "",
			mcpEnabled: false,
			clineMessages: [],
			taskHistory: [],
			shouldShowAnnouncement: false,
			enableCheckpoints: true,
			writeDelayMs: 400,
			mode: "default",
			experiments: {} as Record<ExperimentId, boolean>,
			customModes: [],
			maxOpenTabsContext: 10,
			maxWorkspaceFiles: 100,
			apiConfiguration: { providerId: "openrouter" } as ProviderSettings,
			showRooIgnoredFiles: true,
			enableSubfolderRules: false,
			renderContext: "sidebar",
			cloudUserInfo: null,
			organizationAllowList: { allowAll: true, providers: {} },
			autoCondenseContext: true,
			autoCondenseContextPercent: 70,
			cloudIsAuthenticated: false,
			sharingEnabled: false,
			publicSharingEnabled: false,
			profileThresholds: {},
			hasOpenedModeSelector: false, // Add the new required property
			maxImageFileSize: 5,
			maxTotalImageSize: 20,
			taskSyncEnabled: false,
			checkpointTimeout: DEFAULT_CHECKPOINT_TIMEOUT_SECONDS, // Add the checkpoint timeout property
			maxReadFileLine: -1,
			enableWebSearch: false,
		}

		const prevState: ExtensionState = {
			...baseState,
			apiConfiguration: { modelMaxTokens: 1234, modelMaxThinkingTokens: 123 },
			experiments: {} as Record<ExperimentId, boolean>,
			checkpointTimeout: DEFAULT_CHECKPOINT_TIMEOUT_SECONDS - 5,
		}

		const newState: ExtensionState = {
			...baseState,
			apiConfiguration: { modelMaxThinkingTokens: 456, modelTemperature: 0.3 },
			experiments: {
				preventFocusDisruption: false,
				imageGeneration: false,
				runSlashCommand: false,
				customTools: false,
			} as Record<ExperimentId, boolean>,
			checkpointTimeout: DEFAULT_CHECKPOINT_TIMEOUT_SECONDS + 5,
		}

		const result = mergeExtensionState(prevState, newState)

		expect(result.apiConfiguration).toEqual({
			modelMaxThinkingTokens: 456,
			modelTemperature: 0.3,
		})

		expect(result.experiments).toEqual({
			preventFocusDisruption: false,
			imageGeneration: false,
			runSlashCommand: false,
			customTools: false,
		})
	})

	describe("clineMessagesSeq protection", () => {
		const baseState: ExtensionState = {
			version: "",
			mcpEnabled: false,
			clineMessages: [],
			taskHistory: [],
			shouldShowAnnouncement: false,
			enableCheckpoints: true,
			writeDelayMs: 400,
			mode: "default",
			experiments: {} as Record<ExperimentId, boolean>,
			customModes: [],
			maxOpenTabsContext: 10,
			maxWorkspaceFiles: 100,
			apiConfiguration: {},
			showRooIgnoredFiles: true,
			enableSubfolderRules: false,
			renderContext: "sidebar",
			cloudUserInfo: null,
			organizationAllowList: { allowAll: true, providers: {} },
			autoCondenseContext: true,
			autoCondenseContextPercent: 70,
			cloudIsAuthenticated: false,
			sharingEnabled: false,
			publicSharingEnabled: false,
			profileThresholds: {},
			hasOpenedModeSelector: false,
			maxImageFileSize: 5,
			maxTotalImageSize: 20,
			taskSyncEnabled: false,
			checkpointTimeout: DEFAULT_CHECKPOINT_TIMEOUT_SECONDS,
			maxReadFileLine: -1,
			enableWebSearch: false,
		}

		const makeMessage = (ts: number, text: string): ClineMessage =>
			({ ts, type: "say", say: "text", text }) as ClineMessage

		describe("message deltas", () => {
			const first = makeMessage(1, "hello")
			const second = makeMessage(2, "world")
			const prevState: ExtensionState = {
				...baseState,
				clineMessages: [first, second],
				clineMessagesSeq: 9,
				clineMessagesRevision: 4,
			}

			it("applies changed, added and removed messages and keeps the others", () => {
				const edited = makeMessage(2, "edited")
				const added = makeMessage(3, "new")
				const result = mergeExtensionState(prevState, {
					clineMessagesSeq: 8, // the revision decides, not the seq
					clineMessagesRevision: 5,
					clineMessagesDelta: {
						baseRevision: 4,
						length: 3,
						changed: [
							{ index: 1, message: edited },
							{ index: 2, message: added },
						],
					},
				})

				expect(result.clineMessages).toEqual([first, edited, added])
				expect(result.clineMessages[0]).toBe(first)
				expect(result.clineMessagesRevision).toBe(5)
				expect(prevState.clineMessages).toEqual([first, second])
				expect(
					mergeExtensionState(prevState, {
						clineMessagesRevision: 5,
						clineMessagesDelta: { baseRevision: 4, length: 1, changed: [] },
					}).clineMessages,
				).toEqual([first])
			})

			it("keeps its messages when the delta builds on another revision", () => {
				const result = mergeExtensionState(prevState, {
					version: "2",
					clineMessagesRevision: 7,
					clineMessagesDelta: { baseRevision: 6, length: 0, changed: [] },
				})

				expect(result.version).toBe("2")
				expect(result.clineMessages).toBe(prevState.clineMessages)
				expect(result.clineMessagesRevision).toBe(4)
			})

			it("asks for all messages when it cannot apply a delta", () => {
				render(
					<ExtensionStateContextProvider>
						<div />
					</ExtensionStateContextProvider>,
				)
				expect(vscode.postMessage).toHaveBeenCalledWith({ type: "webviewDidLaunch", messageDeltas: true })

				act(() => {
					window.dispatchEvent(
						new MessageEvent("message", {
							data: {
								type: "state",
								state: {
									clineMessagesRevision: 3,
									clineMessagesDelta: { baseRevision: 2, length: 1, changed: [] },
								},
							},
						}),
					)
				})

				expect(vscode.postMessage).toHaveBeenCalledWith({ type: "requestClineMessages" })
			})
		})

		it("rejects stale clineMessages when seq is not newer", () => {
			const newerMessages = [makeMessage(1, "hello"), makeMessage(2, "world")]
			const staleMessages = [makeMessage(1, "hello")]

			const prevState: ExtensionState = {
				...baseState,
				clineMessages: newerMessages,
				clineMessagesSeq: 5,
			}

			const result = mergeExtensionState(prevState, {
				clineMessages: staleMessages,
				clineMessagesSeq: 3, // stale seq
			})

			// Should keep the newer messages
			expect(result.clineMessages).toBe(newerMessages)
			expect(result.clineMessagesSeq).toBe(5)
		})

		it("rejects clineMessages when seq equals current (not strictly greater)", () => {
			const currentMessages = [makeMessage(1, "hello"), makeMessage(2, "world")]
			const sameSeqMessages = [makeMessage(1, "hello")]

			const prevState: ExtensionState = {
				...baseState,
				clineMessages: currentMessages,
				clineMessagesSeq: 5,
			}

			const result = mergeExtensionState(prevState, {
				clineMessages: sameSeqMessages,
				clineMessagesSeq: 5, // same seq, not strictly greater
			})

			expect(result.clineMessages).toBe(currentMessages)
			expect(result.clineMessagesSeq).toBe(5)
		})

		it("accepts clineMessages when seq is strictly greater", () => {
			const oldMessages = [makeMessage(1, "hello")]
			const newMessages = [makeMessage(1, "hello"), makeMessage(2, "world")]

			const prevState: ExtensionState = {
				...baseState,
				clineMessages: oldMessages,
				clineMessagesSeq: 3,
			}

			const result = mergeExtensionState(prevState, {
				clineMessages: newMessages,
				clineMessagesSeq: 4, // newer seq
			})

			expect(result.clineMessages).toBe(newMessages)
			expect(result.clineMessagesSeq).toBe(4)
		})

		it("preserves clineMessages when newState does not include them (cloud event path)", () => {
			const existingMessages = [makeMessage(1, "hello"), makeMessage(2, "world")]

			const prevState: ExtensionState = {
				...baseState,
				clineMessages: existingMessages,
				clineMessagesSeq: 5,
			}

			// Simulate a cloud event push that omits clineMessages and clineMessagesSeq
			const result = mergeExtensionState(prevState, {
				cloudIsAuthenticated: true,
			})

			expect(result.clineMessages).toBe(existingMessages)
			expect(result.clineMessagesSeq).toBe(5)
		})

		it("applies clineMessages normally when neither state has seq (backward compat)", () => {
			const oldMessages = [makeMessage(1, "hello")]
			const newMessages = [makeMessage(1, "hello"), makeMessage(2, "world")]

			const prevState: ExtensionState = {
				...baseState,
				clineMessages: oldMessages,
			}

			const result = mergeExtensionState(prevState, {
				clineMessages: newMessages,
			})

			expect(result.clineMessages).toBe(newMessages)
		})

		it("applies clineMessages when prevState has no seq but newState does (first push)", () => {
			const prevState: ExtensionState = {
				...baseState,
				clineMessages: [],
			}

			const newMessages = [makeMessage(1, "hello")]
			const result = mergeExtensionState(prevState, {
				clineMessages: newMessages,
				clineMessagesSeq: 1,
			})

			expect(result.clineMessages).toBe(newMessages)
			expect(result.clineMessagesSeq).toBe(1)
		})
	})
})

describe("globalSeq protection", () => {
	function base(): ExtensionState {
		return {
			version: "",
			mcpEnabled: false,
			clineMessages: [],
			taskHistory: [],
			shouldShowAnnouncement: false,
			enableCheckpoints: true,
			writeDelayMs: 400,
			mode: "default",
			experiments: {} as Record<ExperimentId, boolean>,
			customModes: [],
			maxOpenTabsContext: 10,
			maxWorkspaceFiles: 100,
			apiConfiguration: {},
			showRooIgnoredFiles: true,
			enableSubfolderRules: false,
			renderContext: "sidebar",
			cloudUserInfo: null,
			organizationAllowList: { allowAll: true, providers: {} },
			autoCondenseContext: true,
			autoCondenseContextPercent: 70,
			cloudIsAuthenticated: false,
			sharingEnabled: false,
			publicSharingEnabled: false,
			profileThresholds: {},
			hasOpenedModeSelector: false,
			maxImageFileSize: 5,
			maxTotalImageSize: 20,
			taskSyncEnabled: false,
			checkpointTimeout: DEFAULT_CHECKPOINT_TIMEOUT_SECONDS,
			maxReadFileLine: -1,
			enableWebSearch: false,
		}
	}

	it("discards async fields from a stale push and pins the sequence baseline", () => {
		const prevState: ExtensionState = {
			...base(),
			globalSeq: 5,
			apiConfiguration: { apiModelId: "newer" } as ProviderSettings,
			taskHistory: [{ id: "newer" }] as ExtensionState["taskHistory"],
			currentApiConfigName: "newer-profile",
			listApiConfigMeta: [{ name: "newer-profile" }] as ExtensionState["listApiConfigMeta"],
		}

		const result = mergeExtensionState(prevState, {
			globalSeq: 3,
			apiConfiguration: { apiModelId: "older" } as ProviderSettings,
			taskHistory: [{ id: "older" }] as ExtensionState["taskHistory"],
			currentApiConfigName: "older-profile",
			listApiConfigMeta: [{ name: "older-profile" }] as ExtensionState["listApiConfigMeta"],
		} as Partial<ExtensionState>)

		expect(result.globalSeq).toBe(5)
		expect(result.apiConfiguration).toEqual({ apiModelId: "newer" })
		expect(result.taskHistory).toEqual([{ id: "newer" }])
		expect(result.currentApiConfigName).toBe("newer-profile")
		expect(result.listApiConfigMeta).toEqual([{ name: "newer-profile" }])
	})

	it("still rejects a mid-age push after a stale one was discarded", () => {
		const afterStale = mergeExtensionState(
			{ ...base(), globalSeq: 5, apiConfiguration: { apiModelId: "newer" } as ProviderSettings },
			{ globalSeq: 3, apiConfiguration: { apiModelId: "oldest" } as ProviderSettings },
		)
		expect(afterStale.globalSeq).toBe(5)

		const result = mergeExtensionState(afterStale, {
			globalSeq: 4,
			apiConfiguration: { apiModelId: "older-than-newer" } as ProviderSettings,
		})

		expect(result.globalSeq).toBe(5)
		expect(result.apiConfiguration).toEqual({ apiModelId: "newer" })
	})

	it("applies a newer push normally", () => {
		const result = mergeExtensionState(
			{ ...base(), globalSeq: 5, apiConfiguration: { apiModelId: "old" } as ProviderSettings },
			{ globalSeq: 6, apiConfiguration: { apiModelId: "new" } as ProviderSettings },
		)

		expect(result.globalSeq).toBe(6)
		expect(result.apiConfiguration).toEqual({ apiModelId: "new" })
	})
})

describe("ExtensionStateContext message validation", () => {
	it("ignores invalid workspaceUpdated messages", () => {
		const WorkspaceComponent = () => {
			const { filePaths, openedTabs } = useExtensionState()
			return (
				<div>
					<div data-testid="file-paths">{JSON.stringify(filePaths)}</div>
					<div data-testid="opened-tabs">{JSON.stringify(openedTabs)}</div>
				</div>
			)
		}

		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

		render(
			<ExtensionStateContextProvider>
				<WorkspaceComponent />
			</ExtensionStateContextProvider>,
		)

		act(() => {
			window.dispatchEvent(
				new MessageEvent("message", {
					data: {
						type: "workspaceUpdated",
						filePaths: "../../fake",
						openedTabs: "bad",
					},
				}),
			)
		})

		expect(JSON.parse(screen.getByTestId("file-paths").textContent!)).toEqual([])
		expect(JSON.parse(screen.getByTestId("opened-tabs").textContent!)).toEqual([])

		warn.mockRestore()
	})
})

describe("setMode Force Bypass cleanup", () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	const ModeBypassTestComponent = () => {
		const { mode, alwaysAllowAll, setMode, setAlwaysAllowAll } = useExtensionState()
		return (
			<div>
				<div data-testid="mode">{mode}</div>
				<div data-testid="always-allow-all">{JSON.stringify(alwaysAllowAll)}</div>
				<button
					data-testid="setup"
					onClick={() => {
						setAlwaysAllowAll(true)
					}}>
					Setup
				</button>
				<button
					data-testid="set-mode-architect"
					onClick={() => {
						setMode("architect")
					}}>
					Set Architect
				</button>
				<button
					data-testid="set-mode-code"
					onClick={() => {
						setMode("code")
					}}>
					Set Code
				</button>
			</div>
		)
	}

	it("posts updateSettings(alwaysAllowAll:false) and clears local state when setMode is called with a restricted mode", () => {
		render(
			<ExtensionStateContextProvider>
				<ModeBypassTestComponent />
			</ExtensionStateContextProvider>,
		)

		// First enable bypass
		act(() => {
			screen.getByTestId("setup").click()
		})
		expect(JSON.parse(screen.getByTestId("always-allow-all").textContent!)).toBe(true)

		// Switch to "architect" (NOT in ALWAYS_ALLOW_ALL_MODES)
		act(() => {
			screen.getByTestId("set-mode-architect").click()
		})

		// AlwaysAllowAll must now be false
		expect(JSON.parse(screen.getByTestId("always-allow-all").textContent!)).toBe(false)

		// Verify postMessage was called with the bypass clear message
		expect(vscode.postMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				type: "updateSettings",
				updatedSettings: expect.objectContaining({ alwaysAllowAll: false }),
			}),
		)
	})

	it("keeps alwaysAllowAll enabled when setMode is called with an allowed mode", () => {
		render(
			<ExtensionStateContextProvider>
				<ModeBypassTestComponent />
			</ExtensionStateContextProvider>,
		)

		act(() => {
			screen.getByTestId("setup").click()
		})
		expect(JSON.parse(screen.getByTestId("always-allow-all").textContent!)).toBe(true)

		// Switch to "code" (IN ALWAYS_ALLOW_ALL_MODES)
		act(() => {
			screen.getByTestId("set-mode-code").click()
		})

		// Bypass should still be enabled
		expect(JSON.parse(screen.getByTestId("always-allow-all").textContent!)).toBe(true)

		// Should NOT have posted a clear message
		expect(vscode.postMessage).not.toHaveBeenCalledWith(
			expect.objectContaining({
				type: "updateSettings",
				updatedSettings: expect.objectContaining({ alwaysAllowAll: false }),
			}),
		)
	})
})
