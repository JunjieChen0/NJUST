import * as vscode from "vscode"
import { ZodError } from "zod"

import {
	PROVIDER_SETTINGS_KEYS,
	GLOBAL_SETTINGS_KEYS,
	SECRET_STATE_KEYS,
	GLOBAL_STATE_KEYS,
	GLOBAL_SECRET_KEYS,
	type ProviderSettings,
	type GlobalSettings,
	type SecretState,
	type GlobalState,
	type NJUST_AISettings,
	providerSettingsSchema,
	globalSettingsSchema,
	codebaseIndexProviderSchema,
	isSecretStateKey,
	isProviderName,
	isRetiredProvider,
} from "@njust-ai/types"
import { TelemetryService } from "@njust-ai/telemetry"

import { logger } from "../../shared/logger"
import { supportPrompt } from "../../shared/support-prompt"
import { TIMING } from "../../shared/constants"
import { getErrorMessage } from "../../shared/error-utils"

type GlobalStateKey = keyof GlobalState
type SecretStateKey = keyof SecretState
type NJUST_AISettingsKey = keyof NJUST_AISettings

const PASS_THROUGH_STATE_KEYS = ["taskHistory"]

/** Secrets that earlier versions kept in plaintext global state. */
const LEGACY_PLAINTEXT_SECRET_KEYS = [
	"webSearchApiKey",
	"mimoApiKey",
	"mimoTokenPlanApiKey",
	"rooApiKey",
	"vertexJsonCredentials",
] as const satisfies readonly SecretStateKey[]

/** Secrets of a provider profile. Codebase index keys are set separately and not saved in profiles. */
const PROFILE_SECRET_KEYS = PROVIDER_SETTINGS_KEYS.filter(
	(key) => isSecretStateKey(key) && !(key in codebaseIndexProviderSchema.shape),
) as SecretStateKey[]

export const isPassThroughStateKey = (key: string) => PASS_THROUGH_STATE_KEYS.includes(key)

const globalSettingsExportSchema = globalSettingsSchema.omit({
	taskHistory: true,
	listApiConfigMeta: true,
	currentApiConfigName: true,
})

export class ContextProxy {
	private readonly originalContext: vscode.ExtensionContext

	private stateCache: GlobalState
	private secretCache: SecretState
	private _isInitialized = false

	constructor(context: vscode.ExtensionContext) {
		this.originalContext = context
		this.stateCache = {}
		this.secretCache = {}
		this._isInitialized = false
	}

	public get isInitialized() {
		return this._isInitialized
	}

	public async initialize() {
		for (const key of GLOBAL_STATE_KEYS) {
			try {
				// Revert to original assignment
				this.stateCache[key] = this.originalContext.globalState.get(key)
			} catch (error) {
				logger.error("ContextProxy", `Error loading global ${key}: ${getErrorMessage(error)}`)
			}
		}

		const promises = [
			...SECRET_STATE_KEYS.map(async (key) => {
				try {
					this.secretCache[key] = await this.originalContext.secrets.get(key)
				} catch (error) {
					logger.error("ContextProxy", `Error loading secret ${key}: ${getErrorMessage(error)}`)
				}
			}),
			...GLOBAL_SECRET_KEYS.map(async (key) => {
				try {
					this.secretCache[key] = await this.originalContext.secrets.get(key)
				} catch (error) {
					logger.error("ContextProxy", `Error loading global secret ${key}: ${getErrorMessage(error)}`)
				}
			}),
		]

		await Promise.all(promises)
		for (const key of LEGACY_PLAINTEXT_SECRET_KEYS) {
			await this.migratePlaintextSecret(key)
		}

		// Migration: Check for old nested image generation settings and migrate them
		await this.migrateImageGenerationSettings()

		// Migration: Sanitize invalid/removed API providers
		await this.migrateInvalidApiProvider()

		// Migration: Move legacy customCondensingPrompt to customSupportPrompts
		await this.migrateLegacyCondensingPrompt()

		// Migration: Clear old default condensing prompt so users get the improved v2 default
		await this.migrateOldDefaultCondensingPrompt()

		// Schedule periodic secret cache refresh to pick up credential rotations.
		// Without this, rotated API keys would require an extension restart.
		// A reset initializes again, so replace the previous timer.
		clearInterval(this.secretRefreshInterval)
		this.secretRefreshInterval = setInterval(async () => {
			for (const key of [...SECRET_STATE_KEYS, ...GLOBAL_SECRET_KEYS]) {
				try {
					this.secretCache[key] = await this.originalContext.secrets.get(key)
				} catch (error) {
					// A single unavailable key must not stop the remaining secrets
					// from refreshing; retain a diagnostic trail for locked keyrings.
					logger.debug("ContextProxy", `Failed to refresh secret ${key}`, error)
				}
			}
		}, TIMING.SECRET_REFRESH_INTERVAL_MS)

		this._isInitialized = true
	}

