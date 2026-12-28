import * as path from "path"

import { beforeEach, describe, expect, it, vi } from "vitest"
import * as vscode from "vscode"

import { registerLatexCommands } from "../latexCommands"

const { execFileMock, settings } = vi.hoisted(() => ({
	execFileMock: vi.fn(
		(_file: string, _args: string[], _options: object, done: (error: null, output: object) => void) =>
			done(null, { stdout: "", stderr: "" }),
	),
	settings: { engine: "latexmk" },
}))

vi.mock("child_process", () => ({ execFile: execFileMock }))

vi.mock("vscode", () => ({
	window: {
		activeTextEditor: undefined,
		createOutputChannel: () => ({ appendLine: vi.fn(), clear: vi.fn(), show: vi.fn(), dispose: vi.fn() }),
		showWarningMessage: vi.fn(),
	},
	workspace: {
		getConfiguration: () => ({ get: (key: string) => (key === "latex.engine" ? settings.engine : undefined) }),
	},
	commands: { registerCommand: vi.fn() },
}))

vi.mock("../../../i18n", () => ({ t: (key: string) => key }))

describe("latexCompile", () => {
	beforeEach(() => vi.clearAllMocks())

	it.each(["latexmk", "pdflatex"])("does not let %s read the file name as an option", async (engine) => {
		settings.engine = engine
		const name = "-pdflatex=calc.tex"
		Object.assign(vscode.window, {
			activeTextEditor: {
				document: { languageId: "latex", save: vi.fn(), uri: { fsPath: path.resolve("missing-folder", name) } },
			},
		})
		registerLatexCommands({ subscriptions: [] } as never, {} as never)

		await vi.mocked(vscode.commands.registerCommand).mock.calls[0]![1]()

		expect(execFileMock).toHaveBeenCalledOnce()
		expect(execFileMock.mock.calls[0]![1].at(-1)).toBe(`./${name}`)
	})
})
