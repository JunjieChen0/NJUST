/** Stops servers that keep returning a cursor. */
const MAX_PAGES = 100

interface Page<T> {
	items?: T[]
	nextCursor?: string
}

/** Requests a paginated MCP list until the server returns no further cursor. */
export async function collectPages<T>(
	requestPage: (params: { cursor: string } | undefined) => Promise<Page<T>>,
): Promise<T[]> {
	const items: T[] = []
	let cursor: string | undefined
	for (let page = 0; page < MAX_PAGES; page++) {
		const result = await requestPage(cursor === undefined ? undefined : { cursor })
		items.push(...(result.items ?? []))
		if (!result.nextCursor) break
		cursor = result.nextCursor
	}
	return items
}
