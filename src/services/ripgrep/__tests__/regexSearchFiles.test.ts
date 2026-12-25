import { EventEmitter } from "events"
import * as path from "path"
import { PassThrough } from "stream"

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))

vi.mock("child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("child_process")>()),
	spawn,
}))
vi.mock("vscode", () => ({ env: { appRoot: "/vscode" } }))
vi.mock("../../../utils/fs", () => ({ fileExistsAtPath: () => Promise.resolve(true) }))

import { regexSearchFiles } from "../index"

const cwd = path.resolve("/workspace")

function mockRipgrep(messages: object[], stderr = "") {
	spawn.mockImplementation(() => {
		const process = Object.assign(new EventEmitter(), {
			stdout: new PassThrough(),
			stderr: new PassThrough(),
			kill: vi.fn(),
		})
		process.stderr.end(stderr)
		setTimeout(() => process.stdout.end(messages.map((message) => JSON.stringify(message)).join("\n")), 5)
		return process
	})
}

const begin = { type: "begin", data: { path: { text: path.join(cwd, "a.ts") } } }
const match = (line: number, lines: object) => ({ type: "match", data: { line_number: line, lines } })

describe("regexSearchFiles", () => {
	beforeEach(() => vi.clearAllMocks())

	it.each(["(import|export).*foo", "(async )?function", "(a+)+"])("accepts %s", async (regex) => {
		mockRipgrep([])

		await regexSearchFiles(cwd, cwd, regex)

		expect(spawn.mock.calls[0]![1]).toContain(regex)
	})

	it("excludes files and uses the requested number of context lines", async () => {
		mockRipgrep([])

		await regexSearchFiles(cwd, cwd, "foo", "*.ts", undefined, { exclude: "*.test.ts", contextLines: 3 })

		const args = spawn.mock.calls[0]![1].join(" ")
		expect(args).toContain("--glob *.ts --glob !*.test.ts --context 3 ")
	})

	it("reports an invalid pattern instead of an empty result", async () => {
		mockRipgrep([], "regex parse error: unclosed group")

		await expect(regexSearchFiles(cwd, cwd, "(")).resolves.toContain("unclosed group")
	})

	it("keeps the last file when the output is cut off", async () => {
		mockRipgrep([begin, match(1, { text: "found\n" })])

		await expect(regexSearchFiles(cwd, cwd, "found")).resolves.toContain("1 | found")
	})

	it("leaves out a last file without a match when the output is cut off", async () => {
		mockRipgrep([begin])

		await expect(regexSearchFiles(cwd, cwd, "found")).resolves.not.toContain("# ")
	})

	it("keeps lines that are not valid UTF-8", async () => {
		const bytes = Buffer.concat([Buffer.from("name = "), Buffer.from([0xb2, 0xd6])]).toString("base64")
		mockRipgrep([begin, match(3, { bytes }), { type: "end", data: {} }])

		await expect(regexSearchFiles(cwd, cwd, "name")).resolves.toContain("3 | name = ")
	})
})
