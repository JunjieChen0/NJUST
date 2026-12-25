import { TelemetryService } from "@njust-ai/telemetry"
import { beforeAll, describe, expect, it } from "vitest"

import { getEffectiveApiHistory } from "../../condense"
import { reactiveCompactMessages } from "../reactiveCompact"
import type { ApiMessage } from "../../task-persistence/apiMessages"

function mkUser(content: string): ApiMessage {
	return { role: "user", content, ts: Date.now() }
}

describe("reactiveCompactMessages", () => {
	beforeAll(() => {
		if (!TelemetryService.hasInstance()) TelemetryService.createInstance([])
	})

	it("keeps first message and shrinks long history", () => {
		const msgs: ApiMessage[] = [mkUser("seed")]
		for (let i = 0; i < 30; i++) msgs.push(mkUser(`m-${i} ${"x".repeat(1200)}`))
		const compacted = reactiveCompactMessages(msgs, 95, "task-1")
		const sent = getEffectiveApiHistory(compacted)
		expect(sent.length).toBeLessThan(msgs.length)
		expect(sent[0]?.content).toBe("seed")
		// The hidden messages stay in the stored history.
		expect(compacted.filter((msg) => !msg.isTruncationMarker)).toHaveLength(msgs.length)
	})
})
