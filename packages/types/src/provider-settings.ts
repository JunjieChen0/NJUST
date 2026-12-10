import { z } from "zod"

import { modelInfoSchema, reasoningEffortSettingSchema, verbosityLevelsSchema, serviceTierSchema } from "./model.js"
import { codebaseIndexProviderSchema } from "./codebase-index.js"
/**
 * constants
 */

export const DEFAULT_CONSECUTIVE_MISTAKE_LIMIT = 3

/**
 * DynamicProvider
 *
 * Dynamic provider requires external API calls in order to get the model list.
 */

export const dynamicProviders = [
	"openrouter",
	"vercel-ai-gateway",
	"litellm",
	"requesty",
	"njust-ai",
	"unbound",
] as const

export type DynamicProvider = (typeof dynamicProviders)[number]

export const isDynamicProvider = (key: string): key is DynamicProvider =>
	dynamicProviders.includes(key as DynamicProvider)

/**
 * LocalProvider
 *
 * Local providers require localhost API calls in order to get the model list.
 */

export const localProviders = ["ollama", "lmstudio"] as const

export type LocalProvider = (typeof localProviders)[number]

export const isLocalProvider = (key: string): key is LocalProvider => localProviders.includes(key as LocalProvider)

/**
 * InternalProvider
 *
 * Internal providers require internal VSCode API calls in order to get the
 * model list.
 */

export const internalProviders = ["vscode-lm"] as const

export type InternalProvider = (typeof internalProviders)[number]

export const isInternalProvider = (key: string): key is InternalProvider =>
	internalProviders.includes(key as InternalProvider)

/**
 * CustomProvider
 *
 * Custom providers are completely configurable within NJUST_AI settings.
 */

export const customProviders = ["openai"] as const

export type CustomProvider = (typeof customProviders)[number]

export const isCustomProvider = (key: string): key is CustomProvider => customProviders.includes(key as CustomProvider)

/**
 * FauxProvider
 *
 * Faux providers do not make external inference calls and therefore do not have
 * model lists.
 */

export const fauxProviders = ["fake-ai"] as const

export type FauxProvider = (typeof fauxProviders)[number]

export const isFauxProvider = (key: string): key is FauxProvider => fauxProviders.includes(key as FauxProvider)

/**
 * ProviderName
 */

export const providerNames = [
	...dynamicProviders,
	...localProviders,
	...internalProviders,
	...customProviders,
	...fauxProviders,
	"anthropic",
	"bedrock",
	"baseten",
	"deepseek",
	"fireworks",
	"gemini",
	"gemini-cli",
	"mistral",
	"moonshot",
	"minimax",
	"qwen",
	"doubao",
	"glm",
	"openai-codex",
	"openai-native",
	"qwen-code",
	"njust-ai",
	"sambanova",
	"vertex",
	"xai",
	"zai",
	"mimo",
	"mimo-token-plan",
] as const

export const providerNamesSchema = z.enum(providerNames)

export type ProviderName = z.infer<typeof providerNamesSchema>

export const isProviderName = (key: unknown): key is ProviderName =>
	typeof key === "string" && providerNames.includes(key as ProviderName)

/**
 * RetiredProviderName
 */

export const retiredProviderNames = [
	"cerebras",
	"chutes",
	"deepinfra",
	"featherless",
	"groq",
	"huggingface",
	"io-intelligence",
] as const

export const retiredProviderNamesSchema = z.enum(retiredProviderNames)

export type RetiredProviderName = z.infer<typeof retiredProviderNamesSchema>

export const isRetiredProvider = (value: string): value is RetiredProviderName =>
	retiredProviderNames.includes(value as RetiredProviderName)

export const providerNamesWithRetiredSchema = z.union([providerNamesSchema, retiredProviderNamesSchema])

export type ProviderNameWithRetired = z.infer<typeof providerNamesWithRetiredSchema>

/**
 * ProviderSettingsEntry
 */

export const providerSettingsEntrySchema = z.object({
	id: z.string(),
	name: z.string(),
	apiProvider: providerNamesWithRetiredSchema.optional(),
	modelId: z.string().optional(),
})

export type ProviderSettingsEntry = z.infer<typeof providerSettingsEntrySchema>

