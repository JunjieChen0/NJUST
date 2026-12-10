import { TelemetryLogger } from "./TelemetryLogger.js"
import { TelemetryBatcher } from "./TelemetryBatcher.js"

export interface TelemetryEvent {
	name: string
	properties?: Record<string, any>
}

export interface TelemetryProperties {
	[key: string]: any
}

export type TelemetryPropertiesProvider = () => TelemetryProperties | Promise<TelemetryProperties>

/**
 * Optional off-box event consumer. Implementations receive only the same
 * allowlisted properties used by the local NDJSON logger; raw errors, message
 * bodies, paths and credentials are never forwarded by this service.
 */
export interface TelemetryClient {
	captureEvent(name: string, properties: Record<string, any>): void | Promise<void>
	flush?(): void | Promise<void>
}

export interface StaticAppProperties {
	[key: string]: any
}

export interface DynamicAppProperties {
	[key: string]: any
}

interface TelemetryInitOptions {
	serviceName?: string
	enableOtel?: boolean
	telemetryDir?: string
}

const ALLOWED_KEYS = new Set([
	"taskId",
	"mode",
	"tool",
	"provider",
	"model",
	"duration",
	"tokenUsage",
	"inputTokens",
	"outputTokens",
	"cacheReadTokens",
	"cacheWriteTokens",
	"isAutomatic",
	"hasCustomPrompt",
	"isSubtask",
	"attempts",
	"failures",
	"success",
	"error_type",
	"status_code",
	"event",
	// Activation performance (Task 2.1)
	"activationMs",
	"coldStart",
	// Performance aggregation (Task 2.2)
	"ttft",
	"e2e",
	"toolDuration",
	"errorCount",
	"compactions",
	"cacheHitRate",
])

function sanitize(props: Record<string, any> | undefined): Record<string, any> {
	if (!props) return {}
	const out: Record<string, any> = {}
	for (const [k, v] of Object.entries(props)) {
		if (ALLOWED_KEYS.has(k)) {
			out[k] = v
		}
	}
	return out
}

/**
 * Off-box consumers only receive this classification, never the raw message:
 * messages commonly embed prompts, file paths and credentials such as API keys.
 */
function errorTypeOf(error: unknown): string {
	if (typeof error === "string") return "Error"
	if (error && typeof error === "object") {
		const name = (error as { name?: unknown }).name
		if (typeof name === "string" && name.trim().length > 0) {
			return name.trim()
		}
	}
	return "Error"
}

export class TelemetryService {
	private static _instance: TelemetryService | undefined

	private batcher: TelemetryBatcher | null = null
	private otelEnabled = false
	private otelInitStarted = false
	private otelApi: any = undefined
	private tracer: any = undefined
	private spanStore = new Map<string, any>()
	private clients = new Set<TelemetryClient>()
	private optedIn: boolean | undefined = undefined // undefined = unset (default allows collection)

	static get instance(): TelemetryService {
		if (!TelemetryService._instance) {
			TelemetryService._instance = new TelemetryService()
		}
		return TelemetryService._instance
	}

	static hasInstance(): boolean {
		return !!TelemetryService._instance
	}

	static reportError(error: unknown, event: string): void {
		if (TelemetryService._instance) {
			TelemetryService._instance.captureException(error, { event })
		}
	}

	static getInstance(): TelemetryService {
		return TelemetryService.instance
	}

	static createInstance(options?: TelemetryInitOptions): TelemetryService {
		const svc = new TelemetryService()
		if (options?.telemetryDir) {
			const logger = new TelemetryLogger(options.telemetryDir)
			svc.batcher = new TelemetryBatcher(logger)
			svc.batcher.start()
		}
		void svc.initializeOtel(options)
		TelemetryService._instance = svc
		return svc
	}

	private async initializeOtel(options?: TelemetryInitOptions): Promise<void> {
		if (this.otelInitStarted) return
		this.otelInitStarted = true
		if (options?.enableOtel === false) return
		try {
			const dynamicImporter = new Function("m", "return import(m)") as (m: string) => Promise<any>
			const otelApi = await dynamicImporter("@opentelemetry/api")
			this.otelApi = otelApi
			this.tracer = otelApi.trace.getTracer(options?.serviceName || "Njust-AI")
			this.otelEnabled = true
		} catch {
			this.otelEnabled = false
		}
	}

