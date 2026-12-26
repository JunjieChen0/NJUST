import { describe, it, expect, vi, afterEach } from "vitest"
import * as path from "path"
import * as fs from "fs/promises"
import { execCommand, execListFiles, execSearchFiles, execWriteFile, execApplyDiff } from "../tool-executors"
import { SHELL_CHAINING } from "../../sandbox/commandSecurity"
import { tmpdir } from "os"
import { mkdtemp, rm } from "fs/promises"

vi.mock("../../core/tools/helpers/commandSafety", () => ({
	checkCommandSafety: vi.fn(function () {
		return {
			riskLevel: "safe",
			reasons: [],
		}
	}),
}))

vi.mock("../../utils/env", () => ({
	filterSensitiveEnv: vi.fn(function () {
		return {}
	}),
}))

const { mockRegexSearchFiles, mockListFiles } = vi.hoisted(() => ({
	mockRegexSearchFiles: vi.fn(() => Promise.resolve("search results")),
	mockListFiles: vi.fn(() =>
		Promise.resolve([
			["/test/workspace/src/a.ts", "/test/workspace/src/b.ts", "/test/workspace/.rooignore/secret.ts"],
			false,
		]),
	),
}))

vi.mock("../../../services/ripgrep", () => ({
	regexSearchFiles: mockRegexSearchFiles,
}))

vi.mock("../../../services/glob/list-files", () => ({
	listFiles: mockListFiles,
}))

describe("execCommand security boundaries", () => {
	let workspaceCwd: string
	let tempDir: string

	async function setupDirs() {
		tempDir = await mkdtemp(path.join(tmpdir(), "test-exec-command-"))
		workspaceCwd = path.join(tempDir, "workspace")
		await fs.mkdir(workspaceCwd, { recursive: true })
	}

	afterEach(async () => {
		await rm(tempDir, { recursive: true, force: true }).catch(() => {})
	})

	describe("workspace boundary enforcement for cwd", () => {
		it("rejects cwd outside workspace", async () => {
			await setupDirs()
			const outsideDir = path.join(tempDir, "outside-workspace")
			await fs.mkdir(outsideDir, { recursive: true })

			await expect(
				execCommand(
					workspaceCwd,
					{
						command: "echo test",
						cwd: outsideDir,
					},
					{ source: "mcp", taskId: "test" },
				),
			).rejects.toThrow("Path escapes workspace boundary")
		})

		it("rejects relative cwd that escapes workspace", async () => {
			await setupDirs()

			await expect(
				execCommand(
					workspaceCwd,
					{
						command: "echo test",
						cwd: "../../outside",
					},
					{ source: "mcp", taskId: "test" },
				),
			).rejects.toThrow("Path escapes workspace boundary")
		})

		it("allows cwd within workspace", async () => {
			await setupDirs()
			const subDir = path.join(workspaceCwd, "subdir")
			await fs.mkdir(subDir, { recursive: true })

			const result = await execCommand(
				workspaceCwd,
				{
					command: "echo test",
					cwd: "subdir",
				},
				{ source: "mcp", taskId: "test" },
			)

			expect(result).toContain("Exit code:")
		})
	})

	describe("shell redirection enforcement", () => {
		it.each([
			"git show HEAD > ../outside.txt",
			"git diff > C:/Users/Public/out.txt",
			"git log > /tmp/out",
			"git status 2> ../error.txt",
			"git log < ../input.txt",
		])("rejects remote I/O redirection before execution: %s", async (command) => {
			await setupDirs()

			await expect(
				execCommand(workspaceCwd, { command }, { source: "mcp", taskId: "test" }, ["*"]),
			).rejects.toThrow("Shell I/O redirection is not allowed")
		})
	})

	it.each(["rd /s /q build", "Remove-Item -Recurse src", "del *.ts", "git push -f"])(
		"rejects the bulk deletion or lost history of %s, as nobody can confirm it",
		async (command) => {
			await setupDirs()

			await expect(
				execCommand(workspaceCwd, { command }, { source: "mcp", taskId: "test" }, ["*"]),
			).rejects.toThrow("Command blocked for safety")
		},
	)

	describe("allowedCommands enforcement", () => {
		it("rejects command not in allowed list", async () => {
			await setupDirs()

			await expect(
				execCommand(workspaceCwd, { command: "npm install" }, { source: "mcp", taskId: "test" }, [
					"git",
					"echo",
				]),
			).rejects.toThrow("Command requires explicit approval")
		})

		it("allows command in allowed list", async () => {
			await setupDirs()

			const result = await execCommand(
				workspaceCwd,
				{ command: "echo test" },
				{ source: "mcp", taskId: "test" },
				["git", "echo"],
			)

			expect(result).toContain("Exit code:")
		})

		it("allows any command when wildcard is present", async () => {
			await setupDirs()

			const result = await execCommand(
				workspaceCwd,
				{ command: "node -e \"console.log('wildcard')\"" },
				{ source: "mcp", taskId: "test" },
				["*"],
			)

			expect(result).toContain("Exit code:")
		})

		it("matches command by base name", async () => {
			await setupDirs()

			const result = await execCommand(
				workspaceCwd,
				{ command: "echo test" },
				{ source: "mcp", taskId: "test" },
				["echo"],
			)

			expect(result).toContain("Exit code:")
		})

		it("rejects command chain that includes denied command", async () => {
			await setupDirs()

			await expect(
				execCommand(
					workspaceCwd,
					{ command: "git status && rm file" },
					{ source: "mcp", taskId: "test" },
					["git"],
					["rm"],
				),
			).rejects.toThrow("Command denied by policy")
		})
	})

	describe("deniedCommands enforcement", () => {
		it("rejects command in denied list", async () => {
			await setupDirs()

			await expect(
				execCommand(workspaceCwd, { command: "rm -rf /" }, { source: "mcp", taskId: "test" }, ["*"], ["rm"]),
			).rejects.toThrow("Command denied by policy")
		})

		it("deniedCommands checked after allowedCommands", async () => {
			await setupDirs()

			await expect(
				execCommand(workspaceCwd, { command: "rm file" }, { source: "mcp", taskId: "test" }, ["rm"], ["rm"]),
			).rejects.toThrow("Command denied by policy")
		})
	})
})

