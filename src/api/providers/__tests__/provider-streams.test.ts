// Runs the real SDKs against a stubbed fetch, so requests and streams go through the same code as in production.
import type { ApiHandlerOptions } from "../../../shared/api"
import { NativeToolCallParser } from "../../../core/assistant-message/NativeToolCallParser"
import { openAiCodexOAuthManager } from "../../../integrations/openai-codex/oauth"
import { convertAnthropicMessageToGemini } from "../../transform/gemini-format"
import { getModelParams } from "../../transform/model-params"
import type { ApiStream, ApiStreamChunk } from "../../transform/stream"
import type { ApiHandlerCreateMessageMetadata } from "../../types"
import { LiteLLMHandler } from "../lite-llm"
import { LmStudioHandler } from "../lm-studio"
import { MistralHandler } from "../mistral"
import { NativeOllamaHandler } from "../native-ollama"
import { OpenAiHandler } from "../openai"
import { OpenAiCodexHandler } from "../openai-codex"
import { OpenAiNativeHandler } from "../openai-native"
import { OpenRouterHandler } from "../openrouter"
import { QwenCodeHandler } from "../qwen-code"
import { RequestyHandler } from "../requesty"
import { UnboundHandler } from "../unbound"
import { VercelAiGatewayHandler } from "../vercel-ai-gateway"
import { ZAiHandler } from "../zai"

vi.mock("../fetchers/modelCache", () => ({
	getModels: vi.fn().mockResolvedValue({}),
	getModelsFromCache: vi.fn().mockReturnValue(undefined),
	peekProviderCatalog: vi.fn().mockReturnValue(undefined),
}))
vi.mock("../fetchers/modelEndpointCache", () => ({ getModelEndpoints: vi.fn().mockResolvedValue({}) }))
vi.mock("../fetchers/ollama", () => ({ getOllamaModels: vi.fn().mockResolvedValue({}) }))

type Event = Record<string, unknown>
type Handler = {
	createMessage(system: string, messages: [], metadata?: ApiHandlerCreateMessageMetadata): ApiStream
}

const sse = (events: Event[]) =>
	new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n", {
		headers: { "content-type": "text/event-stream" },
	})

const chat = (...deltas: Event[]) =>
	sse([
		...deltas.map((delta) => ({ choices: [{ index: 0, delta }] })),
		{
			choices: [],
			usage: { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 4 } },
		},
	])

const collect = async (stream: ApiStream) => {
	const chunks: ApiStreamChunk[] = []
	for await (const chunk of stream) chunks.push(chunk)
	return chunks
}

const joined = (chunks: ApiStreamChunk[], type: "text" | "reasoning") =>
	chunks.map((chunk) => (chunk.type === type ? chunk.text : "")).join("")

const run = (handler: Handler, metadata?: Partial<ApiHandlerCreateMessageMetadata>) =>
	collect(handler.createMessage("system", [], { taskId: "task", ...metadata }))

const toolCallParser = new NativeToolCallParser()

