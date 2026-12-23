import * as path from "path"
import * as os from "os"
import * as fs from "fs/promises"

import { runTests } from "@vscode/test-electron"
import { startMockServer } from "../../../packages/mock-api-server/src/runtime.js"

async function main() {
	let testWorkspace: string | undefined
	let exitCode = 0
	const mockHandle = await startMockServer({ port: 0 })
	console.info(`Mock API server started at ${mockHandle.url}`)

	try {
		// The folder containing the Extension Manifest package.json
		// Passed to `--extensionDevelopmentPath`
		const extensionDevelopmentPath = path.resolve(process.cwd(), "../../src")

		// The path to the extension test script
		// Passed to --extensionTestsPath
		const extensionTestsPath = path.resolve(__dirname, "./suite/index")

		// Create a temporary workspace folder for tests
		testWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), "njust-ai-test-workspace-"))
		const testProfile = await fs.mkdtemp(path.join(os.tmpdir(), "njust-ai-test-profile-"))
		console.info(`Test profile (retained for logs): ${testProfile}`)

		// The extension and the suites resolve per-user files (e.g. the MCP trust list) through
		// os.homedir(). Give each run its own home so it never touches the developer's real
		// files and parallel runs cannot overwrite each other's.
		const testHome = path.join(testProfile, "home")
		await fs.mkdir(testHome)

		// Get test filter from command line arguments or environment variable
		// Usage examples:
		// - npm run test:e2e -- --grep "write-to-file"
		// - TEST_GREP="apply-diff" npm run test:e2e
		// - TEST_FILE="task.test.js" npm run test:e2e
		const testGrep = process.argv.find((arg, i) => process.argv[i - 1] === "--grep") || process.env.TEST_GREP
		const testFile = process.argv.find((arg, i) => process.argv[i - 1] === "--file") || process.env.TEST_FILE

		// Pass test filters as environment variables to the test runner
		const extensionTestsEnv = {
			...process.env,
			HOME: testHome,
			USERPROFILE: testHome,
			MOCK_API_URL: mockHandle.url,
			NODE_EXEC_PATH: process.execPath,
			E2E_PACKAGE_ROOT: process.cwd(),
			...(testGrep && { TEST_GREP: testGrep }),
			...(testFile && { TEST_FILE: testFile }),
		}

		// Download VS Code, unzip it and run the integration test
		await runTests({
			extensionDevelopmentPath,
			extensionTestsPath,
			launchArgs: [
				testWorkspace,
				`--user-data-dir=${path.join(testProfile, "user-data")}`,
				`--extensions-dir=${path.join(testProfile, "extensions")}`,
			],
			extensionTestsEnv,
			// VSCODE_EXECUTABLE_PATH lets a local run reuse an installed VS Code build
			// instead of downloading one; CI keeps using downloadable version pins.
			...(process.env.VSCODE_EXECUTABLE_PATH
				? { vscodeExecutablePath: process.env.VSCODE_EXECUTABLE_PATH }
				: { version: process.env.VSCODE_VERSION || "1.144.0" }),
		})
	} catch (error) {
		console.error("Failed to run tests", error)
		exitCode = 1
	} finally {
		await mockHandle.close()
		if (testWorkspace) {
			await fs.rm(testWorkspace, { recursive: true, force: true })
		}
		if (exitCode !== 0) {
			process.exit(exitCode)
		}
	}
}

main()