describe("execListFiles with rooIgnoreController", () => {
	let workspaceCwd: string
	let tempDir: string

	async function setupDirs() {
		tempDir = await mkdtemp(path.join(tmpdir(), "test-list-files-"))
		workspaceCwd = path.join(tempDir, "workspace")
		await fs.mkdir(workspaceCwd, { recursive: true })
		await fs.mkdir(path.join(workspaceCwd, "src"), { recursive: true })
		await fs.writeFile(path.join(workspaceCwd, "src", "a.ts"), "content")
	}

	afterEach(async () => {
		mockListFiles.mockClear()
		await rm(tempDir, { recursive: true, force: true }).catch(() => {})
	})

	it("filters ignored files when rooIgnoreController is provided", async () => {
		await setupDirs()
		mockListFiles.mockResolvedValueOnce([
			[path.join(workspaceCwd, "src", "a.ts"), path.join(workspaceCwd, ".rooignore", "secret.ts")],
			false,
		])
		const rooIgnoreController = {
			validateAccess: vi.fn((relPath: string) => !relPath.includes(".rooignore")),
		}

		const result = await execListFiles(workspaceCwd, { path: "src" }, rooIgnoreController as any)

		expect(rooIgnoreController.validateAccess).toHaveBeenCalled()
		expect(result).not.toContain(".rooignore")
		expect(result).toContain("src/a.ts")
	})

	it("includes all files when rooIgnoreController is not provided", async () => {
		await setupDirs()
		mockListFiles.mockResolvedValueOnce([
			[path.join(workspaceCwd, "src", "a.ts"), path.join(workspaceCwd, "src", "b.ts")],
			false,
		])

		const result = await execListFiles(workspaceCwd, { path: "src" })

		expect(result).toBeTruthy()
	})
})

