import * as fs from "fs/promises"

export class FileTooLargeError extends Error {
	constructor(public readonly size: number) {
		super(`File is too large (${size} bytes)`)
		this.name = "FileTooLargeError"
	}
}

/** Read a UTF-8 file, checking the size of the very file that is read and not of the path. */
export async function readTextFileWithLimit(filePath: string, maxBytes: number): Promise<string> {
	const handle = await fs.open(filePath, "r")
	try {
		const { size } = await handle.stat()
		if (size > maxBytes) throw new FileTooLargeError(size)
		return await handle.readFile("utf-8")
	} finally {
		await handle.close()
	}
}