/**
 * ProviderSettings
 */

const baseProviderSettingsSchema = z.object({
	includeMaxTokens: z.boolean().optional(),
	todoListEnabled: z.boolean().optional(),
	modelTemperature: z.number().nullish(),
	rateLimitSeconds: z.number().optional(),
	consecutiveMistakeLimit: z.number().min(0).optional(),

	// Model reasoning.
	enableReasoningEffort: z.boolean().optional(),
	reasoningEffort: reasoningEffortSettingSchema.optional(),
	modelMaxTokens: z.number().optional(),
	modelMaxThinkingTokens: z.number().optional(),

	// Model verbosity.
	verbosity: verbosityLevelsSchema.optional(),
})

// Several of the providers share common model config properties.
const apiModelIdProviderModelSchema = baseProviderSettingsSchema.extend({
	apiModelId: z.string().optional(),
})

const anthropicSchema = apiModelIdProviderModelSchema.extend({
	apiKey: z.string().optional(),
	anthropicBaseUrl: z.string().optional(),
	anthropicUseAuthToken: z.boolean().optional(),
	anthropicBeta1MContext: z.boolean().optional(), // Enable 'context-1m-2025-08-07' beta for 1M context window.
})

const openRouterSchema = baseProviderSettingsSchema.extend({
	openRouterApiKey: z.string().optional(),
	openRouterModelId: z.string().optional(),
	openRouterBaseUrl: z.string().optional(),
	openRouterSpecificProvider: z.string().optional(),
})

const bedrockSchema = apiModelIdProviderModelSchema.extend({
	awsAccessKey: z.string().optional(),
	awsSecretKey: z.string().optional(),
	awsSessionToken: z.string().optional(),
	awsRegion: z.string().optional(),
	awsUseCrossRegionInference: z.boolean().optional(),
	awsUseGlobalInference: z.boolean().optional(), // Enable Global Inference profile routing when supported
	awsUsePromptCache: z.boolean().optional(),
	awsProfile: z.string().optional(),
	awsUseProfile: z.boolean().optional(),
	awsApiKey: z.string().optional(),
	awsUseApiKey: z.boolean().optional(),
	awsCustomArn: z.string().optional(),
	awsModelContextWindow: z.number().optional(),
	awsBedrockEndpointEnabled: z.boolean().optional(),
	awsBedrockEndpoint: z.string().optional(),
	awsBedrock1MContext: z.boolean().optional(), // Enable 'context-1m-2025-08-07' beta for 1M context window.
	awsBedrockServiceTier: z.enum(["STANDARD", "FLEX", "PRIORITY"]).optional(), // AWS Bedrock service tier selection
})

const vertexSchema = apiModelIdProviderModelSchema.extend({
	vertexKeyFile: z.string().optional(),
	vertexJsonCredentials: z.string().optional(),
	vertexProjectId: z.string().optional(),
	vertexRegion: z.string().optional(),
	vertex1MContext: z.boolean().optional(), // Enable 'context-1m-2025-08-07' beta for 1M context window.
})

const openAiSchema = baseProviderSettingsSchema.extend({
	openAiBaseUrl: z.string().optional(),
	openAiApiKey: z.string().optional(),
	openAiR1FormatEnabled: z.boolean().optional(),
	openAiModelId: z.string().optional(),
	openAiCustomModelInfo: modelInfoSchema.nullish(),
	openAiUseAzure: z.boolean().optional(),
	azureApiVersion: z.string().optional(),
	openAiStreamingEnabled: z.boolean().optional(),
	openAiHostHeader: z.string().optional(), // Keep temporarily for backward compatibility during migration.
	openAiHeaders: z.record(z.string(), z.string()).optional(),
})

const ollamaSchema = baseProviderSettingsSchema.extend({
	ollamaModelId: z.string().optional(),
	ollamaBaseUrl: z.string().optional(),
	ollamaApiKey: z.string().optional(),
	ollamaNumCtx: z.number().int().min(128).optional(),
})

const vsCodeLmSchema = baseProviderSettingsSchema.extend({
	vsCodeLmModelSelector: z
		.object({
			vendor: z.string().optional(),
			family: z.string().optional(),
			version: z.string().optional(),
			id: z.string().optional(),
		})
		.optional(),
})

