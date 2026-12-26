import * as cheerio from "cheerio"
import TurndownService from "turndown"

// Fetched pages may be built to freeze the extension. Selecting in the whole page, .find(), .remove() and
// .text() take quadratic time or overflow the stack on nested or crowded pages, so only step to direct children.
// The domutils exceptions in security/audit-exceptions.json rely on it.

const SKIPPED_TAGS = ["script", "style", "noscript", "iframe"] as const
const SKIPPED_TAG_NAMES: ReadonlySet<string> = new Set(SKIPPED_TAGS)

/** Converting to Markdown handles the content again on every level; real pages have some dozens of levels. */
const MAX_MARKDOWN_DEPTH = 100

interface HtmlNode {
	type: string
	name?: string
	data?: string
	children?: HtmlNode[]
}

function collectText(root: HtmlNode | undefined): string {
	const parts: string[] = []
	const pending = root ? [root] : []
	for (let node = pending.pop(); node; node = pending.pop()) {
		if (node.type === "text") parts.push(node.data ?? "")
		if (!node.children || SKIPPED_TAG_NAMES.has(node.name ?? "")) continue
		for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]!)
	}
	return parts.join("")
}

function isNestedDeeperThan(root: HtmlNode | undefined, limit: number): boolean {
	let level = root ? [root] : []
	for (let depth = 0; level.length > 0; depth++) {
		if (depth > limit) return true
		level = level.flatMap((node) => node.children ?? [])
	}
	return false
}

/** The visible text of a page, without scripts and styles. */
export function htmlToText(html: string): string {
	return getPageText(cheerio.load(html), html)
}

function getPageText($: cheerio.CheerioAPI, html: string): string {
	const body = $.root().children("html").children("body")
	const text = collectText(body.get(0)) || collectText($.root().get(0)) || html
	return text.replace(/\s+/g, " ").trim()
}

/** The body of a page as Markdown, without scripts and styles; plain text if it is nested too deeply. */
export function htmlToMarkdown(html: string): string {
	const $ = cheerio.load(html)
	if (isNestedDeeperThan($.root().get(0), MAX_MARKDOWN_DEPTH)) return getPageText($, html)

	const page = $.root().children("html")
	const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" })
	turndown.remove([...SKIPPED_TAGS])
	return turndown.turndown(page.children("body").html() || page.html() || html)
}
