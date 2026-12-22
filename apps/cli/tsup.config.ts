import { defineConfig } from "tsup"

export default defineConfig({
	entry: ["src/index.ts"],
	format: ["esm"],
	dts: true,
	clean: true,
	sourcemap: true,
	target: "node20",
	platform: "node",
	banner: {
		// Bundled CommonJS dependencies (undici) call require() for Node built-ins, which ESM lacks.
		js: [
			"#!/usr/bin/env node",
			'import { createRequire as __createRequire } from "module"',
			"const require = __createRequire(import.meta.url)",
		].join("\n"),
	},
	// Bundle workspace packages that export TypeScript
	noExternal: ["@njust-ai/core", "@njust-ai/core/cli", "@njust-ai/types", "@njust-ai/vscode-shim"],
	external: [
		// Keep native modules external
		"@anthropic-ai/sdk",
		"@anthropic-ai/bedrock-sdk",
		"@anthropic-ai/vertex-sdk",
		// Keep @vscode/ripgrep external - we bundle the binary separately
		"@vscode/ripgrep",
		// Optional dev dependency of ink - not needed at runtime
		"react-devtools-core",
	],
	esbuildOptions(options) {
		// Enable JSX for React/Ink components
		options.jsx = "automatic"
		options.jsxImportSource = "react"
	},
})