const lmStudioSchema = baseProviderSettingsSchema.extend({
	lmStudioModelId: z.string().optional(),
	lmStudioBaseUrl: z.string().optional(),
	lmStudioDraftModelId: z.string().optional(),
	lmStudioSpeculativeDecodingEnabled: z.boolean().optional(),
})

const geminiSchema = apiModelIdProviderModelSchema.extend({
	geminiApiKey: z.string().optional(),
	googleGeminiBaseUrl: z.string().optional(),
})

const geminiCliSchema = apiModelIdProviderModelSchema.extend({
	geminiCliOAuthPath: z.string().optional(),
	geminiCliProjectId: z.string().optional(),
})

const openAiCodexSchema = apiModelIdProviderModelSchema.extend({
	// No additional settings needed - uses OAuth authentication
})

const openAiNativeSchema = apiModelIdProviderModelSchema.extend({
	openAiNativeApiKey: z.string().optional(),
	openAiNativeBaseUrl: z.string().optional(),
	// OpenAI Responses API service tier for openai-native provider only.
	// UI should only expose this when the selected model supports flex/priority.
	openAiNativeServiceTier: serviceTierSchema.optional(),
})

const mistralSchema = apiModelIdProviderModelSchema.extend({
	mistralApiKey: z.string().optional(),
	mistralCodestralUrl: z.string().optional(),
})

const deepSeekSchema = apiModelIdProviderModelSchema.extend({
	deepSeekBaseUrl: z.string().optional(),
	deepSeekApiKey: z.string().optional(),
})

const moonshotSchema = apiModelIdProviderModelSchema.extend({
	moonshotBaseUrl: z
		.union([z.literal("https://api.moonshot.ai/v1"), z.literal("https://api.moonshot.cn/v1")])
		.optional(),
	moonshotApiKey: z.string().optional(),
})

const minimaxSchema = apiModelIdProviderModelSchema.extend({
	minimaxBaseUrl: z
		.union([z.literal("https://api.minimax.io/v1"), z.literal("https://api.minimaxi.com/v1")])
		.optional(),
	minimaxApiKey: z.string().optional(),
})

const qwenSchema = apiModelIdProviderModelSchema.extend({
	qwenApiKey: z.string().optional(),
	qwenBaseUrl: z.string().optional(),
})

const doubaoSchema = apiModelIdProviderModelSchema.extend({
	doubaoApiKey: z.string().optional(),
	doubaoBaseUrl: z.string().optional(),
})

const glmSchema = apiModelIdProviderModelSchema.extend({
	glmApiKey: z.string().optional(),
	glmBaseUrl: z.string().optional(),
})

const mimoSchema = apiModelIdProviderModelSchema.extend({
	mimoApiKey: z.string().optional(),
	mimoBaseUrl: z.string().optional(),
})

const mimoTokenPlanSchema = apiModelIdProviderModelSchema.extend({
	mimoTokenPlanApiKey: z.string().optional(),
})

const requestySchema = baseProviderSettingsSchema.extend({
	requestyBaseUrl: z.string().optional(),
	requestyApiKey: z.string().optional(),
	requestyModelId: z.string().optional(),
})

const unboundSchema = baseProviderSettingsSchema.extend({
	unboundApiKey: z.string().optional(),
	unboundModelId: z.string().optional(),
})

const fakeAiSchema = baseProviderSettingsSchema.extend({
	fakeAi: z.unknown().optional(),
})

const xaiSchema = apiModelIdProviderModelSchema.extend({
	xaiApiKey: z.string().optional(),
})

const litellmSchema = baseProviderSettingsSchema.extend({
	litellmBaseUrl: z.string().optional(),
	litellmApiKey: z.string().optional(),
	litellmModelId: z.string().optional(),
	litellmUsePromptCache: z.boolean().optional(),
})

const sambaNovaSchema = apiModelIdProviderModelSchema.extend({
	sambaNovaApiKey: z.string().optional(),
})

export const zaiApiLineSchema = z.enum(["international_coding", "china_coding", "international_api", "china_api"])

export type ZaiApiLine = z.infer<typeof zaiApiLineSchema>