	private async migratePlaintextSecret(key: (typeof LEGACY_PLAINTEXT_SECRET_KEYS)[number]): Promise<void> {
		try {
			const legacyKey = this.originalContext.globalState.get<string>(key)
			if (legacyKey === undefined) return
			const storedKey = await this.originalContext.secrets.get(key)
			if (storedKey !== undefined) this.secretCache[key] = storedKey
			if (legacyKey && storedKey === undefined) {
				await this.originalContext.secrets.store(key, legacyKey)
				this.secretCache[key] = legacyKey
			}
			await this.originalContext.globalState.update(key, undefined)
		} catch (error) {
			logger.warn("ContextProxy", `Cannot migrate ${key} to secret storage; will retry on restart`, error)
		}
	}

	/**
	 * Migrates the legacy customCondensingPrompt to the new customSupportPrompts structure
	 * and removes the legacy field.
	 *
	 * Note: Only true customizations are migrated. If the legacy prompt equals the default,
	 * we skip the migration to avoid pinning users to an old default if the default changes.
	 */
	/**
	 * Migration version marker stored in globalState.
	 * Incremented atomically after each successful migration step.
	 * On startup, migrations at or below this version are skipped.
	 */
	private static readonly MIGRATION_VERSION_KEY = "__migration_version__"

	// eslint-disable-next-line @typescript-eslint/require-await
	private async getMigrationVersion(): Promise<number> {
		return this.originalContext.globalState.get<number>(ContextProxy.MIGRATION_VERSION_KEY) ?? 0
	}

	private async setMigrationVersion(version: number): Promise<void> {
		await this.originalContext.globalState.update(ContextProxy.MIGRATION_VERSION_KEY, version)
	}

	private async migrateLegacyCondensingPrompt() {
		try {
			const legacyPrompt = this.originalContext.globalState.get<string>("customCondensingPrompt")
			if (legacyPrompt) {
				const currentSupportPrompts =
					this.originalContext.globalState.get<Record<string, string>>("customSupportPrompts") || {}

				// Only migrate if:
				// 1. The new location doesn't already have a value
				// 2. The legacy prompt is a true customization (not equal to the default)
				// This prevents pinning users to an old default if the default prompt changes.
				const isCustomized = legacyPrompt.trim() !== supportPrompt.default["CONDENSE"]!.trim()
				if (!currentSupportPrompts.CONDENSE && isCustomized) {
					logger.info(
						"ContextProxy",
						"Migrating customized legacy customCondensingPrompt to customSupportPrompts",
					)
					const updatedPrompts = { ...currentSupportPrompts, CONDENSE: legacyPrompt }
					await this.originalContext.globalState.update("customSupportPrompts", updatedPrompts)
					this.stateCache.customSupportPrompts = updatedPrompts
				} else if (!isCustomized) {
					logger.info(
						"ContextProxy",
						"Skipping migration: legacy customCondensingPrompt equals the default prompt",
					)
				}

				// Always remove the legacy field
				await this.originalContext.globalState.update("customCondensingPrompt", undefined)
				this.stateCache.customCondensingPrompt = undefined
			}
		} catch (error) {
			logger.error("ContextProxy", `Error during customCondensingPrompt migration: ${getErrorMessage(error)}`)
		}
	}

