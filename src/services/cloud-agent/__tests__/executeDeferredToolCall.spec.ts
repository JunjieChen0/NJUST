import * as path from "path"
import { describe, it, expect, vi } from "vitest"
import { executeDeferredToolCall } from "../executeDeferredToolCall"
import type { DeferredToolCall } from "../types"
import type { IPathValidator, IWriteProtector } from "../interfaces/IPathAccessController"
import { createAuthContext, type AuthContext } from "../auth-context"
import { execCommand, execSearchFiles } from "../../mcp-server/tool-executors"
import { asMock } from "../../../__tests__/helpers/asMock"

vi.mock("../../mcp-server/tool-executors", () => ({
	execReadFile: vi.fn(() => Promise.resolve("file content")),
	execWriteFile: vi.fn(() => Promise.resolve("file written")),
	execListFiles: vi.fn(() => Promise.resolve("file1\nfile2")),
	execSearchFiles: vi.fn(() => Promise.resolve("search results")),
	execCommand: vi.fn(function (
		_cwd: string,
		params: { command: string },
		_scope: unknown,
		allowedCommands?: string[],
		deniedCommands?: string[],
	) {
		if (allowedCommands?.length) {
			const baseName = params.command.split(/\s+/)[0]
			const hasWildcard = allowedCommands.some((c: string) => c.trim().toLowerCase() === "*")
			if (!hasWildcard && !allowedCommands.some((c: string) => params.command.startsWith(c))) {
				return Promise.reject(new Error(`Command not in allowed list: ${baseName}`))
			}
		}
		if (deniedCommands?.length) {
			const baseName = params.command.split(/\s+/)[0]
			if (deniedCommands.some((c: string) => params.command.startsWith(c))) {
				return Promise.reject(new Error(`Command denied by policy: ${baseName}`))
			}
		}
		return Promise.resolve("command executed")
	}),
	execApplyDiff: vi.fn(() => Promise.resolve("diff applied")),
}))