const zaiSchema = apiModelIdProviderModelSchema.extend({
	zaiApiKey: z.string().optional(),
	zaiApiLine: zaiApiLineSchema.optional(),
})

const fireworksSchema = apiModelIdProviderModelSchema.extend({
	fireworksApiKey: z.string().optional(),
})

const qwenCodeSchema = apiModelIdProviderModelSchema.extend({
	qwenCodeOauthPath: z.string().optional(),
	qwenCodeOauthCreds: z.string().optional(),
})

const rooSchema = apiModelIdProviderModelSchema.extend({
	// Can use cloud authentication or provide an API key (cli).
	rooApiKey: z.string().optional(),
})

const vercelAiGatewaySchema = baseProviderSettingsSchema.extend({
	vercelAiGatewayApiKey: z.string().optional(),
	vercelAiGatewayModelId: z.string().optional(),
})

const basetenSchema = apiModelIdProviderModelSchema.extend({
	basetenApiKey: z.string().optional(),
})

const defaultSchema = z.object({
	apiProvider: z.undefined().optional(),
})

export const providerSettingsSchemaDiscriminated = z.union([
	z.discriminatedUnion("apiProvider", [
		anthropicSchema.extend({ apiProvider: z.literal("anthropic") }),
		openRouterSchema.extend({ apiProvider: z.literal("openrouter") }),
		bedrockSchema.extend({ apiProvider: z.literal("bedrock") }),
		vertexSchema.extend({ apiProvider: z.literal("vertex") }),
		openAiSchema.extend({ apiProvider: z.literal("openai") }),
		ollamaSchema.extend({ apiProvider: z.literal("ollama") }),
		vsCodeLmSchema.extend({ apiProvider: z.literal("vscode-lm") }),
		lmStudioSchema.extend({ apiProvider: z.literal("lmstudio") }),
		geminiSchema.extend({ apiProvider: z.literal("gemini") }),
		geminiCliSchema.extend({ apiProvider: z.literal("gemini-cli") }),
		openAiCodexSchema.extend({ apiProvider: z.literal("openai-codex") }),
		openAiNativeSchema.extend({ apiProvider: z.literal("openai-native") }),
		mistralSchema.extend({ apiProvider: z.literal("mistral") }),
		deepSeekSchema.extend({ apiProvider: z.literal("deepseek") }),
		moonshotSchema.extend({ apiProvider: z.literal("moonshot") }),
		minimaxSchema.extend({ apiProvider: z.literal("minimax") }),
		qwenSchema.extend({ apiProvider: z.literal("qwen") }),
		doubaoSchema.extend({ apiProvider: z.literal("doubao") }),
		glmSchema.extend({ apiProvider: z.literal("glm") }),
		mimoSchema.extend({ apiProvider: z.literal("mimo") }),
		mimoTokenPlanSchema.extend({ apiProvider: z.literal("mimo-token-plan") }),
		requestySchema.extend({ apiProvider: z.literal("requesty") }),
		unboundSchema.extend({ apiProvider: z.literal("unbound") }),
		fakeAiSchema.extend({ apiProvider: z.literal("fake-ai") }),
		xaiSchema.extend({ apiProvider: z.literal("xai") }),
		basetenSchema.extend({ apiProvider: z.literal("baseten") }),
		litellmSchema.extend({ apiProvider: z.literal("litellm") }),
		sambaNovaSchema.extend({ apiProvider: z.literal("sambanova") }),
		zaiSchema.extend({ apiProvider: z.literal("zai") }),
		fireworksSchema.extend({ apiProvider: z.literal("fireworks") }),
		qwenCodeSchema.extend({ apiProvider: z.literal("qwen-code") }),
		rooSchema.extend({ apiProvider: z.literal("njust-ai") }),
		vercelAiGatewaySchema.extend({ apiProvider: z.literal("vercel-ai-gateway") }),
	]),
	defaultSchema,
])

export const providerFallbackConfigSchema = z.object({
	/** Consecutive pre-stream failures before switching to the fallback profile (default 3). */
	maxFailuresBeforeFallback: z.number().int().min(1).max(10).optional(),
	/** Whether to surface a chat message when the model switches or the chain is exhausted. */
	notifyUser: z.boolean().optional(),
})

export type ProviderFallbackConfig = z.infer<typeof providerFallbackConfigSchema>

