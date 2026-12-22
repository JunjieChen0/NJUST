import * as os from "os"
import * as path from "path"
import * as fs from "fs"

import { createVSCodeAPIMock } from "../api/create-vscode-api-mock.js"

type Constructor = new (...args: unknown[]) => object

describe("language feature API surface used by the extension", () => {
	let storageDir: string
	let api: Record<string, unknown>

	beforeEach(() => {
		storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "shim-language-"))
		api = createVSCodeAPIMock(storageDir, storageDir, undefined, { storageDir }) as unknown as Record<
			string,
			unknown
		>
	})

	afterEach(() => {
		fs.rmSync(storageDir, { recursive: true, force: true })
	})

	// vscode-languageclient extends these while the extension bundle is being loaded
	it.each([
		"CompletionItem",
		"DocumentLink",
		"CodeAction",
		"CodeLens",
		"CallHierarchyItem",
		"TypeHierarchyItem",
		"SymbolInformation",
		"InlayHint",
		"Diagnostic",
		"CancellationError",
	])("exposes %s as an extendable class", (name) => {
		const Base = api[name] as Constructor
		class Derived extends Base {}
		expect(new Derived("a", "b", "c", "d", "e", "f")).toBeInstanceOf(Base)
	})

	it("keeps constructor arguments on hierarchy items", () => {
		const Item = api.CallHierarchyItem as Constructor
		expect(new Item(11, "main", "detail", "uri", "range", "selection")).toMatchObject({
			kind: 11,
			name: "main",
			detail: "detail",
			uri: "uri",
			range: "range",
			selectionRange: "selection",
		})
	})

	it("uses the VS Code SymbolKind values", () => {
		expect(api.SymbolKind).toMatchObject({ File: 0, Class: 4, Function: 11, Struct: 22, TypeParameter: 25 })
	})

	it("provides task groups", () => {
		const groups = api.TaskGroup as Record<"Build" | "Test" | "Clean", { id: string }>
		expect([groups.Build.id, groups.Test.id, groups.Clean.id]).toEqual(["build", "test", "clean"])
	})

	it.each([
		["languages", "registerFoldingRangeProvider"],
		["languages", "registerDocumentSemanticTokensProvider"],
		["languages", "registerInlayHintsProvider"],
		["languages", "registerCallHierarchyProvider"],
		["languages", "registerTypeHierarchyProvider"],
		["languages", "registerInlineCompletionItemProvider"],
		["languages", "onDidChangeDiagnostics"],
		["debug", "registerDebugAdapterDescriptorFactory"],
		["debug", "registerDebugConfigurationProvider"],
		["tasks", "registerTaskProvider"],
		["workspace", "onDidSaveTextDocument"],
	])("%s.%s returns a disposable", (namespace, method) => {
		const target = api[namespace] as Record<string, (...args: unknown[]) => { dispose: () => void }>
		const disposable = target[method]!(() => undefined)
		expect(() => disposable.dispose()).not.toThrow()
	})

	it("creates an inert chat participant", () => {
		const chat = api.chat as {
			createChatParticipant: (id: string) => {
				id: string
				onDidReceiveFeedback: (listener: () => void) => { dispose: () => void }
				dispose: () => void
			}
		}
		const participant = chat.createChatParticipant("njust-ai")
		expect(participant.id).toBe("njust-ai")
		expect(() => participant.onDidReceiveFeedback(() => undefined).dispose()).not.toThrow()
		expect(() => participant.dispose()).not.toThrow()
	})
})