describe("execSearchFiles with rooIgnoreController", () => {
	let workspaceCwd: string
	let tempDir: string

	async function setupDirs() {
		// The search resolves links, and the temporary folder is one on macOS
		tempDir = await fs.realpath(await mkdtemp(path.join(tmpdir(), "test-search-files-")))
		workspaceCwd = path.join(tempDir, "workspace")
		await fs.mkdir(workspaceCwd, { recursive: true })
		await fs.mkdir(path.join(workspaceCwd, "src"), { recursive: true })
		await fs.writeFile(path.join(workspaceCwd, "src", "a.ts"), "content")
	}

	afterEach(async () => {
		mockRegexSearchFiles.mockClear()
		await rm(tempDir, { recursive: true, force: true }).catch(() => {})
	})

	it("passes rooIgnoreController to regexSearchFiles", async () => {
		await setupDirs()
		const rooIgnoreController = {
			validateAccess: vi.fn(() => true),
		}

		await execSearchFiles(workspaceCwd, { path: "src", regex: "test" }, rooIgnoreController as any)

		expect(mockRegexSearchFiles).toHaveBeenCalledWith(
			workspaceCwd,
			expect.any(String),
			"test",
			undefined,
			rooIgnoreController,
		)
	})

	it("works without rooIgnoreController", async () => {
		await setupDirs()

		await execSearchFiles(workspaceCwd, { path: "src", regex: "test" })

		expect(mockRegexSearchFiles).toHaveBeenCalledWith(
			workspaceCwd,
			expect.any(String),
			"test",
			undefined,
			undefined,
		)
	})
})

describe("symlink escape prevention", () => {
	let workspaceCwd: string
	let tempDir: string

	async function setupDirs() {
		tempDir = await mkdtemp(path.join(tmpdir(), "test-symlink-"))
		workspaceCwd = path.join(tempDir, "workspace")
		await fs.mkdir(workspaceCwd, { recursive: true })
	}

	async function createSymlink(target: string, linkPath: string) {
		// Use junction on Windows (no admin required), dir symlink on Unix
		const type = process.platform === "win32" ? "junction" : "dir"
		await fs.symlink(target, linkPath, type)
	}

	afterEach(async () => {
		await rm(tempDir, { recursive: true, force: true }).catch(() => {})
	})

	it("rejects write_file through symlink to outside directory", async () => {
		await setupDirs()
		const outsideDir = path.join(tempDir, "outside")
		await fs.mkdir(outsideDir, { recursive: true })
		const linkDir = path.join(workspaceCwd, "link")
		await createSymlink(outsideDir, linkDir)

		await expect(execWriteFile(workspaceCwd, { path: "link/new.txt", content: "escaped" })).rejects.toThrow(
			"Path escapes workspace boundary",
		)
	})

	it("changes nothing when one block of a diff does not match", async () => {
		await setupDirs()
		const file = path.join(workspaceCwd, "a.txt")
		await fs.writeFile(file, "first\nsecond\n", "utf-8")
		const block = (search: string, replace: string) =>
			`<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE\n`

		await expect(
			execApplyDiff(workspaceCwd, {
				path: "a.txt",
				diff: block("first", "changed") + block("missing text", "x"),
			}),
		).rejects.toThrow("nothing was changed")
		expect(await fs.readFile(file, "utf-8")).toBe("first\nsecond\n")
	})

	it("rejects apply_diff through symlink to outside directory", async () => {
		await setupDirs()
		const outsideDir = path.join(tempDir, "outside")
		await fs.mkdir(outsideDir, { recursive: true })
		await fs.writeFile(path.join(outsideDir, "existing.txt"), "original", "utf-8")
		const linkDir = path.join(workspaceCwd, "link")
		await createSymlink(outsideDir, linkDir)

		await expect(
			execApplyDiff(workspaceCwd, {
				path: "link/existing.txt",
				diff: "--- original\n+++ modified\n@@ -1 +1 @@\n-original\n+escaped\n",
			}),
		).rejects.toThrow("Path escapes workspace boundary")
	})

	it("allows write_file in real subdirectory", async () => {
		await setupDirs()
		const realSubdir = path.join(workspaceCwd, "subdir")
		await fs.mkdir(realSubdir, { recursive: true })

		const result = await execWriteFile(workspaceCwd, { path: "subdir/new.txt", content: "safe" })

		expect(result).toContain("Created new file")
		const written = await fs.readFile(path.join(realSubdir, "new.txt"), "utf-8")
		expect(written).toBe("safe")
	})

	it("allows write_file in nested non-existent directories", async () => {
		await setupDirs()

		const result = await execWriteFile(workspaceCwd, { path: "newdir/subdir/new.txt", content: "nested" })

		expect(result).toContain("Created new file")
		const written = await fs.readFile(path.join(workspaceCwd, "newdir", "subdir", "new.txt"), "utf-8")
		expect(written).toBe("nested")
	})

	it("rejects write_file through symlink to outside directory with nested path", async () => {
		await setupDirs()
		const outsideDir = path.join(tempDir, "outside")
		await fs.mkdir(outsideDir, { recursive: true })
		const linkDir = path.join(workspaceCwd, "link")
		await createSymlink(outsideDir, linkDir)

		await expect(execWriteFile(workspaceCwd, { path: "link/newdir/new.txt", content: "escaped" })).rejects.toThrow(
			"Path escapes workspace boundary",
		)
	})
})

