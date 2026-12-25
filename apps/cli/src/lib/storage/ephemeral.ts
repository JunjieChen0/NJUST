import path from "path"
import os from "os"
import fs from "fs"

export async function createEphemeralStorageDir(): Promise<string> {
	// mkdtemp creates a new directory that only the current user can open.
	return fs.promises.mkdtemp(path.join(os.tmpdir(), "njust-ai-cli-"))
}