describe("executeDeferredToolCall security", () => {
	const cwd = "/test/workspace"
	const authCtx: AuthContext = createAuthContext("test-profile", "api-key")

	function createPathValidator(options?: {
		allowPath?: (path: string) => boolean
		validateCommand?: (command: string) => string | undefined
	}): IPathValidator {
		return asMock<IPathValidator>({
			validateAccess: vi.fn(options?.allowPath ?? ((path: string) => !path.includes(".rooignore"))),
			validateCommand: vi.fn(options?.validateCommand ?? (() => undefined)),
		})
	}

	function createWriteProtector(isWriteProtected: (path: string) => boolean): IWriteProtector {
		return asMock<IWriteProtector>({
			isWriteProtected: vi.fn(async (path: string) => isWriteProtected(path)),
		})
	}

	describe("execute_command passes allowedCommands/deniedCommands", () => {
		it("passes allowedCommands to execCommand", async () => {
			const call: DeferredToolCall = {
				call_id: "test-1",
				tool: "execute_command",
				arguments: { command: "echo test" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, {
				taskId: "test-task",
				allowedCommands: ["echo", "git"],
				deniedCommands: [],
			})

			expect(result.is_error).toBe(false)
			expect(result.content).toBe("command executed")
		})

		it("passes deniedCommands to execCommand", async () => {
			const call: DeferredToolCall = {
				call_id: "test-2",
				tool: "execute_command",
				arguments: { command: "rm file" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, {
				taskId: "test-task",
				allowedCommands: ["*"],
				deniedCommands: ["rm"],
			})

			expect(result.is_error).toBe(true)
			expect(result.content).toContain("Command denied by policy")
		})

		it("rejects command not in allowed list", async () => {
			const call: DeferredToolCall = {
				call_id: "test-3",
				tool: "execute_command",
				arguments: { command: "npm install" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, {
				taskId: "test-task",
				allowedCommands: ["git", "echo"],
				deniedCommands: [],
			})

			expect(result.is_error).toBe(true)
			expect(result.content).toContain("Command not in allowed list")
		})

		it("passes on that the user approved the command", async () => {
			const call: DeferredToolCall = {
				call_id: "test-5",
				tool: "execute_command",
				arguments: { command: "echo test" },
			}

			await executeDeferredToolCall(cwd, call, authCtx, { taskId: "test-task", isApprovedByUser: true })

			expect(vi.mocked(execCommand).mock.lastCall?.[2]).toMatchObject({ isApprovedByUser: true })
		})

		it("works without allowedCommands/deniedCommands", async () => {
			const call: DeferredToolCall = {
				call_id: "test-4",
				tool: "execute_command",
				arguments: { command: "echo test" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, { taskId: "test-task" })

			expect(result.is_error).toBe(false)
		})

		it.each(["cat .env", "type .env", "cat ./.npmrc", "cat /etc/passwd", "cat src/../.env"])(
			"rejects sensitive-file access via execute_command: %s",
			async (command) => {
				asMock(execCommand).mockClear()
				const call: DeferredToolCall = {
					call_id: "test-sensitive",
					tool: "execute_command",
					arguments: { command },
				}

				const result = await executeDeferredToolCall(cwd, call, authCtx, { taskId: "test-task" })

				expect(result.is_error).toBe(true)
				expect(result.content).toContain("sensitive-file policy")
				expect(execCommand).not.toHaveBeenCalled()
			},
		)

		it("still allows commands that do not reference sensitive paths", async () => {
			asMock(execCommand).mockClear()
			const call: DeferredToolCall = {
				call_id: "test-benign",
				tool: "execute_command",
				arguments: { command: "cat src/main.ts" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, { taskId: "test-task" })

			expect(result.is_error).toBe(false)
			expect(execCommand).toHaveBeenCalledOnce()
		})

		it("forwards the task instance resource scope", async () => {
			const call: DeferredToolCall = {
				call_id: "test-scope",
				tool: "execute_command",
				arguments: { command: "echo test" },
			}

			await executeDeferredToolCall(cwd, call, authCtx, {
				taskId: "test-task",
				resourceScopeId: "task:test-task:instance-2",
			})

			expect(execCommand).toHaveBeenLastCalledWith(
				cwd,
				expect.objectContaining({ command: "echo test" }),
				expect.objectContaining({
					taskId: "test-task",
					resourceScopeId: "task:test-task:instance-2",
				}),
				undefined,
				undefined,
			)
		})
	})

	describe("path protection checks", () => {
		it("rejects write_file to .rooignore path", async () => {
			const pathValidator = createPathValidator()
			const call: DeferredToolCall = {
				call_id: "test-5",
				tool: "write_file",
				arguments: { path: ".rooignore/config.json", content: "test" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, {
				taskId: "test-task",
				pathValidator: pathValidator,
			})

			expect(result.is_error).toBe(true)
			expect(result.content).toContain("Access denied by .rooignore")
		})

		it("rejects apply_diff to .rooignore path", async () => {
			const pathValidator = createPathValidator()
			const call: DeferredToolCall = {
				call_id: "test-6",
				tool: "apply_diff",
				arguments: { path: ".rooignore/config.json", diff: "test" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, {
				taskId: "test-task",
				pathValidator: pathValidator,
			})

			expect(result.is_error).toBe(true)
			expect(result.content).toContain("Access denied by .rooignore")
		})

		it("allows write_file to normal path", async () => {
			const call: DeferredToolCall = {
				call_id: "test-7",
				tool: "write_file",
				arguments: { path: "src/index.ts", content: "test" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, { taskId: "test-task" })

			expect(result.is_error).toBe(false)
		})
	})

	describe("read_file .rooignore checks", () => {
		it("rejects read_file to .rooignore path", async () => {
			const pathValidator = createPathValidator()
			const call: DeferredToolCall = {
				call_id: "test-read-1",
				tool: "read_file",
				arguments: { path: ".rooignore/secret.txt" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, {
				taskId: "test-task",
				pathValidator: pathValidator,
			})

			expect(result.is_error).toBe(true)
			expect(result.content).toContain("Access denied by .rooignore")
		})

		it("allows read_file to .rooignore path when no pathValidator is provided", async () => {
			const call: DeferredToolCall = {
				call_id: "test-read-default",
				tool: "read_file",
				arguments: { path: ".rooignore/secret.txt" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, { taskId: "test-task" })

			expect(result.is_error).toBe(false)
			expect(result.content).toBe("file content")
		})

		it("allows read_file to normal path", async () => {
			const call: DeferredToolCall = {
				call_id: "test-read-2",
				tool: "read_file",
				arguments: { path: "src/index.ts" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, { taskId: "test-task" })

			expect(result.is_error).toBe(false)
			expect(result.content).toBe("file content")
		})
	})

	describe("list_files .rooignore checks", () => {
		it("rejects list_files to .rooignore directory", async () => {
			const pathValidator = createPathValidator()
			const call: DeferredToolCall = {
				call_id: "test-list-1",
				tool: "list_files",
				arguments: { path: ".rooignore" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, {
				taskId: "test-task",
				pathValidator: pathValidator,
			})

			expect(result.is_error).toBe(true)
			expect(result.content).toContain("Access denied by .rooignore")
		})

		it("allows list_files to normal directory", async () => {
			const call: DeferredToolCall = {
				call_id: "test-list-2",
				tool: "list_files",
				arguments: { path: "src" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, { taskId: "test-task" })

			expect(result.is_error).toBe(false)
		})
	})

	describe("search_files .rooignore checks", () => {
		it("rejects search_files to .rooignore directory", async () => {
			const pathValidator = createPathValidator()
			const call: DeferredToolCall = {
				call_id: "test-search-1",
				tool: "search_files",
				arguments: { path: ".rooignore", regex: "test" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, {
				taskId: "test-task",
				pathValidator: pathValidator,
			})

			expect(result.is_error).toBe(true)
			expect(result.content).toContain("Access denied by .rooignore")
		})

		it("allows search_files to normal directory", async () => {
			const call: DeferredToolCall = {
				call_id: "test-search-2",
				tool: "search_files",
				arguments: { path: "src", regex: "test" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, { taskId: "test-task" })

			expect(result.is_error).toBe(false)
		})
	})

	describe("execute_command .rooignore checks", () => {
		it("rejects command accessing .rooignore path", async () => {
			const pathValidator = createPathValidator({
				allowPath: () => true,
				validateCommand: (cmd: string) => {
					if (cmd.includes(".rooignore")) return ".rooignore/secret.txt"
					return undefined
				},
			})

			const call: DeferredToolCall = {
				call_id: "test-cmd-1",
				tool: "execute_command",
				arguments: { command: "cat .rooignore/secret.txt" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, {
				taskId: "test-task",
				pathValidator: pathValidator,
			})

			expect(result.is_error).toBe(true)
			expect(result.content).toContain("Access denied by .rooignore")
			expect(pathValidator.validateCommand).toHaveBeenCalledWith("cat .rooignore/secret.txt")
		})

		it("allows command not accessing .rooignore path", async () => {
			const pathValidator = createPathValidator({ allowPath: () => true })

			const call: DeferredToolCall = {
				call_id: "test-cmd-2",
				tool: "execute_command",
				arguments: { command: "echo test" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, {
				taskId: "test-task",
				pathValidator: pathValidator,
			})

			expect(result.is_error).toBe(false)
		})
	})

	describe("write_file protected checks", () => {
		it("rejects write_file to protected path", async () => {
			const writeProtector = createWriteProtector((path) => path.includes(".njust_ai"))

			const call: DeferredToolCall = {
				call_id: "test-protected-1",
				tool: "write_file",
				arguments: { path: ".njust_ai/settings.json", content: "{}" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, {
				taskId: "test-task",
				writeProtector: writeProtector,
			})

			expect(result.is_error).toBe(true)
			expect(result.content).toContain("Write protected")
		})
	})

	describe("apply_diff protected checks", () => {
		it("rejects apply_diff to protected path", async () => {
			const writeProtector = createWriteProtector((path) => path.includes(".njust_ai"))

			const call: DeferredToolCall = {
				call_id: "test-protected-2",
				tool: "apply_diff",
				arguments: { path: ".njust_ai/settings.json", diff: "test" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, {
				taskId: "test-task",
				writeProtector: writeProtector,
			})

			expect(result.is_error).toBe(true)
			expect(result.content).toContain("Write protected")
		})
	})

	// A remote Cloud Agent chooses these paths; a compromised server must not be
	// able to read credential files that happen to live in the workspace.
	describe("sensitive-file denylist for read-like tools", () => {
		it.each([
			["read_file", ".env"],
			["read_file", "config/id_rsa"],
			["read_file", ".aws/credentials"],
			["list_files", ".ssh"],
			["search_files", ".env.local"],
		] as const)("rejects %s targeting %s", async (tool, target) => {
			const call: DeferredToolCall = {
				call_id: "sensitive-1",
				tool,
				arguments: { path: target, regex: ".*" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, { taskId: "test-task" })

			expect(result.is_error).toBe(true)
			expect(result.content).toContain("sensitive-file policy")
		})

		it("filters each search result through both the sensitive-file policy and .rooignore", async () => {
			const call: DeferredToolCall = {
				call_id: "search-1",
				tool: "search_files",
				arguments: { path: ".", regex: ".*", file_pattern: ".env" },
			}

			await executeDeferredToolCall(cwd, call, authCtx, {
				taskId: "test-task",
				pathValidator: createPathValidator({ allowPath: (filePath) => !filePath.includes("private") }),
			})

			const resultValidator = vi.mocked(execSearchFiles).mock.lastCall![2]!
			const isVisible = (relativePath: string) => resultValidator.validateAccess(path.resolve(cwd, relativePath))
			expect(isVisible(".env")).toBe(false)
			expect(isVisible("certs/server.pem")).toBe(false)
			expect(isVisible("private/notes.ts")).toBe(false)
			expect(isVisible("src/a.ts")).toBe(true)
		})

		it("does not hide a workspace that itself lives under a sensitive directory name", async () => {
			const workspace = path.resolve("/home/me/.aws/project")
			await executeDeferredToolCall(
				workspace,
				{ call_id: "search-2", tool: "search_files", arguments: { path: ".", regex: "x" } },
				authCtx,
				{ taskId: "test-task" },
			)

			const resultValidator = vi.mocked(execSearchFiles).mock.lastCall![2]!
			expect(resultValidator.validateAccess(path.join(workspace, "src/a.ts"))).toBe(true)
		})

		it("still allows reading a normal source file", async () => {
			const call: DeferredToolCall = {
				call_id: "normal-1",
				tool: "read_file",
				arguments: { path: "src/main.ts" },
			}

			const result = await executeDeferredToolCall(cwd, call, authCtx, { taskId: "test-task" })

			expect(result.is_error).toBe(false)
		})
	})
})
