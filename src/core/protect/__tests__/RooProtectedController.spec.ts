import { describe, it, expect, beforeEach } from "vitest"

import path from "path"
import { RooProtectedController } from "../RooProtectedController"

describe("RooProtectedController", () => {
	const TEST_CWD = "/test/workspace"
	let controller: RooProtectedController

	beforeEach(() => {
		controller = new RooProtectedController(TEST_CWD)
	})

	describe("isWriteProtected", () => {
		it("should protect .rooignore file", async () => {
			expect(await controller.isWriteProtected(".rooignore")).toBe(true)
		})

		it("should protect files in .njust_ai directory", async () => {
			expect(await controller.isWriteProtected(".njust_ai/config.json")).toBe(true)
			expect(await controller.isWriteProtected(".njust_ai/settings/user.json")).toBe(true)
			expect(await controller.isWriteProtected(".njust_ai/modes/custom.json")).toBe(true)
		})

		it("should protect .rooprotected file", async () => {
			expect(await controller.isWriteProtected(".rooprotected")).toBe(true)
		})

		it("should protect .roomodes files", async () => {
			expect(await controller.isWriteProtected(".roomodes")).toBe(true)
		})

		it("should protect .roorules* files", async () => {
			expect(await controller.isWriteProtected(".roorules")).toBe(true)
			expect(await controller.isWriteProtected(".roorules.md")).toBe(true)
		})

		it("should protect .clinerules* files", async () => {
			expect(await controller.isWriteProtected(".clinerules")).toBe(true)
			expect(await controller.isWriteProtected(".clinerules.md")).toBe(true)
		})

		it("should protect files in .vscode directory", async () => {
			expect(await controller.isWriteProtected(".vscode/settings.json")).toBe(true)
			expect(await controller.isWriteProtected(".vscode/launch.json")).toBe(true)
			expect(await controller.isWriteProtected(".vscode/tasks.json")).toBe(true)
		})

		it("should protect .code-workspace files", async () => {
			expect(await controller.isWriteProtected("myproject.code-workspace")).toBe(true)
			expect(await controller.isWriteProtected("pentest.code-workspace")).toBe(true)
			expect(await controller.isWriteProtected(".code-workspace")).toBe(true)
			expect(await controller.isWriteProtected("folder/workspace.code-workspace")).toBe(true)
		})

		it("should protect AGENTS.md file", async () => {
			expect(await controller.isWriteProtected("AGENTS.md")).toBe(true)
		})

		it("should protect AGENT.md file", async () => {
			expect(await controller.isWriteProtected("AGENT.md")).toBe(true)
		})

		it("should not protect other files starting with .njust_ai", async () => {
			expect(await controller.isWriteProtected(".njust_aisettings")).toBe(false)
			expect(await controller.isWriteProtected(".njust_aiconfig")).toBe(false)
		})

		it("should not protect regular files", async () => {
			expect(await controller.isWriteProtected("src/index.ts")).toBe(false)
			expect(await controller.isWriteProtected("package.json")).toBe(false)
			expect(await controller.isWriteProtected("README.md")).toBe(false)
		})

		it("should not protect files that contain 'njust-ai' but don't start with .njust_ai", async () => {
			expect(await controller.isWriteProtected("src/njust-ai-utils.ts")).toBe(false)
			expect(await controller.isWriteProtected("config/njust-ai.config.js")).toBe(false)
		})

		it("should handle nested paths correctly", async () => {
			expect(await controller.isWriteProtected(".njust_ai/config.json")).toBe(true) // .njust_ai/** matches at root
			expect(await controller.isWriteProtected("nested/.rooignore")).toBe(true) // .rooignore matches anywhere by default
			expect(await controller.isWriteProtected("nested/.roomodes")).toBe(true) // .roomodes matches anywhere by default
			expect(await controller.isWriteProtected("nested/.roorules.md")).toBe(true) // .roorules* matches anywhere by default
		})

		it("should handle absolute paths by converting to relative", async () => {
			const absolutePath = path.join(TEST_CWD, ".rooignore")
			expect(await controller.isWriteProtected(absolutePath)).toBe(true)
		})

		it("should handle paths with different separators", async () => {
			expect(await controller.isWriteProtected(".njust_ai\\config.json")).toBe(true)
			expect(await controller.isWriteProtected(".njust_ai/config.json")).toBe(true)
		})

		it.each([
			".git",
			".git/hooks/pre-commit",
			".git/config",
			"packages/lib/.git/config",
			".GIT/config",
			".git./config",
			".git::$INDEX_ALLOCATION/config",
			".husky/pre-commit",
			".githooks/pre-push",
			".github/workflows/release.yml",
			".github/actions/setup/action.yml",
			".njust-ai/rules-code/a.md",
			".njust-ai/agents/reviewer.md",
			"packages/lib/.njust_ai/rules/a.md",
			"packages/lib/.vscode/tasks.json",
			"AGENTS.local.md",
		])("should protect %s", async (filePath) => {
			expect(await controller.isWriteProtected(filePath)).toBe(true)
		})

		it.each([".gitignore", ".gitattributes", ".github/ISSUE_TEMPLATE/bug.yml", "src/git/a.ts", "docs/husky.md"])(
			"should not protect %s",
			async (filePath) => {
				expect(await controller.isWriteProtected(filePath)).toBe(false)
			},
		)

		it("should not throw for absolute paths outside cwd", async () => {
			expect(await controller.isWriteProtected("/tmp/comment-2-pr63.json")).toBe(false)
			expect(await controller.isWriteProtected("/etc/passwd")).toBe(false)
		})
	})

	describe("getProtectedFiles", () => {
		it("should return set of protected files from a list", async () => {
			const files = ["src/index.ts", ".rooignore", "package.json", ".njust_ai/config.json", "README.md"]

			const protectedFiles = await controller.getProtectedFiles(files)

			expect(protectedFiles).toEqual(new Set([".rooignore", ".njust_ai/config.json"]))
		})

		it("should return empty set when no files are protected", async () => {
			const files = ["src/index.ts", "package.json", "README.md"]

			const protectedFiles = await controller.getProtectedFiles(files)

			expect(protectedFiles).toEqual(new Set())
		})
	})

	describe("annotatePathsWithProtection", () => {
		it("should annotate paths with protection status", async () => {
			const files = ["src/index.ts", ".rooignore", ".njust_ai/config.json", "package.json"]

			const annotated = await controller.annotatePathsWithProtection(files)

			expect(annotated).toEqual([
				{ path: "src/index.ts", isProtected: false },
				{ path: ".rooignore", isProtected: true },
				{ path: ".njust_ai/config.json", isProtected: true },
				{ path: "package.json", isProtected: false },
			])
		})
	})

	describe("getProtectionMessage", () => {
		it("should return appropriate protection message", () => {
			const message = controller.getProtectionMessage()
			expect(message).toBe(
				"This is a protected configuration, Git or CI file and requires approval for modifications",
			)
		})
	})

	describe("getInstructions", () => {
		it("should return formatted instructions about protected files", () => {
			const instructions = controller.getInstructions()

			expect(instructions).toContain("# Protected Files")
			expect(instructions).toContain("write-protected")
			expect(instructions).toContain(".rooignore")
			expect(instructions).toContain(".njust_ai/**")
			expect(instructions).toContain("\u{1F6E1}") // Shield symbol
		})
	})

	describe("getProtectedPatterns", () => {
		it("should return the list of protected patterns", () => {
			const patterns = RooProtectedController.getProtectedPatterns()

			expect(patterns).toEqual([
				".rooignore",
				".roomodes",
				".roorules*",
				".clinerules*",
				"**/.njust_ai/**",
				"**/.njust-ai/**",
				"**/.vscode/**",
				"*.code-workspace",
				".rooprotected",
				"AGENTS.md",
				"AGENT.md",
				"AGENTS.local.md",
				".git",
				".husky",
				".githooks",
				"**/.github/workflows/**",
				"**/.github/actions/**",
			])
		})
	})
})
