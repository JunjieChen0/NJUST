import { defineConfig, defaultExclude } from "vitest/config"
import path from "path"
import { resolveVerbosity } from "./utils/vitest-verbosity"

const { silent, reporters } = resolveVerbosity()

export default defineConfig({
	// Pin the root to src/ so coverage paths are identical whether vitest is
	// launched from the repo root (`pnpm test:coverage --config src/...`) or
	// from this package (turbo `vitest run`).
	root: __dirname,
	test: {
		globals: true,
		setupFiles: [path.resolve(__dirname, "./vitest.setup.ts")],
		exclude: [
			...defaultExclude,
			".claude/**",
			"**/.claude/**",
			"webview-ui/**",
			"apps/**",
			"packages/**",
			// Local VSIX/review worktrees can contain full source copies and must
			// never be discovered as a second test suite.
			"bin/**",
			"**/out/**",
		],
		watch: false,
		reporters,
		silent,
		// Vitest intercepts worker console calls and reports them over an RPC that can
		// still be pending when a worker tears down, failing the run with
		// EnvironmentTeardownError ("onUserConsoleLog" was pending). Letting console
		// write straight to stdout removes that RPC entirely.
		disableConsoleIntercept: true,
		pool: "forks",
		maxWorkers: process.env.CI ? 4 : undefined,
		testTimeout: 30_000,
		hookTimeout: 30_000,
		retry: 0,
		coverage: {
			provider: "v8",
			reporter: ["json", "html", "text-summary"],
			reportsDirectory: "../coverage/src",
			include: [
				// Include both esbuild entry points; activation and token workers were
				// previously invisible to the coverage gate. Paths are relative to the
				// pinned root (src/).
				"extension.ts",
				"extension/**",
				"workers/**",
				"core/**",
				"api/**",
				"services/**",
				"chat/**",
				"utils/**",
				"integrations/**",
				"activate/**",
				"shared/**",
				"i18n/**",
			],
			exclude: [
				"**/__tests__/**",
				"**/__mocks__/**",
				"services/cangjie-corpus/**",
				"core/task/interfaces/**",
				"**/ClassifierStrategy.ts",
			],
			thresholds: {
				lines: 68.9,
				functions: 69,
				branches: 60,
				statements: 68,
				// Security-sensitive paths get their own floor so regressions here fail
				// even while the repo-wide totals still pass. Floors sit ~2 points below the
				// CI (Linux) baseline; platform-specific branches make Windows/Linux differ.
				"src/services/sandbox/**": {
					lines: 82,
					functions: 85,
					branches: 68,
					statements: 80,
				},
				"src/services/cloud-agent/**": {
					lines: 80,
					functions: 85,
					branches: 74,
					statements: 82,
				},
				"src/core/task/**": {
					lines: 70,
					functions: 70,
					branches: 63,
					statements: 73,
				},
				"src/services/mcp/**": {
					lines: 70,
					functions: 68,
					branches: 70,
					statements: 73,
				},
			},
		},
	},
	resolve: {
		alias: {
			vscode: path.resolve(__dirname, "./__mocks__/vscode.js"),
		},
	},
})
