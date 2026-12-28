import { defineConfig } from "vitest/config"

export default defineConfig({
	test: {
		// These tests use real files, processes or sockets, which can take seconds on a busy CI machine.
		testTimeout: 30_000,
		globals: true,
		environment: "node",
		globalSetup: "./vitest-global-setup.ts",
		watch: false,
	},
})
