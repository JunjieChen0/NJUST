import { defineConfig } from "vitest/config"

export default defineConfig({
	test: {
		// These tests use real files, processes or sockets, which can take seconds on a busy CI machine.
		testTimeout: 30_000,
		globals: true,
		environment: "node",
		watch: false,
		coverage: {
			provider: "v8",
			include: ["src/**/*.ts"],
			exclude: ["src/**/*.test.ts", "src/**/*.spec.ts", "src/**/__tests__/**", "src/**/__mocks__/**"],
			reporter: ["json", "text-summary"],
			reportsDirectory: "../../coverage/packages-core",
			thresholds: {
				lines: 50,
				functions: 45,
				branches: 35,
				statements: 50,
			},
		},
	},
})
