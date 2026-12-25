// npx vitest run src/api/providers/__tests__/anthropic-vertex-request.test.ts

import { GoogleAuth } from "google-auth-library"

import { AnthropicVertexHandler } from "../anthropic-vertex"

// Uses the real SDKs: they rewrite the request for Vertex, which only works when their versions match.
describe("AnthropicVertexHandler requests", () => {
	const fetchMock = vi.fn()

	beforeEach(() => {
		vi.stubGlobal("fetch", fetchMock)
		const authClient = {
			projectId: "test-project",
			getRequestHeaders: async () => new Headers({ authorization: "Bearer test-token" }),
		}
		vi.spyOn(GoogleAuth.prototype, "getClient").mockResolvedValue(authClient as never)
	})

	afterEach(() => {
		vi.unstubAllGlobals()
		vi.restoreAllMocks()
		fetchMock.mockReset()
	})

	const createHandler = () =>
		new AnthropicVertexHandler({
			apiModelId: "claude-3-5-sonnet-v2@20241022",
			vertexProjectId: "test-project",
			vertexRegion: "us-east5",
		})

	const modelUrl =
		"https://us-east5-aiplatform.googleapis.com/v1/projects/test-project/locations/us-east5/publishers/anthropic/models/claude-3-5-sonnet-v2@20241022"

	const expectVertexRequest = (url: string) => {
		expect(fetchMock).toHaveBeenCalledOnce()
		const [requestUrl, init] = fetchMock.mock.calls[0]!
		expect(String(requestUrl)).toBe(url)
		expect(new Headers(init.headers).get("authorization")).toBe("Bearer test-token")
		const body = JSON.parse(init.body)
		expect(body.anthropic_version).toBe("vertex-2023-10-16")
		expect(body).not.toHaveProperty("model")
	}

	it("sends single prompts to the authenticated Vertex model endpoint", async () => {
		fetchMock.mockResolvedValue(Response.json({ content: [{ type: "text", text: "hi" }] }))

		await expect(createHandler().completePrompt("hello")).resolves.toBe("hi")

		expectVertexRequest(`${modelUrl}:rawPredict`)
	})

	it("streams messages from the authenticated Vertex model endpoint", async () => {
		const event = {
			type: "content_block_start",
			index: 0,
			content_block: { type: "text", text: "hi" },
		}
		fetchMock.mockResolvedValue(
			new Response(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`, {
				headers: { "content-type": "text/event-stream" },
			}),
		)

		const chunks = []
		for await (const chunk of createHandler().createMessage("system", [{ role: "user", content: "hello" }])) {
			chunks.push(chunk)
		}

		expect(chunks).toContainEqual({ type: "text", text: "hi" })
		expectVertexRequest(`${modelUrl}:streamRawPredict`)
	})
})