	/**
	 * Clears the old v1 default condensing prompt from customSupportPrompts.CONDENSE if present.
	 *
	 * Before PR #10873 "Intelligent Context Condensation v2", the default condensing prompt was
	 * a simpler 6-section format. Users who had this old default saved in their settings would
	 * be stuck with it instead of getting the improved v2 default (which includes analysis tags,
	 * error tracking, all user messages, and better task continuity).
	 *
	 * This migration uses fingerprinting to detect the old v1 default - checking for key
	 * identifying phrases unique to v1 and absence of v2-specific features. This is more
	 * lenient than exact matching and handles whitespace variations.
	 */
	private async migrateOldDefaultCondensingPrompt() {
		try {
			const currentSupportPrompts =
				this.originalContext.globalState.get<Record<string, string>>("customSupportPrompts") || {}

			const savedCondensePrompt = currentSupportPrompts.CONDENSE

			if (savedCondensePrompt && this.isOldV1DefaultCondensePrompt(savedCondensePrompt)) {
				logger.info(
					"ContextProxy",
					"Clearing old v1 default condensing prompt from customSupportPrompts.CONDENSE - user will now get the improved v2 default",
				)

				// Remove the CONDENSE key from customSupportPrompts
				const { CONDENSE: _, ...remainingPrompts } = currentSupportPrompts
				const updatedPrompts = Object.keys(remainingPrompts).length > 0 ? remainingPrompts : undefined

				await this.originalContext.globalState.update("customSupportPrompts", updatedPrompts)
				this.stateCache.customSupportPrompts = updatedPrompts
			}
		} catch (error) {
			logger.error(
				"ContextProxy",
				`Error during old default condensing prompt migration: ${getErrorMessage(error)}`,
			)
		}
	}

	/**
	 * Detects if a prompt is the old v1 default condensing prompt using fingerprinting.
	 * This is more lenient than exact matching - it checks for key identifying phrases
	 * unique to v1 and absence of v2-specific features.
	 *
	 * V1 characteristics:
	 * - Exactly 6 numbered sections (1-6)
	 * - Contains specific section headers like "Previous Conversation", "Current Work", etc.
	 * - Does NOT contain v2-specific features like "<analysis>", "SYSTEM OPERATION", etc.
	 */
	private isOldV1DefaultCondensePrompt(prompt: string): boolean {
		// Key phrases unique to the v1 default (must ALL be present)
		const v1RequiredPhrases = [
			"Your task is to create a detailed summary of the conversation so far",
			"1. Previous Conversation:",
			"2. Current Work:",
			"3. Key Technical Concepts:",
			"4. Relevant Files and Code:",
			"5. Problem Solving:",
			"6. Pending Tasks and Next Steps:",
			"Output only the summary of the conversation so far",
		]

		// V2-specific features (if ANY are present, this is NOT v1 default)
		const v2Features = [
			"<analysis>",
			"SYSTEM OPERATION",
			"Errors and fixes",
			"All user messages",
			"7.", // v2 has more than 6 sections
			"8.",
			"9.",
		]

		// Check that all v1 required phrases are present
		const hasAllV1Phrases = v1RequiredPhrases.every((phrase) => prompt.toLowerCase().includes(phrase.toLowerCase()))

		// Check that no v2 features are present
		const hasNoV2Features = v2Features.every((feature) => !prompt.toLowerCase().includes(feature.toLowerCase()))

		return hasAllV1Phrases && hasNoV2Features
	}

