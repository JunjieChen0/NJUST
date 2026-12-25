import { CodeIndexSearchService } from "../search-service"
import { CodeIndexStateManager } from "../state-manager"

vi.mock("vscode", () => ({
	EventEmitter: class {
		event = vi.fn()
		fire = vi.fn()
		dispose = vi.fn()
	},
}))

describe("CodeIndexSearchService", () => {
	it("stays usable after one failed search", async () => {
		const state = new CodeIndexStateManager()
		state.setSystemState("Indexed")
		const createEmbeddings = vi
			.fn()
			.mockRejectedValueOnce(new Error("network down"))
			.mockResolvedValue({ embeddings: [[1, 2]] })
		const service = new CodeIndexSearchService(
			{ isFeatureEnabled: true, isFeatureConfigured: true, currentModelDimension: 2 } as never,
			state,
			{ createEmbeddings } as never,
			{ search: vi.fn().mockResolvedValue([]) } as never,
		)

		await expect(service.searchIndex("query")).rejects.toThrow("network down")
		await expect(service.searchIndex("query")).resolves.toEqual([])
	})
})
