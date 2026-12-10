/**
 * LongTermMemoryService
 *
 * Manages RuleCard-based long-term memory.
 * LLM distillation converts recent episodic episodes into reusable rules.
 * Persisted to .njust_ai/memories/.
 */

import * as fs from "fs/promises"
import * as path from "path"
import { safeWriteJson } from "../../../utils/safeWriteJson"
import { logger } from "../../../shared/logger"
import type { ApiHandler } from "../../../api"
import { MemoryEmbeddingAdapter } from "./MemoryEmbeddingAdapter"
import { currentEmbedFingerprint } from "./memory-embedder"
import type { EpisodicEntry } from "./EpisodicMemoryService"
import { enqueueFileWrite, isEnoentError, MemoryStoreCorruptError } from "./storePersistence"
import {
	LAMBDA,
	LTM_DISTILL_BATCH,
	LTM_FILE,
	LTM_MAX_RULES,
	MEMRL_PRIMARY_DIR,
	SIM_THRESHOLD,
	TOP_K1,
	TOP_K2,
} from "./constants"

export interface RuleCard {
	id: string
	topic: string
	rule: string
	examples: string[]
	/** Confidence ∈ [0, 1] — updated via usage feedback */
	confidence: number
	useCount: number
	createdAt: number
	updatedAt: number
	/** Embedding of topic+rule for retrieval */
	embedding: number[]
}

interface LtmStore {
	rules: RuleCard[]
	/** Embedding-model fingerprint of the vectors stored here (see memory-embedder). */
	embedFingerprint?: string
}

export class LongTermMemoryService {
	private store: LtmStore = { rules: [] }
	private loaded = false

	constructor(
		private readonly workspaceDir: string,
		private embedder: MemoryEmbeddingAdapter,
		private api: ApiHandler,
	) {}

	/** Keep instances (and their queues/state) stable across task starts. */
	updateDependencies(embedder: MemoryEmbeddingAdapter, api: ApiHandler): void {
		this.embedder = embedder
		this.api = api
		// Re-validate the on-disk vector space on next access: a different
		// embedder must not mix old vectors with new query embeddings.
		this.loaded = false
	}

	// ── Persistence ────────────────────────────────────────────────────────────

	private get primaryPath(): string {
		return path.join(this.workspaceDir, MEMRL_PRIMARY_DIR, LTM_FILE)
	}

	async load(): Promise<void> {
		if (this.loaded) return
		const current = currentEmbedFingerprint()
		let raw: string
		try {
			raw = await fs.readFile(this.primaryPath, "utf-8")
		} catch (error) {
			if (isEnoentError(error)) {
				this.store = { rules: [], embedFingerprint: current }
				this.loaded = true
				return
			}
			// Unreadable store: never treat it as a cold start, or the next write
			// would silently replace the on-disk history.
			throw error
		}

		let parsed: LtmStore
		try {
			const json: unknown = JSON.parse(raw)
			if (typeof json !== "object" || json === null || !Array.isArray((json as LtmStore).rules)) {
				throw new Error("unexpected LTM store structure")
			}
			parsed = json as LtmStore
		} catch (error) {
			logger.error("MemRL", `LTM store is corrupt; refusing to overwrite ${this.primaryPath}`, error)
			throw new MemoryStoreCorruptError(this.primaryPath, error instanceof Error ? error.message : String(error))
		}

		if (parsed.embedFingerprint === current) {
			this.store = parsed
		} else {
			// Embedding model changed (or legacy un-fingerprinted store): RuleCard
			// embeddings are incompatible. Discard rather than mix vector spaces.
			logger.warn(
				"MemRL",
				`LTM store embedding model changed (${parsed.embedFingerprint ?? "unknown"} → ${current}); resetting store`,
			)
			this.store = { rules: [], embedFingerprint: current }
		}
		this.store.embedFingerprint = current
		this.loaded = true
	}

	/** Persist the current store. Callers must hold the per-file write queue. */
	private async persist(): Promise<void> {
		await safeWriteJson(this.primaryPath, this.store)
	}

	// ── Distillation (fire-and-forget from MemoryManager) ─────────────────────

	/**
	 * LLM-based distillation of recent episodic entries into RuleCards.
	 * This is called fire-and-forget; failures are logged at warn level.
	 */
	async distill(recentEpisodes: EpisodicEntry[]): Promise<void> {
		await this.load()

		if (recentEpisodes.length === 0) return

		try {
			const extracted = await this.extractRules(recentEpisodes)
			if (extracted.length === 0) return

			// Re-read inside the write queue so concurrent writers' rules survive,
			// then persist as one serialized read-modify-write.
			await enqueueFileWrite(this.primaryPath, async () => {
				this.loaded = false
				await this.load()

				for (const raw of extracted) {
					if (!raw.topic || !raw.rule) continue
					await this.upsertRule(raw)
				}

				// Prune if over limit
				if (this.store.rules.length > LTM_MAX_RULES) {
					// Keep highest-confidence rules
					this.store.rules.sort((a, b) => b.confidence - a.confidence)
					this.store.rules = this.store.rules.slice(0, LTM_MAX_RULES)
				}

				await this.persist()
			})
		} catch (err) {
			logger.warn("MemRL", "LTM distillation failed (best-effort)", err)
		}
	}