	/**
	 * Migrates invalid apiProvider values by clearing them from storage.
	 * Retired providers are preserved so users can keep historical configuration.
	 */
	private async migrateInvalidApiProvider() {
		try {
			const apiProvider = this.stateCache.apiProvider
			const isKnownProvider =
				typeof apiProvider === "string" && (isProviderName(apiProvider) || isRetiredProvider(apiProvider))

			if (apiProvider !== undefined && !isKnownProvider) {
				logger.info(
					"ContextProxy",
					`[ContextProxy] Found invalid provider "${apiProvider}" in storage - clearing it`,
				)
				// Clear the invalid provider from both cache and storage
				this.stateCache.apiProvider = undefined
				await this.originalContext.globalState.update("apiProvider", undefined)
			}
		} catch (error) {
			logger.error("ContextProxy", `Error during invalid API provider migration: ${getErrorMessage(error)}`)
		}
	}

	/**
	 * Migrates old nested openRouterImageGenerationSettings to the new flattened structure
	 */
	private async migrateImageGenerationSettings() {
		try {
			// Check if there's an old nested structure
			const oldNestedSettings = this.originalContext.globalState.get<Record<string, unknown>>(
				"openRouterImageGenerationSettings",
			)

			if (oldNestedSettings && typeof oldNestedSettings === "object") {
				logger.info("ContextProxy", "Migrating old nested image generation settings to flattened structure")

				// Migrate the API key if it exists and we don't already have one
				const oldApiKey = oldNestedSettings.openRouterApiKey
				if (typeof oldApiKey === "string" && oldApiKey && !this.secretCache.openRouterImageApiKey) {
					await this.originalContext.secrets.store("openRouterImageApiKey", oldApiKey)
					this.secretCache.openRouterImageApiKey = oldApiKey
					logger.info("ContextProxy", "Migrated openRouterImageApiKey to secrets")
				}

				// Migrate the selected model if it exists and we don't already have one
				const oldSelectedModel = oldNestedSettings.selectedModel
				if (
					typeof oldSelectedModel === "string" &&
					oldSelectedModel &&
					!this.stateCache.openRouterImageGenerationSelectedModel
				) {
					await this.originalContext.globalState.update(
						"openRouterImageGenerationSelectedModel",
						oldSelectedModel,
					)
					this.stateCache.openRouterImageGenerationSelectedModel = oldSelectedModel
					logger.info("ContextProxy", "Migrated openRouterImageGenerationSelectedModel to global state")
				}

				// Clean up the old nested structure
				await this.originalContext.globalState.update("openRouterImageGenerationSettings", undefined)
				logger.info("ContextProxy", "Removed old nested openRouterImageGenerationSettings")
			}
		} catch (error) {
			logger.error("ContextProxy", `Error during image generation settings migration: ${getErrorMessage(error)}`)
		}
	}

	public get extensionUri() {
		return this.originalContext.extensionUri
	}

	public get extensionPath() {
		return this.originalContext.extensionPath
	}

	public get globalStorageUri() {
		return this.originalContext.globalStorageUri
	}

	public get logUri() {
		return this.originalContext.logUri
	}

	public get extension() {
		return this.originalContext.extension
	}

	public get extensionMode() {
		return this.originalContext.extensionMode
	}

	/**
	 * ExtensionContext.globalState
	 * https://code.visualstudio.com/api/references/vscode-api#ExtensionContext.globalState
	 */

	getGlobalState<K extends GlobalStateKey>(key: K): GlobalState[K]
	getGlobalState<K extends GlobalStateKey>(key: K, defaultValue: GlobalState[K]): GlobalState[K]
	getGlobalState<K extends GlobalStateKey>(key: K, defaultValue?: GlobalState[K]): GlobalState[K] {
		if (isPassThroughStateKey(key)) {
			const value = this.originalContext.globalState.get<GlobalState[K]>(key)
			return value === undefined || value === null ? defaultValue : value
		}

		const value = this.stateCache[key]
		return value !== undefined ? value : defaultValue
	}

	updateGlobalState<K extends GlobalStateKey>(key: K, value: GlobalState[K]) {
		if (isPassThroughStateKey(key)) {
			return this.originalContext.globalState.update(key, value)
		}

		this.stateCache[key] = value
		return this.originalContext.globalState.update(key, value)
	}

