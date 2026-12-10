import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import os from "os"
import path from "path"
import * as fs from "fs/promises"
import { LongTermMemoryService } from "../LongTermMemoryService"
import { MemoryEmbeddingAdapter } from "../MemoryEmbeddingAdapter"
import { MemoryStoreCorruptError } from "../storePersistence"
import { safeWriteJson } from "../../../../utils/safeWriteJson"
import type { IEmbedder } from "../../../code-index/interfaces/embedder"
import type { ApiHandler } from "../../../../api"
import { asMock } from "../../../../__tests__/helpers/asMock"

vi.mock("../../../../utils/safeWriteJson", () => ({
	safeWriteJson: vi.fn().mockResolvedValue(undefined),
}))

function makeEmbedder(): MemoryEmbeddingAdapter {
	const e: IEmbedder = {
		createEmbeddings: vi.fn().mockResolvedValue({ embeddings: [[0.6, 0.8]] }),
		validateConfiguration: vi.fn().mockResolvedValue({ valid: true }),
		get embedderInfo() {
			return { name: "openai" as const }
		},
	}
	return new MemoryEmbeddingAdapter(e)
}

function makeApi(responseJson: string): ApiHandler {
	const stream = (async function* () {
		yield { type: "text" as const, text: responseJson }
	})()
	return asMock<ApiHandler>({
		createMessage: vi.fn().mockReturnValue(stream),
		getModel: vi.fn().mockReturnValue({ id: "gpt-4o", info: {} }),
	})
}

describe("LongTermMemoryService", () => {
	let svc: LongTermMemoryService
	let tmpDir: string

	beforeEach(async () => {
		tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "memrl-ltm-"))
		const ruleJson = JSON.stringify([
			{
				topic: "Testing strategy",
				rule: "Always write unit tests first.",
				examples: ["write test then code"],
				confidence: 0.9,
			},
		])
		svc = new LongTermMemoryService(tmpDir, makeEmbedder(), makeApi(ruleJson))
	})

	afterEach(async () => {
		await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
	})

	it("starts with no rules", () => {
		expect(svc.getRules()).toHaveLength(0)
	})

	it("distill adds rules from LLM response", async () => {
		await svc.distill([
			{
				id: "ep1",
				intent: "write tests",
				embedding: [0.6, 0.8],
				stmSummary: "wrote tests",
				qValue: 0.9,
				updateCount: 1,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			},
		])
		expect(svc.getRules().length).toBeGreaterThan(0)
		expect(svc.getRules()[0].topic).toBe("Testing strategy")
	})

	it("retrieve returns rules above threshold", async () => {
		await svc.distill([
			{
				id: "ep1",
				intent: "write tests",
				embedding: [0.6, 0.8],
				stmSummary: "summary",
				qValue: 0.9,
				updateCount: 1,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			},
		])
		const results = await svc.retrieve("write tests")
		expect(results.length).toBeGreaterThan(0)
	})

	it("markUsed increments useCount", async () => {
		// markUsed reloads inside the write queue, so rules must be on disk.
		vi.mocked(safeWriteJson).mockImplementation(async (file: string, data: unknown) => {
			await fs.mkdir(path.dirname(file), { recursive: true })
			await fs.writeFile(file, JSON.stringify(data), "utf8")
		})
		await svc.distill([
			{
				id: "ep1",
				intent: "test",
				embedding: [0.6, 0.8],
				stmSummary: "s",
				qValue: 0.9,
				updateCount: 1,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			},
		])
		const rules = svc.getRules()
		expect(rules.length).toBeGreaterThan(0)
		const ruleId = rules[0].id
		await svc.markUsed([ruleId])
		expect(svc.getRules().find((r) => r.id === ruleId)?.useCount).toBe(1)
	})

	it("refuses to overwrite a corrupt store", async () => {
		const filePath = path.join(tmpDir, ".njust_ai", "memories", "ltm_rules.json")
		await fs.mkdir(path.dirname(filePath), { recursive: true })
		await fs.writeFile(filePath, "{not valid json", "utf8")

		const corrupt = new LongTermMemoryService(tmpDir, makeEmbedder(), makeApi("[]"))
		await expect(corrupt.markUsed(["missing"])).rejects.toThrow(MemoryStoreCorruptError)
		expect(await fs.readFile(filePath, "utf8")).toBe("{not valid json")
	})

	it("treats a structurally invalid store as corrupt", async () => {
		const filePath = path.join(tmpDir, ".njust_ai", "memories", "ltm_rules.json")
		await fs.mkdir(path.dirname(filePath), { recursive: true })
		await fs.writeFile(filePath, JSON.stringify({ rules: "not-an-array" }), "utf8")

		const corrupt = new LongTermMemoryService(tmpDir, makeEmbedder(), makeApi("[]"))
		await expect(corrupt.retrieve("anything")).rejects.toThrow(MemoryStoreCorruptError)
	})

	it("serializes writes from two instances without losing rules", async () => {
		vi.mocked(safeWriteJson).mockImplementation(async (file: string, data: unknown) => {
			await fs.mkdir(path.dirname(file), { recursive: true })
			await fs.writeFile(file, JSON.stringify(data), "utf8")
		})
		const filePath = path.join(tmpDir, ".njust_ai", "memories", "ltm_rules.json")

		const makeTopicEmbedder = (): MemoryEmbeddingAdapter => {
			const embedder: IEmbedder = {
				createEmbeddings: vi.fn().mockImplementation(async (texts: string[]) => ({
					embeddings: texts.map((text) => (text.includes("Rule A") ? [1, 0] : [0, 1])),
				})),
				validateConfiguration: vi.fn().mockResolvedValue({ valid: true }),
				get embedderInfo() {
					return { name: "openai" as const }
				},
			}
			return new MemoryEmbeddingAdapter(embedder)
		}
		const ruleResponse = (topic: string) =>
			JSON.stringify([{ topic, rule: `${topic} body`, examples: [], confidence: 0.9 }])
		const episode = {
			id: "ep1",
			intent: "x",
			embedding: [0.6, 0.8],
			stmSummary: "s",
			qValue: 0.9,
			updateCount: 1,
			createdAt: Date.now(),
			updatedAt: Date.now(),
		}
		const svcA = new LongTermMemoryService(tmpDir, makeTopicEmbedder(), makeApi(ruleResponse("Rule A")))
		const svcB = new LongTermMemoryService(tmpDir, makeTopicEmbedder(), makeApi(ruleResponse("Rule B")))

		await Promise.all([svcA.distill([episode]), svcB.distill([episode])])

		const stored = JSON.parse(await fs.readFile(filePath, "utf8"))
		expect(stored.rules.map((r: { topic: string }) => r.topic).sort()).toEqual(["Rule A", "Rule B"])
	})
})