const providerSettingsBaseSchema = z.object({
	apiProvider: providerNamesWithRetiredSchema.optional(),
	...anthropicSchema.shape,
	...openRouterSchema.shape,
	...bedrockSchema.shape,
	...vertexSchema.shape,
	...openAiSchema.shape,
	...ollamaSchema.shape,
	...vsCodeLmSchema.shape,
	...lmStudioSchema.shape,
	...geminiSchema.shape,
	...geminiCliSchema.shape,
	...openAiCodexSchema.shape,
	...openAiNativeSchema.shape,
	...mistralSchema.shape,
	...deepSeekSchema.shape,
	...moonshotSchema.shape,
	...minimaxSchema.shape,
	...qwenSchema.shape,
	...doubaoSchema.shape,
	...glmSchema.shape,
	...mimoSchema.shape,
	...mimoTokenPlanSchema.shape,
	...requestySchema.shape,
	...unboundSchema.shape,
	...fakeAiSchema.shape,
	...xaiSchema.shape,
	...basetenSchema.shape,
	...litellmSchema.shape,
	...sambaNovaSchema.shape,
	...zaiSchema.shape,
	...fireworksSchema.shape,
	...qwenCodeSchema.shape,
	...rooSchema.shape,
	...vercelAiGatewaySchema.shape,
	...codebaseIndexProviderSchema.shape,
	/** When true, requests parallel native tool calls from OpenAI-compatible APIs (default off). */
	parallelToolCalls: z.boolean().optional(),
})

// The lazy callback cannot actually run before providerSettingsSchema is
// initialised (z.lazy defers it to parse time), so the self-reference is safe.
// Typed against the base shape: consumers see one fallback hop, while parsing
// still accepts arbitrary depth; buildApiHandler strips nesting when wiring.
const providerFallbackProviderSchema: z.ZodType<z.infer<typeof providerSettingsBaseSchema>> = z.lazy(
	() => providerSettingsSchema,
)

export const providerSettingsSchema = providerSettingsBaseSchema.extend({
	/** Optional fallback profile used after consecutive pre-stream failures. */
	fallbackProvider: providerFallbackProviderSchema.optional(),
	fallbackConfig: providerFallbackConfigSchema.optional(),
})

export type ProviderSettings = z.infer<typeof providerSettingsSchema>

/** Connection fields only: model selection changes do not invalidate the catalog. */
export function modelCatalogConnectionSettings(settings: ProviderSettings): ProviderSettings {
	const fields: Partial<Record<ProviderName, Array<keyof ProviderSettings>>> = {
		anthropic: ["apiKey", "anthropicBaseUrl", "anthropicUseAuthToken"],
		"openai-native": ["openAiNativeApiKey", "openAiNativeBaseUrl"],
		openai: ["openAiApiKey", "openAiBaseUrl", "openAiHeaders", "openAiUseAzure", "azureApiVersion"],
		gemini: ["geminiApiKey", "googleGeminiBaseUrl"],
		qwen: ["qwenApiKey", "qwenBaseUrl"],
		glm: ["glmApiKey", "glmBaseUrl"],
		moonshot: ["moonshotApiKey", "moonshotBaseUrl"],
		mimo: ["mimoApiKey", "mimoBaseUrl"],
		"mimo-token-plan": ["mimoTokenPlanApiKey"],
		deepseek: ["deepSeekApiKey", "deepSeekBaseUrl"],
		minimax: ["minimaxApiKey", "minimaxBaseUrl"],
		mistral: ["mistralApiKey", "mistralCodestralUrl"],
		xai: ["xaiApiKey"],
		fireworks: ["fireworksApiKey"],
		sambanova: ["sambaNovaApiKey"],
		baseten: ["basetenApiKey"],
		doubao: ["doubaoApiKey", "doubaoBaseUrl"],
		openrouter: ["openRouterApiKey", "openRouterBaseUrl"],
		requesty: ["requestyApiKey", "requestyBaseUrl"],
		unbound: ["unboundApiKey"],
		litellm: ["litellmApiKey", "litellmBaseUrl"],
		ollama: ["ollamaBaseUrl", "ollamaApiKey"],
		lmstudio: ["lmStudioBaseUrl"],
		"njust-ai": ["rooApiKey"],
	}
	const provider = settings.apiProvider
	const entries =
		provider && isProviderName(provider) ? (fields[provider] ?? []).map((key) => [key, settings[key]]) : []
	return {
		apiProvider: provider,
		...Object.fromEntries(entries),
		...(provider === "mistral"
			? { apiModelId: settings.apiModelId?.startsWith("codestral-") ? "codestral-" : undefined }
			: {}),
	}
}

