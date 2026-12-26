import * as fs from "fs"

/**
 * Read a text file together with its size and modification time. Both come from the same open file, so
 * they belong together even when the file is replaced meanwhile.
 *
 * @returns no content for a file larger than `maxBytes`
 */
export function readFileWithStats(
	filePath: string,
	maxBytes = Number.POSITIVE_INFINITY,
): { stats: fs.Stats; content: string | undefined } {
	const file = fs.openSync(filePath, "r")
	try {
		const stats = fs.fstatSync(file)
		return { stats, content: stats.size > maxBytes ? undefined : fs.readFileSync(file, "utf-8") }
	} finally {
		fs.closeSync(file)
	}
}
