import * as vscode from "vscode"

import { saveOpenDocument } from "../saveOpenDocument"

vi.mock("vscode", () => ({ workspace: { textDocuments: [] } }))

const open = (isDirty: boolean, isSaved = true) => {
	const document = { isDirty, uri: { scheme: "file", fsPath: "/w/a.ts" }, save: vi.fn().mockResolvedValue(isSaved) }
	Object.assign(vscode.workspace, { textDocuments: [document] })
	return document
}

describe("saveOpenDocument", () => {
	it("saves only a file with unsaved changes", async () => {
		const clean = open(false)
		await saveOpenDocument("/w/a.ts")
		expect(clean.save).not.toHaveBeenCalled()

		const dirty = open(true)
		await saveOpenDocument("/w/b.ts")
		expect(dirty.save).not.toHaveBeenCalled()
		await saveOpenDocument("/w/a.ts")
		expect(dirty.save).toHaveBeenCalledOnce()
	})

	it("fails when the changes cannot be saved, so that they are not overwritten", async () => {
		open(true, false)
		await expect(saveOpenDocument("/w/a.ts")).rejects.toThrow("Could not save")
	})
})
