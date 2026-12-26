import { z } from "zod"

/**
 * ReasoningEffort
 */

export const reasoningEfforts = ["low", "medium", "high"] as const

export const reasoningEffortsSchema = z.enum(reasoningEfforts)

export type ReasoningEffort = z.infer<typeof reasoningEffortsSchema>

/**
 * ReasoningEffortWithMinimal
 */

export const reasoningEffortWithMinimalSchema = z.union([reasoningEffortsSchema, z.literal("minimal")])

export type ReasoningEffortWithMinimal = z.infer<typeof reasoningEffortWithMinimalSchema>

/**
 * Extended Reasoning Effort (includes "none" and "minimal")
 * Note: "disable" is a UI/control value, not a value sent as effort
 */
export const reasoningEffortsExtended = ["none", "minimal", "low", "medium", "high", "xhigh"] as const

export const reasoningEffortExtendedSchema = z.enum(reasoningEffortsExtended)

export type ReasoningEffortExtended = z.infer<typeof reasoningEffortExtendedSchema>

/**
 * Reasoning Effort user setting (includes "disable")
 */
export const reasoningEffortSettingValues = ["disable", "none", "minimal", "low", "medium", "high", "xhigh"] as const
export const reasoningEffortSettingSchema = z.enum(reasoningEffortSettingValues)

/**
 * Verbosity
 */

export const verbosityLevels = ["low", "medium", "high"] as const

export const verbosityLevelsSchema = z.enum(verbosityLevels)

export type VerbosityLevel = z.infer<typeof verbosityLevelsSchema>

/**
 * Service tiers (OpenAI Responses API)
 */
export const serviceTiers = ["default", "flex", "priority"] as const
export const serviceTierSchema = z.enum(serviceTiers)
export type ServiceTier = z.infer<typeof serviceTierSchema>

/**
 * ModelParameter
 */

export const modelParameters = ["max_tokens", "temperature", "reasoning", "include_reasoning"] as const

export const modelParametersSchema = z.enum(modelParameters)

export type ModelParameter = z.infer<typeof modelParametersSchema>

export const isModelParameter = (value: string): value is ModelParameter =>
	modelParameters.includes(value as ModelParameter)

/**
 * ModelInfo
 */

export const modelInfoSchema = z.object({
	maxTokens: z.number().nullish(),
	maxThinkingTokens: z.number().nullish(),
	contextWindow: z.number(),
	metadataSource: z.enum(["api", "builtin", "estimated"]).optional(),
	estimatedFields: z.array(z.string()).optional(),
	pricingUnknown: z.boolean().optional(),
	supportsImages: z.boolean().optional(),
	supportsPromptCache: z.boolean(),
	// Optional default prompt cache retention policy for providers that support it.
	// When set to "24h", extended prompt caching will be requested; when omitted
	// or set to "in_memory", the default in‑memory cache is used.
	promptCacheRetention: z.enum(["in_memory", "24h"]).optional(),
	// Capability flag to indicate whether the model supports an output verbosity parameter
	supportsVerbosity: z.boolean().optional(),
	supportsReasoningBudget: z.boolean().optional(),
	// Capability flag to indicate whether the model supports simple on/off binary reasoning
	supportsReasoningBinary: z.boolean().optional(),
	// Capability flag to indicate whether the model supports temperature parameter
	supportsTemperature: z.boolean().optional(),
	defaultTemperature: z.number().optional(),
	requiredReasoningBudget: z.boolean().optional(),
	supportsReasoningEffort: z
		.union([z.boolean(), z.array(z.enum(["disable", "none", "minimal", "low", "medium", "high", "xhigh"]))])
		.optional(),
	requiredReasoningEffort: z.boolean().optional(),
	preserveReasoning: z.boolean().optional(),
	supportedParameters: z.array(modelParametersSchema).optional(),
	inputPrice: z.number().optional(),
	outputPrice: z.number().optional(),
	cacheWritesPrice: z.number().optional(),
	cacheReadsPrice: z.number().optional(),
	longContextPricing: z
		.object({
			thresholdTokens: z.number(),
			inputPriceMultiplier: z.number().optional(),
			outputPriceMultiplier: z.number().optional(),
			cacheWritesPriceMultiplier: z.number().optional(),
			cacheReadsPriceMultiplier: z.number().optional(),
			appliesToServiceTiers: z.array(serviceTierSchema).optional(),
		})
		.optional(),
	description: z.string().optional(),
	// Default effort value for models that support reasoning effort
	reasoningEffort: reasoningEffortExtendedSchema.optional(),
	minTokensPerCachePoint: z.number().optional(),
	maxCachePoints: z.number().optional(),
	cachableFields: z.array(z.string()).optional(),
	// Flag to indicate if the model is deprecated and should not be used
	deprecated: z.boolean().optional(),
	// Flag to indicate if the model should hide vendor/company identity in responses
	isStealthModel: z.boolean().optional(),
	// Flag to indicate if the model is free (no cost)
	isFree: z.boolean().optional(),
	// Exclude specific native tools from being available (only applies to native protocol)
	// These tools will be removed from the set of tools available to the model
	excludedTools: z.array(z.string()).optional(),
	// Include specific native tools (only applies to native protocol)
	// These tools will be added if they belong to an allowed group in the current mode
	// Cannot force-add tools from groups the mode doesn't allow
	includedTools: z.array(z.string()).optional(),
	/**
	 * Service tiers with pricing information.
	 * Each tier can have a name (for OpenAI service tiers) and pricing overrides.
	 * The top-level input/output/cache* fields represent the default/standard tier.
	 */
	tiers: z
		.array(
			z.object({
				name: serviceTierSchema.optional(), // Service tier name (flex, priority, etc.)
				contextWindow: z.number(),
				inputPrice: z.number().optional(),
				outputPrice: z.number().optional(),
				cacheWritesPrice: z.number().optional(),
				cacheReadsPrice: z.number().optional(),
			}),
		)
		.optional(),
})