describe("Git metadata write protection", () => {
	let tempDir: string
	let workspaceCwd: string

	async function setupDirs() {
		tempDir = await mkdtemp(path.join(tmpdir(), "test-git-metadata-"))
		workspaceCwd = path.join(tempDir, "workspace")
		await fs.mkdir(workspaceCwd, { recursive: true })
	}

	afterEach(async () => {
		await rm(tempDir, { recursive: true, force: true }).catch(() => {})
	})

	it.each([
		".git/config",
		"nested/.git/config",
		"nested/.GIT/hooks/pre-commit",
		".git./config",
		".git /config",
		".git:metadata",
	])("rejects write_file without an injected protector: %s", async (targetPath) => {
		await setupDirs()

		await expect(execWriteFile(workspaceCwd, { path: targetPath, content: "unsafe" })).rejects.toThrow(
			"Git metadata is write-protected",
		)
	})

	it("rejects apply_diff before checking whether the Git metadata file exists", async () => {
		await setupDirs()

		await expect(
			execApplyDiff(workspaceCwd, {
				path: ".git/config",
				diff: "<<<<<<< SEARCH\nold\n=======\nnew\n>>>>>>> REPLACE",
			}),
		).rejects.toThrow("Git metadata is write-protected")
	})

	it("rejects a lexical .git path before resolving a symlink outside the workspace", async () => {
		await setupDirs()
		const outsideMetadata = path.join(tempDir, "outside-metadata")
		await fs.mkdir(outsideMetadata, { recursive: true })
		await fs.symlink(
			outsideMetadata,
			path.join(workspaceCwd, ".git"),
			process.platform === "win32" ? "junction" : "dir",
		)

		await expect(execWriteFile(workspaceCwd, { path: ".git/config", content: "unsafe" })).rejects.toThrow(
			"Git metadata is write-protected",
		)
	})

	it.each(["write_file", "apply_diff"] as const)(
		"rejects %s through the real target of a contained .git symlink",
		async (operation) => {
			await setupDirs()
			const metadataPath = path.join(workspaceCwd, "git-metadata")
			await fs.mkdir(metadataPath, { recursive: true })
			await fs.writeFile(path.join(metadataPath, "config"), "[core]\n")
			await fs.symlink(
				metadataPath,
				path.join(workspaceCwd, ".git"),
				process.platform === "win32" ? "junction" : "dir",
			)

			const action =
				operation === "write_file"
					? execWriteFile(workspaceCwd, { path: "git-metadata/config", content: "unsafe" })
					: execApplyDiff(workspaceCwd, {
							path: "git-metadata/config",
							diff: "<<<<<<< SEARCH\n[core]\n=======\n[core]\nworktree = ../../outside\n>>>>>>> REPLACE",
						})

			// On Windows, junction resolution may fail validation entirely rather
			// than resolving the layout and detecting the path overlap. Both are
			// correct security outcomes — the write is denied either way.
			await expect(action).rejects.toThrow(/Git metadata (is write-protected|could not be validated safely)/)
		},
	)

	it("rejects writes through the real target of a contained .git pointer", async () => {
		await setupDirs()
		const metadataPath = path.join(workspaceCwd, "git-metadata")
		await fs.mkdir(metadataPath, { recursive: true })
		await fs.writeFile(path.join(workspaceCwd, ".git"), "gitdir: git-metadata\n")

		await expect(execWriteFile(workspaceCwd, { path: "git-metadata/config", content: "unsafe" })).rejects.toThrow(
			"Git metadata is write-protected",
		)
	})

	it("rejects writes through the real target of commondir", async () => {
		await setupDirs()
		const gitDirectory = path.join(workspaceCwd, "worktree-metadata")
		const commonDirectory = path.join(workspaceCwd, "common-metadata")
		await fs.mkdir(gitDirectory, { recursive: true })
		await fs.mkdir(commonDirectory, { recursive: true })
		await fs.writeFile(path.join(workspaceCwd, ".git"), "gitdir: worktree-metadata\n")
		await fs.writeFile(path.join(gitDirectory, "commondir"), "../common-metadata\n")

		await expect(
			execWriteFile(workspaceCwd, { path: "common-metadata/config", content: "unsafe" }),
		).rejects.toThrow("Git metadata is write-protected")
	})

	it("rejects writes through metadata of a nested repository", async () => {
		await setupDirs()
		const nestedRoot = path.join(workspaceCwd, "nested")
		const nestedMetadata = path.join(nestedRoot, "git-metadata")
		await fs.mkdir(nestedRoot, { recursive: true })
		await fs.mkdir(nestedMetadata, { recursive: true })
		await fs.writeFile(path.join(nestedRoot, ".git"), "gitdir: git-metadata\n")
		await fs.writeFile(path.join(nestedMetadata, "config"), "[core]\n")

		await expect(
			execWriteFile(workspaceCwd, { path: "nested/git-metadata/config", content: "unsafe" }),
		).rejects.toThrow("Git metadata is write-protected")
	})

	it("denies writes when a repository marker is malformed", async () => {
		await setupDirs()
		await fs.writeFile(path.join(workspaceCwd, ".git"), "not a gitdir pointer\n")

		await expect(execWriteFile(workspaceCwd, { path: "notes.txt", content: "unsafe" })).rejects.toThrow(
			"Git metadata could not be validated safely; write denied",
		)
	})

	it("denies writes when repository config is malformed", async () => {
		await setupDirs()
		await fs.mkdir(path.join(workspaceCwd, ".git"), { recursive: true })
		await fs.writeFile(path.join(workspaceCwd, ".git", "config"), "this is not a valid config entry\n")

		await expect(execWriteFile(workspaceCwd, { path: "notes.txt", content: "unsafe" })).rejects.toThrow(
			"Git metadata could not be validated safely; write denied",
		)
	})
})