	/**
	 * Register an external telemetry consumer and return an unregister function.
	 * Delivery is best-effort and isolated: a failing client can neither break
	 * the extension nor prevent delivery to the remaining clients.
	 */
	register(client: TelemetryClient): () => void {
		this.clients.add(client)
		return () => {
			this.clients.delete(client)
		}
	}

	shutdown(): void {
		if (this.batcher) {
			void this.batcher.shutdown()
		}
		for (const [, span] of this.spanStore) {
			try {
				span.end()
			} catch {
				/* no-op */
			}
		}
		this.spanStore.clear()
	}

	async sendEvent(name: string, properties?: Record<string, any>): Promise<void> {
		this.captureEvent(name, properties)
	}

	async flush(): Promise<void> {
		if (this.batcher) {
			this.batcher.flush()
		}
		await Promise.allSettled([...this.clients].map((client) => Promise.resolve(client.flush?.())))
	}

	// ─── Span management (OTel) ──────────────────────────────────────

	startSpan(name: string, attrs?: Record<string, any>): { traceId: string; spanId: string } | undefined {
		if (!this.otelEnabled || !this.tracer || !this.otelApi) {
			return undefined
		}
		const span = this.tracer.startSpan(name)
		for (const [k, v] of Object.entries(attrs ?? {})) {
			span.setAttribute?.(k, v)
		}
		const ctx = span.spanContext?.() as { traceId?: string; spanId?: string } | undefined
		const traceId = ctx?.traceId ?? `${Date.now()}-trace`
		const spanId = ctx?.spanId ?? `${Date.now()}-span`
		this.spanStore.set(spanId, span)
		return { traceId, spanId }
	}

	endSpan(spanId: string, status?: "ok" | "error", attrs?: Record<string, any>): void {
		const span = this.spanStore.get(spanId)
		if (!span) return
		for (const [k, v] of Object.entries(attrs ?? {})) {
			span.setAttribute?.(k, v)
		}
		span.setStatus?.({ code: status === "error" ? 2 : 1 })
		span.end()
		this.spanStore.delete(spanId)
	}

	// ─── Core capture ────────────────────────────────────────────────

	private emit(name: string, properties?: Record<string, any>): void {
		// Block all telemetry when user explicitly opted out
		if (this.optedIn === false) return

		const safe = sanitize(properties)

		// File batcher (always available when configured)
		if (this.batcher) {
			this.batcher.enqueue({ t: Date.now(), n: name, p: safe })
		}

		// External clients (crash/error reporting, self-hosted exporters, etc.).
		// A rejection is deliberately contained so reporting cannot crash the
		// extension host or surface as an unhandled rejection.
		for (const client of this.clients) {
			try {
				void Promise.resolve(client.captureEvent(name, safe)).catch(() => {
					/* external telemetry is best-effort */
				})
			} catch {
				/* external telemetry is best-effort */
			}
		}

		// OTel event (optional)
		if (this.otelEnabled && this.tracer) {
			try {
				const span = this.tracer.startSpan(`event.${name}`)
				for (const [k, v] of Object.entries(safe)) {
					span.setAttribute?.(k, v)
				}
				span.addEvent(name, safe)
				span.end()
			} catch {
				/* no-op */
			}
		}
	}

	// ─── Public capture methods ──────────────────────────────────────

	captureEvent(name: string | { event: string; properties: any }, properties?: Record<string, any>): void {
		const evtName = typeof name === "string" ? name : name.event
		const evtProps = typeof name === "string" ? properties : name.properties
		this.emit(evtName, evtProps)
	}

	captureTitleButtonClicked(button: string): void {
		this.emit("title_button_clicked", { event: button })
	}

	captureTabShown(tab: string): void {
		this.emit("tab_shown", { event: tab })
	}

	captureError(error: any, properties?: Record<string, any>): void {
		this.emit("error", {
			error_type: errorTypeOf(error),
			...properties,
		})
	}

	captureTelemetrySettingsChanged(previous: string, current: string): void {
		this.emit("telemetry_settings_changed", { previous, current })
	}