	private getAllGlobalState(): GlobalState {
		return Object.fromEntries(GLOBAL_STATE_KEYS.map((key) => [key, this.getGlobalState(key)]))
	}

	/**
	 * ExtensionContext.secrets
	 * https://code.visualstudio.com/api/references/vscode-api#ExtensionContext.secrets
	 */

	getSecret(key: SecretStateKey) {
		return this.secretCache[key]
	}

	storeSecret(key: SecretStateKey, value?: string) {
		// Update cache.
		this.secretCache[key] = value

		// Write directly to context.
		return value === undefined
			? this.originalContext.secrets.delete(key)
			: this.originalContext.secrets.store(key, value)
	}

	/**
	 * Refresh secrets from storage and update cache
	 * This is useful when you need to ensure the cache has the latest values
	 */
	async refreshSecrets(): Promise<void> {
		const promises = [
			...SECRET_STATE_KEYS.map(async (key) => {
				try {
					this.secretCache[key] = await this.originalContext.secrets.get(key)
				} catch (error) {
					logger.error("ContextProxy", `Error refreshing secret ${key}: ${getErrorMessage(error)}`)
				}
			}),
			...GLOBAL_SECRET_KEYS.map(async (key) => {
				try {
					this.secretCache[key] = await this.originalContext.secrets.get(key)
				} catch (error) {
					logger.error("ContextProxy", `Error refreshing global secret ${key}: ${getErrorMessage(error)}`)
				}
			}),
		]
		await Promise.all(promises)
	}

	private getAllSecretState(): SecretState {
		return Object.fromEntries([
			...SECRET_STATE_KEYS.map((key) => [key, this.getSecret(key as SecretStateKey)]),
			...GLOBAL_SECRET_KEYS.map((key) => [key, this.getSecret(key as SecretStateKey)]),
		])
	}

	/**
	 * GlobalSettings
	 */

	public getGlobalSettings(): GlobalSettings {
		const values = this.getValues()

		try {
			return globalSettingsSchema.parse(values)
		} catch (error) {
			logger.debug("ContextProxy", "Global settings schema validation failed", error)
			if (error instanceof ZodError) {
				TelemetryService.instance.captureSchemaValidationError({ schemaName: "GlobalSettings", error })
			}

			return GLOBAL_SETTINGS_KEYS.reduce((acc, key) => ({ ...acc, [key]: values[key] }), {} as GlobalSettings)
		}
	}

	/**
	 * ProviderSettings
	 */

	public getProviderSettings(): ProviderSettings {
		const values = this.getValues()

		// Sanitize invalid/removed apiProvider values before parsing
		// This handles cases where a user had a provider selected that was later removed
		// from the extension (e.g., "glama"). We sanitize here to avoid repeated
		// schema validation errors that can cause infinite loops in telemetry.
		const sanitizedValues = this.sanitizeProviderValues(values)
		const fallbackProvider = this.readFallbackProviderSecrets()
		const mergedValues = fallbackProvider ? { ...sanitizedValues, fallbackProvider } : sanitizedValues

		try {
			return providerSettingsSchema.parse(mergedValues)
		} catch (error) {
			logger.debug("ContextProxy", "Provider settings schema validation failed", error)
			if (error instanceof ZodError) {
				TelemetryService.instance.captureSchemaValidationError({ schemaName: "ProviderSettings", error })
			}

			return PROVIDER_SETTINGS_KEYS.reduce(
				(acc, key) => ({ ...acc, [key]: mergedValues[key] }),
				{} as ProviderSettings,
			)
		}
	}