describe("shell chaining", () => {
	const RE = SHELL_CHAINING

	it("catches operators without spaces around them", () => {
		expect(RE.test("echo a;echo b")).toBe(true)
	})

	it("catches && chaining", () => {
		expect(RE.test("echo a && echo b")).toBe(true)
	})

	it("catches || chaining", () => {
		expect(RE.test("echo a || echo b")).toBe(true)
	})

	it("catches ; chaining", () => {
		expect(RE.test("echo a ; echo b")).toBe(true)
	})

	it("catches | pipe", () => {
		expect(RE.test("echo a | wc")).toBe(true)
	})

	it("catches newline", () => {
		expect(RE.test("echo a\necho b")).toBe(true)
	})

	it("allows simple command", () => {
		expect(RE.test("echo hello")).toBe(false)
	})

	it("does not flag double space", () => {
		expect(RE.test("echo  hello")).toBe(false)
	})

	it("rejects && via execCommand hard defense", async () => {
		const tempDir = await mkdtemp(path.join(tmpdir(), "test-cc-"))
		try {
			const wc = path.join(tempDir, "workspace")
			await fs.mkdir(wc, { recursive: true })
			await expect(
				execCommand(wc, { command: "echo a && echo b" }, { source: "mcp", taskId: "test" }),
			).rejects.toThrow("Command contains shell chaining operators")
		} finally {
			await rm(tempDir, { recursive: true, force: true }).catch(() => {})
		}
	}, 10000)

	it("rejects || via execCommand hard defense", async () => {
		const tempDir = await mkdtemp(path.join(tmpdir(), "test-cc-"))
		try {
			const wc = path.join(tempDir, "workspace")
			await fs.mkdir(wc, { recursive: true })
			await expect(
				execCommand(wc, { command: "echo a || echo b" }, { source: "mcp", taskId: "test" }),
			).rejects.toThrow("Command contains shell chaining operators")
		} finally {
			await rm(tempDir, { recursive: true, force: true }).catch(() => {})
		}
	}, 10000)

	it("rejects ; via execCommand hard defense", async () => {
		const tempDir = await mkdtemp(path.join(tmpdir(), "test-cc-"))
		try {
			const wc = path.join(tempDir, "workspace")
			await fs.mkdir(wc, { recursive: true })
			await expect(
				execCommand(wc, { command: "echo a ; echo b" }, { source: "mcp", taskId: "test" }),
			).rejects.toThrow("Command contains shell chaining operators")
		} finally {
			await rm(tempDir, { recursive: true, force: true }).catch(() => {})
		}
	}, 10000)

	it("rejects | via execCommand hard defense", async () => {
		const tempDir = await mkdtemp(path.join(tmpdir(), "test-cc-"))
		try {
			const wc = path.join(tempDir, "workspace")
			await fs.mkdir(wc, { recursive: true })
			await expect(
				execCommand(wc, { command: "echo a | wc" }, { source: "mcp", taskId: "test" }),
			).rejects.toThrow("Command contains shell chaining operators")
		} finally {
			await rm(tempDir, { recursive: true, force: true }).catch(() => {})
		}
	}, 10000)

	it("rejects newline via execCommand hard defense", async () => {
		const tempDir = await mkdtemp(path.join(tmpdir(), "test-cc-"))
		try {
			const wc = path.join(tempDir, "workspace")
			await fs.mkdir(wc, { recursive: true })
			await expect(
				execCommand(wc, { command: "echo a\necho b" }, { source: "mcp", taskId: "test" }),
			).rejects.toThrow("Command contains shell chaining operators")
		} finally {
			await rm(tempDir, { recursive: true, force: true }).catch(() => {})
		}
	}, 10000)

	it("newline with allowedCommands is caught by parseCommand", async () => {
		const tempDir = await mkdtemp(path.join(tmpdir(), "test-cc-"))
		try {
			const wc = path.join(tempDir, "workspace")
			await fs.mkdir(wc, { recursive: true })
			await expect(
				execCommand(wc, { command: "echo a\necho b" }, { source: "mcp", taskId: "test" }, ["echo"]),
			).rejects.toThrow()
		} finally {
			await rm(tempDir, { recursive: true, force: true }).catch(() => {})
		}
	}, 10000)
})

