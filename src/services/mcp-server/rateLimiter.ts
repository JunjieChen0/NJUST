// ── Token-bucket rate limiter (no external deps) ──────────────────────────

export class RateLimiter {
	private tokens: number
	private lastRefill: number

	constructor(
		private maxTokens: number,
		private refillRate: number,
	) {
		this.tokens = maxTokens
		this.lastRefill = Date.now()
	}

	tryConsume(): boolean {
		const now = Date.now()
		const elapsed = (now - this.lastRefill) / 1000
		this.tokens = Math.min(this.maxTokens, this.tokens + elapsed * this.refillRate)
		this.lastRefill = now
		if (this.tokens >= 1) {
			this.tokens--
			return true
		}
		return false
	}
}

/**
 * Per-IP rate limiter with automatic entry expiration.
 * Each IP gets an independent token bucket. Stale entries (no activity
 * for {@link IP_ENTRY_TTL_MS}) are pruned periodically to prevent
 * unbounded memory growth from scanning attacks.
 */
export class PerIpRateLimiter {
	private buckets = new Map<string, { limiter: RateLimiter; lastSeen: number }>()
	private cleanupTimer: ReturnType<typeof setInterval> | null = null

	constructor(
		private maxTokens: number,
		private refillRate: number,
	) {
		// Prune stale entries every 10 minutes
		this.cleanupTimer = setInterval(() => this.pruneStale(), 10 * 60 * 1000)
		// Allow the timer to not prevent process exit
		if (this.cleanupTimer && typeof this.cleanupTimer === "object" && "unref" in this.cleanupTimer) {
			this.cleanupTimer.unref()
		}
	}

	tryConsume(ip: string): boolean {
		let entry = this.buckets.get(ip)
		if (!entry) {
			entry = { limiter: new RateLimiter(this.maxTokens, this.refillRate), lastSeen: Date.now() }
			this.buckets.set(ip, entry)
		}
		entry.lastSeen = Date.now()
		return entry.limiter.tryConsume()
	}

	private pruneStale(): void {
		const now = Date.now()
		for (const [ip, entry] of this.buckets) {
			if (now - entry.lastSeen > IP_ENTRY_TTL_MS) {
				this.buckets.delete(ip)
			}
		}
	}

	dispose(): void {
		if (this.cleanupTimer) {
			clearInterval(this.cleanupTimer)
			this.cleanupTimer = null
		}
		this.buckets.clear()
	}
}

const IP_ENTRY_TTL_MS = 30 * 60 * 1000 // 30 minutes — align with session idle TTL