	/**
	 * Sanitizes provider values by resetting invalid apiProvider values.
	 * Active and retired providers are preserved.
	 */
	private sanitizeProviderValues(values: NJUST_AISettings): NJUST_AISettings {
		// Remove legacy Claude Code CLI wrapper keys that may still exist in global state.
		// These keys were used by a removed local CLI runner and are no longer part of ProviderSettings.
		const legacyKeys = ["claudeCodePath", "claudeCodeMaxOutputTokens"] as const

		let sanitizedValues = values
		for (const key of legacyKeys) {
			if (key in sanitizedValues) {
				const copy = { ...sanitizedValues } as Record<string, unknown>
				delete copy[key as string]
				sanitizedValues = copy as NJUST_AISettings
			}
		}

		const isKnownProvider =
			typeof values.apiProvider === "string" &&
			(isProviderName(values.apiProvider) || isRetiredProvider(values.apiProvider))

		if (values.apiProvider !== undefined && !isKnownProvider) {
			logger.info(
				"ContextProxy",
				`[ContextProxy] Sanitizing invalid provider "${values.apiProvider}" - resetting to undefined`,
			)
			// Return a new values object without the invalid apiProvider
			const { apiProvider: _apiProvider, ...restValues } = sanitizedValues
			return restValues as NJUST_AISettings
		}
		return sanitizedValues
	}

	public async setProviderSettings(values: ProviderSettings) {
		// Explicitly clear out any old API configuration values before that
		// might not be present in the new configuration.
		// If a value is not present in the new configuration, then it is assumed
		// that the setting's value should be `undefined` and therefore we
		// need to remove it from the state cache if it exists.

		// Ensure openAiHeaders is always an object even when empty
		// This is critical for proper serialization/deserialization through IPC
		if (values.openAiHeaders !== undefined) {
			// Check if it's empty or null
			if (!values.openAiHeaders || Object.keys(values.openAiHeaders).length === 0) {
				values.openAiHeaders = {}
			}
		}

		await this.setValues({
			...PROVIDER_SETTINGS_KEYS.filter((key) => !isSecretStateKey(key))
				.filter((key) => this.stateCache[key] !== undefined)
				.reduce((acc, key) => ({ ...acc, [key]: undefined }), {} as ProviderSettings),
			// Otherwise the key of the previous profile would be sent to the server of the new one. A stored
			// key can be missing in the cache, when reading it failed or another window has just saved it.
			...Object.fromEntries(PROFILE_SECRET_KEYS.map((key) => [key, undefined])),
			...values,
		})

		// The fallback is stored under its own key, so a profile without one must clear it explicitly.
		if (!values.fallbackProvider) {
			await this.storeSecret("fallbackProviderSecrets", undefined)
		}
	}

	/**
	 * NJUST_AISettings
	 */

	public async setValue<K extends NJUST_AISettingsKey>(key: K, value: NJUST_AISettings[K]) {
		// The fallback profile embeds API keys; keep it in SecretStorage and purge
		// any plaintext copy written by earlier versions.
		if (key === "fallbackProvider") {
			await this.storeFallbackProviderSecrets(value as ProviderSettings["fallbackProvider"])
			return this.updateGlobalState("fallbackProvider", undefined)
		}
		return isSecretStateKey(key)
			? this.storeSecret(key as SecretStateKey, value as string)
			: this.updateGlobalState(key as GlobalStateKey, value)
	}

	private async storeFallbackProviderSecrets(value: ProviderSettings["fallbackProvider"]): Promise<void> {
		try {
			await this.storeSecret("fallbackProviderSecrets", value ? JSON.stringify(value) : undefined)
		} catch (error) {
			logger.error("ContextProxy", "Failed to persist fallback provider settings in SecretStorage", error)
			throw error
		}
	}

	/** Read the fallback profile back from SecretStorage; corrupt blobs are ignored. */
	private readFallbackProviderSecrets(): ProviderSettings["fallbackProvider"] | undefined {
		const raw = this.getSecret("fallbackProviderSecrets")
		if (!raw) return undefined
		try {
			const parsed: unknown = JSON.parse(raw)
			return typeof parsed === "object" && parsed !== null
				? (parsed as ProviderSettings["fallbackProvider"])
				: undefined
		} catch (error) {
			logger.error("ContextProxy", "Ignoring corrupt fallback provider settings in SecretStorage", error)
			return undefined
		}
	}