export const providerSettingsWithIdSchema = providerSettingsSchema.extend({ id: z.string().optional() })

export const discriminatedProviderSettingsWithIdSchema = providerSettingsSchemaDiscriminated.and(
	z.object({
		id: z.string().optional(),
		fallbackProvider: providerFallbackProviderSchema.optional(),
		fallbackConfig: providerFallbackConfigSchema.optional(),
	}),
)

export type ProviderSettingsWithId = z.infer<typeof providerSettingsWithIdSchema>

export const PROVIDER_SETTINGS_KEYS = providerSettingsSchema.keyof().options

/**
 * ModelIdKey
 */

export const modelIdKeys = [
	"apiModelId",
	"openRouterModelId",
	"openAiModelId",
	"ollamaModelId",
	"lmStudioModelId",
	"lmStudioDraftModelId",
	"requestyModelId",
	"unboundModelId",
	"litellmModelId",
	"vercelAiGatewayModelId",
] as const satisfies readonly (keyof ProviderSettings)[]

export type ModelIdKey = (typeof modelIdKeys)[number]

export const getModelId = (settings: ProviderSettings): string | undefined => {
	const modelIdKey = modelIdKeys.find((key) => settings[key])
	return modelIdKey ? settings[modelIdKey] : undefined
}

/**
 * TypicalProvider
 */

export type TypicalProvider = Exclude<ProviderName, InternalProvider | CustomProvider | FauxProvider>

export const isTypicalProvider = (key: unknown): key is TypicalProvider =>
	isProviderName(key) && !isInternalProvider(key) && !isCustomProvider(key) && !isFauxProvider(key)

export const modelIdKeysByProvider: Record<TypicalProvider, ModelIdKey> = {
	anthropic: "apiModelId",
	openrouter: "openRouterModelId",
	bedrock: "apiModelId",
	vertex: "apiModelId",
	"openai-codex": "apiModelId",
	"openai-native": "apiModelId",
	ollama: "ollamaModelId",
	lmstudio: "lmStudioModelId",
	gemini: "apiModelId",
	"gemini-cli": "apiModelId",
	mistral: "apiModelId",
	moonshot: "apiModelId",
	minimax: "apiModelId",
	qwen: "apiModelId",
	doubao: "apiModelId",
	glm: "apiModelId",
	deepseek: "apiModelId",
	"qwen-code": "apiModelId",
	requesty: "requestyModelId",
	unbound: "unboundModelId",
	xai: "apiModelId",
	baseten: "apiModelId",
	litellm: "litellmModelId",
	sambanova: "apiModelId",
	zai: "apiModelId",
	fireworks: "apiModelId",
	"njust-ai": "apiModelId",
	"vercel-ai-gateway": "vercelAiGatewayModelId",
	mimo: "apiModelId",
	"mimo-token-plan": "apiModelId",
}

/**
 * ANTHROPIC_STYLE_PROVIDERS
 */

// Providers that use Anthropic-style API protocol.
export const ANTHROPIC_STYLE_PROVIDERS: ProviderName[] = ["anthropic", "bedrock", "minimax"]

export const getApiProtocol = (provider: ProviderName | undefined, modelId?: string): "anthropic" | "openai" => {
	if (provider && ANTHROPIC_STYLE_PROVIDERS.includes(provider)) {
		return "anthropic"
	}

	if (provider && provider === "vertex" && modelId && modelId.toLowerCase().includes("claude")) {
		return "anthropic"
	}

	// Vercel AI Gateway uses anthropic protocol for anthropic models.
	if (
		provider &&
		["vercel-ai-gateway", "njust-ai"].includes(provider) &&
		modelId &&
		modelId.toLowerCase().startsWith("anthropic/")
	) {
		return "anthropic"
	}

	return "openai"
}
