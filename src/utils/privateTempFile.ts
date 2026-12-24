import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"

/**
 * Writes a temporary file that only the current user can read, for content that
 * is opened in the editor and may contain parts of a conversation.
 *
 * The system temp directory is shared on Linux, so the file goes into a new
 * directory with a random name that `mkdtemp` creates with owner-only access.
 */
export async function writePrivateTempFile(fileName: string, content: string): Promise<string> {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), "njust-ai-"))
	const filePath = path.join(directory, fileName)
	await fs.writeFile(filePath, content, { encoding: "utf8", mode: 0o600 })
	return filePath
}