	captureModeSettingChanged(mode: string, source?: string): void {
		this.emit("mode_setting_changed", { mode, event: source })
	}

	captureCustomModeCreated(slug: string, name?: string): void {
		this.emit("custom_mode_created", { mode: slug, event: name })
	}

	captureConsecutiveMistakeError(name: string): void {
		this.emit("consecutive_mistake", { event: name })
	}

	captureException(error: any, context?: string | Record<string, any>): void {
		const ctx = typeof context === "string" ? { event: context } : context
		this.emit("exception", {
			error_type: errorTypeOf(error),
			...ctx,
		})
	}

	captureConversationMessage(taskId: string, role: string): void {
		this.emit("conversation_message", { taskId, event: role })
	}

	captureLlmCompletion(
		taskId: string,
		tokens: {
			inputTokens: number
			outputTokens: number
			cacheWriteTokens: number
			cacheReadTokens: number
			cost: number
		},
	): void {
		this.emit("llm_completion", {
			taskId,
			inputTokens: tokens.inputTokens,
			outputTokens: tokens.outputTokens,
			cacheWriteTokens: tokens.cacheWriteTokens,
			cacheReadTokens: tokens.cacheReadTokens,
			cost: tokens.cost,
		})
	}

	captureDiffApplicationError(taskId: string, count: number): void {
		this.emit("diff_application_error", { taskId, failures: count })
	}

	captureTaskCompleted(taskId: string | Record<string, any>): void {
		const id = typeof taskId === "string" ? taskId : (taskId?.taskId ?? "unknown")
		this.emit("task_completed", { taskId: id })
	}

	captureTaskCreated(taskId: string): void {
		this.emit("task_created", { taskId })
	}

	captureTaskRestarted(taskId: string): void {
		this.emit("task_restarted", { taskId })
	}

	captureCodeActionUsed(action: string): void {
		this.emit("code_action_used", { event: action })
	}

	captureModeSwitch(taskId: string, mode: string): void {
		this.emit("mode_switch", { taskId, mode })
	}

	captureToolUsage(taskId: string | Record<string, any>, tool?: string): void {
		const id = typeof taskId === "string" ? taskId : (taskId?.taskId ?? "unknown")
		this.emit("tool_usage", { taskId: id, tool })
	}

	captureCheckpointCreated(taskId: string | Record<string, any>): void {
		const id = typeof taskId === "string" ? taskId : (taskId?.taskId ?? "unknown")
		this.emit("checkpoint_created", { taskId: id })
	}

	captureCheckpointRestored(taskId: string | Record<string, any>): void {
		const id = typeof taskId === "string" ? taskId : (taskId?.taskId ?? "unknown")
		this.emit("checkpoint_restored", { taskId: id })
	}

	captureCheckpointDiffed(taskId: string | Record<string, any>): void {
		const id = typeof taskId === "string" ? taskId : (taskId?.taskId ?? "unknown")
		this.emit("checkpoint_diffed", { taskId: id })
	}

	captureContextCondensed(taskId: string, isAutomatic?: boolean, hasCustomPrompt?: boolean): void {
		this.emit("context_condensed", { taskId, isAutomatic, hasCustomPrompt })
	}

	captureSchemaValidationError(properties?: Record<string, any>): void {
		this.emit("schema_validation_error", properties)
	}

	captureSlidingWindowTruncation(taskId: string | Record<string, any>): void {
		const id = typeof taskId === "string" ? taskId : (taskId?.taskId ?? "unknown")
		this.emit("sliding_window_truncation", { taskId: id })
	}

	captureShellIntegrationError(error: any): void {
		this.emit("shell_integration_error", {
			error_type: errorTypeOf(error),
		})
	}

	updateTelemetryState(isOptedIn: boolean): void {
		const wasBlocked = this.optedIn === false
		this.optedIn = isOptedIn

		if (!isOptedIn) {
			// Flush pending events before stopping collection
			if (this.batcher) {
				this.batcher.flush()
			}
			// End all active OTel spans
			for (const [, span] of this.spanStore) {
				try {
					span.end()
				} catch {
					/* no-op */
				}
			}
			this.spanStore.clear()
		} else if (wasBlocked && this.batcher) {
			// Restart batcher after re-opt-in
			this.batcher.start()
		}
	}
}
