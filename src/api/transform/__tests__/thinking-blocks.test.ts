import { insertThinkingBlocks, ThinkingBlockCollector } from "../anthropic-stream"

const thinking = (name: string) => ({ type: "thinking" as const, thinking: name, signature: name })
const tool = (id: string) => ({ type: "tool_use", id })
const text = { type: "text", text: "all text" }

/** Streams thinking ("T1"), text ("text") and tool calls ("tool1"), then builds the saved message. */
function save(...blocks: string[]) {
	const collector = new ThinkingBlockCollector()
	for (const block of blocks) {
		if (block.startsWith("T")) {
			collector.append({ thinking: block, signature: block })
			collector.endBlock()
		} else {
			collector.startOtherBlock(block === "text" ? undefined : block)
		}
	}
	const tools = blocks.filter((block) => block.startsWith("tool")).map(tool)
	return insertThinkingBlocks([...(blocks.includes("text") ? [text] : []), ...tools], collector.getBlocks())
}

describe("saved thinking blocks", () => {
	it("opens the message with the thinking that opened the response", () => {
		expect(save("T1", "tool1", "text")).toEqual([thinking("T1"), text, tool("tool1")])
	})

	it("keeps thinking in order", () => {
		expect(save("T1", "text", "T2", "tool1", "T3", "tool2")).toEqual([
			thinking("T1"),
			text,
			thinking("T2"),
			tool("tool1"),
			thinking("T3"),
			tool("tool2"),
		])
		expect(save("T1", "text", "T2", "tool1", "T3", "text")).toEqual([
			thinking("T1"),
			text,
			thinking("T2"),
			tool("tool1"),
		])
	})
})
