import { afterEach, describe, expect, it } from "vitest"
import { spawnSync } from "node:child_process"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const repoRoot = path.resolve(__dirname, "../..")
const scriptsDir = path.join(repoRoot, "scripts")

const tempDirs: string[] = []

afterEach(async () => {
	for (const dir of tempDirs.splice(0)) {
		await rm(dir, { recursive: true, force: true })
	}
})

function run(command: string, args: string[], cwd: string) {
	return spawnSync(command, args, { cwd, encoding: "utf8" })
}

function runNode(script: string, args: string[], cwd: string) {
	return spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" })
}

async function makeTempRepo(trackedFile = true): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), "njust-gate-"))
	tempDirs.push(dir)
	await mkdir(path.join(dir, "scripts"), { recursive: true })
	await mkdir(path.join(dir, "src"), { recursive: true })
	await mkdir(path.join(dir, "security"), { recursive: true })
	await writeFile(path.join(dir, "src", "sample.ts"), "export const answer = 42\n")
	await writeFile(path.join(dir, "package.json"), JSON.stringify({ pnpm: { overrides: {} } }))
	await writeFile(path.join(dir, "security", "overrides-policy.md"), "# Overrides policy\n")

	if (trackedFile) {
		const init = run("git", ["init", "-q"], dir)
		expect(init.status).toBe(0)
		const add = run("git", ["add", "-A"], dir)
		expect(add.status).toBe(0)
	}

	return dir
}

describe("check-any-gate fail-closed behaviour", () => {
	const scriptName = "check-any-gate.mjs"

	it("exits non-zero when git file enumeration fails", async () => {
		const dir = await makeTempRepo(false)
		const script = path.join(dir, "scripts", scriptName)
		await writeFile(script, await readFile(path.join(scriptsDir, scriptName), "utf8"))

		const result = runNode(script, [], dir)

		expect(result.status).toBe(2)
		expect(result.stderr).toContain("Failed to enumerate files")
	})

	it("exits non-zero when a baseline file is missing", async () => {
		const dir = await makeTempRepo()
		const script = path.join(dir, "scripts", scriptName)
		await writeFile(script, await readFile(path.join(scriptsDir, scriptName), "utf8"))

		const result = runNode(script, [], dir)

		expect(result.status).toBe(1)
		expect(result.stderr).toContain("missing baseline")
	})

	it("exits non-zero when a tracked file cannot be read", async () => {
		const dir = await makeTempRepo()
		const script = path.join(dir, "scripts", scriptName)
		await writeFile(script, await readFile(path.join(scriptsDir, scriptName), "utf8"))
		for (const baseline of [
			".any-gate-baseline",
			".unsafe-any-baseline",
			".as-unknown-as-baseline",
			".webview-any-baseline",
		]) {
			await writeFile(path.join(dir, "scripts", baseline), "0\n")
		}
		// Replace the tracked file with a directory so the read fails with EISDIR
		// (ENOENT is tolerated as a benign staged-deletion race).
		await rm(path.join(dir, "src", "sample.ts"))
		await mkdir(path.join(dir, "src", "sample.ts"))

		const result = runNode(script, [], dir)

		expect(result.status).toBe(2)
		expect(result.stderr).toContain("Failed to read")
	})

	it("tolerates a tracked file that disappeared after enumeration", async () => {
		const dir = await makeTempRepo()
		const script = path.join(dir, "scripts", scriptName)
		await writeFile(script, await readFile(path.join(scriptsDir, scriptName), "utf8"))
		for (const baseline of [
			".any-gate-baseline",
			".unsafe-any-baseline",
			".as-unknown-as-baseline",
			".webview-any-baseline",
		]) {
			await writeFile(path.join(dir, "scripts", baseline), "0\n")
		}
		await rm(path.join(dir, "src", "sample.ts"))

		const result = runNode(script, [], dir)

		expect(result.status).toBe(0)
	})

	it("only initializes a missing baseline when --update-baseline is passed explicitly", async () => {
		const dir = await makeTempRepo()
		const script = path.join(dir, "scripts", scriptName)
		await writeFile(script, await readFile(path.join(scriptsDir, scriptName), "utf8"))

		const result = runNode(script, ["--update-baseline"], dir)

		expect(result.status).toBe(0)
		expect(await readFile(path.join(dir, "scripts", ".any-gate-baseline"), "utf8")).toBe("0\n")
	})
})

describe("check-overrides fail-closed behaviour", () => {
	const scriptName = "check-overrides.mjs"

	it("exits non-zero when the baseline file is missing", async () => {
		const dir = await makeTempRepo(false)
		const script = path.join(dir, "scripts", scriptName)
		await writeFile(script, await readFile(path.join(scriptsDir, scriptName), "utf8"))

		const result = runNode(script, [], dir)

		expect(result.status).toBe(1)
		expect(result.stderr).toContain("missing scripts/overrides-baseline.json")
	})

	it("exits non-zero when the baseline file is malformed", async () => {
		const dir = await makeTempRepo(false)
		const script = path.join(dir, "scripts", scriptName)
		await writeFile(script, await readFile(path.join(scriptsDir, scriptName), "utf8"))
		await writeFile(path.join(dir, "scripts", "overrides-baseline.json"), "{}\n")

		const result = runNode(script, [], dir)

		expect(result.status).toBe(1)
		expect(result.stderr).toContain("invalid scripts/overrides-baseline.json")
	})

	it("initializes the baseline only when --update-baseline is passed explicitly", async () => {
		const dir = await makeTempRepo(false)
		const script = path.join(dir, "scripts", scriptName)
		await writeFile(script, await readFile(path.join(scriptsDir, scriptName), "utf8"))

		const result = runNode(script, ["--update-baseline"], dir)

		expect(result.status).toBe(0)
		expect(await readFile(path.join(dir, "scripts", "overrides-baseline.json"), "utf8")).toContain('"count": 0')
	})
})

describe("check-secrets fail-closed behaviour", () => {
	const scriptName = "check-secrets.mjs"

	it("exits non-zero when git enumeration fails for --all-files", async () => {
		const dir = await makeTempRepo(false)
		const script = path.join(dir, "scripts", scriptName)
		await writeFile(script, await readFile(path.join(scriptsDir, scriptName), "utf8"))

		const result = runNode(script, ["--all-files"], dir)

		expect(result.status).toBe(2)
		expect(result.stderr).toContain("git ls-files failed")
	})

	it("exits non-zero when git enumeration fails for --staged", async () => {
		const dir = await makeTempRepo(false)
		const script = path.join(dir, "scripts", scriptName)
		await writeFile(script, await readFile(path.join(scriptsDir, scriptName), "utf8"))

		const result = runNode(script, ["--staged"], dir)

		expect(result.status).toBe(2)
		expect(result.stderr).toContain("git diff --cached failed")
	})
})