describe("COMMAND_INJECTION_RE — unconditional $(subshell) / backtick rejection", () => {
	// Same pattern as tool-executors.ts COMMAND_INJECTION_RE
	const RE = /\$\(|`/

	it("catches $(command) substitution", () => {
		expect(RE.test("cjpm --version $(echo pwned)")).toBe(true)
	})

	it("catches backtick substitution", () => {
		expect(RE.test("echo `whoami`")).toBe(true)
	})

	it("catches $() even when first token is in cangjie SDK path", () => {
		expect(RE.test("/opt/cangjie/bin/cjpm build $(id)")).toBe(true)
	})

	it("does not flag safe command", () => {
		expect(RE.test("echo hello world")).toBe(false)
	})

	it("does not flag cangjie command without substitution", () => {
		expect(RE.test("cjpm --version")).toBe(false)
	})

	it("rejects $(...) in execCommand unconditionally (P1-4)", async () => {
		const tempDir = await mkdtemp(path.join(tmpdir(), "test-inj-"))
		try {
			const wc = path.join(tempDir, "workspace")
			await fs.mkdir(wc, { recursive: true })
			await expect(
				execCommand(wc, { command: "cjpm --version $(echo pwned)" }, { source: "mcp", taskId: "test" }),
			).rejects.toThrow("Command injection detected in MCP context")
		} finally {
			await rm(tempDir, { recursive: true, force: true }).catch(() => {})
		}
	}, 10000)

	it("rejects backticks in execCommand unconditionally (P1-4)", async () => {
		const tempDir = await mkdtemp(path.join(tmpdir(), "test-inj-"))
		try {
			const wc = path.join(tempDir, "workspace")
			await fs.mkdir(wc, { recursive: true })
			await expect(
				execCommand(wc, { command: "echo `whoami`" }, { source: "mcp", taskId: "test" }),
			).rejects.toThrow("Command injection detected in MCP context")
		} finally {
			await rm(tempDir, { recursive: true, force: true }).catch(() => {})
		}
	}, 10000)

	it("rejects $() even with cangjie SDK path as first token (P1-4)", async () => {
		const tempDir = await mkdtemp(path.join(tmpdir(), "test-inj-"))
		try {
			const wc = path.join(tempDir, "workspace")
			await fs.mkdir(wc, { recursive: true })
			await expect(
				execCommand(wc, { command: "/opt/cangjie/bin/cjpm build $(id)" }, { source: "mcp", taskId: "test" }),
			).rejects.toThrow("Command injection detected in MCP context")
		} finally {
			await rm(tempDir, { recursive: true, force: true }).catch(() => {})
		}
	}, 10000)

	it("rejects $() even when command is in allowedCommands (P1-4)", async () => {
		const tempDir = await mkdtemp(path.join(tmpdir(), "test-inj-"))
		try {
			const wc = path.join(tempDir, "workspace")
			await fs.mkdir(wc, { recursive: true })
			await expect(
				execCommand(wc, { command: "cjpm build $(id)" }, { source: "mcp", taskId: "test" }, ["cjpm", "echo"]),
			).rejects.toThrow("Command injection detected in MCP context")
		} finally {
			await rm(tempDir, { recursive: true, force: true }).catch(() => {})
		}
	}, 10000)

	it("rejects $() even with wildcard allowedCommands (P1-4)", async () => {
		const tempDir = await mkdtemp(path.join(tmpdir(), "test-inj-"))
		try {
			const wc = path.join(tempDir, "workspace")
			await fs.mkdir(wc, { recursive: true })
			await expect(
				execCommand(wc, { command: "npm --version $(whoami)" }, { source: "mcp", taskId: "test" }, ["*"]),
			).rejects.toThrow("Command injection detected in MCP context")
		} finally {
			await rm(tempDir, { recursive: true, force: true }).catch(() => {})
		}
	}, 10000)
})