export type ModelInfo = z.infer<typeof modelInfoSchema>

export type ModelRecord = Record<string, ModelInfo>

export type RouterProvider =
	| "openai"
	| "openrouter"
	| "vercel-ai-gateway"
	| "litellm"
	| "requesty"
	| "njust-ai"
	| "unbound"
	| "ollama"
	| "lmstudio"
	| "deepseek"
	| "gemini"
	| "anthropic"
	| "openai-native"
	| "mistral"
	| "xai"
	| "qwen"
	| "moonshot"
	| "glm"
	| "minimax"
	| "fireworks"
	| "sambanova"
	| "baseten"
	| "doubao"
	| "mimo"
	| "mimo-token-plan"

export type RouterModels = Partial<Record<RouterProvider, ModelRecord>>

export interface ModelCatalogStatus {
	configFingerprint: string
	source: "api" | "disk-cache" | "stale-disk-cache" | "hardcoded-fallback" | "legacy-cache"
	fetchedAt?: number
	stale: boolean
	refreshError?: "empty" | "unauthorized" | "unsupported" | "unavailable" | "invalid_response"
}

export const unknownCatalogModelInfo: ModelInfo = {
	// The system prompt and the tools alone need about 13,000 tokens. With a small window the task would
	// condense its context after every request and forget what it did; a real limit is noticed by its error.
	contextWindow: 128_000,
	maxTokens: 8192,
	supportsPromptCache: false,
	metadataSource: "estimated",
	estimatedFields: ["contextWindow", "maxTokens", "supportsPromptCache"],
	pricingUnknown: true,
}

/** List APIs often omit metadata. Omitted facts never overwrite exact curated model data. */
export function mergeCatalogModelInfo(builtin?: ModelInfo, dynamic?: ModelInfo): ModelInfo {
	if (!dynamic) return builtin ?? unknownCatalogModelInfo
	const facts = Object.fromEntries(
		Object.entries(dynamic).filter(
			([key, value]) => value !== undefined && key !== "source" && !dynamic.estimatedFields?.includes(key),
		),
	)
	return {
		...(builtin ?? unknownCatalogModelInfo),
		...facts,
		metadataSource: dynamic.metadataSource ?? "api",
		estimatedFields: (builtin
			? (builtin.estimatedFields ?? [])
			: (dynamic.estimatedFields ?? unknownCatalogModelInfo.estimatedFields ?? [])
		).filter((field) => !(field in facts)),
		pricingUnknown: builtin ? builtin.inputPrice === undefined || builtin.outputPrice === undefined : true,
	}
}

export const routerModelProviders: readonly RouterProvider[] = [
	"openai",
	"openrouter",
	"vercel-ai-gateway",
	"litellm",
	"requesty",
	"njust-ai",
	"unbound",
	"ollama",
	"lmstudio",
	"deepseek",
	"gemini",
	"anthropic",
	"openai-native",
	"mistral",
	"xai",
	"qwen",
	"moonshot",
	"glm",
	"minimax",
	"fireworks",
	"sambanova",
	"baseten",
	"doubao",
	"mimo",
	"mimo-token-plan",
]

export const isRouterModelProvider = (value: string): value is RouterProvider =>
	routerModelProviders.includes(value as RouterProvider)

/**
 * OpenAI-style usage metrics returned by most providers.
 *
 * Covers the union of fields accessed across all `processUsageMetrics`
 * implementations in the codebase.  Fields are intentionally optional so
 * that OpenAI SDK types like `CompletionUsage` can be passed without
 * explicit casting.
 */
export interface OpenAiUsageMetrics {
	prompt_tokens?: number
	completion_tokens?: number
	total_tokens?: number
	cache_creation_input_tokens?: number
	cache_read_input_tokens?: number
	cached_tokens?: number
	cache_write_tokens?: number
	cache_read_tokens?: number
	input_tokens?: number
	output_tokens?: number
	prompt_tokens_details?: {
		cache_write_tokens?: number
		cached_tokens?: number
		cache_miss_tokens?: number
		caching_tokens?: number
	}
	input_tokens_details?: {
		cached_tokens?: number
		cache_miss_tokens?: number
	}
	output_tokens_details?: {
		reasoning_tokens?: number
	}
	prompt_cache_miss_tokens?: number
	prompt_cache_hit_tokens?: number
}