describe("provider streams", () => {
	const fetchMock = vi.fn()
	const sentBody = () => JSON.parse(String(fetchMock.mock.calls[0]![1].body)) as Event

	beforeEach(() => {
		fetchMock.mockReset()
		vi.stubGlobal("fetch", fetchMock)
		vi.spyOn(openAiCodexOAuthManager, "getAccessToken").mockResolvedValue("token")
		vi.spyOn(openAiCodexOAuthManager, "getAccountId").mockResolvedValue("account")
	})

	afterEach(() => {
		vi.unstubAllGlobals()
		vi.restoreAllMocks()
	})

	describe.each([
		["OpenAI", () => new OpenAiNativeHandler({ openAiNativeApiKey: "k", apiModelId: "gpt-5.1" })],
		["Codex", () => new OpenAiCodexHandler({ apiModelId: "gpt-5.1-codex" })],
	])("%s Responses API", (_name, create) => {
		it("keeps the arguments of parallel tool calls apart", async () => {
			const call = (index: number, name: string, args: string) => [
				{
					type: "response.output_item.added",
					output_index: index,
					item: { type: "function_call", id: `fc_${index}`, call_id: `call_${index}`, name, arguments: "" },
				},
				{
					type: "response.function_call_arguments.delta",
					output_index: index,
					item_id: `fc_${index}`,
					delta: args,
				},
			]
			fetchMock.mockImplementation(async () =>
				sse([
					...call(1, "read_file", '{"path":"a"}'),
					...call(2, "list_files", '{"path":"b"}'),
					{ type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1 } } },
				]),
			)

			const parser = new NativeToolCallParser()
			const args: Record<string, string> = {}
			for (const chunk of await run(create())) {
				if (chunk.type !== "tool_call_partial") continue
				for (const event of parser.processRawChunk(chunk)) {
					if (event.type === "tool_call_delta") args[event.id] = (args[event.id] ?? "") + event.delta
				}
			}

			expect(args).toEqual({ call_1: '{"path":"a"}', call_2: '{"path":"b"}' })
		})

		it("reports a failed response once instead of ending silently", async () => {
			fetchMock.mockImplementation(async () =>
				sse([{ type: "response.failed", response: { error: { message: "model overloaded" } } }]),
			)

			await expect(run(create())).rejects.toThrow(/model overloaded|responseFailed/)
			expect(fetchMock).toHaveBeenCalledTimes(1)
		})

		it("counts the tokens of a response cut off by the output limit", async () => {
			fetchMock.mockImplementation(async () =>
				sse([
					{ type: "response.output_text.delta", delta: "partial" },
					{ type: "response.incomplete", response: { usage: { input_tokens: 7, output_tokens: 9 } } },
				]),
			)

			expect(await run(create())).toContainEqual(expect.objectContaining({ type: "usage", outputTokens: 9 }))
		})
	})

	describe("Qwen Code", () => {
		const create = () =>
			new QwenCodeHandler({
				toolCallParser,
				qwenCodeOauthCreds: JSON.stringify({
					access_token: "a",
					refresh_token: "r",
					token_type: "Bearer",
					expiry_date: Date.now() + 3_600_000,
				}),
			} as ApiHandlerOptions)

		it("keeps repeated pieces of text", async () => {
			fetchMock.mockImplementation(async () => chat({ content: "1" }, { content: "1" }, { content: "10" }))
			expect(joined(await run(create()), "text")).toBe("1110")
		})

		it("recognizes thinking that spans several chunks", async () => {
			fetchMock.mockImplementation(async () =>
				chat({ content: "<think>first" }, { content: " second" }, { content: "</think>answer" }),
			)
			const chunks = await run(create())
			expect(joined(chunks, "reasoning")).toBe("first second")
			expect(joined(chunks, "text")).toBe("answer")
		})
	})

	describe("Ollama", () => {
		const create = () => new NativeOllamaHandler({ ollamaModelId: "qwen3" })
		const lines = (...messages: Event[]) =>
			new Response(
				messages
					.map((message) => JSON.stringify({ message, done: message === messages.at(-1) }) + "\n")
					.join(""),
			)

		it("gives every tool call its own id across requests and shows thinking", async () => {
			fetchMock.mockImplementation(async () =>
				lines(
					{ role: "assistant", content: "", thinking: "hmm" },
					{ role: "assistant", content: "", tool_calls: [{ function: { name: "read", arguments: {} } }] },
				),
			)
			const handler = create()
			const [first, second] = [await run(handler), await run(handler)]
			const id = (chunks: ApiStreamChunk[]) => chunks.flatMap((c) => (c.type === "tool_call_partial" ? c.id : []))

			expect(joined(first, "reasoning")).toBe("hmm")
			expect(id(first)).toHaveLength(1)
			expect(id(first)).not.toEqual(id(second))
		})

		it("stops waiting for a loading model when the task is cancelled", async () => {
			fetchMock.mockImplementation(
				(_url, { signal }: RequestInit) =>
					new Promise((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason))),
			)
			const controller = new AbortController()
			const result = run(create(), { signal: controller.signal })
			await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
			controller.abort(new Error("cancelled"))

			await expect(result).rejects.toThrow("cancelled")
		})
	})

	it.each<[string, () => Handler]>([
		["LiteLLM", () => new LiteLLMHandler({ litellmApiKey: "k", litellmModelId: "m" })],
		["Requesty", () => new RequestyHandler({ requestyApiKey: "k", requestyModelId: "m" })],
		["Unbound", () => new UnboundHandler({ unboundApiKey: "k", unboundModelId: "m" })],
		["Vercel", () => new VercelAiGatewayHandler({ vercelAiGatewayApiKey: "k", vercelAiGatewayModelId: "m" })],
		["Z.ai", () => new ZAiHandler({ zaiApiKey: "k", apiModelId: "glm-4.7" })],
	])("%s cancels the request with the task", async (_name, create) => {
		fetchMock.mockImplementation(
			(_url, init: RequestInit) =>
				new Promise((_resolve, reject) =>
					init.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))),
				),
		)
		const controller = new AbortController()
		const result = run(create(), { signal: controller.signal })
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
		controller.abort()

		await expect(result).rejects.toThrow(/abort/i)
	})

	it("keeps the HTTP status of LiteLLM errors, which decides whether to retry", async () => {
		fetchMock.mockImplementation(async () => Response.json({ error: { message: "bad key" } }, { status: 401 }))
		await expect(run(new LiteLLMHandler({ litellmApiKey: "k", litellmModelId: "m" }))).rejects.toMatchObject({
			status: 401,
		})
	})

	it.each<[string, () => Handler]>([
		["LiteLLM", () => new LiteLLMHandler({ litellmApiKey: "k", litellmModelId: "m" })],
		["LM Studio", () => new LmStudioHandler({ lmStudioModelId: "m", toolCallParser })],
	])("%s shows separate reasoning content", async (_name, create) => {
		fetchMock.mockImplementation(async () => chat({ reasoning_content: "why" }, { content: "answer" }))
		expect(joined(await run(create()), "reasoning")).toBe("why")
	})

	it.each([
		["LiteLLM", () => new LiteLLMHandler({ litellmBaseUrl: "http://localhost:4000", litellmModelId: "m" })],
		["LM Studio", () => new LmStudioHandler({ lmStudioModelId: "m" })],
	])("ignores empty reasoning from %s", async (_name, create) => {
		fetchMock.mockImplementation(async () =>
			chat({ content: "a", reasoning_content: "" }, { content: "b", reasoning_content: "" }),
		)
		expect((await run(create())).filter(({ type }) => type === "reasoning")).toEqual([])
	})

	it.each([
		[
			[0, 0],
			["call_a", "call_b"],
			[0, 1],
		],
		[
			[1, 0],
			["call_b", "call_a"],
			[1, 0],
		],
	])("numbers Mistral tool calls %j within one chunk", async (indexes, ids, expected) => {
		const toolCalls = indexes.map((index, i) => ({ index, id: ids[i], function: { name: "f", arguments: "{}" } }))
		fetchMock.mockImplementation(async () =>
			sse([
				{
					id: "1",
					model: "m",
					choices: [{ index: 0, delta: { tool_calls: toolCalls }, finish_reason: null }],
				},
			]),
		)
		const chunks = await run(new MistralHandler({ mistralApiKey: "k" }))
		expect(chunks.flatMap((chunk) => (chunk.type === "tool_call_partial" ? [chunk.index] : []))).toEqual(expected)
	})

	it("keeps Mistral tool calls apart when they arrive in separate chunks", async () => {
		const call = (index: number) => ({
			index: 0,
			delta: { tool_calls: [{ index, id: `call${index}`, function: { name: "read", arguments: { n: index } } }] },
			finish_reason: null,
		})
		const chunk = (index: number) => ({ id: "x", model: "m", choices: [call(index)] })
		fetchMock.mockImplementation(async () => sse([chunk(0), chunk(1)]))

		const calls = (await run(new MistralHandler({ mistralApiKey: "k" }))).filter(
			(c) => c.type === "tool_call_partial",
		)
		expect(calls).toMatchObject([
			{ index: 0, id: "call0", arguments: '{"n":0}' },
			{ index: 1, id: "call1", arguments: '{"n":1}' },
		])
	})

	describe("OpenAI compatible", () => {
		const create = (openAiModelId: string) => new OpenAiHandler({ openAiApiKey: "k", openAiModelId })

		it.each([
			["doubao1.5-pro", "system"],
			["o3-mini", "developer"],
			["openai/o4-mini", "developer"],
		])("treats %s as its own model family", async (modelId, role) => {
			fetchMock.mockImplementation(async () => chat({ content: "hi" }))
			await run(create(modelId))
			expect((sentBody().messages as Event[])[0]!.role).toBe(role)
		})

		it.each(["gpt-4o", "o3-mini"])("reports cached tokens for %s", async (modelId) => {
			fetchMock.mockImplementation(async () => chat({ content: "hi" }))
			expect(await run(create(modelId))).toContainEqual(expect.objectContaining({ cacheReadTokens: 4 }))
		})
	})

	it("enables prompt caching for Claude models newer than the built-in OpenRouter list", async () => {
		fetchMock.mockImplementation(async () => chat({ content: "hi" }))
		await run(new OpenRouterHandler({ openRouterApiKey: "k", openRouterModelId: "anthropic/claude-opus-9" }))
		expect(JSON.stringify(sentBody().messages)).toContain("cache_control")
	})

	it.each(["openai", "openrouter", "anthropic"] as const)(
		"sends no temperature to Claude models that reject it (%s format)",
		(format) => {
			const params = getModelParams({
				format: format as "openai",
				modelId: "anthropic/claude-opus-4.8",
				model: { contextWindow: 200_000, supportsPromptCache: true },
				settings: { modelTemperature: 0.5 },
				defaultTemperature: 0,
			})
			expect(params.temperature).toBeUndefined()
		},
	)

	it("answers a Gemini tool call whose result is empty", () => {
		const [message] = convertAnthropicMessageToGemini(
			{ role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "" }] },
			{ toolIdToName: new Map([["t", "read"]]) },
		)
		expect(message!.parts).toEqual([
			{ functionResponse: { name: "read", response: { name: "read", content: "" } } },
		])
	})
})
