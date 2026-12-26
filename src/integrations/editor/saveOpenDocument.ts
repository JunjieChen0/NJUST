import * as vscode from "vscode"

import { arePathsEqual } from "../../utils/path"

/**
 * Saves the user's unsaved changes to a file, so that an edit computed from the file on disk
 * builds on them instead of overwriting them.
 */
export async function saveOpenDocument(absolutePath: string): Promise<void> {
	const document = vscode.workspace.textDocuments?.find(
		(doc) => doc.isDirty && doc.uri.scheme === "file" && arePathsEqual(doc.uri.fsPath, absolutePath),
	)
	if (document && !(await document.save())) {
		throw new Error(`Could not save the unsaved changes in ${absolutePath}`)
	}
}
