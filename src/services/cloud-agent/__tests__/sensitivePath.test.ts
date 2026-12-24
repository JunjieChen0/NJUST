import { describe, expect, it } from "vitest"

import { findSensitivePathInCommand, findSensitivePathReason } from "../sensitivePath"

describe("findSensitivePathReason", () => {
	it.each([
		".env",
		".env.local",
		".env.production",
		"config/.env",
		"config\\.env.local",
		"./.env",
		".npmrc",
		".pypirc",
		".netrc",
		"id_rsa",
		"keys/id_ed25519",
		"server.pem",
		"certs/client.p12",
		"certs/identity.key",
		".ssh/config",
		".aws/credentials",
		".gnupg/secring.gpg",
		".kube/config",
		".docker/config.json",
		"deploy/credentials.json",
		"deploy/secrets.yaml",
		// Windows resolves all of these to the protected file.
		".env::$DATA",
		".env:stream",
		".env.",
		".env ",
		"config/.env. .",
		".ssh./config",
		"C:/ws/.env",
		"C:.env",
	])("rejects sensitive path %s", (p) => {
		expect(findSensitivePathReason(p)).toBeDefined()
	})

	it.each([
		".env.example",
		".env.sample",
		".env.template",
		"src/main.ts",
		"README.md",
		"package.json",
		"src/credentialStore.ts",
		"docs/secrets.md",
		".",
		"",
		"src/env.ts",
	])("allows non-secret path %s", (p) => {
		expect(findSensitivePathReason(p)).toBeUndefined()
	})

	it("normalizes Windows separators", () => {
		expect(findSensitivePathReason("config\\.aws\\credentials")).toBeDefined()
	})
})

describe("findSensitivePathInCommand", () => {
	it.each([
		"cat .env",
		"type .env",
		"cat ./.npmrc",
		"cat src/.env.local",
		"cat src/../.env",
		"cat /etc/passwd",
		"type id_rsa",
		"cat .ssh/id_ed25519",
		"cat *.env",
		"cat src/*.env",
		"echo ok > .env",
		"FOO=.env node app.js",
		"git show HEAD:.env",
		"git show :0:config/.env",
		"type .env::$DATA",
	])("rejects command that references a sensitive path: %s", (cmd) => {
		expect(findSensitivePathInCommand(cmd)).toBeDefined()
	})

	it.each([
		"cat src/main.ts",
		"echo hello",
		"ls -la",
		"git log --oneline",
		"cat .env.example",
		"git show HEAD:src/a.ts",
	])("allows command without sensitive path: %s", (cmd) => {
		expect(findSensitivePathInCommand(cmd)).toBeUndefined()
	})
})