	private async extractRules(
		recentEpisodes: EpisodicEntry[],
	): Promise<Array<{ topic: string; rule: string; examples: string[]; confidence: number }>> {
		const episodeSummaries = recentEpisodes
			.slice(0, LTM_DISTILL_BATCH)
			.map(
				(e, i) =>
					`Episode ${i + 1}:\nIntent: ${e.intent}\nSummary: ${e.stmSummary}\nQ-value: ${e.qValue.toFixed(3)}`,
			)
			.join("\n\n")

		const prompt = `You are a memory distillation system. Analyze these agent episodes and extract generalizable rules.

${episodeSummaries}

Extract up to 5 distinct RuleCards from these episodes. Each RuleCard should capture a reusable strategy or lesson.
Respond with a JSON array only (no markdown), each element having:
- topic: string (short topic label, ≤ 10 words)
- rule: string (the actionable rule, 1-2 sentences)
- examples: string[] (1-2 short examples from the episodes)
- confidence: number (0.0-1.0, based on how consistently the rule appears)

Focus on high-Q episodes (Q ≥ 0.6) as positive examples.`

		let fullText = ""
		const stream = this.api.createMessage("You are a precise JSON generator. Output only valid JSON arrays.", [
			{ role: "user", content: [{ type: "text", text: prompt }] },
		])

		for await (const chunk of stream) {
			if (chunk.type === "text") {
				fullText += chunk.text
			}
		}

		// Parse LLM response
		const jsonMatch = fullText.match(/\[[\s\S]*\]/)
		if (!jsonMatch) return []

		return JSON.parse(jsonMatch[0]) as Array<{
			topic: string
			rule: string
			examples: string[]
			confidence: number
		}>
	}

	private async upsertRule(raw: {
		topic: string
		rule: string
		examples: string[]
		confidence: number
	}): Promise<void> {
		const text = `${raw.topic}: ${raw.rule}`
		const embedding = await this.embedder.embed(text)

		// Check for near-duplicate (sim ≥ 0.85)
		for (const existing of this.store.rules) {
			const sim = MemoryEmbeddingAdapter.cosineSim(embedding, existing.embedding)
			if (sim >= 0.85) {
				// Merge: take higher confidence, union examples
				existing.confidence = Math.max(existing.confidence, raw.confidence)
				const newExamples = raw.examples.filter((ex) => !existing.examples.includes(ex))
				existing.examples = [...existing.examples, ...newExamples].slice(0, 4)
				existing.updatedAt = Date.now()
				return
			}
		}

		// New rule
		const now = Date.now()
		this.store.rules.push({
			id: `ltm_${now}_${Math.random().toString(36).slice(2, 8)}`,
			topic: raw.topic,
			rule: raw.rule,
			examples: (raw.examples ?? []).slice(0, 4),
			confidence: Math.max(0, Math.min(1, raw.confidence)),
			useCount: 0,
			createdAt: now,
			updatedAt: now,
			embedding,
		})
	}

	// ── Retrieval ──────────────────────────────────────────────────────────────

	/**
	 * Two-phase retrieval for LTM rules (same algorithm as episodic).
	 */
	async retrieve(queryIntent: string): Promise<RuleCard[]> {
		await this.load()
		if (this.store.rules.length === 0) return []

		const queryVec = await this.embedder.embed(queryIntent)
		if (queryVec.length === 0) return []

		// Phase A
		const withSim = this.store.rules
			.map((rule) => ({
				rule,
				sim: MemoryEmbeddingAdapter.cosineSim(queryVec, rule.embedding),
			}))
			.filter((x) => x.sim >= SIM_THRESHOLD)
			.sort((a, b) => b.sim - a.sim)
			.slice(0, TOP_K1)

		if (withSim.length === 0) return []

		// Phase B: use confidence as Q-proxy
		const sims = withSim.map((x) => x.sim)
		const qVals = withSim.map((x) => x.rule.confidence)

		const simHat = MemoryEmbeddingAdapter.zScore(sims)
		const qHat = MemoryEmbeddingAdapter.zScore(qVals)

		const scored = withSim.map((x, i) => ({
			rule: x.rule,
			score: (1 - LAMBDA) * (simHat[i] ?? 0) + LAMBDA * (qHat[i] ?? 0),
		}))

		scored.sort((a, b) => b.score - a.score)

		return scored.slice(0, TOP_K2).map((x) => x.rule)
	}

	/** Increment useCount for retrieved rules. */
	async markUsed(ruleIds: string[]): Promise<void> {
		await this.load()
		await enqueueFileWrite(this.primaryPath, async () => {
			// Reload inside the queue so rules written by other instances are kept.
			this.loaded = false
			await this.load()

			let changed = false
			for (const rule of this.store.rules) {
				if (ruleIds.includes(rule.id)) {
					rule.useCount++
					rule.updatedAt = Date.now()
					changed = true
				}
			}
			if (changed) {
				await this.persist()
			}
		})
	}

	getRules(): readonly RuleCard[] {
		return this.store.rules
	}
}
