import { readdirSync, readFileSync } from "fs"
import * as path from "path"

import { globSync } from "glob"
import { describe, expect, it } from "vitest"

import i18next, { translationsReady } from "../setup"

const SRC_DIR = path.resolve(__dirname, "../..")
const LOCALES_DIR = path.resolve(__dirname, "../locales")

/**
 * Literal keys such as t("common:errors.example") and t("errors.example"), which is in "common" too.
 * Keys built at run time cannot be checked here.
 */
const STATIC_KEY = /\bt\(\s*["'`](?:([a-z][\w-]*):)?(\w[\w-]*(?:\.[\w-]+)+|(?<=:)[\w-]+)["'`]/g

type Messages = { [key: string]: string | Messages }

const usedKeys = new Map<string, string>()
for (const file of globSync("**/*.ts", {
	cwd: SRC_DIR,
	ignore: ["**/node_modules/**", "**/dist/**", "**/__tests__/**", "**/*.{test,spec}.ts"],
})) {
	for (const [, namespace = "common", key] of readFileSync(path.join(SRC_DIR, file), "utf8").matchAll(STATIC_KEY)) {
		usedKeys.set(`${namespace}:${key}`, file)
	}
}

function hasMessage(locale: string, fullKey: string): boolean {
	const [namespace, key] = fullKey.split(":") as [string, string]
	let messages: Messages
	try {
		messages = JSON.parse(readFileSync(path.join(LOCALES_DIR, locale, `${namespace}.json`), "utf8")) as Messages
	} catch {
		return false // The extension host has no such namespace.
	}
	const resolve = (name: string) =>
		name
			.split(".")
			.reduce<string | Messages | undefined>(
				(node, part) => (typeof node === "object" ? node[part] : undefined),
				messages,
			)
	return [key, `${key}_other`].some((name) => typeof resolve(name) === "string")
}

describe("extension host translations", () => {
	it("looks up keys without a namespace in common.json", async () => {
		await translationsReady
		expect(i18next.options.defaultNS).toBe("common")
	})

	it("finds the keys used in the source", () => {
		expect(usedKeys.size).toBeGreaterThan(400)
	})

	// A missing key is shown to the user as its raw name, for example in the bypass confirmation.
	it.each(readdirSync(LOCALES_DIR))("defines every key used in the source for %s", (locale) => {
		const missing = [...usedKeys]
			.filter(([key]) => !hasMessage(locale, key))
			.map(([key, file]) => `${key} (${file})`)
		expect(missing).toEqual([])
	})
})