	public getValue<K extends NJUST_AISettingsKey>(key: K): NJUST_AISettings[K] {
		return isSecretStateKey(key)
			? (this.getSecret(key as SecretStateKey) as NJUST_AISettings[K])
			: (this.getGlobalState(key as GlobalStateKey) as NJUST_AISettings[K])
	}

	public getValues(): NJUST_AISettings {
		const globalState = this.getAllGlobalState()
		const secretState = this.getAllSecretState()

		// Simply merge all states - no nested secrets to handle
		return { ...globalState, ...secretState }
	}

	public async setValues(values: NJUST_AISettings) {
		const entries = Object.entries(values) as [NJUST_AISettingsKey, NJUST_AISettings[NJUST_AISettingsKey]][]
		const results = await Promise.allSettled(entries.map(([key, value]) => this.setValue(key, value)))
		for (const [index, result] of results.entries()) {
			if (result.status === "rejected") {
				logger.error("ContextProxy", `Failed to set value for key "${entries[index]![0]}"`, result.reason)
			}
		}
	}

	/**
	 * Import / Export
	 */

	// eslint-disable-next-line @typescript-eslint/require-await
	public async export(): Promise<GlobalSettings | undefined> {
		try {
			const globalSettings = globalSettingsExportSchema.parse(this.getValues())

			// Exports should only contain global settings, so this skips project custom modes (those exist in the .roomode folder)
			globalSettings.customModes = globalSettings.customModes?.filter((mode) => mode.source === "global")

			return Object.fromEntries(Object.entries(globalSettings).filter(([_, value]) => value !== undefined))
		} catch (error) {
			logger.debug("ContextProxy", "Global settings export schema validation failed", error)
			if (error instanceof ZodError) {
				TelemetryService.instance.captureSchemaValidationError({ schemaName: "GlobalSettings", error })
			}

			return undefined
		}
	}

	/**
	 * Resets all global state, secrets, and in-memory caches.
	 * This clears all data from both the in-memory caches and the VSCode storage.
	 * @returns A promise that resolves when all reset operations are complete
	 */
	public async resetAllState() {
		// Clear in-memory caches
		this.stateCache = {}
		this.secretCache = {}

		const operations = [
			// These legacy fields are no longer in GLOBAL_STATE_KEYS, but can survive failed migration.
			...LEGACY_PLAINTEXT_SECRET_KEYS.map((key) => this.originalContext.globalState.update(key, undefined)),
			...GLOBAL_STATE_KEYS.map((key) => this.originalContext.globalState.update(key, undefined)),
			...SECRET_STATE_KEYS.map((key) => this.originalContext.secrets.delete(key)),
			...GLOBAL_SECRET_KEYS.map((key) => this.originalContext.secrets.delete(key)),
		]
		const results = await Promise.allSettled(operations)
		const failures: unknown[] = []
		for (const result of results) {
			if (result.status === "rejected") {
				logger.error("ContextProxy", "Failed to reset state", result.reason)
				failures.push(result.reason)
			}
		}
		if (failures.length)
			throw new AggregateError(failures, "State reset was incomplete; retry before reinitializing")

		await this.initialize()
	}

	private static _instance: ContextProxy | null = null

	static get instance() {
		if (!this._instance) {
			throw new Error("ContextProxy not initialized")
		}

		return this._instance
	}

	static async getInstance(context: vscode.ExtensionContext) {
		if (this._instance) {
			return this._instance
		}

		this._instance = new ContextProxy(context)
		await this._instance.initialize()

		return this._instance
	}

	private secretRefreshInterval: ReturnType<typeof setInterval> | undefined
	private isDisposed = false

	dispose(): void {
		if (this.isDisposed) {
			return
		}
		this.isDisposed = true
		if (this.secretRefreshInterval) {
			clearInterval(this.secretRefreshInterval)
			this.secretRefreshInterval = undefined
		}
		ContextProxy._instance = null
	}
}
