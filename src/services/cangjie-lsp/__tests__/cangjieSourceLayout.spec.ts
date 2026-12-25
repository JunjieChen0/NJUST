import { describe, it, expect, vi, beforeEach } from "vitest"
import { asMock } from "../../../__tests__/helpers/asMock"

vi.mock("vscode", () => ({
	workspace: {
		getWorkspaceFolder: vi.fn(),
	},
	Uri: {
		file: (p: string) => ({ fsPath: p, toString: () => p }),
	},
}))

const { files } = vi.hoisted(() => ({ files: new Map<string, string>() }))
const key = (p: unknown) => String(p).replace(/\\/g, "/")
vi.mock("fs", () => ({
	existsSync: (p: string) => files.has(key(p)),
	readFileSync: (p: string) => files.get(key(p)),
}))

import * as vscode from "vscode"
import { inferCangjiePackageFromSrcLayout } from "../cangjieSourceLayout"

function makeUri(fsPath: string) {
	return asMock<Parameters<typeof inferCangjiePackageFromSrcLayout>[0]>({ fsPath, toString: () => fsPath })
}

describe("inferCangjiePackageFromSrcLayout", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		files.clear()
		files.set("/ws/cjpm.toml", '[dependencies]\n  name = "other"\n\n[package]\n  name = "demo"\n')
	})

	it("returns the project name for file directly under src/", () => {
		vi.mocked(vscode.workspace.getWorkspaceFolder).mockReturnValue({
			uri: { fsPath: "/ws" },
		} as any)
		const result = inferCangjiePackageFromSrcLayout(makeUri("/ws/src/main.cj"))
		expect(result).toBe("demo")
	})

	it("returns dot-separated package for nested src path", () => {
		vi.mocked(vscode.workspace.getWorkspaceFolder).mockReturnValue({
			uri: { fsPath: "/ws" },
		} as any)
		const result = inferCangjiePackageFromSrcLayout(makeUri("/ws/src/utils/helpers.cj"))
		expect(result).toBe("demo.utils")
	})

	it("returns the project name for file directly under test/", () => {
		vi.mocked(vscode.workspace.getWorkspaceFolder).mockReturnValue({
			uri: { fsPath: "/ws" },
		} as any)
		const result = inferCangjiePackageFromSrcLayout(makeUri("/ws/test/main_test.cj"))
		expect(result).toBe("demo")
	})

	it("returns dot-separated package for nested test path", () => {
		vi.mocked(vscode.workspace.getWorkspaceFolder).mockReturnValue({
			uri: { fsPath: "/ws" },
		} as any)
		const result = inferCangjiePackageFromSrcLayout(makeUri("/ws/test/utils/helpers_test.cj"))
		expect(result).toBe("demo.utils")
	})

	it("uses the nearest project and its source folder", () => {
		vi.mocked(vscode.workspace.getWorkspaceFolder).mockReturnValue({ uri: { fsPath: "/ws" } } as any)
		files.set("/ws/libs/core/cjpm.toml", '[package]\nname = "core"\nsrc-dir = "source"\n[dependencies]\n')

		expect(inferCangjiePackageFromSrcLayout(makeUri("/ws/libs/core/source/a/b/x.cj"))).toBe("core.a.b")
	})

	it("returns undefined without a cjpm.toml", () => {
		vi.mocked(vscode.workspace.getWorkspaceFolder).mockReturnValue({ uri: { fsPath: "/ws" } } as any)
		files.clear()

		expect(inferCangjiePackageFromSrcLayout(makeUri("/ws/src/main.cj"))).toBeUndefined()
	})

	it("returns undefined when no workspace folder", () => {
		vi.mocked(vscode.workspace.getWorkspaceFolder).mockReturnValue(undefined)
		const result = inferCangjiePackageFromSrcLayout(makeUri("/ws/src/main.cj"))
		expect(result).toBeUndefined()
	})

	it("returns undefined for file outside src/ and test/", () => {
		vi.mocked(vscode.workspace.getWorkspaceFolder).mockReturnValue({
			uri: { fsPath: "/ws" },
		} as any)
		const result = inferCangjiePackageFromSrcLayout(makeUri("/ws/other/main.cj"))
		expect(result).toBeUndefined()
	})
})
